import { app, type BrowserWindow } from 'electron'
import { promises as fs, existsSync } from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { removeHelpersForWorktree } from './helpers-store'
import { removeTabLayouts } from './tab-layouts-store'
import { SHELVED_FILE, readShelvedForUpdate } from './gc/shelve-store'
import {
  insideAny,
  shelvedLookup,
  shelvedRootsInside,
  spellingsOf,
  stripTrailingSeparator,
  type ShelvedLookup
} from './gc/shelve-spellings'
import type { MemoryLocationConfig } from './mcp/memory-core'
import { canonicalWorktreeParentRepo } from './worktree-core'
import { WIP_LIMIT, clampWipLimit } from './roadmap-core'
import { scanFolders } from './claude-reader'
import { recordRemovedFolder } from './gc/gc-removed-folders'
import { fsPathExistence } from './gc/gc-orphan-existence'
import { migrateFolderDataDirLazily } from './migrations/data-dir-boot'
import { terminalLeases } from './terminal-lease'
import { browserLeases } from './browser/lease-singleton'
import { sanitizeTrustedHosts, MAX_TRUSTED_HOSTS } from '../shared/browser-trusted-hosts'
import { clampMinLines } from './doc-reader/gate-core'

/**
 * One worktree entry in a persisted project record. Vestigial under the
 * folder-first model — the Add-folder dialog no longer offers a worktree
 * multi-select, so new records always persist an empty `worktrees` array and
 * runtime worktree grouping is derived per-folder by the git probe. The shape
 * is retained only so older `projects.json` files still parse.
 */
export interface UserProjectWorktree {
  path: string
  /** Branch short name. Empty string when HEAD is detached. */
  branch: string
  /** Whether the user opted to track this worktree's sessions. */
  selected: boolean
}

/**
 * One user-added project. The pair `(path, addedAt)` is enough to reconstruct
 * the sidebar entry even when `~/.claude/projects/<slug>/` does not yet exist
 * (the whole point of this layer).
 */
export interface UserProject {
  /** Absolute, normalized path (no trailing slash, `~` expanded, symlinks resolved when possible). */
  path: string
  /** User-provided display name. */
  alias: string
  /** ISO 8601 timestamp recorded when the user clicked "Add project". */
  addedAt: string
  /**
   * Vestigial under the folder-first model: new records always write `[]`.
   * Retained on the on-disk schema so older `projects.json` files still parse.
   */
  worktrees: UserProjectWorktree[]
  /**
   * The operator BLOCKED agents in this folder (and everything under it) — the
   * per-folder opt-out of the free-by-default posture, set from the folder menu
   * ("Block agent control") or Settings → Control server. Optional + absent ⇒ NOT
   * blocked: agents may act here, like everywhere else. The ONLY per-folder field
   * the MCP gate reads (`assemblePolicy` → `Policy.denyFolders`), and its deny is
   * absolute — no mission grant or confirm can promote past it.
   */
  agentDenied?: boolean
  /**
   * DEPRECATED — the per-folder agent ALLOWLIST this field encoded is gone (agents
   * are free by default; see `permission-core.ts`). It is still parsed so a legacy
   * `projects.json` round-trips without data loss, but NOTHING reads it for a
   * decision: a record left over with `agentAllowed: false` is nonetheless
   * reachable by agents. That is deliberate — it is what makes the reversal
   * retroactive for existing installs with no migration pass. Never written again;
   * use {@link agentDenied} to block a folder.
   */
  agentAllowed?: boolean
  /**
   * Whether the Harnu mod's families that are configured `active` act in this folder (T389 P1W4
   * per-folder ramp). Optional + fail-safe: a missing value is `false`, so a configured-`active`
   * family stays `shadow` here. Read through {@link companionActivePaths}.
   */
  companionActive?: boolean
  /**
   * Whether this folder's sidebar label should fall back to its git branch when
   * the directory basename differs from the branch (T52 auto-alias). Optional +
   * default OFF: a missing value shows the basename (or a custom alias, which
   * always wins). Per-folder opt-in mirroring `agentAllowed`; consumed by
   * `displayAlias` (`folder-alias.ts`).
   */
  aliasFromBranch?: boolean
  /**
   * Memory U3 — this repository's memory is consolidated by the memory runner, which sends
   * transcript excerpts of its sessions to the model. Optional and off: only an explicit `true`
   * runs it. A linked worktree reads its repository's value.
   */
  memoryConsolidation?: boolean
  /**
   * Memory U3 — nothing the memory runner proposes for this repository is written before the
   * operator accepts it. Optional and off. A linked worktree reads its repository's value.
   */
  memoryApproval?: boolean
  /**
   * Persisted git metadata mirroring `GitMeta` (`folder-model.ts`). Optional and
   * additive: present only when the folder was probed at add time. Lets the
   * sidebar group a worktree under its repo before the live git probe runs.
   * Short branch name; omitted when HEAD is detached.
   */
  gitBranch?: string
  /** Realpath'd git common-dir; folders sharing it belong to the same repo. */
  repoId?: string
  /** Whether this folder owns the repo's common-dir (the main worktree). */
  isMainWorktree?: boolean
  /**
   * T61: this worktree was born INHERITING agent control from its parent repo — the
   * `create_worktree` confirm (or New-worktree dialog) disclosed it and the human
   * did not opt out. It is NOT a grant on its own: `assemblePolicy` only honors it
   * when the global opt-in is ON and the parent repo is currently agent-allowed, so
   * revoking the repo revokes the inherited worktrees with it. Optional + fail-safe:
   * a missing value never inherits. Recorded ONLY for the canonical
   * `<repo>/.claude/worktrees/*` layout.
   */
  inheritAgentControl?: boolean
  /**
   * T89: per-project override for WHERE this repo's project memory is stored,
   * winning over the global default (Settings → Memory). `in-project` keeps it in
   * `<repo>/.harnu/memory/` (team-visible, e.g. an OSS repo); `central` redirects
   * it to a collision-proof folder under a user-picked root (a private client repo
   * → Drive/Obsidian/external disk). Optional + additive: absent ⇒ follow the
   * global default. Keyed by the record's `path`, which is always the repo's MAIN
   * checkout (the override IPC resolves any worktree to its checkout before
   * persisting), so every worktree of a repo shares one override. Lives ONLY in
   * Harnu's config — never in the client repo — which is the whole privacy point.
   */
  memoryOverride?: MemoryLocationConfig
  /**
   * T106 (D6): per-repo opt-out for a session organizing its own conversation
   * into `backlog` draft cards without being asked. NOT a security flag — a
   * missing value defaults to `true` (auto-organize is ON by default), the
   * opposite convention from `agentAllowed`, since this only gates model
   * BEHAVIOR (the task-smell contract in `docs/harnu-orchestrator.md`), never
   * a tool grant. Keyed by the record's own `path`; a linked worktree with no
   * explicit value inherits its parent repo's (`getUserProjectAutoOrganize`
   * resolves via `canonicalWorktreeParentRepo`) rather than re-asking.
   */
  autoOrganizeCards?: boolean
  /**
   * "Give new sessions the last handoff" (memory U2): whether a session starting here is given the
   * memory handoff at `SessionStart`. Absent = ON. Read from the folder's own record, then its
   * main checkout's, like {@link autoOrganizeCards}.
   */
  handoffInjection?: boolean
  /**
   * BUG-197: the per-repo In Progress WIP ceiling the manifest drain and the
   * roadmap board both read (ADR-0021). Absent = the default
   * ({@link WIP_LIMIT}). Always clamped to `WIP_LIMIT_MIN…WIP_LIMIT_MAX` on read
   * and write. A canonical Harnu worktree shares its parent repo's value — the
   * board is per repo — so the setter writes the parent's record.
   */
  wipLimit?: number
  /**
   * T5: "Move cards to Review when a PR opens" — whether Harnu moves a
   * dispatched In Progress card to Review once a PR is open for its
   * `executedIn` branch (the PR poll and the `gh pr create` hook). Absent = on.
   * Per repo like {@link wipLimit}: a canonical worktree shares its parent's.
   */
  reviewOnPrOpen?: boolean
  /**
   * "Clean up worktrees when their PR merges or closes" (spec clean-worktree-on-pr-merge): whether
   * Cleanup releases a worktree whose bound PR merged (and archives its idle opener), and shelves
   * one whose bound PR closed unmerged, without waiting. Absent = OFF. Per repo like
   * {@link reviewOnPrOpen}: read from the folder's own record, then its main checkout's.
   */
  cleanOnPrMerge?: boolean
  /**
   * T191: the folder whose session asked for this worktree to be cut — the
   * orchestrator. Absolute, normalized path. Optional + fail-safe: absent means
   * no mother, and the folder renders flat in the sidebar. Recorded ONLY when the
   * requester is a non-main worktree of the SAME repo (see {@link resolveBornFrom}
   * for the recording guards); a worktree cut through the New-worktree UI dialog
   * is deliberately motherless. Also settable manually via the folder menu's "Set
   * parent folder" (no guards on that path — an explicit human choice).
   */
  bornFrom?: string
  /**
   * T217: per-folder overrides for Harnu's BUNDLED skills (Settings → Skills), keyed
   * by skill name. TRI-STATE, exactly like `ClaudeBootConfig`'s per-folder scope: an
   * ABSENT key INHERITS the global `<userData>/bundled-skills.json` value, `true` /
   * `false` are explicit and beat the global one in BOTH directions.
   *
   * It lives here — in Harnu's own store — rather than in the repo's
   * `.claude/settings.local.json`, and that is the point: enabling a bundled skill
   * for a project must write NOTHING inside the user's repository (T217 AC-3), not
   * even a gitignored file. Resolution is `folder[skill] ?? global[skill] ?? false`
   * (`resolveSkillEnabled` in `bundled-skills-core.ts`).
   */
  skills?: Record<string, boolean>
  /**
   * T2: the doc-reader gate's line threshold for this folder (Settings → Skills, folder scope).
   * Absent means the default (350, `DOC_READER_DEFAULT_MIN_LINES`). Keyed by the record's own
   * path like {@link skills}: a worktree does not inherit its repo's value. Always read through
   * `clampMinLines`, so a hand-edited file cannot disable the gate with a huge or tiny number.
   */
  docReaderMinLines?: number
  /**
   * T344: "new sessions start as Orchestrator" — every plain `claude-new`
   * session an OPERATOR starts in this folder ("+ New session", the New
   * session dialog, the keyboard shortcut) is born armed (T98's contract doc
   * injected + the structural guard) with no per-session click. Optional +
   * default OFF: a missing value means no auto-arm, the opposite convention
   * from `autoOrganizeCards` (this grants a behavior-changing structural
   * guard, not a cheap/reversible model nudge).
   *
   * EXACT-PATH ONLY — deliberately does NOT inherit like `autoOrganizeCards`
   * does for a canonical worktree (`getUserProjectOrchestratorDefault` never
   * consults `canonicalWorktreeParentRepo`): an orchestrator's own folder
   * dispatches EXECUTORS into its worktrees, and arming those by inheritance
   * would block every executor from editing code (see
   * `shouldArmAtSpawn` in `orchestrator-guard.ts`, which independently also
   * excludes every agent-dispatched spawn regardless of this flag).
   */
  orchestratorDefault?: boolean
  /**
   * T481 (agent terminals B4): agents may `read_terminal` the shell panes the OPERATOR opens in
   * this folder. Default OFF. It says nothing about typing — the write gate is a separate,
   * later layer — and agent-spawned terminals never need it.
   *
   * EXACT-PATH ONLY, like {@link orchestratorDefault}: a linked worktree of an opted-in repo is
   * NOT itself opted in (`getUserProjectTerminalRead` never consults
   * `canonicalWorktreeParentRepo`). Reading someone's terminal is a per-folder consent; a
   * worktree is a different place with its own shells.
   */
  agentTerminalRead?: boolean
  /**
   * T571 (browser pane U4, spec §7.1): agents may read — and, through the operator's lease, drive — the browser
   * panes the OPERATOR opens in this folder. Default OFF, EXACT-PATH ONLY (like {@link agentTerminalRead}): a
   * linked worktree of an opted-in repo is NOT itself opted in. Agent-opened panes never need it.
   */
  agentBrowserRead?: boolean
  /**
   * T571 (spec §7.2): hosts the operator says are THEIR dev servers (`app.test`, `*.test`, a docker service
   * name). A page on one classifies as `local`. EXACT-PATH ONLY. Edited only from the folder menu; no verb
   * touches it. Always read through `sanitizeTrustedHosts`.
   */
  browserTrustedHosts?: string[]
}

