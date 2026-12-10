import { existsSync, promises as fs } from 'node:fs'
import {
  completeHeadSession,
  isSessionLive,
  scanFoldersUncached,
  setLiveSessionListener,
  __resetLiveSessionsForTests,
  type FoldersChunk,
  type ReadOptions,
  type SessionEntry
} from './claude-reader'
import type { FolderEntry } from './folder-model'
import {
  EMPTY_FLEET_STATE,
  applyCompletions,
  deriveFolders,
  diskExistenceOf,
  flattenFolders,
  headOnlySessions,
  membershipSignature,
  mergeDiskExistence,
  mergeSlugSessions,
  orderHeadOnly,
  replaceAllSessions,
  replaceProviderSessions,
  rowsOfOtherProviders,
  stampProvider,
  transcriptPathIndex,
  type CompletionOutcome,
  type FleetSessionEntry,
  type FleetState
} from './fleet-model-core'
import { operatorTyping } from '../shared/operator-input'
import type { ProviderId } from '../shared/agent-adapter'
import { claudeProjectsRoot } from './providers/claude/paths'

/**
 * Central in-memory fleet model (T123 spec §5.1 W1 / Task A brief).
 *
 * This is the ONE place the main process holds the fleet in memory. Every
 * consumer that used to call `scanFolders()` (MCP `handleToolCall`,
 * `memory-digest`, memory/markdown root resolution,
 * `foldersLoad`) now transparently reads this model via `scanFolders()`
 * itself (see `claude-reader.ts`), which delegates the full-scan (no-opts)
 * case to {@link getFleetFolders} here.
 *
 * Design (mirrors the pure/impure split in `fleet-model-core.ts`):
 *  - **Boot**: the first call to `getFleetFolders()` runs ONE full scan
 *    (`scanFoldersUncached({})`, main thread — S2 moves this off-thread) and
 *    populates the model. Concurrent callers during that window share the
 *    SAME in-flight promise (single-flight — AC2).
 *  - **Post-boot reads**: `getFleetFolders()` never touches disk. It returns
 *    the model's current, memoized `FolderEntry[]` — the SAME array reference
 *    to every caller until the next state change (AC1 — zero disk scans on
 *    the consumer call paths).
 *  - **Incremental refresh**: {@link notifySlugChanged} (wired from the
 *    chokidar watcher's typed per-slug events) schedules a fixed-window
 *    coalesced, slug-scoped rescan (`scanFoldersUncached({ slugsFilter })`)
 *    and merges just that slug's fresh sessions into the model (AC3) — never
 *    a full rescan for an ordinary create/append/remove. Append-only events
 *    are rate-limited per slug (sidebar-liveness spec §4.C C4): at most one
 *    pass every {@link APPEND_MIN_INTERVAL_MS}, so `get_fleet`'s append fields
 *    (`fileMtime`, `transcriptState`, `ctxPct`, `awaySummary`) may lag the
 *    transcript by up to ~2.3 s; membership events keep the 250 ms window.
 *  - **Ready gap-close**: {@link notifyWatcherReady} (chokidar `ready`) runs
 *    one full rescan to catch anything that hit disk between the boot scan
 *    and the watch registration going live.
 *  - **Degraded fallback**: {@link notifyWatcherDegraded} runs a full rescan
 *    AND keeps poll-rescanning on an interval while the watcher is unhealthy
 *    — a watcher that errored can no longer be trusted to report deltas.
 *  - **Change push**: {@link onFleetChanged} listeners hear about every
 *    refresh that changed the model's MEMBERSHIP (sessions per folder, git
 *    identity — sidebar-liveness spec §3 D1), whatever triggered it; pure
 *    appends never fire it.
 *
 * All scan I/O funnels through `scanFoldersUncached` (exported by
 * `claude-reader.ts` for exactly this purpose) — this module owns caching,
 * refresh policy, and the "one shared model" invariant; `claude-reader.ts`
 * keeps owning the actual disk-scanning mechanics.
 */

const DEFAULT_ROOT = claudeProjectsRoot()

/** Debounce window for coalescing a burst of watcher events into one rescan. */
const DEBOUNCE_MS = 250

/** Minimum gap between two passes of one slug when only appends are pending (spec §4.C C4). */
const APPEND_MIN_INTERVAL_MS = 2000

/**
 * What a watcher event can change: `membership` (session/subagent add or
 * unlink, a project dir, an index rewrite) or `append` (new lines in a
 * transcript the model already lists).
 */
export type SlugChangeClass = 'membership' | 'append'

