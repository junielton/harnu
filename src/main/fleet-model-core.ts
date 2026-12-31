import { relative, sep } from 'node:path'
import type { SessionEntry } from './claude-reader'
import { buildFolderEntries, type FolderEntry, type GitMeta } from './folder-model'
import type { GitState } from './git-probe'
import type { ProviderId } from '../shared/agent-adapter'
import { encodePathToSlug } from '../shared/claude-slug'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'

/**
 * Pure reducer core for the central in-memory fleet model (T123 spec §5.1 W1).
 * No `fs`/`electron`/`chokidar`/`node-pty` imports — every function here takes
 * plain data in and returns NEW plain data out, so it is covered by fast unit
 * tests with zero disk I/O (ADR-0001 pure-core/thin-shell split). The impure
 * shell that actually calls `scanFoldersUncached` and owns the module-level
 * singleton lives in `fleet-model.ts`.
 *
 * The model's canonical shape is a FLAT session list + a per-folder-path git
 * metadata map — the same two ingredients `buildFolderEntries` (folder-model.ts)
 * already turns into the `FolderEntry[]` the rest of the app consumes. Keeping
 * the canonical state flat (rather than pre-grouped into folders) is what makes
 * the incremental slug-refresh reducer ({@link mergeSlugSessions}) simple: a
 * slug's sessions can be identified and dropped by path prefix without having
 * to know which folder(s) they used to be grouped under.
 */

/** A row of the fleet model: a session record that always names its provider (T545 C3). */
export type FleetSessionEntry = SessionEntry & { provider: ProviderId }

/** Central fleet state: every known session + git metadata, versioned. */
export interface FleetState {
  /** Every known session across all folders, flattened. Order is not significant. */
  sessions: FleetSessionEntry[]
  /** Git metadata (branch/repoId/isMainWorktree) keyed by folder path. */
  gitByPath: Map<string, GitMeta>
  /** Monotonic counter bumped whenever a reducer call changed something (a
   *  field-equal slug pass returns the same state, AC-28) — lets a shell cheaply
   *  detect "did the model change under me" without a deep-equal. */
  version: number
}

/** The model before the first scan has completed. */
export const EMPTY_FLEET_STATE: FleetState = Object.freeze({
  sessions: [],
  gitByPath: new Map(),
  version: 0
}) as FleetState

/**
 * Flatten a `scanFoldersUncached` result back into the model's canonical shape:
 * every session across every folder, plus a `path -> GitMeta` map built from
 * the (only-when-defined) git fields `buildFolderEntry` attaches. Pure — the
 * input `folders` is read-only, nothing is mutated. `gitStateByPath` holds every
 * folder read, so a lookup that failed stays apart from a folder that is no repo.
 */
export function flattenFolders(folders: FolderEntry[]): {
  sessions: SessionEntry[]
  gitByPath: Map<string, GitMeta>
  gitStateByPath: Map<string, GitState>
} {
  const sessions: SessionEntry[] = []
  const gitByPath = new Map<string, GitMeta>()
  const gitStateByPath = new Map<string, GitState>()
  for (const f of folders) {
    sessions.push(...f.sessions)
    const git: GitMeta = {}
    if (f.gitBranch !== undefined) git.gitBranch = f.gitBranch
    if (f.repoId !== undefined) git.repoId = f.repoId
    if (f.isMainWorktree !== undefined) git.isMainWorktree = f.isMainWorktree
    if (Object.keys(git).length > 0) gitByPath.set(f.path, git)
    gitStateByPath.set(f.path, f.gitState ?? 'known')
  }
  return { sessions, gitByPath, gitStateByPath }
}

/**
 * The git meta a path holds after one scan read it: `unknown` keeps what was held (or, with nothing
 * held, takes a meta that names a repo), `not-a-repo` holds nothing, anything else is the answer.
 */
function gitMetaAfter(
  held: GitMeta | undefined,
  fresh: GitMeta | undefined,
  gitState: GitState = 'known'
): GitMeta | undefined {
  if (gitState === 'unknown') return held ?? (fresh?.repoId ? fresh : undefined)
  return gitState === 'not-a-repo' ? undefined : fresh
}

// ---- Provider identity (T545 C3, spec §5.5, ADR-0028 §2) ------------------------------------

/** The provider of a row: what the fleet model stamped, `claude` for a row read before it was. */
export function providerOf(s: Pick<SessionEntry, 'provider'>): ProviderId {
  return s.provider ?? DEFAULT_SESSION_PROVIDER
}