/** On-disk schema for `<userData>/projects.json`. */
export interface UserProjectsFile {
  version: 1
  projects: UserProject[]
  /**
   * Normalized absolute paths the user explicitly hid from the sidebar via
   * the per-folder right-click menu. Includes BOTH user-added paths AND
   * auto-discovered ones (from `~/.claude/projects/`) — we key on path
   * because slugs can shift (a user-added path may later acquire a
   * Claude-derived slug, and we want hidden state to follow the directory,
   * not the categorization).
   *
   * Optional in the schema (the field was introduced post-v1) — readers
   * default to `[]` when missing so old files load cleanly. Writers always
   * emit the field; old code that ignores it leaves it untouched on
   * round-trip.
   */
  hiddenPaths?: string[]
}

const EMPTY_FILE: UserProjectsFile = { version: 1, projects: [], hiddenPaths: [] }
const FILE_NAME = 'projects.json'
const TMP_SUFFIX = '.tmp'

/**
 * In-process async queue, keyed on the target file path, serializing every
 * mutator's read→merge→write so concurrent callers can't clobber each
 * other's changes (BUG-41). Electron main is single-process — no
 * cross-process locking is needed or wanted. A rejected mutator does not
 * stall the queue for subsequent callers: `next` always resolves, even when
 * `fn` throws, so the entry stored in `queues` never carries a rejection.
 */
const queues = new Map<string, Promise<unknown>>()

export function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(filePath) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  queues.set(
    filePath,
    next.then(
      () => {},
      () => {}
    )
  )
  return next
}

/**
 * Path on disk where the user-projects file lives. Resolved via Electron's
 * `app.getPath('userData')`, which on Linux is `~/.config/<appName>/`, on
 * macOS is `~/Library/Application Support/<appName>/`, and on Windows is
 * `%APPDATA%/<appName>/`.
 */
export function userProjectsPath(): string {
  return path.join(app.getPath('userData'), FILE_NAME)
}

/**
 * Normalize a project path for stable equality checks. The contract:
 *
 *   1. Expand a leading `~` to `os.homedir()` so `~/code/foo` matches
 *      `/home/u/code/foo`.
 *   2. `path.resolve` (= absolutize) the result so relative paths from a
 *      legacy entry don't slip through.
 *   3. Pass through `path.normalize` so `foo/./bar` and `foo//bar` collapse,
 *      and separators on Windows get unified. Note: we intentionally KEEP
 *      the user's original drive-letter case on Windows (`C:\` stays `C:\`);
 *      uppercasing it would conflict with the file system's case-preserving
 *      behavior and confuse the `git worktree` cache key in `worktree.ts`.
 *   4. Strip a trailing separator unless the path is the root itself
 *      (`/`, `C:\`).
 *   5. Best-effort `fs.realpath` to resolve symlinks. On any error (missing
 *      path, permission denied, …) fall back to the resolved-but-unrealpathed
 *      string so a not-yet-existing path is still usable.
 */
export async function normalizePath(input: string): Promise<string> {
  const expanded = input.startsWith('~') ? path.join(os.homedir(), input.slice(1)) : input
  const absolute = path.resolve(expanded)
  const normalized = path.normalize(absolute)
  const trimmed = stripTrailingSeparator(normalized)
  try {
    return await fs.realpath(trimmed)
  } catch {
    return trimmed
  }
}

function isUserProjectsFile(value: unknown): value is UserProjectsFile {
  if (typeof value !== 'object' || value === null) return false
  const obj = value as Record<string, unknown>
  if (obj.version !== 1 || !Array.isArray(obj.projects)) return false
  // `hiddenPaths` is optional — accept its absence, but if present it must
  // be a string array. Reject other shapes so a corrupt write doesn't make
  // every sidebar entry vanish on next load.
  if (obj.hiddenPaths !== undefined) {
    if (!Array.isArray(obj.hiddenPaths)) return false
    if (obj.hiddenPaths.some((p) => typeof p !== 'string')) return false
  }
  return true
}

/**
 * Read the file. Returns an empty `{ version: 1, projects: [] }` if the file
 * doesn't exist OR if parsing fails (corrupt JSON). Logs the error in the
 * corrupt-parse case. Never throws.
 *
 * If the file's `version` is not `1`, logs a warning and returns the empty
 * default — future versions can add a migrator here without changing the
 * external contract.
 */
export async function readUserProjects(): Promise<UserProjectsFile> {
  const filePath = userProjectsPath()
  let raw: string
  try {
    raw = await fs.readFile(filePath, 'utf8')
  } catch (err) {
    // ENOENT — fresh install, no file yet. Any other error (EACCES, EIO)
    // we also degrade gracefully so the sidebar still loads.
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      console.warn(`[user-projects] failed to read ${filePath}:`, err)
    }
    return { ...EMPTY_FILE, projects: [] }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    console.warn(`[user-projects] corrupt JSON at ${filePath}:`, err)
    return { ...EMPTY_FILE, projects: [] }
  }

  if (!isUserProjectsFile(parsed)) {
    const version = (parsed as { version?: unknown })?.version
    console.warn(
      `[user-projects] unsupported schema (version=${String(version)}) at ${filePath}; treating as empty`
    )
    return { ...EMPTY_FILE, projects: [] }
  }

  return parsed
}

