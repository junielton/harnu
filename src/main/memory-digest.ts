/**
 * Env-bound shell for the automatic session digest (T79 S2, v2 per BUG-26; memory U1 S-2).
 * The engine itself — triggers, dedup, planning, rendering — lives in
 * {@link ./mcp/digest-engine} with its I/O injected; this file supplies the live deps and
 * subscribes the engine to the in-main hook task-state edge
 * (`hook-bridge.addTaskEventObserver`):
 *
 *  - `resolveSession` over the fleet model (`scanFolders()`),
 *  - the whole-transcript reader, the transcript-truth recap and the git probe
 *    (`./mcp/digest-io`),
 *  - `writeDigest` through the serialized memory write path (`appendMemoryEntry` —
 *    server-stamped provenance, multi-writer safe),
 *  - `writeHandoff`, the typed `hot.md` of `./memory-handoff` (memory U2), written without a
 *    review gate and recorded in the main-process log, so it stays auditable after the fact,
 *  - the persisted state (`<userData>/memory-digest-state.json`, S-4): read once at
 *    registration, rewritten atomically after every successful digest,
 *  - the failure notice (S-8): a digest the memory write refused or threw on posts one
 *    "Session summary failed" notice per folder per hour through `notify.push`, over the
 *    command bridge `index.ts` hands in once it exists ({@link setDigestNoticeBridge}),
 *  - the catch-up sweep (S-4): 60 s after registration and every 30 minutes, the fleet model's
 *    sessions go to `engine.catchUp`, which digests the quiet ones no hook reached,
 *  - the prompt index (`./mcp/prompt-index`), brought up to date by that same sweep and by each
 *    digest edge; a query that finds it old asks for it too.
 *
 * Fully main-side so it survives renderer reloads like the hook bridge itself.
 */

import { readFileSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { scanFolders } from './claude-reader'
import { addTaskEventObserver } from './hook-bridge'
import { maskCapture } from './mcp/prompt-mask-core'
import { appendMemoryEntry, resolveMemoryLocation, refreshLinkIndex } from './mcp/memory-store'
import { appLocale } from './app-locale'
import { createHandoffWriter } from './memory-handoff'
import { lastPrsOf } from './pr-stack'
import {
  formatMemoryDate,
  renderProvenance,
  resolveMemoryCheckout,
  type Provenance
} from './mcp/memory-core'
import { probeGitMeta } from './git-probe'
import {
  createDigestEngine,
  type CatchUpSession,
  type DigestEngine,
  type DigestEngineDeps,
  type EngineSession,
  type ImportArgs,
  type ImportOutcome,
  type ImportStamp
} from './mcp/digest-engine'
import {
  commitFileStats,
  gatherGitEvidence,
  findBriefEntry,
  hasSessionDigest,
  replaceBriefEntry,
  listSubagentTranscripts,
  readTranscriptFacts,
  readTranscriptTruth
} from './mcp/digest-io'
import {
  DIGEST_STATE_FILE,
  emptyDigestState,
  parseDigestState,
  serializeDigestState,
  type DigestState
} from './mcp/digest-state'
import { captureByDefault, digestRefusal, sessionDigestsStamp } from './session-digests'
import {
  digestTriggerFor,
  type DigestWorth,
  type HasDigest,
  type HeldBrief,
  sealBriefEntry
} from './mcp/digest-core'
import { getFleetFolders } from './fleet-model'
import { importSessions, keepsLocal, noteMemory } from './mcp/digest-import'
import { createPromptIndex, setPromptIndex, type PromptIndex } from './mcp/prompt-index'

export { LONG_IDLE_MS } from './mcp/digest-engine'

/** Handle returned by {@link registerDigestEngine} (for teardown symmetry). */
export interface DigestEngineHandle {
  close: () => void
}

/** Resolve a session id to the engine's view of its on-disk entry. */
async function resolveSession(sessionId: string): Promise<EngineSession | null> {
  try {
    for (const f of await scanFolders()) {
      for (const s of f.sessions) {
        if (s.sessionId !== sessionId) continue
        if (!s.fullPath || !s.projectPath) return null
        return {
          transcriptPath: s.fullPath,
          folder: s.projectPath,
          ...(s.gitBranch ? { branch: s.gitBranch } : {}),
          ...(s.created ? { created: s.created } : {}),
          ...(s.summary ? { summary: s.summary } : {}),
          ...(s.whatsHappening ? { whatsHappening: s.whatsHappening } : {}),
          ...(s.firstPrompt ? { firstPrompt: s.firstPrompt } : {})
        }
      }
    }
  } catch (err) {
    console.error('[memory-digest] resolveSession failed', err)
  }
  return null
}

/**
 * Write a digest page through the memory write path. A page written after its session (import,
 * orphan recovery) is stamped with that session's own date and branch, and its file carries that
 * time too: the handoff orders one day's pages by it.
 */
export async function writeDigest(
  folder: string,
  page: string,
  entry: string,
  sessionId: string,
  imported?: ImportStamp
): Promise<{ ok: boolean; error?: string; detail?: string }> {
  const loc = await resolveMemoryLocation(folder)
  // What the memory held before Harnu's first write to it is noted for good (capture gaps S-5).
  try {
    await noteMemory(loc, app.getPath('home'))
  } catch (err) {
    console.warn('[memory-digest] memory not noted', err)
  }
  const branch = imported ? imported.branch : loc.branch
  // The stamp prints the branch: a secret in its name is redacted like the digest's (S-1b, D-5).
  const stampBranch = branch ? maskCapture(branch) : undefined
  const now = Date.now()
  const provenance: Provenance = {
    author: 'agent',
    at: formatMemoryDate(imported?.at ?? now),
    ...(stampBranch ? { branch: stampBranch } : {}),
    sessionId
  }
  const sealed = sealBriefEntry(entry, renderProvenance(provenance))
  // A short session's one entry is rewritten in place (capture gaps S-2); anything else is added.
  const replaced = await replaceBriefEntry(loc.memoryDir, page, sealed, provenance)
  if (replaced && !imported) await refreshLinkIndex(loc.memoryDir, Date.now())
  const res = replaced
    ? { ok: true as const }
    : await appendMemoryEntry({
        memoryDir: loc.memoryDir,
        page,
        entry: sealed,
        author: 'agent',
        ...(stampBranch ? { branch: stampBranch } : {}),
        sessionId,
        ...(loc.mode === 'central' ? { backlink: { sourcePath: loc.checkout } } : {}),
        // Once a run (`indexImported`): the refresh lists every page, and a run writes hundreds.
        ...(imported ? { stampAt: imported.at, linkIndex: 'later' as const } : {}),
        now
      })
  if (res.ok && imported) {
    const at = imported.at / 1000
    // The page is written: a time that cannot be set is not a failed digest.
    await fs.utimes(join(loc.memoryDir, `${page}.md`), at, at).catch((err) => {
      console.warn('[memory-digest] page time not set', err)
    })
  }
  return res
}

/** Brings the link index up to date with the pages an import wrote. */
export async function indexImported(folder: string): Promise<void> {
  const { memoryDir } = await resolveMemoryLocation(folder)
  await refreshLinkIndex(memoryDir, Date.now())
}

/**
 * The checkout whose memory serves `folder`: the same value as
 * `resolveMemoryLocation(folder).checkout`, computed without that call's side effect (it
 * copies a legacy `.capy/` into `.harnu/` for the checkout), so asking about an unsafe root
 * such as the home directory never writes there.
 */
export async function memoryCheckout(folder: string): Promise<string> {
  const meta = await probeGitMeta(folder)
  return resolveMemoryCheckout(folder, meta.repoId)
}

/** Whether the folder is still there; any answer but "it is missing" counts as there. */
export async function folderExists(folder: string): Promise<boolean> {
  try {
    await fs.stat(folder)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** The session's subagent transcripts, next to its main transcript. */
async function subagentTranscripts(sessionId: string): Promise<string[]> {
  const session = await resolveSession(sessionId)
  return session ? listSubagentTranscripts(session.transcriptPath, sessionId) : []
}

/** Whether the folder's memory dir already holds a digest of the session (the catch-up sweep). */
export async function hasDigest(folder: string, sessionId: string): Promise<HasDigest> {
  const loc = await resolveMemoryLocation(folder)
  return hasSessionDigest(loc.memoryDir, sessionId)
}

/** The folder's brief page of the session, for the digest to compare and rewrite. */
export async function heldBrief(folder: string, sessionId: string): Promise<HeldBrief | null> {
  const loc = await resolveMemoryLocation(folder)
  return findBriefEntry(loc.memoryDir, sessionId)
}

// ---- Persisted state (S-4) ---------------------------------------------------

const statePath = (): string => join(app.getPath('userData'), DIGEST_STATE_FILE)

/** Read the state file once. A missing file is the empty state; a bad one is logged once. */
function loadState(): DigestState {
  let raw: string
  try {
    raw = readFileSync(statePath(), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[memory-digest] state file unreadable; starting empty', err)
    }
    return emptyDigestState()
  }
  const { state, problem } = parseDigestState(raw, Date.now())
  if (problem) console.warn(`[memory-digest] state file ignored (${problem}); starting empty`)
  return state
}

/** The last write failed, so the file may still hold what was taken out of memory. */
let stateUnsaved = false

/** Writes are chained, so the last snapshot always lands last; each is tmp-then-rename. */
let stateWrite: Promise<void> = Promise.resolve()
function saveState(state: DigestState): void {
  const text = serializeDigestState(state)
  stateWrite = stateWrite.then(async () => {
    const file = statePath()
    try {
      await fs.mkdir(app.getPath('userData'), { recursive: true })
      await fs.writeFile(`${file}.tmp`, text, 'utf8')
      await fs.rename(`${file}.tmp`, file)
      stateUnsaved = false
    } catch (err) {
      stateUnsaved = true
      console.error('[memory-digest] state write failed', err)
    }
  })
}

// ---- Failure notice (S-8) ----------------------------------------------------

/** The slice of the command bridge the notice needs: the `notify.push` dispatch. */
export interface DigestNoticeBridge {
  dispatch(command: string, payload: unknown): Promise<unknown>
}

let noticeBridge: DigestNoticeBridge | null = null

/**
 * Hands the digest engine the command bridge (it is created after {@link registerDigestEngine}
 * runs, so `index.ts` calls this right after `registerCommandBridge`). Until then a failure only
 * logs. `null` detaches it.
 */
export function setDigestNoticeBridge(bridge: DigestNoticeBridge | null): void {
  noticeBridge = bridge
}

/** Posts the "Session summary failed" notice. Best-effort: a notice can never break a digest. */
function notifyDigestFailure(folder: string, reason: string): void {
  const bridge = noticeBridge
  if (!bridge) return
  void Promise.resolve(
    bridge.dispatch('notify.push', {
      folderPath: folder,
      title: 'Session summary failed',
      description: reason,
      kind: 'warning'
    })
  ).catch(() => undefined)
}

const writeHandoff = createHandoffWriter({
  now: () => Date.now(),
  locale: appLocale,
  prs: lastPrsOf,
  log: (message) => console.info(message),
  folderOfSession: async (id) => (await resolveSession(id))?.folder
})

const liveDeps: DigestEngineDeps = {
  resolveSession,
  readFacts: readTranscriptFacts,
  readTruth: readTranscriptTruth,
  gatherGit: gatherGitEvidence,
  writeDigest,
  captureRefusal: digestRefusal,
  writeHandoff,
  keptLocal: (session) => keepsLocal(app.getPath('home'), session),
  memoryCheckout,
  folderExists,
  subagentTranscripts,
  commitFileStats,
  saveState,
  hasDigest,
  heldBrief,
  notify: notifyDigestFailure,
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

// ---- Past sessions of a new repository (capture gaps S-5) --------------------

/** The fill starts this long after registration, well ahead of the first catch-up. */
const FIRST_OPEN_MS = 5_000
/** The bridge refuses until the renderer is up, so a notice is tried for a minute. */
const NOTICE_TRIES = 30
const NOTICE_RETRY_MS = 2_000

type FirstOpenPass = (stopped: () => boolean) => Promise<unknown>

let firstOpenPass: FirstOpenPass | null = null
let firstOpenTimer: ReturnType<typeof setTimeout> | null = null

/** The import shell hands over its pass before {@link registerDigestEngine} runs. */
export function setFirstOpenPass(pass: FirstOpenPass): void {
  firstOpenPass = pass
}

/** Runs the pass once; resolves when it is over, at once where there is none. */
function fillNewMemories(stopped: () => boolean): Promise<void> {
  const run = firstOpenPass
  if (!run) return Promise.resolve()
  return new Promise((resolve) => {
    firstOpenTimer = setTimeout(() => {
      void run(stopped)
        .catch((err) => console.error('[memory-digest] past sessions not imported', err))
        .then(() => resolve())
    }, FIRST_OPEN_MS)
  })
}

/** Posts a notice to Activity, waiting for the app to be able to show it: false when it could not. */
export async function postMemoryNotice(notice: object): Promise<boolean> {
  for (let i = 0; i < NOTICE_TRIES; i++) {
    try {
      if (!noticeBridge) return false
      await noticeBridge.dispatch('notify.push', notice)
      return true
    } catch {
      await new Promise((resolve) => setTimeout(resolve, NOTICE_RETRY_MS))
    }
  }
  return false
}

// ---- Catch-up sweep (S-4) ----------------------------------------------------

/** The first pass runs this long after registration (the fleet model is warm by then). */
const CATCH_UP_FIRST_MS = 60_000
/** Later passes run this often. */
const CATCH_UP_EVERY_MS = 30 * 60_000

let catchUpFirst: ReturnType<typeof setTimeout> | null = null
let catchUpEvery: ReturnType<typeof setInterval> | null = null
let sweeping = false

/** The fleet model's sessions, as the engine's catch-up candidates. */
async function catchUpCandidates(): Promise<CatchUpSession[]> {
  const out: CatchUpSession[] = []
  for (const f of await scanFolders()) {
    for (const s of f.sessions) {
      if (!s.fullPath || !s.projectPath || !Number.isFinite(s.fileMtime)) continue
      out.push({
        sessionId: s.sessionId,
        folder: s.projectPath,
        transcriptPath: s.fullPath,
        mtimeMs: s.fileMtime
      })
    }
  }
  return out
}

/** One sweep; a pass still running when the next is due is not doubled. */
async function sweep(e: DigestEngine): Promise<void> {
  if (sweeping) return
  sweeping = true
  try {
    const done = await e.catchUp(await catchUpCandidates())
    if (done.length > 0) console.log(`[memory-digest] caught up ${done.length} session(s)`)
  } catch (err) {
    console.error('[memory-digest] catch-up sweep failed', err)
  } finally {
    sweeping = false
  }
}

// ---- Prompt index ------------------------------------------------------------

const livePromptIndex = (): PromptIndex =>
  createPromptIndex({
    dir: () => join(app.getPath('userData'), 'prompt-index'),
    // The fleet model the app already holds: a build lists nothing from disk on its own.
    sessions: async () => importSessions(await getFleetFolders()).filter((s) => !s.sidechain),
    refusal: digestRefusal,
    switchStamp: sessionDigestsStamp,
    captureByDefault
  })

/** A digest edge is when a session has something new to index. */
async function indexPromptsOf(index: PromptIndex, sessionId: string): Promise<void> {
  const session = importSessions(await getFleetFolders()).find((s) => s.sessionId === sessionId)
  if (session) await index.refreshFolder(session.folder)
}

let engine: DigestEngine | null = null
let promptIndex: PromptIndex | null = null
let unsubscribe: (() => void) | null = null

/**
 * Register the auto-digest engine (T79 S2). Reads the persisted state, subscribes to the
 * in-main hook task-state edge and schedules the catch-up sweep. `closeDigestEngine` is called
 * on `before-quit`.
 */
export function registerDigestEngine(): DigestEngineHandle {
  const e = createDigestEngine(liveDeps, { state: loadState() })
  engine = e
  const index = livePromptIndex()
  promptIndex = index
  setPromptIndex(index)
  unsubscribe = addTaskEventObserver((ev) => {
    void e.onTaskEdge(ev)
    const trigger = digestTriggerFor({ event: ev.event, taskState: ev.taskState })
    if (trigger === 'none' || trigger === 'cancel-idle') return
    indexPromptsOf(index, ev.sessionId).catch((err) => {
      console.warn('[memory-digest] prompts not indexed', err)
    })
  })
  // The catch-up waits for the fill: it would write the same sessions, without `local only`.
  const filled = fillNewMemories(() => engine !== e)
  const pass = (): void => {
    void filled.then(() => sweep(e))
    void index.refresh()
  }
  catchUpFirst = setTimeout(() => {
    catchUpFirst = null
    pass()
    catchUpEvery = setInterval(pass, CATCH_UP_EVERY_MS)
  }, CATCH_UP_FIRST_MS)
  return { close: () => closeDigestEngine() }
}

/**
 * Digests an orphaned transcript (a removed worktree's session) into its owning repo's memory
 * (S-5), for Cleanup's gather. A no-op while the engine is not registered.
 */
export async function digestOrphanTranscript(
  args: Parameters<DigestEngine['digestTranscriptInto']>[0]
): Promise<void> {
  await engine?.digestTranscriptInto(args)
}

/** The operator's import of one older session; 'failed' while the engine is not registered. */
export async function importOlderSession(args: ImportArgs): Promise<ImportOutcome> {
  return (await engine?.importSession(args)) ?? 'failed'
}

/** What a session of a removed worktree is worth; with no engine, unknown: the gather guesses. */
export function orphanWorth(
  args: Parameters<DigestEngine['orphanWorth']>[0]
): Promise<DigestWorth | null> {
  return engine ? engine.orphanWorth(args) : Promise.reject(new Error('no digest engine'))
}

/** Whether `home`'s memory already holds a digest of the session (S-5's orphan gather). */
export function orphanHasDigest(home: string, sessionId: string): Promise<HasDigest> {
  return hasDigest(home, sessionId)
}

/** Forget, for the state file (S-4). Rejects when it could not be rewritten. */
export async function forgetDigestText(gone: (sessionId: string) => boolean): Promise<void> {
  engine?.forgetText(gone)
  await stateWrite
  if (stateUnsaved) throw new Error('the digest state could not be rewritten')
}

/** Teardown for `before-quit` — unsubscribe + clear timers. */
export function closeDigestEngine(): void {
  if (firstOpenTimer) clearTimeout(firstOpenTimer)
  firstOpenTimer = null
  if (catchUpFirst) clearTimeout(catchUpFirst)
  if (catchUpEvery) clearInterval(catchUpEvery)
  catchUpFirst = null
  catchUpEvery = null
  if (unsubscribe) {
    unsubscribe()
    unsubscribe = null
  }
  if (engine) {
    engine.close()
    engine = null
  }
  if (promptIndex) {
    promptIndex.close()
    promptIndex = null
    setPromptIndex(null)
  }
}