/** `provider:nativeId`: a row's id in the form that cannot collide across providers. */
export function qualifiedIdOf(s: Pick<SessionEntry, 'provider' | 'sessionId'>): string {
  return `${providerOf(s)}:${s.sessionId}`
}

/**
 * The id Harnu stores and matches a row by (mission files, arms, the task-state maps, an MCP
 * argument after `canonicalSessionId`): bare for Claude, `provider:nativeId` for any other provider.
 */
export function canonicalIdOf(s: Pick<SessionEntry, 'provider' | 'sessionId'>): string {
  const provider = providerOf(s)
  return provider === DEFAULT_SESSION_PROVIDER ? s.sessionId : `${provider}:${s.sessionId}`
}

/**
 * The rows a provider's reader produced, each stamped with that provider. A new object per row, so a
 * reader that caches its rows never sees the stamp; a row already stamped with it is kept as it is.
 */
export function stampProvider(
  sessions: readonly SessionEntry[],
  provider: ProviderId = DEFAULT_SESSION_PROVIDER
): FleetSessionEntry[] {
  return sessions.map((s) =>
    s.provider === provider ? (s as FleetSessionEntry) : { ...s, provider }
  )
}

/** The partition key of one provider's slug: `provider:slug`. */
export function fleetKey(provider: ProviderId, slug: string): string {
  return `${provider}:${slug}`
}

/**
 * The partition a row belongs to (spec §5.5): its provider plus a slug. A Claude row's slug is the
 * directory its transcript sits in under `rootDir` (`''` outside it, which no refresh ever names). A
 * provider with no per-directory store on disk (Copilot keeps a folder per session, Codex shards by
 * date) gets a slug synthesized from its working directory. The encoding is many-to-one (a `-` and a
 * path separator collide), which is safe here only because the provider is part of the key and the
 * folder model stays keyed by the real working directory.
 */
export function fleetKeyOf(rootDir: string, s: SessionEntry): string {
  const provider = providerOf(s)
  const slug =
    provider === DEFAULT_SESSION_PROVIDER
      ? slugOfPath(rootDir, s.fullPath)
      : encodePathToSlug(s.projectPath)
  return fleetKey(provider, slug)
}

/**
 * The fleet index's id-to-transcript map: `provider:nativeId` to the transcript path of every row
 * that has one. Pure; the shell memoizes it by `state.version`.
 */
export function transcriptPathIndex(state: FleetState): Map<string, string> {
  const out = new Map<string, string>()
  for (const s of state.sessions) {
    if (s.sessionId !== '' && s.fullPath !== '') out.set(qualifiedIdOf(s), s.fullPath)
  }
  return out
}

/**
 * Replace the ENTIRE model with the result of a full scan. Used for the boot
 * scan and for the full-rescan fallback (watcher degraded — spec §5.1 "full-
 * rescan fallback if the watcher degrades").
 */
export function replaceAllSessions(
  state: FleetState,
  sessions: FleetSessionEntry[],
  gitByPath: Map<string, GitMeta>,
  gitStateByPath: ReadonlyMap<string, GitState> = new Map()
): FleetState {
  // A path the scan did not read is not in `gitByPath`, so its meta goes with it.
  let next = gitByPath
  for (const [path, gitState] of gitStateByPath) {
    if (gitState === 'known') continue
    if (next === gitByPath) next = new Map(gitByPath)
    const meta = gitMetaAfter(state.gitByPath.get(path), gitByPath.get(path), gitState)
    if (meta) next.set(path, meta)
    else next.delete(path)
  }
  return { sessions, gitByPath: next, version: state.version + 1 }
}

/**
 * `~/.claude/projects/<slug>/...` -> `<slug>`. Returns `''` for a path outside
 * `rootDir` (defensive — should not happen for a real scanned session, but a
 * reducer must never throw on unexpected input).
 */
export function slugOfPath(rootDir: string, fullPath: string): string {
  const rel = relative(rootDir, fullPath)
  if (!rel || rel.startsWith('..')) return ''
  const [slug] = rel.split(sep)
  return slug ?? ''
}