/**
 * Atomically write the file. Writes to `projects.json.tmp` first, then
 * renames over `projects.json`. Creates the userData directory if missing.
 *
 * `fs.rename` is atomic on the same filesystem on POSIX and Windows
 * (since Node 10+), so a crash mid-write leaves either the old file or the
 * new file — never a half-written one.
 */
export async function writeUserProjects(file: UserProjectsFile): Promise<void> {
  const filePath = userProjectsPath()
  const dir = path.dirname(filePath)
  const tmpPath = filePath + TMP_SUFFIX

  await fs.mkdir(dir, { recursive: true })
  // Pretty-print with 2-space indent so the file is human-readable when the
  // user inspects it. Cost is negligible at the sizes we expect (<1 MB even
  // with hundreds of projects).
  const body = JSON.stringify(file, null, 2) + '\n'
  await fs.writeFile(tmpPath, body, 'utf8')
  await fs.rename(tmpPath, filePath)
}

/** Whether the operator already pinned this folder. Pinning it again replaces its entry. */
export async function isPinnedFolder(folder: string): Promise<boolean> {
  const wanted = await normalizePath(folder)
  return (await readUserProjects()).projects.some((p) => p.path === wanted)
}

/**
 * Append-or-replace a project by `path`. The incoming `entry.path` is
 * normalized first; if a project with the same normalized path already
 * exists, it's replaced in place (preserving order). Otherwise the new
 * entry is appended. Returns the new full file content so the caller can
 * pipe it straight to the renderer.
 *
 * The whole `entry` is persisted verbatim (only `path` is normalized), so any
 * optional `agentAllowed` / git meta (`repoId` / `gitBranch` / `isMainWorktree`)
 * the caller supplies round-trips onto disk.
 */
function appVersionOrUndefined(): string | undefined {
  try {
    return app.getVersion()
  } catch {
    return undefined
  }
}

export async function addUserProject(entry: UserProject): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(entry.path)
    const normalizedEntry: UserProject = { ...entry, path: normalizedPath }

    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    const next: UserProjectsFile = {
      version: 1,
      projects:
        idx === -1
          ? [...file.projects, normalizedEntry]
          : file.projects.map((p, i) => (i === idx ? normalizedEntry : p)),
      // Adding a project explicitly = user wants to see it. Remove from the
      // hidden list if it was there (rare but possible: hide first, then
      // re-add via the dialog).
      hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
    }
    await writeUserProjects(next)
    return next
  }).then(async (next) => {
    // A folder that becomes known after boot (pinned, adopted, a fresh worktree) was not
    // in the boot copy pass: bring its legacy data dir across before anything reads it.
    // Outside the file lock — a big copy must not hold up other project writes — and
    // never throws.
    await migrateFolderDataDirLazily(entry.path, { appVersion: appVersionOrUndefined() })
    return next
  })
}

/**
 * BLOCK (or unblock) agents in a folder — the per-folder opt-out of the
 * free-by-default posture (`agentDenied`). Replaces the old
 * `setUserProjectAgentAllowed`, which wrote the allowlist flag the gate no longer
 * reads. The path is normalized before lookup. Idempotent — a no-op (and no write,
 * to avoid churning the mtime) when the path is not a tracked project OR already
 * carries the requested value. Returns the new (or unchanged) file so the caller
 * can refresh the renderer.
 *
 * If NO record exists, the folder is NOT auto-pinned: an unpinned folder is
 * already reachable by agents, so there would be nothing to unblock later — but it
 * is also not blockable without pinning it first, which is exactly what the UI does
 * (the toggle only appears on folders in the sidebar). A block on an unknown path
 * is therefore a silent no-op, mirroring the old setter's contract.
 *
 * Blocking is PREFIX-SCOPED at decision time (`isFolderDenied`): blocking a repo
 * also blocks its worktrees and any subdirectory, in one action.
 */
export async function setUserProjectAgentDenied(
  targetPath: string,
  denied: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) return file // not a tracked project — nothing to flag
    // T474 B6: a block ends every terminal write lease in the folder and below it, even when the
    // flag was already set — a lease must never survive to be revived by a later unblock.
    if (denied) {
      terminalLeases.revokeUnder(normalizedPath)
      browserLeases.revokeUnder(normalizedPath)
    }
    if ((file.projects[idx].agentDenied ?? false) === denied) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, agentDenied: denied } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Set (or reset) the display `alias` of a folder by `path` (T52 — rename). The
 * path is normalized before lookup. If NO `UserProject` exists for the path (an
 * auto-discovered folder), a record is CREATED so the alias survives a restart —
 * the same "renaming pins it" strategy the Hide flow uses for its hidden paths.
 *
 * A blank `alias` (empty / whitespace) RESETS the label to the folder's
 * basename — the display-alias derivation (`folder-alias.ts`) treats
 * `alias === basename` as "no custom override", so the folder falls back to the
 * basename (or its branch when auto-alias is on). Idempotent: a no-op (no write)
 * when the resolved alias already matches. Returns the new (or unchanged) file.
 */
export async function setUserProjectAlias(
  targetPath: string,
  alias: string
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const resolvedAlias = alias.trim() || path.basename(normalizedPath)

    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      // Auto-discovered folder: create a pinned record carrying the alias.
      const created: UserProject = {
        path: normalizedPath,
        alias: resolvedAlias,
        addedAt: new Date().toISOString(),
        worktrees: []
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        // Renaming = the user wants this folder visible; clear any hidden flag.
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    if (file.projects[idx].alias === resolvedAlias) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, alias: resolvedAlias } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Set (or reset) the `inheritAgentControl` birth-marker (T61/T72) on a worktree by
 * `path`.
 *
 * VESTIGIAL since the free-by-default reversal: the marker used to be the
 * load-bearing half of deriving a worktree's grant from its parent repo's, but
 * there is no allowlist to derive from any more — a worktree is reachable like any
 * other folder. It is still written (harmless provenance: "this worktree was born
 * inheriting") and the module is kept wired so a future guarded mode that re-derives
 * worktree scope gets it back for free. If NO record exists, one is CREATED so the
 * mark survives a restart, mirroring {@link setUserProjectAliasFromBranch} — and it
 * no longer stamps `agentAllowed: false` on that record, which under the old
 * fail-closed posture was the whole point and today would just leave a dead field on
 * disk. Idempotent: a no-op (no write) when the flag already matches.
 */
export async function setUserProjectInheritAgentControl(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      // Not yet pinned: create a record carrying only the birth-marker. No
      // `agentAllowed` — the field is deprecated and nothing reads it.
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        ...(enabled ? { inheritAgentControl: true } : {})
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        // Marking = the operator wants this worktree controllable; clear any hidden flag.
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    if ((file.projects[idx].inheritAgentControl ?? false) === enabled) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) =>
        i === idx ? { ...p, inheritAgentControl: enabled } : p
      ),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * T191: resolve the `bornFrom` edge for a freshly created worktree, applying
 * the two recording guards (D1 in the spec) — a missing edge is always
 * preferable to a wrong one:
 *
 *   (a) the requester is NOT the repo's main checkout (else every worktree
 *       would end up nesting under main);
 *   (b) the requester resolves to a KNOWN folder of the SAME repo, compared by
 *       `repoId` (the git common-dir realpath already probed for the new
 *       worktree).
 *
 * Returns the requester's normalized path when both guards pass, else
 * `undefined`. Never throws — a lookup failure just means no mother is
 * recorded, never a bad one.
 */
export async function resolveBornFrom(
  requesterPath: string,
  target: { repoId?: string }
): Promise<string | undefined> {
  if (!target.repoId) return undefined
  const normalizedRequester = await normalizePath(requesterPath)
  const file = await readUserProjects()
  const requester = file.projects.find((p) => p.path === normalizedRequester)
  if (!requester) return undefined // guard (b): not a known folder
  if (requester.isMainWorktree === true) return undefined // guard (a): main checkout
  if (requester.repoId !== target.repoId) return undefined // guard (b): different repo
  return normalizedRequester
}

/**
 * Set (or clear) the `bornFrom` lineage edge on a worktree by `path` — the
 * "Set parent folder" / "Clear parent folder" manual override (T191 D1's
 * retroactive path). Unlike {@link resolveBornFrom} (the birth-time guarded
 * path), this is an EXPLICIT human choice from the folder menu: no repo/main-
 * checkout guard applies here, only normalization. Pass `null` to clear. If NO
 * record exists (an auto-discovered folder), one is CREATED (mirrors
 * {@link setUserProjectAlias}) so the edge survives a restart. Idempotent — a
 * no-op (no write) when the value already matches. Returns the new (or
 * unchanged) file.
 */