let rootDirOverride: string | null = null
function rootDir(): string {
  return rootDirOverride ?? DEFAULT_ROOT
}

/** The store the fleet model reads Claude's sessions from (`~/.claude/projects`, or a test's root). */
export function fleetProjectsRoot(): string {
  return rootDir()
}

let state: FleetState = EMPTY_FLEET_STATE
let cachedFolders: FolderEntry[] | null = null
let cachedVersion = -1

/**
 * Whether each folder's directory exists, as the last scan or recheck saw it (BUG-56 D5, T24).
 * Kept beside `state` rather than in it: it is a fact about the disk, not about transcripts, so it
 * never moves `state.version` or the membership signature. Replaced (never mutated) on change.
 */
let diskExists: ReadonlyMap<string, boolean> = new Map()
let cachedDisk: ReadonlyMap<string, boolean> | null = null

/** Derive (or reuse the memoized) `FolderEntry[]` view for the current state. */
function currentFolders(): FolderEntry[] {
  if (cachedFolders && cachedVersion === state.version && cachedDisk === diskExists)
    return cachedFolders
  cachedFolders = deriveFolders(state, diskExists)
  cachedVersion = state.version
  cachedDisk = diskExists
  return cachedFolders
}

/** Fold a scan result's disk probes into the model's map. */
function noteDiskExistence(folders: readonly FolderEntry[]): void {
  diskExists = mergeDiskExistence(diskExists, diskExistenceOf(folders))
}

/** `missing` only for ENOENT/ENOTDIR: an unreadable path (EACCES, a hung mount) is not proof. */
async function probeExists(p: string): Promise<boolean | null> {
  try {
    await fs.lstat(p)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? false : null
  }
}

/**
 * Probe the named folders again (every folder the model lists when `paths` is omitted) and, when
 * one changed, announce it like a membership change so the sidebar reloads (T24). A folder deleted
 * outside Harnu writes no transcript, so no scan would ever notice it; the worktree tracker calls
 * this when git stops listing a worktree. Resolves to the paths whose existence changed.
 */
export async function recheckDiskExistence(paths?: readonly string[]): Promise<string[]> {
  if (!booted) return []
  const targets = paths ?? [...new Set(state.sessions.map((s) => s.projectPath))]
  const fresh = new Map<string, boolean>()
  await Promise.all(
    targets.map(async (p) => {
      const exists = await probeExists(p)
      if (exists !== null) fresh.set(p, exists)
    })
  )
  const before = diskExists
  const next = mergeDiskExistence(before, fresh)
  if (next === before) return []
  diskExists = next
  emitChange({ version: state.version, slugs: [], full: false })
  return [...fresh.keys()].filter((p) => before.get(p) !== next.get(p))
}

let indexedPaths: Map<string, string> | null = null
let indexedVersion = -1

/**
 * The fleet index (T545 C3, spec §5.5): the transcript path of a session the model lists, by
 * `provider:nativeId`. Memoized by `state.version`, so a burst of lookups between two refreshes
 * builds the map once; zero disk I/O.
 */
export function fleetTranscriptPath(qualifiedId: string): string | undefined {
  if (!indexedPaths || indexedVersion !== state.version) {
    indexedPaths = transcriptPathIndex(state)
    indexedVersion = state.version
  }
  return indexedPaths.get(qualifiedId)
}

let booted = false
let bootScan: Promise<FolderEntry[]> | null = null

/**
 * The public read: past boot, a synchronous (already-resolved) read of the
 * shared model — zero disk I/O, zero per-call scan (AC1). Before boot, single-
 * flights the initial full scan so a burst of concurrent callers shares ONE
 * scan and ONE resulting array reference (AC2).
 */
export async function getFleetFolders(): Promise<FolderEntry[]> {
  if (booted) return currentFolders()
  if (bootScan) return bootScan
  bootScan = runBootScan()
  try {
    return await bootScan
  } finally {
    bootScan = null
  }
}

/** The boot stream a `folders:load` sees: chunks (replayed, then live) and, at the end, the sealed list. */
export interface FoldersStreamResult {
  folders: FolderEntry[]
  /** False when the scan could not read the projects root (anything but ENOENT). */
  ok: boolean
}

/** Folder paths the operator pinned; their slugs scan first. Set once by `index.ts`. */
let pinnedProvider: (() => Promise<string[]>) | null = null
export function setPinnedPathsProvider(provider: (() => Promise<string[]>) | null): void {
  pinnedProvider = provider
}