/**
 * Incremental update for ONE OR MORE changed slugs (T123 §5.1: "use
 * `slugsFilter` scans per changed slug to update incrementally"). `freshSessions`
 * / `freshGitByPath` are the result of re-scanning ONLY `slugs` — i.e. a
 * complete, current listing of every session those slugs hold RIGHT NOW. So:
 *
 *   1. Every existing session whose `fullPath` falls under one of `slugs` is
 *      dropped from the model (this is what makes a JSONL removal or an
 *      entire-slug removal converge — the fresh re-list simply won't include
 *      it any more).
 *   2. `freshSessions` is appended — the changed slugs' current truth.
 *   3. `gitByPath` entries for folder paths this refresh read are merged by
 *      their `freshGitStateByPath` state (see `gitMetaAfter`); paths untouched
 *      by this refresh keep their prior git meta.
 *
 * A session belonging to an UNCHANGED slug is never touched (reference-equal
 * to what was in `state.sessions` before), which is what lets the shell layer
 * skip re-probing/re-scanning slugs nothing happened to.
 *
 * Duplicate guard: a session whose `fullPath` is empty (legacy
 * `sessions-index.json` entries may omit it) or outside `rootDir` resolves to
 * slug `''`, which is never in the changed set — so the slug filter alone
 * would KEEP the old row while the fresh re-scan re-appends the same session,
 * duplicating it on every refresh (unbounded growth). Any existing session
 * whose `sessionId` reappears in `freshSessions` is therefore dropped too:
 * the fresh row is the current truth regardless of how its path resolves.
 *
 * That id-based dedupe MUST skip a falsy `sessionId` (`''`), both when
 * building the fresh-id set and when testing membership against it: a
 * `sessionId` of `''` is not an identity, it's an absence of one (same class
 * of legacy hole as the empty `fullPath` above). Two unrelated sessions can
 * both legitimately carry `sessionId === ''`, and letting `''` participate in
 * the `Set` would make an unrelated `''`-id session in an UNCHANGED slug look
 * like a duplicate of an incoming `''`-id fresh session and get dropped —
 * for that row, the slug filter alone must govern whether it survives.
 */
export function mergeSlugSessions(
  state: FleetState,
  rootDir: string,
  slugs: string[],
  freshSessions: FleetSessionEntry[],
  freshGitByPath: Map<string, GitMeta>,
  provider: ProviderId = DEFAULT_SESSION_PROVIDER,
  freshGitStateByPath: ReadonlyMap<string, GitState> = new Map()
): FleetState {
  // T545 C3: the partition is provider plus slug, and an id is matched with its provider, so one
  // provider's refresh never drops or dedupes another provider's rows.
  const changed = new Set(slugs.map((slug) => fleetKey(provider, slug)))
  const freshIds = new Set(
    freshSessions.filter((s) => s.sessionId !== '').map((s) => qualifiedIdOf(s))
  )
  const kept = state.sessions.filter(
    (s) =>
      !changed.has(fleetKeyOf(rootDir, s)) &&
      !(s.sessionId !== '' && freshIds.has(qualifiedIdOf(s)))
  )

  const readPaths = new Set([...freshGitByPath.keys(), ...freshGitStateByPath.keys()])
  const freshGit = [...readPaths].map(
    (path) =>
      [
        path,
        gitMetaAfter(
          state.gitByPath.get(path),
          freshGitByPath.get(path),
          freshGitStateByPath.get(path)
        )
      ] as const
  )

  // No-op pass (AC-28): the fresh listing is field-equal to what the model
  // already holds for these slugs and the git meta it touches is unchanged —
  // return the SAME state so `version` (and every memo keyed on it) holds.
  if (
    slugSessionsUnchanged(state.sessions, kept, freshSessions) &&
    freshGit.every(([path, meta]) => gitMetaEqual(state.gitByPath.get(path), meta))
  ) {
    return state
  }
  const sessions = [...kept, ...freshSessions]

  const gitByPath = new Map(state.gitByPath)
  for (const [path, meta] of freshGit) {
    if (meta) gitByPath.set(path, meta)
    else gitByPath.delete(path)
  }

  return { sessions, gitByPath, version: state.version + 1 }
}

/**
 * Replace every row of one provider with a fresh listing of that provider's store (T545 D2). Used by
 * the adapter session source for a client that lists its sessions as a whole instead of per
 * directory (Copilot): the provider's rows are its partition, so no other provider's row is touched.
 * Returns the same state when the listing is field-equal to what the model holds (AC-28).
 */
export function replaceProviderSessions(
  state: FleetState,
  provider: ProviderId,
  freshSessions: FleetSessionEntry[]
): FleetState {
  const kept = state.sessions.filter((s) => providerOf(s) !== provider)
  if (slugSessionsUnchanged(state.sessions, kept, freshSessions)) return state
  return { ...state, sessions: [...kept, ...freshSessions], version: state.version + 1 }
}

/**
 * The rows a Claude scan cannot reproduce: every row of another provider. A full rescan of Claude's
 * store keeps them, or every client's rows would vanish until that client's next listing.
 */