export async function setUserProjectBornFrom(
  targetPath: string,
  bornFrom: string | null
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const normalizedBornFrom = bornFrom ? await normalizePath(bornFrom) : null
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      if (!normalizedBornFrom) return file // nothing to clear on a non-tracked folder
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        bornFrom: normalizedBornFrom
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    const current = file.projects[idx].bornFrom ?? null
    if (current === normalizedBornFrom) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => {
        if (i !== idx) return p
        if (!normalizedBornFrom) {
          const { bornFrom: _drop, ...rest } = p
          return rest
        }
        return { ...p, bornFrom: normalizedBornFrom }
      }),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * T191: sibling worktrees of the SAME repo (`repoId`) eligible as a manual
 * `bornFrom` target — the "Set parent folder" submenu's candidate list.
 * Excludes `excludePath` itself (a folder can't be its own mother). Returns
 * `{ path, alias }` pairs sorted by alias for a stable menu order.
 */
export async function listBornFromCandidates(
  repoId: string,
  excludePath: string
): Promise<Array<{ path: string; alias: string }>> {
  const file = await readUserProjects()
  const normalizedExclude = await normalizePath(excludePath)
  return file.projects
    .filter((p) => p.repoId === repoId && p.path !== normalizedExclude)
    .map((p) => ({ path: p.path, alias: p.alias }))
    .sort((a, b) => a.alias.localeCompare(b.alias))
}

/**
 * Read the per-project memory-location override (T89) for a checkout path, or
 * `undefined` when the project has none (⇒ follow the global default). The path
 * is normalized before lookup. Callers pass the repo's MAIN checkout path (a
 * worktree is resolved to its checkout upstream), so every worktree shares the
 * one override.
 */
export async function getUserProjectMemoryOverride(
  targetPath: string
): Promise<MemoryLocationConfig | undefined> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  return file.projects.find((p) => p.path === normalizedPath)?.memoryOverride
}

/**
 * Set (or clear) the per-project memory-location override (T89). Pass `null` to
 * REMOVE the override so the project falls back to the global default. If NO
 * record exists (an auto-discovered folder), one is CREATED (like
 * {@link setUserProjectAlias}) so the override survives a restart. Idempotent —
 * a no-op (no write) when the override already matches. Returns the new (or
 * unchanged) file.
 */
export async function setUserProjectMemoryOverride(
  targetPath: string,
  override: MemoryLocationConfig | null
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      if (!override) return file // nothing to clear on a non-tracked folder
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        memoryOverride: override
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    const current = file.projects[idx].memoryOverride
    const sameOverride =
      (!override && !current) ||
      (!!override && !!current && JSON.stringify(override) === JSON.stringify(current))
    if (sameOverride) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => {
        if (i !== idx) return p
        const { memoryOverride: _drop, ...rest } = p
        return override ? { ...rest, memoryOverride: override } : rest
      }),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Default for `autoOrganizeCards` (T106/D6) when no record — own or inherited
 * — carries an explicit value: auto-organize is ON. The opposite convention
 * from `agentAllowed` (fail-CLOSED) because this gates model behavior, not a
 * tool grant — see the field's own doc comment on {@link UserProject}.
 */
export const AUTO_ORGANIZE_DEFAULT = true

/**
 * Resolve the effective `autoOrganizeCards` value for `folder` (T106/D6): its
 * own explicit value if the project record carries one; else, when `folder`
 * is a canonical Harnu worktree (`<repo>/.claude/worktrees/<slug>`), its parent
 * repo's explicit value; else {@link AUTO_ORGANIZE_DEFAULT}. Pure string math
 * for the worktree check (no git probe) — mirrors the agent-control
 * inheritance path (`worktree-core.ts`) but with a `true` default instead of
 * fail-closed, since a draft card is cheap and reversible, not a grant.
 */
export async function getUserProjectAutoOrganize(targetPath: string): Promise<boolean> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  if (own?.autoOrganizeCards !== undefined) return own.autoOrganizeCards

  const parentRepo = canonicalWorktreeParentRepo(normalizedPath)
  if (parentRepo) {
    const normalizedParent = await normalizePath(parentRepo)
    const main = file.projects.find((p) => p.path === normalizedParent)
    if (main?.autoOrganizeCards !== undefined) return main.autoOrganizeCards
  }
  return AUTO_ORGANIZE_DEFAULT
}

/**
 * Resolve the effective WIP ceiling for `folder` (BUG-197, ADR-0021): its own
 * explicit value, else — for a canonical Harnu worktree — its parent repo's, else
 * {@link WIP_LIMIT}. Always clamped, so a hand-edited file cannot disable the brake.
 */
export async function getUserProjectWipLimit(targetPath: string): Promise<number> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  if (own?.wipLimit !== undefined) return clampWipLimit(own.wipLimit)

  const parentRepo = canonicalWorktreeParentRepo(normalizedPath)
  if (parentRepo) {
    const normalizedParent = await normalizePath(parentRepo)
    const main = file.projects.find((p) => p.path === normalizedParent)
    if (main?.wipLimit !== undefined) return clampWipLimit(main.wipLimit)
  }
  return WIP_LIMIT
}

/**
 * Set the per-repo WIP ceiling (BUG-197). The value is clamped. A canonical
 * Harnu worktree writes its PARENT repo's record (one board, one limit); if no
 * record exists one is created so the choice survives a restart. Idempotent —
 * no write when the stored value already matches.
 */
export async function setUserProjectWipLimit(
  targetPath: string,
  limit: number
): Promise<UserProjectsFile> {
  const value = clampWipLimit(limit)
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const requested = await normalizePath(targetPath)
    const parent = canonicalWorktreeParentRepo(requested)
    const normalizedPath = parent ? await normalizePath(parent) : requested
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        wipLimit: value
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    if (file.projects[idx].wipLimit === value) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, wipLimit: value } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * T5: whether cards of `targetPath`'s repo move to Review when their PR opens.
 * Its own explicit value, else its parent repo's (canonical worktree), else on.
 */
export async function getUserProjectReviewOnPrOpen(targetPath: string): Promise<boolean> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  if (typeof own?.reviewOnPrOpen === 'boolean') return own.reviewOnPrOpen

  const parentRepo = canonicalWorktreeParentRepo(normalizedPath)
  if (parentRepo) {
    const normalizedParent = await normalizePath(parentRepo)
    const main = file.projects.find((p) => p.path === normalizedParent)
    if (typeof main?.reviewOnPrOpen === 'boolean') return main.reviewOnPrOpen
  }
  return true
}

/**
 * T5: set the per-repo "Move cards to Review when a PR opens" switch. Like
 * {@link setUserProjectWipLimit}, a canonical worktree writes its PARENT's
 * record. On is the default, so switching on with no record writes nothing;
 * only an off creates one. Never touches `hiddenPaths`: a hidden checkout stays
 * hidden. Idempotent.
 */
export async function setUserProjectReviewOnPrOpen(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const requested = await normalizePath(targetPath)
    const parent = canonicalWorktreeParentRepo(requested)
    const normalizedPath = parent ? await normalizePath(parent) : requested
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      if (enabled) return file // on is the default: nothing to store
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        reviewOnPrOpen: enabled
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: file.hiddenPaths ?? []
      }
      await writeUserProjects(next)
      return next
    }
    if (file.projects[idx].reviewOnPrOpen === enabled) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, reviewOnPrOpen: enabled } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Whether Cleanup acts on a worktree's bound PR in `targetPath`'s repo: its own explicit value,
 * else its parent repo's (canonical worktree), else OFF.
 */
export async function getUserProjectCleanOnPrMerge(targetPath: string): Promise<boolean> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  if (typeof own?.cleanOnPrMerge === 'boolean') return own.cleanOnPrMerge

  const parentRepo = canonicalWorktreeParentRepo(normalizedPath)
  if (parentRepo) {
    const normalizedParent = await normalizePath(parentRepo)
    const main = file.projects.find((p) => p.path === normalizedParent)
    if (typeof main?.cleanOnPrMerge === 'boolean') return main.cleanOnPrMerge
  }
  return false
}

/**
 * Set the per-repo "Clean up worktrees when their PR merges or closes" switch. Like
 * {@link setUserProjectReviewOnPrOpen}, a canonical worktree writes its PARENT's record. Off is the
 * default, so switching off with no record writes nothing; only an on creates one. Never touches
 * `hiddenPaths`. Idempotent.
 */