/**
 * The chunks the boot scan has emitted so far, kept only until it seals. A chunk is a renderer-only view
 * (C-3, NG-5): it never reaches `state`, `booted` or `fleet:changed`; this buffer exists so a
 * `folders:load` that starts mid-scan can be replayed what it missed.
 */
let bootChunks: FoldersChunk[] = []
const chunkListeners = new Set<(chunk: FoldersChunk) => void>()
/** Whether the last full scan could read the projects root. */
let scanOk = true

/** Whether the last full scan could read the projects root. */
export function lastScanOk(): boolean {
  return scanOk
}

/**
 * Open the boot stream for one `folders:load`: calls `onChunk` for every chunk (the ones emitted so
 * far first, in order, then the live ones) and resolves with the sealed list once the boot scan ends.
 * After the seal there is nothing to stream: this is a plain model read.
 */
export async function openFoldersStream(
  onChunk: (chunk: FoldersChunk) => void
): Promise<FoldersStreamResult> {
  if (!booted) {
    // Replay and subscribe in one synchronous step: chunks are emitted from async continuations, so none
    // can fall between the two.
    for (const chunk of bootChunks) onChunk(chunk)
    chunkListeners.add(onChunk)
  }
  try {
    const folders = await getFleetFolders()
    return { folders, ok: scanOk }
  } finally {
    chunkListeners.delete(onChunk)
  }
}

function emitBootChunk(raw: FoldersChunk): void {
  // The rows the renderer sees early carry their provider too (T545 C3), as the model's rows do.
  const chunk: FoldersChunk = {
    ...raw,
    folders: raw.folders.map((f) => ({ ...f, sessions: stampProvider(f.sessions) }))
  }
  bootChunks.push(chunk)
  for (const listener of chunkListeners) {
    try {
      listener(chunk)
    } catch (err) {
      console.error('[fleet-model] folders:chunk listener threw', err)
    }
  }
}

async function readPinnedPaths(): Promise<string[]> {
  if (!pinnedProvider) return []
  try {
    return await pinnedProvider()
  } catch {
    return []
  }
}

async function runBootScan(): Promise<FolderEntry[]> {
  scanStats.fullScans += 1
  bootChunks = []
  const pinnedPaths = await readPinnedPaths()
  // Through the `scanFoldersUncached` seam like every other scan; `ok` stays true if a stub never reports.
  let ok = true
  const folders = await scanFoldersUncached(
    { rootDir: rootDirOverride ?? undefined },
    { pinnedPaths, onChunk: emitBootChunk, onDone: (v) => (ok = v) }
  )
  scanOk = ok
  const flat = flattenFolders(folders)
  const sessions = [...stampProvider(flat.sessions), ...rowsOfOtherProviders(state)]
  state = replaceAllSessions(state, sessions, flat.gitByPath, flat.gitStateByPath)
  noteDiskExistence(folders)
  noteRefresh([], true)
  booted = true
  if (pendingProviderRows.size > 0) flushProviderRows()
  bootChunks = [] // sealed: a later folders:load reads the model, there is nothing left to replay
  // Watcher events that arrived DURING the boot scan were queued but not
  // drained (the debounce callback defers while !booted). Re-schedule now so
  // nothing that raced the boot scan is lost.
  if (pendingSlugs.size > 0 || fullRescanRequested) scheduleDebouncedRefresh()
  // S-1: a session that turned live while the boot scan ran is finished at once; the rest of the head-only
  // rows are finished in the background, while the operator is not typing.
  promoteLiveHeadRows()
  scheduleCompletion()
  return currentFolders()
}

// ---------------------------------------------------------------------------
// Incremental refresh (watcher-driven)
// ---------------------------------------------------------------------------

const pendingSlugs = new Set<string>()
let fullRescanRequested = false
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let refreshInFlight: Promise<void> | null = null

/**
 * FIXED-WINDOW coalescing, not a sliding debounce: the first event arms the
 * timer, later events within the window do NOT re-arm it. A sliding debounce
 * (clear + re-arm per event) would starve the refresh indefinitely under a
 * busy fleet — sub-250ms inter-event gaps are exactly the T123 workload, and
 * with the old 2s TTL cache gone there is no backstop; staleness must be
 * bounded by THIS timer. Fixed-window guarantees a refresh at most
 * `DEBOUNCE_MS` after the first unprocessed event, no matter how hot the
 * event stream is.
 *
 * Pre-boot events are queued (pendingSlugs / fullRescanRequested persist) but
 * the drain is deferred until boot completes — `runBootScan` re-schedules if
 * anything queued up while it was scanning, so no event is dropped.
 */