export function rowsOfOtherProviders(
  state: FleetState,
  provider: ProviderId = DEFAULT_SESSION_PROVIDER
): FleetSessionEntry[] {
  return state.sessions.filter((s) => providerOf(s) !== provider)
}

/**
 * True when `freshSessions` replaces exactly the rows `mergeSlugSessions` would
 * drop (every row of `all` not in `kept`), each field-equal to its fresh
 * counterpart by id.
 */
function slugSessionsUnchanged(
  all: SessionEntry[],
  kept: SessionEntry[],
  freshSessions: SessionEntry[]
): boolean {
  if (all.length - kept.length !== freshSessions.length) return false
  const keptSet = new Set(kept)
  const droppedById = new Map<string, SessionEntry>()
  for (const s of all) {
    if (keptSet.has(s)) continue
    // An id-less or repeated id can't be matched one-to-one; treat as changed.
    const id = qualifiedIdOf(s)
    if (s.sessionId === '' || droppedById.has(id)) return false
    droppedById.set(id, s)
  }
  return freshSessions.every((f) => {
    const old = droppedById.get(qualifiedIdOf(f))
    return old !== undefined && sessionEntriesEqual(old, f)
  })
}

/** `SessionEntry` fields compared with `===` by {@link sessionEntriesEqual}. */
const SCALAR_SESSION_KEYS = [
  'sessionId',
  'fullPath',
  'fileMtime',
  'firstPrompt',
  'summary',
  'messageCount',
  'created',
  'modified',
  'gitBranch',
  'projectPath',
  'isSidechain',
  'status',
  'resumable',
  'bridged',
  'transcriptState',
  'awaySummary',
  'whatsHappening',
  'ctxPct',
  'teamName',
  'agentName',
  'derivation',
  'provider'
] as const satisfies readonly (keyof SessionEntry)[]

// Compile-time exhaustiveness: a new `SessionEntry` field must be added to the
// scalar list above or compared explicitly below, or this line stops compiling.
type UncomparedSessionKey = Exclude<
  keyof SessionEntry,
  (typeof SCALAR_SESSION_KEYS)[number] | 'agents' | 'stagnation'
>
const SESSION_KEYS_EXHAUSTIVE: [UncomparedSessionKey] extends [never] ? true : false = true
void SESSION_KEYS_EXHAUSTIVE

/**
 * Field-by-field equality of two `SessionEntry` rows (spec §4.A A1): scalars by
 * `===`, `agents` by length and per-index `agentId`/`fileMtime`/`status`/
 * `task`/`model`, `stagnation` by JSON.
 */
export function sessionEntriesEqual(a: SessionEntry, b: SessionEntry): boolean {
  if (a === b) return true
  for (const k of SCALAR_SESSION_KEYS) if (a[k] !== b[k]) return false
  if (JSON.stringify(a.stagnation ?? null) !== JSON.stringify(b.stagnation ?? null)) return false
  const aa = a.agents ?? []
  const ba = b.agents ?? []
  if (aa.length !== ba.length) return false
  for (let i = 0; i < aa.length; i++) {
    const x = aa[i]
    const y = ba[i]
    if (
      x.agentId !== y.agentId ||
      x.fileMtime !== y.fileMtime ||
      x.status !== y.status ||
      x.task !== y.task ||
      x.model !== y.model
    ) {
      return false
    }
  }
  return true
}

function gitMetaEqual(a: GitMeta | undefined, b: GitMeta | undefined): boolean {
  return (
    (a?.gitBranch ?? '') === (b?.gitBranch ?? '') &&
    (a?.repoId ?? '') === (b?.repoId ?? '') &&
    (a?.isMainWorktree ?? null) === (b?.isMainWorktree ?? null)
  )
}

/** What the completion job learned about one head-only row: its finished replacement, or `null` to drop it. */
export interface CompletionOutcome {
  fullPath: string
  session: SessionEntry | null
}

/** The rows whose derivation is still unfinished (S-1, C-2). */
export function headOnlySessions(state: FleetState): FleetSessionEntry[] {
  return state.sessions.filter((s) => s.derivation === 'head')
}

/**
 * The order the completion job finishes rows in (S-1): rows whose cwd exists now first, then newest first
 * (`fileMtime`, a `stat` value). Pure over an injected existence probe; ties keep the input order.
 */