export async function setUserProjectCleanOnPrMerge(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const requested = await normalizePath(targetPath)
    const parent = canonicalWorktreeParentRepo(requested)
    const normalizedPath = parent ? await normalizePath(parent) : requested
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      if (!enabled) return file // off is the default: nothing to store
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        cleanOnPrMerge: enabled
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: file.hiddenPaths ?? []
      }
      await writeUserProjects(next)
      return next
    }
    if (file.projects[idx].cleanOnPrMerge === enabled) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, cleanOnPrMerge: enabled } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/** `dir` and the folders above it up to its checkout's root; `dir` alone outside a checkout. */
function upToCheckoutRoot(dir: string): string[] {
  const chain: string[] = []
  for (let at = dir; ; at = path.dirname(at)) {
    chain.push(at)
    if (existsSync(path.join(at, '.git'))) return chain
    if (path.dirname(at) === at) return [dir]
  }
}

/**
 * The value a folder setting holds for `targetPath`: the folder's own or the nearest one above it in
 * the same checkout, else the main checkout's. A hook names the session's current folder, which a
 * `cd` moves below the folder it started in.
 */
export async function nearestFolderValue<T>(
  targetPath: string,
  valueOf: (dir: string) => T | undefined
): Promise<T | undefined> {
  const chain = upToCheckoutRoot(await normalizePath(targetPath))
  for (const dir of chain) {
    const own = valueOf(dir)
    if (own !== undefined) return own
  }
  const parentRepo = canonicalWorktreeParentRepo(chain[chain.length - 1])
  return parentRepo ? valueOf(await normalizePath(parentRepo)) : undefined
}

/**
 * Whether a session in `targetPath` is given the memory handoff: the value of the folder or of the
 * nearest one above it in the same checkout, else the main checkout's, else yes.
 */
export async function getUserProjectHandoffInjection(targetPath: string): Promise<boolean> {
  const file = await readUserProjects()
  const own = await nearestFolderValue(
    targetPath,
    (dir) => file.projects.find((p) => p.path === dir)?.handoffInjection
  )
  return own ?? true
}

/** Set the folder's own value, creating its record when it has none (the switch must survive). */
export async function setUserProjectHandoffInjection(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx !== -1 && file.projects[idx].handoffInjection === enabled) return file // unchanged
    const projects =
      idx === -1
        ? [
            ...file.projects,
            {
              path: normalizedPath,
              alias: path.basename(normalizedPath),
              addedAt: new Date().toISOString(),
              worktrees: [],
              handoffInjection: enabled
            }
          ]
        : file.projects.map((p, i) => (i === idx ? { ...p, handoffInjection: enabled } : p))
    const next: UserProjectsFile = {
      version: 1,
      projects,
      hiddenPaths:
        idx === -1
          ? (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
          : (file.hiddenPaths ?? [])
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Whether `targetPath`'s repository is consolidated (memory U3): its own explicit value, else its
 * parent repository's (canonical worktree), else OFF.
 */
export async function getUserProjectMemoryConsolidation(targetPath: string): Promise<boolean> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  if (typeof own?.memoryConsolidation === 'boolean') return own.memoryConsolidation

  const parentRepo = canonicalWorktreeParentRepo(normalizedPath)
  if (parentRepo) {
    const normalizedParent = await normalizePath(parentRepo)
    const main = file.projects.find((p) => p.path === normalizedParent)
    if (typeof main?.memoryConsolidation === 'boolean') return main.memoryConsolidation
  }
  return false
}

/**
 * Set the per-repository memory consolidation switch. A canonical worktree writes its PARENT's
 * record. Off is the default, so switching off with no record writes nothing. Idempotent.
 */
export async function setUserProjectMemoryConsolidation(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const requested = await normalizePath(targetPath)
    const parent = canonicalWorktreeParentRepo(requested)
    const normalizedPath = parent ? await normalizePath(parent) : requested
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1 ? !enabled : (file.projects[idx].memoryConsolidation ?? false) === enabled) {
      return file // unchanged
    }
    const projects =
      idx === -1
        ? [
            ...file.projects,
            {
              path: normalizedPath,
              alias: path.basename(normalizedPath),
              addedAt: new Date().toISOString(),
              worktrees: [],
              memoryConsolidation: enabled
            }
          ]
        : file.projects.map((p, i) => (i === idx ? { ...p, memoryConsolidation: enabled } : p))
    const next: UserProjectsFile = {
      version: 1,
      projects,
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Whether `targetPath`'s repository asks the operator before any memory page is written (memory
 * U3): its own explicit value, else its parent repository's (canonical worktree), else OFF.
 */
export async function getUserProjectMemoryApproval(targetPath: string): Promise<boolean> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  if (typeof own?.memoryApproval === 'boolean') return own.memoryApproval

  const parentRepo = canonicalWorktreeParentRepo(normalizedPath)
  if (parentRepo) {
    const normalizedParent = await normalizePath(parentRepo)
    const main = file.projects.find((p) => p.path === normalizedParent)
    if (typeof main?.memoryApproval === 'boolean') return main.memoryApproval
  }
  return false
}

/**
 * Set the per-repository memory approval switch. A canonical worktree writes its PARENT's record.
 * Off is the default, so switching off with no record writes nothing. Idempotent.
 */
export async function setUserProjectMemoryApproval(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const requested = await normalizePath(targetPath)
    const parent = canonicalWorktreeParentRepo(requested)
    const normalizedPath = parent ? await normalizePath(parent) : requested
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1 ? !enabled : (file.projects[idx].memoryApproval ?? false) === enabled) {
      return file // unchanged
    }
    const projects =
      idx === -1
        ? [
            ...file.projects,
            {
              path: normalizedPath,
              alias: path.basename(normalizedPath),
              addedAt: new Date().toISOString(),
              worktrees: [],
              memoryApproval: enabled
            }
          ]
        : file.projects.map((p, i) => (i === idx ? { ...p, memoryApproval: enabled } : p))
    const next: UserProjectsFile = {
      version: 1,
      projects,
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Set the `autoOrganizeCards` flag (T106/D6) on a project by `path` — always
 * the folder the user right-clicked, never resolved to a parent repo (the
 * toggle is per-repo/folder; a linked worktree doesn't offer this entry at
 * all, see `FolderMenu.vue`). If NO record exists (auto-discovered folder),
 * one is CREATED (like {@link setUserProjectAliasFromBranch}) so the opt-out
 * survives a restart. Idempotent — a no-op (no write) when the OWN explicit
 * value already matches (inherited values are never compared here). Returns
 * the new (or unchanged) file.
 */
export async function setUserProjectAutoOrganize(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        autoOrganizeCards: enabled
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    if (file.projects[idx].autoOrganizeCards === enabled) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, autoOrganizeCards: enabled } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Resolve the `orchestratorDefault` flag (T344) for `targetPath` — its own
 * explicit value, else `false`. EXACT-PATH ONLY: unlike
 * {@link getUserProjectAutoOrganize}, this never consults
 * `canonicalWorktreeParentRepo` — a linked worktree of an armed repo is NOT
 * itself armed (AC-5; see the field's own doc comment on {@link UserProject}).
 */
export async function getUserProjectOrchestratorDefault(targetPath: string): Promise<boolean> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  return own?.orchestratorDefault ?? false
}

/**
 * Set the `orchestratorDefault` flag (T344) on a project by `path` — always
 * the folder the user right-clicked, never resolved to a parent repo (AC-5:
 * per exact folder, no propagation to worktrees). If NO record exists (an
 * auto-discovered folder), one is CREATED — same contract as
 * {@link setUserProjectAutoOrganize} — so the toggle survives a restart.
 * Idempotent: no write when the value already matches. Returns the new (or
 * unchanged) file.
 */
export async function setUserProjectOrchestratorDefault(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        orchestratorDefault: enabled
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    if (file.projects[idx].orchestratorDefault === enabled) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) =>
        i === idx ? { ...p, orchestratorDefault: enabled } : p
      ),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Resolve the `agentTerminalRead` flag (T481) for `targetPath` — its own explicit value, else
 * `false`. EXACT-PATH ONLY (see the field's doc comment on {@link UserProject}).
 */
export async function getUserProjectTerminalRead(targetPath: string): Promise<boolean> {
  return (await terminalReadOptIns(await readUserProjects(), [targetPath])).has(targetPath)
}

/**
 * Which of `folders` have the operator's terminal-read opt-in on (T481). Both sides go through
 * {@link normalizePath}, so a symlinked or `~`-spelled folder still matches its record; the
 * returned set holds the folders EXACTLY as the caller spelled them. Exact path only — no
 * worktree inheritance.
 */
export async function terminalReadOptIns(
  file: UserProjectsFile,
  folders: readonly string[]
): Promise<Set<string>> {
  const on = new Set(file.projects.filter((p) => p.agentTerminalRead === true).map((p) => p.path))
  const out = new Set<string>()
  if (on.size === 0) return out
  for (const folder of folders) {
    if (on.has(await normalizePath(folder))) out.add(folder)
  }
  return out
}

/**
 * Set the `agentTerminalRead` flag (T481) on a project by `path` — always the folder the user
 * right-clicked, never resolved to a parent repo (per exact folder, no propagation to
 * worktrees). If NO record exists (an auto-discovered folder) one is CREATED, same contract as
 * {@link setUserProjectOrchestratorDefault}, so the opt-in survives a restart. Idempotent: no
 * write when the value already matches. Returns the new (or unchanged) file.
 */
export async function setUserProjectTerminalRead(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    // T484 F5: closing the read door ends the write leases behind it, so turning it back on
    // can never revive an approval the operator gave before they changed their mind.
    if (!enabled) terminalLeases.revokeFolder(normalizedPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        agentTerminalRead: enabled
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    if ((file.projects[idx].agentTerminalRead ?? false) === enabled) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, agentTerminalRead: enabled } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Which of `folders` have the operator's browser-read opt-in on (T571). Same matching as
 * {@link terminalReadOptIns}: both sides go through {@link normalizePath}, the returned set holds the folders
 * EXACTLY as the caller spelled them, exact path only.
 */
export async function browserReadOptIns(
  file: UserProjectsFile,
  folders: readonly string[]
): Promise<Set<string>> {
  const on = new Set(file.projects.filter((p) => p.agentBrowserRead === true).map((p) => p.path))
  const out = new Set<string>()
  if (on.size === 0) return out
  for (const folder of folders) {
    if (on.has(await normalizePath(folder))) out.add(folder)
  }
  return out
}

/**
 * Set the browser-read opt-in on a project by `path` (T571), the folder the user right-clicked. Creates the record
 * of an auto-discovered folder, like {@link setUserProjectTerminalRead}. Turning it OFF ends every browser lease in
 * the folder, because a lease on an operator pane rides on the opt-in.
 */
export async function setUserProjectBrowserRead(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    if (!enabled) browserLeases.revokeFolder(normalizedPath)
    return setBrowserField(
      file,
      normalizedPath,
      { agentBrowserRead: enabled },
      (p) => (p.agentBrowserRead ?? false) === enabled
    )
  })
}