function scheduleDebouncedRefresh(): void {
  if (debounceTimer) return
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    // Not booted yet — keep the queue; runBootScan re-schedules on completion.
    if (!booted) return
    void runPendingRefresh()
  }, debounceMsOverride ?? DEBOUNCE_MS)
}

/** Slugs waiting on an append-only pass → the earliest time that pass may run. */
const pendingAppendSlugs = new Map<string, number>()
/** When each slug's last pass started — the append cadence is measured from it. */
const lastPassAt = new Map<string, number>()
let appendTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Chokidar reported a change for `slug` — schedule a slug-scoped rescan.
 *
 * `membership` (the default) joins the fixed 250 ms window and upgrades any
 * append already waiting for that slug. `append` runs the slug no sooner than
 * {@link APPEND_MIN_INTERVAL_MS} after its previous pass: a busy transcript
 * writes several lines a second, and each pass re-reads the whole slug.
 */
export function notifySlugChanged(slug: string, cls: SlugChangeClass = 'membership'): void {
  if (!slug) return
  if (cls === 'membership') {
    pendingAppendSlugs.delete(slug)
    pendingSlugs.add(slug)
    scheduleDebouncedRefresh()
    return
  }
  // Already queued for a pass (membership, or an append slot that came due).
  if (pendingSlugs.has(slug) || pendingAppendSlugs.has(slug)) return
  const last = lastPassAt.get(slug)
  const dueAt = last === undefined ? 0 : last + (appendIntervalMsOverride ?? APPEND_MIN_INTERVAL_MS)
  if (dueAt <= Date.now()) {
    pendingSlugs.add(slug)
    scheduleDebouncedRefresh()
    return
  }
  pendingAppendSlugs.set(slug, dueAt)
  scheduleAppendTimer()
}

/** Arm the one shared append timer for the earliest pending slot. */
function scheduleAppendTimer(): void {
  if (appendTimer) clearTimeout(appendTimer)
  appendTimer = null
  if (pendingAppendSlugs.size === 0) return
  const earliest = Math.min(...pendingAppendSlugs.values())
  appendTimer = setTimeout(
    () => {
      appendTimer = null
      const now = Date.now()
      for (const [slug, dueAt] of pendingAppendSlugs) {
        if (dueAt > now) continue
        pendingAppendSlugs.delete(slug)
        pendingSlugs.add(slug)
      }
      scheduleAppendTimer()
      // The slot already waited out the cadence — no extra 250 ms window.
      if (pendingSlugs.size > 0) void runPendingRefresh()
    },
    Math.max(0, earliest - Date.now())
  )
}

/**
 * The chokidar watcher finished its initial registration (`ready`). Events
 * that hit disk between the boot scan's readdir and the watch registration
 * were never reported to anyone — for a session that then goes quiet (created-
 * then-silent, or removed in the gap) they would be lost FOREVER. One full
 * rescan at ready closes that gap: it observes everything the boot scan and
 * the (now live) watcher could each have missed.
 */
export function notifyWatcherReady(): void {
  fullRescanRequested = true
  scheduleDebouncedRefresh()
}

/**
 * How often to poll-rescan while the watcher is degraded. Generous — this is
 * a safety net for a watcher that can no longer be trusted to report deltas
 * (ENOSPC/EMFILE/…), not a hot loop. chokidar never reports recovery, so the
 * poll runs until app exit; it is `unref`ed so it never keeps the process
 * alive on its own.
 */
const DEGRADED_POLL_MS = 45_000
let degradedPollTimer: ReturnType<typeof setInterval> | null = null

/**
 * The watcher degraded — fall back to a full rescan now (spec §5.1) AND keep
 * poll-rescanning on an interval: a one-shot rescan would trust the broken
 * watcher again immediately, reintroducing unbounded staleness for everything
 * that changes after the degrade.
 */
export function notifyWatcherDegraded(): void {
  fullRescanRequested = true
  scheduleDebouncedRefresh()
  if (!degradedPollTimer) {
    degradedPollTimer = setInterval(() => {
      fullRescanRequested = true
      scheduleDebouncedRefresh()
    }, degradedPollMsOverride ?? DEGRADED_POLL_MS)
    degradedPollTimer.unref?.()
  }
}

async function runPendingRefresh(): Promise<void> {
  if (refreshInFlight) {
    await refreshInFlight
    return
  }
  refreshInFlight = drainRefresh()
  try {
    await refreshInFlight
  } finally {
    refreshInFlight = null
  }
}