export function orderHeadOnly(
  rows: readonly SessionEntry[],
  cwdExists: (cwd: string) => boolean
): SessionEntry[] {
  const exists = new Map<string, boolean>()
  const has = (cwd: string): boolean => {
    let v = exists.get(cwd)
    if (v === undefined) {
      v = cwd !== '' && cwdExists(cwd)
      exists.set(cwd, v)
    }
    return v
  }
  return [...rows].sort((a, b) => {
    const ea = has(a.projectPath) ? 1 : 0
    const eb = has(b.projectPath) ? 1 : 0
    return eb - ea || b.fileMtime - a.fileMtime
  })
}

/**
 * Apply finished head-only rows to the model. A row is replaced (or dropped for `null`) only while the model
 * STILL holds it head-only: a slug refresh that already replaced it with a newer, full row wins. Same state
 * back when nothing changed, so `version` (and every memo keyed on it) holds.
 */
export function applyCompletions(
  state: FleetState,
  outcomes: readonly CompletionOutcome[]
): FleetState {
  if (outcomes.length === 0) return state
  const byPath = new Map(outcomes.map((o) => [o.fullPath, o.session]))
  let changed = false
  const sessions: FleetSessionEntry[] = []
  for (const s of state.sessions) {
    if (s.derivation !== 'head' || !byPath.has(s.fullPath)) {
      sessions.push(s)
      continue
    }
    changed = true
    const next = byPath.get(s.fullPath)
    // The finished row comes from the same provider's reader as the head-only row it replaces.
    if (next) sessions.push(stampProvider([next], providerOf(s))[0])
  }
  return changed ? { sessions, gitByPath: state.gitByPath, version: state.version + 1 } : state
}

/**
 * Stable string over the model's MEMBERSHIP (spec §3 D1): the sorted
 * `(projectPath, sessionId)` pairs plus each folder's git identity. Append-only
 * fields (`fileMtime`, `ctxPct`, …) are deliberately absent, so a pass that only
 * grew a transcript leaves it unchanged. Computed from the state directly —
 * never via `deriveFolders`.
 */
export function membershipSignature(state: FleetState): string {
  const pairs = state.sessions.map((s) => `${s.projectPath}\0${qualifiedIdOf(s)}`).sort()
  const git = [...state.gitByPath.entries()]
    .sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))
    .map(([p, m]) => `${p}\0${m.gitBranch ?? ''}\0${m.repoId ?? ''}\0${m.isMainWorktree ?? ''}`)
  return `${pairs.join('\n')}\n--\n${git.join('\n')}`
}

/** Most-recent activity (ms) of a folder — mirrors `claude-reader.ts`'s sidebar sort. */
function folderActivity(f: FolderEntry): number {
  let max = 0
  for (const s of f.sessions) {
    const t = s.modified ? Date.parse(s.modified) : 0
    const candidate = Number.isFinite(t) && t > 0 ? t : s.fileMtime
    if (candidate > max) max = candidate
  }
  return max
}

/**
 * Derive the public `FolderEntry[]` view from the flat model state — the same
 * shape `scanFolders()` has always returned, in the same most-recent-first
 * order. Pure; the shell memoizes this by `state.version` so repeated reads
 * between refreshes don't re-derive (and, per the spec's "same array reference"
 * requirement, every caller sharing one `state.version` gets the identical
 * memoized array).
 */
export function deriveFolders(
  state: FleetState,
  diskExistsByPath?: ReadonlyMap<string, boolean>
): FolderEntry[] {
  const folders = buildFolderEntries(state.sessions, state.gitByPath, diskExistsByPath)
  folders.sort((a, b) => folderActivity(b) - folderActivity(a))
  return folders
}

/**
 * The disk-existence each folder of a scan result reported (BUG-56 D5, T24). The scan stamps
 * `diskExists` on every folder it read; the model keeps it beside its state so the folders it
 * serves carry it too, and a folder confirmed gone classifies stale in the sidebar instead of
 * coming back as active on its recent sessions. Folders the scan did not probe are absent.
 */
export function diskExistenceOf(folders: readonly FolderEntry[]): Map<string, boolean> {
  const out = new Map<string, boolean>()
  for (const f of folders) if (f.diskExists !== undefined) out.set(f.path, f.diskExists)
  return out
}

/**
 * Merge freshly probed existence into the known map. Returns the same map when nothing changed,
 * so the shell can tell a real change (and only then invalidate and announce) by reference.
 */
export function mergeDiskExistence(
  known: ReadonlyMap<string, boolean>,
  fresh: ReadonlyMap<string, boolean>
): ReadonlyMap<string, boolean> {
  let next: Map<string, boolean> | null = null
  for (const [p, exists] of fresh) {
    if (known.get(p) === exists) continue
    next ??= new Map(known)
    next.set(p, exists)
  }
  return next ?? known
}