/** The trusted dev hosts of `folder` (T571), cleaned; `[]` when none. Exact path only. */
export async function browserTrustedHostsFor(
  file: UserProjectsFile,
  folder: string
): Promise<string[]> {
  const normalized = await normalizePath(folder)
  const rec = file.projects.find((p) => p.path === normalized)
  return rec ? sanitizeTrustedHosts(rec.browserTrustedHosts) : []
}

/** Replace the trusted dev hosts of a folder (T571). The caller validated; the list is cleaned again here. */
export async function setUserProjectBrowserTrustedHosts(
  targetPath: string,
  hosts: readonly string[]
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const clean = sanitizeTrustedHosts(hosts).slice(0, MAX_TRUSTED_HOSTS)
    return setBrowserField(file, normalizedPath, { browserTrustedHosts: clean }, (p) => {
      const cur = sanitizeTrustedHosts(p.browserTrustedHosts)
      return cur.length === clean.length && cur.every((h, i) => h === clean[i])
    })
  })
}

/** Shared write of one browser field: create the record of an auto-discovered folder, skip an unchanged write. */
async function setBrowserField(
  file: UserProjectsFile,
  normalizedPath: string,
  patch: Partial<UserProject>,
  unchanged: (p: UserProject) => boolean
): Promise<UserProjectsFile> {
  const idx = file.projects.findIndex((p) => p.path === normalizedPath)
  if (idx === -1) {
    const created: UserProject = {
      path: normalizedPath,
      alias: path.basename(normalizedPath),
      addedAt: new Date().toISOString(),
      worktrees: [],
      ...patch
    }
    const next: UserProjectsFile = {
      version: 1,
      projects: [...file.projects, created],
      hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
    }
    await writeUserProjects(next)
    return next
  }
  if (unchanged(file.projects[idx]!)) return file
  const next: UserProjectsFile = {
    version: 1,
    projects: file.projects.map((p, i) => (i === idx ? { ...p, ...patch } : p)),
    hiddenPaths: file.hiddenPaths ?? []
  }
  await writeUserProjects(next)
  return next
}

/**
 * The per-folder BUNDLED-skill overrides for `targetPath` (T217), or `{}` when the
 * folder has no record or no overrides. Tri-state by ABSENCE: a key that is not
 * here inherits the global value — this function deliberately does NOT merge the
 * global map in, so `resolveSkillEnabled` can still tell "unset" from "explicitly
 * false" (which is what lets a folder turn OFF a globally-ON skill).
 *
 * Keyed by the record's own `path`: unlike `autoOrganizeCards`, a worktree does NOT
 * inherit its parent repo's overrides. A worktree is a branch of work with its own
 * purpose, and silently importing the repo's skill set would surprise the operator
 * on exactly the surface T217 exists to make visible.
 */
export async function getUserProjectSkills(targetPath: string): Promise<Record<string, boolean>> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  return own?.skills ?? {}
}

/** T2: the doc-reader threshold for `targetPath`, or `null` when the folder uses the default. */
export async function getUserProjectDocReaderMinLines(targetPath: string): Promise<number | null> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const own = file.projects.find((p) => p.path === normalizedPath)
  return own?.docReaderMinLines === undefined ? null : clampMinLines(own.docReaderMinLines)
}

/**
 * T2: set (a number, clamped) or clear (`null`) the doc-reader threshold for one folder. Creates
 * the record when there is none, like {@link setUserProjectSkill}. Idempotent.
 */
export async function setUserProjectDocReaderMinLines(
  targetPath: string,
  minLines: number | null
): Promise<UserProjectsFile> {
  const value = minLines === null ? undefined : clampMinLines(minLines)
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      if (value === undefined) return file
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        docReaderMinLines: value
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    if (file.projects[idx].docReaderMinLines === value) return file
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => {
        if (i !== idx) return p
        const { docReaderMinLines: _drop, ...rest } = p
        return value === undefined ? rest : { ...rest, docReaderMinLines: value }
      }),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Set (or CLEAR) one per-folder bundled-skill override (T217). `enabled: undefined`
 * removes the key, which restores inheritance from the global toggle — that is the
 * "Default" pill in the pane's scope switch, not a synonym for `false`.
 *
 * If NO record exists (an auto-discovered folder), one is CREATED — same contract as
 * {@link setUserProjectAutoOrganize} — so the override survives a restart. Idempotent:
 * no write when the value already matches. Returns the new (or unchanged) file.
 */
export async function setUserProjectSkill(
  targetPath: string,
  skill: string,
  enabled: boolean | undefined
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)

    /** Apply the set/clear to a skills map, returning `undefined` when it empties. */
    const next = (
      prev: Record<string, boolean> | undefined
    ): Record<string, boolean> | undefined => {
      const out = { ...(prev ?? {}) }
      if (enabled === undefined) delete out[skill]
      else out[skill] = enabled
      return Object.keys(out).length ? out : undefined
    }

    if (idx === -1) {
      if (enabled === undefined) return file // nothing to clear on a folder we don't track
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        skills: { [skill]: enabled }
      }
      const created_file: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(created_file)
      return created_file
    }

    if (file.projects[idx].skills?.[skill] === enabled) return file // unchanged
    const updated: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, skills: next(p.skills) } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(updated)
    return updated
  })
}

/**
 * Whether agents may act in the folder at `targetPath` — i.e. it is NOT explicitly
 * blocked. Free-by-default: a non-tracked path, or one with no `agentDenied` flag,
 * returns `true`. The path is normalized before lookup.
 *
 * NOTE this checks the record's OWN flag only; it does not walk ancestors the way
 * the gate's `isFolderDenied` does (a subdirectory of a blocked repo is denied at
 * decision time even though this returns `true` for it). Callers here only ask about
 * a folder they are pinning/creating, so the exact-record answer is the right one.
 */
export async function isUserProjectAgentAllowed(targetPath: string): Promise<boolean> {
  const file = await readUserProjects()
  const normalizedPath = await normalizePath(targetPath)
  const project = file.projects.find((p) => p.path === normalizedPath)
  return project?.agentDenied !== true
}

/**
 * Set the `aliasFromBranch` flag (T52 auto-alias) on a project by `path`. If NO
 * record exists (auto-discovered folder), one is CREATED (like
 * {@link setUserProjectAlias}) so the opt-in survives a restart. Idempotent —
 * a no-op (no write) when the flag already matches. Returns the new (or
 * unchanged) file.
 */
export async function setUserProjectAliasFromBranch(
  targetPath: string,
  enabled: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) {
      const created: UserProject = {
        path: normalizedPath,
        alias: path.basename(normalizedPath),
        addedAt: new Date().toISOString(),
        worktrees: [],
        aliasFromBranch: enabled
      }
      const next: UserProjectsFile = {
        version: 1,
        projects: [...file.projects, created],
        hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
      }
      await writeUserProjects(next)
      return next
    }
    if ((file.projects[idx].aliasFromBranch ?? false) === enabled) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, aliasFromBranch: enabled } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Set the `companionActive` flag (T389 P1W4 per-folder ramp) on a pinned project by `path`.
 * Normalizes the path and only writes if the flag changes.
 */