/** Drains every queued refresh (slugs and/or a full-rescan request) — single-flighted. */
async function drainRefresh(): Promise<void> {
  while (fullRescanRequested || pendingSlugs.size > 0) {
    if (fullRescanRequested) {
      fullRescanRequested = false
      pendingSlugs.clear()
      const waiters = fullRescanWaiters
      fullRescanWaiters = []
      try {
        scanStats.fullScans += 1
        let ok = true
        const folders = await scanFoldersUncached(
          { rootDir: rootDirOverride ?? undefined },
          { onDone: (v) => (ok = v) }
        )
        scanOk = ok
        // A scan that could not read the root says nothing about what is on disk: keep the model (an empty
        // list here would read as "every session is gone" to cleanup, the drain and the sidebar).
        if (ok) {
          const flat = flattenFolders(folders)
          const sessions = [...stampProvider(flat.sessions), ...rowsOfOtherProviders(state)]
          state = replaceAllSessions(state, sessions, flat.gitByPath, flat.gitStateByPath)
          noteDiskExistence(folders)
          noteRefresh([], true)
        }
      } catch (err) {
        console.error('[fleet-model] full rescan failed', err)
      } finally {
        for (const w of waiters) w()
      }
      continue
    }
    const slugs = [...pendingSlugs]
    pendingSlugs.clear()
    // Stamped at the START of the pass: an append landing mid-scan is not seen
    // by it, so its slot is measured from here.
    const startedAt = Date.now()
    for (const s of slugs) lastPassAt.set(s, startedAt)
    try {
      const opts: ReadOptions = { slugsFilter: slugs }
      if (rootDirOverride) opts.rootDir = rootDirOverride
      scanStats.slugScans += 1
      const folders = await scanFoldersUncached(opts)
      const flat = flattenFolders(folders)
      const sessions = stampProvider(flat.sessions)
      state = mergeSlugSessions(
        state,
        rootDir(),
        slugs,
        sessions,
        flat.gitByPath,
        undefined,
        flat.gitStateByPath
      )
      noteDiskExistence(folders)
      noteRefresh(slugs, false)
    } catch (err) {
      console.error('[fleet-model] slug refresh failed', err)
    }
  }
  // A rescan can surface new head-only rows (a new old transcript, a folder that vanished): finish them too.
  promoteLiveHeadRows()
  scheduleCompletion()
}

// ---------------------------------------------------------------------------
// Other clients' sessions (T545 D2)
// ---------------------------------------------------------------------------

/** A listing that arrived before boot, applied once the boot scan seals. Latest per provider wins. */
const pendingProviderRows = new Map<ProviderId, FleetSessionEntry[]>()

function flushProviderRows(): void {
  const batch = [...pendingProviderRows]
  pendingProviderRows.clear()
  for (const [provider, rows] of batch) applyProviderSessions(provider, rows)
}

/**
 * Replace a client's rows with its latest listing (`adapter-sessions.ts`). A change reaches
 * `fleet:changed` like any refresh, with no slug: the renderer's migrated-row rule never concludes
 * "gone" for these rows from it, it only reloads.
 */
export function applyProviderSessions(provider: ProviderId, rows: FleetSessionEntry[]): void {
  if (!booted) {
    pendingProviderRows.set(provider, rows)
    return
  }
  state = replaceProviderSessions(state, provider, rows)
  noteRefresh([], false)
}

// ---------------------------------------------------------------------------
// Change push (sidebar-liveness spec §4.A A3)
// ---------------------------------------------------------------------------

/** One membership change of the model, as pushed to the renderer (`fleet:changed`). */
export interface FleetChange {
  version: number
  /** Slugs whose refresh produced this change; empty when `full` is true. */
  slugs: string[]
  /** True when a full rescan (boot, ready, degraded poll, Rescan) produced it. */
  full: boolean
}

const changeListeners = new Set<(c: FleetChange) => void>()
let lastSignature: string | null = null
let lastSignatureVersion = -1
const coveredSlugs = new Set<string>()
let coveredFull = false

/** Subscribe to membership changes of the model. Returns the unsubscribe. */
export function onFleetChanged(listener: (c: FleetChange) => void): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

/**
 * Called after every successful refresh (boot, full rescan, slug pass). Every
 * refresh counts as coverage — "the model looked at this slug" — even when it
 * changed nothing, because the renderer's migrated-row rule (D8) gates on what
 * the model has SEEN. Coverage accumulates until the next emit; an emit fires
 * only when the membership signature moved (D1). The boot scan only sets the
 * baseline: the renderer's own `foldersLoad` reads that state.
 */