export async function setCompanionActive(
  targetPath: string,
  on: boolean
): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const idx = file.projects.findIndex((p) => p.path === normalizedPath)
    if (idx === -1) return file // not a tracked project — nothing to flag
    if ((file.projects[idx].companionActive ?? false) === on) return file // unchanged
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects.map((p, i) => (i === idx ? { ...p, companionActive: on } : p)),
      hiddenPaths: file.hiddenPaths ?? []
    }
    await writeUserProjects(next)
    return next
  })
}

/** The normalized paths of pinned folders on the Harnu mod ramp (T389 P1W4). */
export async function companionActivePaths(): Promise<string[]> {
  const file = await readUserProjects()
  return file.projects.filter((p) => p.companionActive === true).map((p) => p.path)
}

/**
 * Mark `path` as hidden from the sidebar. Idempotent — adding an
 * already-hidden path is a no-op (still returns the current file so the
 * renderer can refresh state). The path is normalized before comparison so
 * `~/foo` and `/home/u/foo` are treated as the same target.
 *
 * Hidden state is independent of `projects[]` membership: an auto-discovered
 * project (not in `projects[]`) can be hidden too, and the user can unhide
 * it later without ever explicitly adding it.
 */
export async function hideUserProject(targetPath: string): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const current = file.hiddenPaths ?? []
    if (current.includes(normalizedPath)) {
      // Already hidden — return the file unchanged. Skip the disk write so we
      // don't churn the mtime.
      return { ...file, hiddenPaths: current }
    }
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects,
      hiddenPaths: [...current, normalizedPath]
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Like {@link readUserProjects}, but for a read that is the BASE OF A WRITE: only a missing file
 * (first run) reads as empty. An unreadable, corrupt or unsupported-schema file throws, so the
 * caller never rewrites `projects.json` from an empty picture and drops the pinned list.
 */
async function readUserProjectsForUpdate(): Promise<UserProjectsFile> {
  const filePath = userProjectsPath()
  let raw: string
  try {
    raw = await fs.readFile(filePath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...EMPTY_FILE, projects: [] }
    throw new Error(`cannot read ${filePath}: ${err instanceof Error ? err.message : String(err)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(
      `corrupt JSON at ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  if (!isUserProjectsFile(parsed)) {
    throw new Error(`unsupported schema at ${filePath}`)
  }
  return parsed
}

/** The full hidden list after a write that changed it. */
export interface HiddenPathsChange {
  hiddenPaths: string[]
}

const hiddenListeners = new Set<(change: HiddenPathsChange) => void>()

const folderRemovedListeners = new Set<(path: string) => void>()

/**
 * Subscribe to folders that were REMOVED (not merely hidden): a project unpinned through
 * {@link removeUserProject}, and a ghost reconciled by {@link removeGhostFolder}. Returns the
 * unsubscribe. A listener that throws never breaks the removal.
 */
export function onFolderRemoved(listener: (path: string) => void): () => void {
  folderRemovedListeners.add(listener)
  return () => {
    folderRemovedListeners.delete(listener)
  }
}

function announceFolderRemoved(removedPath: string): void {
  for (const listener of [...folderRemovedListeners]) {
    try {
      listener(removedPath)
    } catch (err) {
      console.error('[user-projects] folder-removed listener threw', err)
    }
  }
}

/**
 * Subscribe to hidden-list changes made through {@link transactHiddenPaths} (the `hide_folder`
 * verb). The sidebar's own `hideUserProject` / `unhideUserProject` do NOT notify: the renderer
 * already mirrors their IPC response. Returns the unsubscribe function.
 */
export function onHiddenPathsChanged(listener: (change: HiddenPathsChange) => void): () => void {
  hiddenListeners.add(listener)
  return () => {
    hiddenListeners.delete(listener)
  }
}

/** What a {@link transactHiddenPaths} decider returns: the edits plus whatever it wants handed back. */
export interface HiddenPathsDecision<T> {
  /** Normalized paths to add to the hidden list. */
  toHide: string[]
  /** Normalized paths to drop from the hidden list. */
  toShow: string[]
  result: T
}

/**
 * Decide and apply a batch of hide / unhide edits as ONE step of the same write queue
 * `hideUserProject` / `unhideUserProject` use. `decide` runs INSIDE the lock, on the
 * `projects.json` just read, so every outcome it reports describes the state the write is about to
 * change, never a snapshot taken before the queue (BUG-254). The file is written (same atomic tmp +
 * rename) only when the list changed; a failed write rejects with nothing changed and nothing
 * announced. Listeners hear the full new list after a write that changed it.
 */
export async function transactHiddenPaths<T>(
  decide: (state: {
    hidden: ReadonlySet<string>
    projects: readonly UserProject[]
  }) => Promise<HiddenPathsDecision<T>>
): Promise<{ result: T; changed: boolean; hiddenPaths: string[] }> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjectsForUpdate()
    const current = file.hiddenPaths ?? []
    const decision = await decide({ hidden: new Set(current), projects: file.projects })
    const dropped = new Set(decision.toShow)
    const next = current.filter((p) => !dropped.has(p))
    for (const p of decision.toHide) if (!next.includes(p)) next.push(p)
    const changed = next.length !== current.length || next.some((p, i) => p !== current[i])
    if (!changed) return { result: decision.result, changed: false, hiddenPaths: current }
    await writeUserProjects({ version: 1, projects: file.projects, hiddenPaths: next })
    for (const listener of [...hiddenListeners]) {
      try {
        listener({ hiddenPaths: [...next] })
      } catch (err) {
        console.warn('[user-projects] hidden-paths listener threw:', err)
      }
    }
    return { result: decision.result, changed: true, hiddenPaths: next }
  })
}

/**
 * Remove `path` from the hidden list. Idempotent — unhiding a path that
 * isn't hidden is a no-op (still returns the current file).
 */
export async function unhideUserProject(targetPath: string): Promise<UserProjectsFile> {
  return withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)
    const current = file.hiddenPaths ?? []
    const filtered = current.filter((p) => p !== normalizedPath)
    if (filtered.length === current.length) {
      // Nothing to remove.
      return { ...file, hiddenPaths: current }
    }
    const next: UserProjectsFile = {
      version: 1,
      projects: file.projects,
      hiddenPaths: filtered
    }
    await writeUserProjects(next)
    return next
  })
}

/**
 * Remove a project by `path`. Idempotent — no-op (and no write) if the
 * normalized path is not present. Returns the new (or unchanged) file.
 */
export async function removeUserProject(
  targetPath: string,
  opts: { keepTabLayouts?: boolean } = {}
): Promise<UserProjectsFile> {
  const { next, removedProject } = await withFileLock(userProjectsPath(), async () => {
    const file = await readUserProjects()
    const normalizedPath = await normalizePath(targetPath)

    // Capture the removed project's worktrees BEFORE filtering so we
    // can cascade-delete helpers entries for each one.
    const removedProject = file.projects.find((p) => p.path === normalizedPath)
    const filtered = file.projects.filter((p) => p.path !== normalizedPath)

    if (filtered.length === file.projects.length) {
      // Nothing changed — skip the write to avoid touching mtime needlessly.
      return { next: file, removedProject: undefined }
    }
    // Remove from hiddenPaths too — a removed project shouldn't keep
    // dangling hidden state. If Claude later re-discovers the same path it
    // will start visible, which matches "I deleted this folder, I'm done
    // with it" intent.
    const next: UserProjectsFile = {
      version: 1,
      projects: filtered,
      hiddenPaths: (file.hiddenPaths ?? []).filter((p) => p !== normalizedPath)
    }
    await writeUserProjects(next)
    return { next, removedProject }
  })

  if (!removedProject) return next

  announceFolderRemoved(removedProject.path)
  for (const wt of removedProject.worktrees) announceFolderRemoved(wt.path)

  // T474: the folder's read opt-in went with it, and a write lease rides on that opt-in. Ending
  // the leases here means removing the folder, re-adding it and opting in again cannot revive an
  // approval the operator gave before they removed it.
  terminalLeases.revokeFolder(removedProject.path)
  browserLeases.revokeFolder(removedProject.path)

  // Cascade: helpers entries for this project's root path AND each of
  // its worktrees must also go. Best-effort — failures here are logged
  // but do not roll back the project removal (the user already saw the
  // sidebar update; we don't want a transient FS error to flicker the
  // project back in).
  const pathsToScrub = [removedProject.path]
  for (const wt of removedProject.worktrees) {
    pathsToScrub.push(wt.path)
  }
  for (const p of pathsToScrub) {
    try {
      await removeHelpersForWorktree(p)
    } catch (err) {
      console.warn(`[user-projects] cascade helpers cleanup failed for ${p}:`, err)
    }
  }
  // Tabs shell S-1: the tab layouts of the folder and its worktrees go too (ADR 0027).
  if (!opts.keepTabLayouts) dropTabLayouts(pathsToScrub)

  return next
}

/** Best-effort: a failure is logged and never rolls a removal back. */
function dropTabLayouts(paths: readonly string[]): void {
  try {
    removeTabLayouts(paths)
  } catch (err) {
    console.warn('[user-projects] cascade tab layouts cleanup failed:', err)
  }
}

/**
 * Whether a missing folder is a shelved worktree (or inside one), in any spelling of either path: gone on purpose
 * and restored on demand, so its row and its tab layout stay. A shelved list that cannot be read answers yes, so a
 * damaged file never costs a row or a layout.
 */
export async function isShelvedOnPurpose(folder: string): Promise<boolean> {
  return shelvedOrUnreadable(await readShelvedLookup(), folder)
}

/** One read of the shelved list, or null when it is there but cannot be read. */
async function readShelvedLookup(): Promise<ShelvedLookup | null> {
  try {
    return shelvedLookup(
      await readShelvedForUpdate(path.join(app.getPath('userData'), SHELVED_FILE))
    )
  } catch {
    return null
  }
}

const shelvedOrUnreadable = async (
  shelved: ShelvedLookup | null,
  folder: string
): Promise<boolean> => (shelved ? shelved.covers(folder) : true)

/** Success shape returned by {@link removeGhostFolder}. */
export interface RemoveGhostFolderSuccess {
  ok: true
  removed: { path: string; unpinned: boolean; sessionsDropped: number }
}

/** Refusal shape returned by {@link removeGhostFolder}. */
export interface RemoveGhostFolderFailure {
  ok: false
  error: 'DIRECTORY_STILL_EXISTS' | 'FOLDER_UNKNOWN'
}

export type RemoveGhostFolderResult = RemoveGhostFolderSuccess | RemoveGhostFolderFailure

/**
 * BUG-56 — the single cleanup function reused by Reaper's `sidebar-detach`
 * step, manual `removeWorktree()`, and the `remove_folder` MCP verb (PRD D1).
 *
 * ONLY proceeds when `!existsSync(targetPath)` (PRD D2, the safety
 * guardrail): this function can clean up Harnu's own bookkeeping of a
 * directory that's already gone, but it never touches disk or git state, and
 * it never hides a folder whose data is still reachable. Refuses with
 * `DIRECTORY_STILL_EXISTS` otherwise, and with `FOLDER_UNKNOWN` when the path
 * is neither pinned/hidden in `projects.json` NOR known via live session
 * transcripts (`scanFolders`) — nothing to clean up.
 *
 * On success: unpins + unhides the path (whichever applied) and emits
 * `folders:removed` on `getWindow()`'s window (PRD D4) so the renderer's
 * `onFolderRemoved` handler drops the folder + its sessions from the live
 * model without an app restart. `sessionsDropped` is a best-effort count from
 * the same `scanFolders` read used for the `FOLDER_UNKNOWN` check.
 */
export async function removeGhostFolder(
  getWindow: () => BrowserWindow | null,
  targetPath: string
): Promise<RemoveGhostFolderResult> {
  const normalizedPath = await normalizePath(targetPath)
  if (existsSync(normalizedPath)) {
    return { ok: false, error: 'DIRECTORY_STILL_EXISTS' }
  }
  return reconcileGhost(
    getWindow,
    normalizedPath,
    await readUserProjects(),
    await scanFolders(),
    await readShelvedLookup()
  )
}

/**
 * The reconcile of one already-normalized, already-missing path against a snapshot of the pinned
 * file, of the known folders and of the shelved list (null: unreadable). Split out so a tree of
 * ghosts reads each once, not once per row.
 */
async function reconcileGhost(
  getWindow: () => BrowserWindow | null,
  normalizedPath: string,
  file: UserProjectsFile,
  known: Awaited<ReturnType<typeof scanFolders>>,
  shelved: ShelvedLookup | null
): Promise<RemoveGhostFolderResult> {
  const wasPinned = file.projects.some((p) => p.path === normalizedPath)
  const wasHidden = (file.hiddenPaths ?? []).includes(normalizedPath)
  const knownEntry = known.find((f) => f.path === normalizedPath)
  const sessionsDropped = knownEntry?.sessions.length ?? 0

  if (!wasPinned && !wasHidden && !knownEntry) {
    return { ok: false, error: 'FOLDER_UNKNOWN' }
  }

  // Tabs shell S-1: a gone folder's tab layout goes with it, unless it is a shelved worktree.
  const keepTabLayouts = await shelvedOrUnreadable(shelved, normalizedPath)
  if (wasPinned) await removeUserProject(normalizedPath, { keepTabLayouts })
  if (wasHidden) await unhideUserProject(normalizedPath)
  if (!keepTabLayouts) dropTabLayouts([normalizedPath])

  announceFolderRemoved(normalizedPath)

  const win = getWindow()
  if (win && !win.isDestroyed()) {
    win.webContents.send('folders:removed', { path: normalizedPath })
  }

  return {
    ok: true,
    removed: { path: normalizedPath, unpinned: wasPinned, sessionsDropped }
  }
}

/** True when `child` is `parent` or lies under it, by path segment (a sibling `parent-x` is not). */
function isPathInside(child: string, parent: string): boolean {
  return (
    child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep)
  )
}

/**
 * The one door every removal path uses to tell the sidebar a worktree is gone: the engine's
 * sidebar-detach step and the sidebar's own Remove both end here (unit D, AC-D2), so neither can
 * leave a subfolder ghost behind. Never throws on a refused candidate.
 */
export async function detachFromSidebar(
  getWindow: () => BrowserWindow | null,
  removedPath: string,
  opts: {
    /**
     * Whether the folder was really there right before the removal. A plain `git worktree remove` of a
     * directory somebody had already deleted exits 0, and that is not a removal by Harnu: pass false and
     * nothing is recorded. Absent means yes (the engine only detaches after it trashed the folder).
     */
    existedBefore?: boolean
  } = {}
): Promise<void> {
  // Harnu's own record that this folder is gone (proof for the orphan-transcript listing): only when it
  // was there before and is missing now, in both spellings (transcripts name it as the session saw it).
  if (opts.existedBefore !== false) {
    for (const spelling of await spellingsOf(removedPath)) {
      if ((await fsPathExistence(spelling)) === 'missing') await recordRemovedFolder(spelling)
    }
  }
  await removeGhostFoldersUnder(getWindow, removedPath)
}

/**
 * Reconciles a removed folder AND every gone folder under it (unit D, AC-D2). A session started
 * in a subfolder (`WT/api`, `WT/.claude/worktrees/x`) is its own path-keyed folder, pinned, hidden
 * or known only from its transcripts, so reconciling the worktree's own path alone left those as
 * ghost rows. Each candidate goes through {@link removeGhostFolder}, so one that still exists on
 * disk is never touched. Returns what was actually removed; never throws on a refused candidate.
 *
 * A shelved worktree inside the removed folder is not gone with it (AC-17): its rows, and those of
 * folders in it, stay. While the shelved list cannot be read any row under the folder may be one, so
 * only the folder itself is reconciled.
 */
export async function removeGhostFoldersUnder(
  getWindow: () => BrowserWindow | null,
  rootPath: string
): Promise<RemoveGhostFolderSuccess['removed'][]> {
  const roots = await spellingsOf(rootPath)
  const file = await readUserProjects()
  const known = await scanFolders()
  const shelved = await readShelvedLookup()
  const kept = shelved ? await shelvedRootsInside(shelved, roots) : []
  // A row matches when any spelling of it lies under any spelling of the root: a row stored through
  // a link and a root given by its real path (or the other way round) are the same folder.
  const candidates = new Set<string>(roots)
  const stored = [
    ...file.projects.map((p) => p.path),
    ...(file.hiddenPaths ?? []),
    ...known.map((f) => f.path)
  ]
  for (const c of new Set(stored)) {
    const forms = await spellingsOf(c)
    if (!forms.some((f) => roots.some((r) => isPathInside(f, r)))) continue
    const isRoot = forms.some((f) => roots.includes(f))
    if (!isRoot && (!shelved || insideAny(forms, kept))) continue
    candidates.add(c)
  }
  const removed: RemoveGhostFolderSuccess['removed'][] = []
  for (const candidate of candidates) {
    const normalized = await normalizePath(candidate)
    if (existsSync(normalized)) continue
    const result = await reconcileGhost(getWindow, normalized, file, known, shelved)
    if (result.ok) removed.push(result.removed)
  }
  return removed
}