function noteRefresh(slugs: string[], full: boolean): boolean {
  if (full) coveredFull = true
  else for (const s of slugs) coveredSlugs.add(s)
  // Same version → same state object → same membership; skip the sort.
  if (state.version === lastSignatureVersion) return false
  lastSignatureVersion = state.version
  const sig = membershipSignature(state)
  if (sig === lastSignature) return false
  const isBaseline = lastSignature === null
  lastSignature = sig
  if (isBaseline) {
    coveredSlugs.clear()
    coveredFull = false
    return false
  }
  // A slug dirty again at emit time (an event landed while its scan ran) may
  // have been read before that event's session existed: reporting it as
  // covered would let the renderer drop a just-migrated row on a stale read
  // (D8). Leave it out — its next refresh covers it. A full rescan raced by
  // such an event is downgraded to the slugs it can still vouch for.
  const vouchFull = coveredFull && pendingSlugs.size === 0
  const change: FleetChange = {
    version: state.version,
    slugs: vouchFull ? [] : [...coveredSlugs].filter((s) => !pendingSlugs.has(s)),
    full: vouchFull
  }
  coveredSlugs.clear()
  coveredFull = false
  emitChange(change)
  return true
}

function emitChange(change: FleetChange): void {
  for (const listener of changeListeners) {
    try {
      listener(change)
    } catch (err) {
      console.error('[fleet-model] onFleetChanged listener threw', err)
    }
  }
}

// ---------------------------------------------------------------------------
// Head-only completion (S-1, spec 2026-12-01-fast-cold-boot)
// ---------------------------------------------------------------------------

/** One batch window: results are applied and announced at most this often (AC-9). */
const COMPLETION_BATCH_MS = 2000
/** How often a paused job re-checks whether the operator went quiet. */
const COMPLETION_QUIET_POLL_MS = 250

/** The seams of the completion job; the defaults are the production ones. */
export interface CompletionDeps {
  /** Start on its own after a scan (default). A test sets false and drives it with the flush hook. */
  autoStart: boolean
  now: () => number
  /** No operator keystroke reached any PTY in the last 1.5 s (D-2). */
  isQuiet: () => boolean
  /** Wait while the operator types. */
  waitMs: (ms: number) => Promise<void>
  /** Give the event loop one turn between files. */
  yieldTurn: () => Promise<void>
  onStart: (session: SessionEntry) => void
  batchWindowMs: number
}

const DEFAULT_COMPLETION_DEPS: CompletionDeps = {
  autoStart: true,
  now: () => Date.now(),
  isQuiet: () => operatorTyping.isQuiet(),
  waitMs: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  yieldTurn: () => new Promise<void>((resolve) => setImmediate(resolve)),
  onStart: () => {},
  batchWindowMs: COMPLETION_BATCH_MS
}

let completionOverrides: Partial<CompletionDeps> = {}
let completionRun: Promise<void> | null = null
/** Bumped by the test reset: a run from an older epoch stops at its next check. */
let completionEpoch = 0
const promotions = new Set<Promise<void>>()

function completionDeps(): CompletionDeps {
  return { ...DEFAULT_COMPLETION_DEPS, ...completionOverrides }
}

/** Apply finished rows to the model and tell the renderer once (titles moved; membership may have). */
function applyCompletionBatch(batch: CompletionOutcome[]): void {
  const next = applyCompletions(state, batch)
  if (next === state) return
  state = next
  // A dropped row (an SDK session the full scan filters) moves membership: the ordinary push covers it.
  if (batch.some((o) => o.session === null) && noteRefresh([], false)) return
  emitChange({ version: state.version, slugs: [], full: false })
}

function outcomeOf(
  row: SessionEntry,
  result: Awaited<ReturnType<typeof completeHeadSession>>
): CompletionOutcome | null {
  if (result.kind === 'upgraded') return { fullPath: row.fullPath, session: result.session }
  if (result.kind === 'gone') return { fullPath: row.fullPath, session: null }
  return null
}

/**
 * Finish the head-only rows, one file per event-loop turn, cwd-exists first and then newest first, only while
 * the operator is not typing (D-2), applying results in coalesced batches (AC-5, AC-9).
 */
async function runCompletion(): Promise<void> {
  const epoch = completionEpoch
  const deps = completionDeps()
  const attempted = new Set<string>()
  let pending: CompletionOutcome[] = []
  let windowStart = deps.now()
  const flush = (): void => {
    windowStart = deps.now()
    if (pending.length === 0) return
    const batch = pending
    pending = []
    applyCompletionBatch(batch)
  }
  try {
    for (;;) {
      const rows = orderHeadOnly(
        headOnlySessions(state).filter((r) => !attempted.has(r.fullPath)),
        existsSync
      )
      if (rows.length === 0) break
      for (const row of rows) {
        if (epoch !== completionEpoch) return
        attempted.add(row.fullPath)
        while (!deps.isQuiet()) {
          if (deps.now() - windowStart >= deps.batchWindowMs) flush()
          await deps.waitMs(COMPLETION_QUIET_POLL_MS)
          if (epoch !== completionEpoch) return
        }
        deps.onStart(row)
        const outcome = outcomeOf(row, await completeHeadSession(row))
        if (epoch !== completionEpoch) return
        if (outcome) pending.push(outcome)
        if (deps.now() - windowStart >= deps.batchWindowMs) flush()
        await deps.yieldTurn()
      }
    }
  } finally {
    if (epoch === completionEpoch) flush()
  }
}

function startCompletion(): Promise<void> {
  if (completionRun) return completionRun
  const run = runCompletion()
    .catch((err) => console.error('[fleet-model] completion failed', err))
    .finally(() => {
      if (completionRun === run) completionRun = null
    })
  completionRun = run
  return run
}

/** After a scan: start the job on its own, off the boot path (never delays `booted`). */
function scheduleCompletion(): void {
  if (!booted || completionRun || !completionDeps().autoStart) return
  if (headOnlySessions(state).length === 0) return
  const timer = setTimeout(() => void startCompletion(), 0)
  timer.unref?.()
}

/** A session turned live: finish its row now, whatever its age or cwd (AC-7, C-5). */
function promoteLive(sessionId: string): void {
  if (!booted) return // the boot scan reads the live set itself; `promoteLiveHeadRows` covers the gap
  const row = state.sessions.find((s) => s.sessionId === sessionId && s.derivation === 'head')
  if (!row) return
  promoteRow(row)
}

function promoteRow(row: SessionEntry): void {
  const p = (async (): Promise<void> => {
    const outcome = outcomeOf(row, await completeHeadSession(row))
    if (outcome) applyCompletionBatch([outcome])
  })()
    .catch((err) => console.error('[fleet-model] live promotion failed', err))
    .finally(() => void promotions.delete(p))
  promotions.add(p)
}

/** Rows that turned live between the tier decision of a scan and the model being updated. */
function promoteLiveHeadRows(): void {
  for (const row of headOnlySessions(state)) if (isSessionLive(row.sessionId)) promoteRow(row)
}

setLiveSessionListener(promoteLive)

let fullRescanWaiters: Array<() => void> = []

/**
 * Rescan (spec §4.D SW-1): ONE full rescan of the model, resolving with the
 * refreshed folders once the drain that consumed the request finishes. Before
 * boot the boot scan IS that one scan. Changes it finds reach `fleet:changed`
 * listeners like any other refresh.
 */
export async function requestFullRescan(): Promise<FolderEntry[]> {
  if (!booted) return getFleetFolders()
  await new Promise<void>((resolve) => {
    fullRescanWaiters.push(resolve)
    fullRescanRequested = true
    scheduleDebouncedRefresh()
  })
  return currentFolders()
}

// ---------------------------------------------------------------------------
// Test seams
// ---------------------------------------------------------------------------

interface ScanStats {
  /** Full scans (`scanFoldersUncached({})` — boot + degraded-fallback rescans). */
  fullScans: number
  /** Slug-scoped incremental scans (`scanFoldersUncached({ slugsFilter })`). */
  slugScans: number
}
let scanStats: ScanStats = { fullScans: 0, slugScans: 0 }

/** Test-only: current scan counters (AC1/AC2/AC3 assertions — no real disk scans on a model read). */
export function __fleetScanStatsForTests(): ScanStats {
  return { ...scanStats }
}

/** Test-only: point the model at an isolated fixture root instead of `~/.claude/projects`. */
export function __setRootDirForTests(dir: string | null): void {
  rootDirOverride = dir
}

let debounceMsOverride: number | null = null
/** Test-only: shrink the refresh debounce so incremental-update tests don't wait 250ms for real. */
export function __setDebounceMsForTests(ms: number | null): void {
  debounceMsOverride = ms
}

let appendIntervalMsOverride: number | null = null
/** Test-only: override the append-only cadence ({@link APPEND_MIN_INTERVAL_MS}); `null` restores it. */
export function __setAppendIntervalMsForTests(ms: number | null): void {
  appendIntervalMsOverride = ms
}

let degradedPollMsOverride: number | null = null
/** Test-only: shrink the degraded poll interval so the poll loop is observable in a test. */
export function __setDegradedPollMsForTests(ms: number | null): void {
  degradedPollMsOverride = ms
}

/**
 * Test-only: reset every module-level singleton to its pre-boot state.
 *
 * Awaits any in-flight `drainRefresh()` FIRST, before clearing anything else.
 * `drainRefresh` closes over the module-level `state`/`pendingSlugs`/etc — if
 * a prior test's refresh were still running when we swap `state` back to
 * `EMPTY_FLEET_STATE`, its eventual `state = mergeSlugSessions(...)` /
 * `state = replaceAllSessions(...)` assignment would land AFTER the reset,
 * silently reintroducing stale data into what the next test expects to be a
 * fresh, empty model.
 */
export async function __resetFleetModelForTests(): Promise<void> {
  // Stop the completion job and live promotions first: they write `state`.
  completionEpoch += 1
  const run = completionRun
  completionRun = null
  if (run) await run
  await Promise.all([...promotions])
  if (refreshInFlight) await refreshInFlight
  state = EMPTY_FLEET_STATE
  cachedFolders = null
  cachedVersion = -1
  diskExists = new Map()
  cachedDisk = null
  indexedPaths = null
  indexedVersion = -1
  booted = false
  bootScan = null
  bootChunks = []
  chunkListeners.clear()
  scanOk = true
  pinnedProvider = null
  pendingSlugs.clear()
  pendingProviderRows.clear()
  fullRescanRequested = false
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = null
  pendingAppendSlugs.clear()
  lastPassAt.clear()
  if (appendTimer) clearTimeout(appendTimer)
  appendTimer = null
  if (degradedPollTimer) clearInterval(degradedPollTimer)
  degradedPollTimer = null
  refreshInFlight = null
  changeListeners.clear()
  lastSignature = null
  lastSignatureVersion = -1
  coveredSlugs.clear()
  coveredFull = false
  const waiters = fullRescanWaiters
  fullRescanWaiters = []
  for (const w of waiters) w()
  scanStats = { fullScans: 0, slugScans: 0 }
  rootDirOverride = null
  debounceMsOverride = null
  appendIntervalMsOverride = null
  degradedPollMsOverride = null
  completionOverrides = {}
  __resetLiveSessionsForTests()
}

/** Test-only: replace the completion job's seams (clock, typing signal, waiting, hooks); `null` restores them. */
export function __setCompletionDepsForTests(deps: Partial<CompletionDeps> | null): void {
  completionOverrides = deps ?? {}
}

/**
 * Test-only: settle the live promotions alone, WITHOUT starting the completion job. A test that proves a live
 * signal finishes a row must use this: `__flushCompletionForTests` finishes every head-only row, so it passes
 * even when no live signal reaches the model.
 */
export async function __flushPromotionsForTests(): Promise<void> {
  await Promise.all([...promotions])
}

/** Test-only: run the completion job to the end (starting it if it is not running) and settle live promotions. */
export async function __flushCompletionForTests(): Promise<void> {
  await Promise.all([...promotions])
  if (headOnlySessions(state).length > 0 || completionRun) await startCompletion()
  await Promise.all([...promotions])
}

/**
 * Test-only: await the refresh pass currently running, if any — and only that. Unlike
 * {@link __flushPendingRefreshForTests} it never forces a pass or fires a waiting slot, so a
 * fake-timer test can let a pass's real disk read finish between time steps without
 * masking a timer that never fires.
 */
export async function __awaitRefreshIdleForTests(): Promise<void> {
  while (refreshInFlight) await refreshInFlight
}

/** Test-only: await any in-flight/scheduled refresh (append slots included) so assertions see the settled model. */
export async function __flushPendingRefreshForTests(): Promise<void> {
  if (pendingAppendSlugs.size > 0) {
    for (const slug of pendingAppendSlugs.keys()) pendingSlugs.add(slug)
    pendingAppendSlugs.clear()
    if (appendTimer) clearTimeout(appendTimer)
    appendTimer = null
    if (!debounceTimer && !refreshInFlight) {
      await runPendingRefresh()
      return
    }
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
    await runPendingRefresh()
  } else if (refreshInFlight) {
    await refreshInFlight
  }
}
