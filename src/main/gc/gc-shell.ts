// Real ops for the worktree cleanup pipeline (design: workspace-gc §4). `createGcOps` is a
// thin factory over injected dependencies, so the reprobe and the failure mapping are
// unit-tested in tests/gc-shell.test.ts with fakes. Only `defaultGcShellDeps` touches the
// real modules, and it loads them lazily so importing this file never pulls in electron.

import type { BrowserWindow } from 'electron'
import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, resolve as resolveLexically } from 'node:path'
import {
  GcStepError,
  isMainCheckoutByPath,
  type CleanGitOptions,
  type CleanGitOutcome,
  type GcOps,
  type GcStep
} from './pipeline-core'
import { remoteDeleteRefusal, type RemoteFacts, type RemotePolicy } from './gc-remote-delete'
import {
  AS_GIVEN,
  botCode,
  canonicalPathKey,
  canonicalPathSpelling,
  containerFolderPaths,
  containerFolders,
  relatesTo,
  type CanonicalPath,
  type SessionPresence,
  type WorktreeBundle
} from './bundle-core'
import { botsBeyond } from './gc-bot-facts'
import type { BotsNow } from './gc-bots'
import { gitOperationOf } from './gc-operation'
import { cleanItem, type CleanStepId, type ExecutorDeps } from '../reaper/executor-core'
import { dehydrateItem, type DehydrateDeps } from '../reaper/dehydrate-core'
import {
  groupStacks,
  isHolding,
  isInside,
  type InspectedContainer,
  type StackGroup
} from '../containers/containers-core'
import type { DockerBatchResult } from '../containers/containers-actions'

export interface GcShellDeps {
  executor: ExecutorDeps
  /**
   * Whether this run may delete a remote branch at all (AC-D5). Only an operator's own clean sets
   * it (`withActor`); absent means no, so the autopilot cannot reach a remote by any path.
   */
  allowRemoteDelete?: boolean
  /** The Reaper's remote-delete protections, read when a clean asks for it (never cached). */
  remotePolicy?(): Promise<RemotePolicy>
  /** What the remote holds of a branch right now (never cached); absent means nothing was verified. */
  remoteFacts?(b: WorktreeBundle): Promise<RemoteFacts>
  dehydrate: DehydrateDeps
  docker: {
    stop(ids: string[]): Promise<DockerBatchResult>
    removeContainers(ids: string[]): Promise<DockerBatchResult>
    removeVolumes(names: string[]): Promise<DockerBatchResult>
  }
  /**
   * Fresh listing for resolving stack ids to container ids and for the reprobe. Resolves
   * `{ stacks: [] }` only when nothing can be running (the docker CLI is not installed).
   * Rejects with {@link DockerUnavailableError} when the daemon is down or unreachable, and
   * with any other error when the listing failed: neither may read as "no stacks".
   */
  listStacks(): Promise<{ stacks: StackGroup[] }>
  /** Presence of a session in a folder, from the same sets the Reaper reads. */
  presenceOf(path: string): Promise<SessionPresence>
  /** The commit checked out in a folder now, or null when there is none. */
  headOf(path: string): Promise<string | null>
  /**
   * Whether the bundle is keep, neverClean or the main checkout NOW, not at the scan: a
   * worktree marked Keep after the scan must not be cleaned. The reprobe asks it first.
   */
  isProtectedNow(b: WorktreeBundle): boolean | Promise<boolean>
  /**
   * The real path of a folder (symlinks resolved), or null when it cannot be read. Every
   * path the reprobe and the recheck compare goes through it first, so a stack or session
   * reached through a symlink is attributed where it really runs.
   */
  realpath(p: string): Promise<string | null>
  /**
   * Every worktree git has registered for a repo now (`git worktree list --porcelain`), the
   * main checkout included. Rejects when git fails: a listing that cannot be read is never
   * "no worktrees". The reprobe and the recheck refuse a bundle with one nested inside it.
   */
  listWorktrees(repoPath: string): Promise<string[]>
  /**
   * Every `.git` entry under a worktree but its own root one ({@link findForeignCheckouts}):
   * a worktree of another repo or a plain clone inside it, which `listWorktrees` cannot see.
   * Rejects when the walk cannot read a folder. The reprobe and the recheck refuse on any.
   */
  findForeignCheckouts(path: string): Promise<string[]>
  /**
   * The rebase or bisect in progress in a worktree, or null. Optional: the scan already recorded
   * what it saw (`bundle.operation`), and this looks again right before the clean.
   */
  operationOf?(path: string): Promise<'rebase' | 'bisect' | 'am' | null>
  /**
   * The bots that need the folder now (`gc-bots.ts`). Asked before the clean, at the recheck, and last
   * with the folder about to go, since a bot can be made at any of those moments.
   */
  botsAt?(path: string): Promise<BotsNow>
  /**
   * This run is one the operator confirmed, so the bots the bundle names may go with it, and nothing
   * more than those. Only the forced ops set it.
   */
  botsConfirmed?: true
}

/**
 * Folders the foreign-checkout walk never enters: the manifest `ephemeral:` defaults, which
 * dehydrate drops anyway. Git dependencies (composer `source` installs, npm git deps) carry
 * a `.git` there that is nobody's work.
 */
export const FOREIGN_WALK_SKIP: readonly string[] = ['node_modules', 'vendor', '.venv', 'venv']

/** How deep the foreign-checkout walk looks by default; the root is depth 0. */
export const FOREIGN_WALK_DEPTH = 6

const errCode = (err: unknown): unknown =>
  typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined

/**
 * Every `.git` entry (file or directory) under `root`, its own top-level `.git` aside, as
 * sorted absolute paths (delta 7). A worktree of another repo or a plain clone created
 * inside a worktree carries one, and `git worktree list` of the worktree's repo never shows
 * it, so trashing the worktree would take that checkout's uncommitted work with it.
 *
 * A `.git` at depth `maxDepth` (root = 0, so `root/a/b/c/d/e/.git` is depth 6) is the
 * deepest seen. Symlinks are neither followed nor recorded, a recorded `.git` directory is
 * never entered, and {@link FOREIGN_WALK_SKIP} folders are skipped. A folder that cannot be
 * read rejects, the root included; only a child that vanished mid-walk (ENOENT) is ignored.
 */
export async function findForeignCheckouts(
  root: string,
  opts: { maxDepth?: number } = {}
): Promise<string[]> {
  const maxDepth = opts.maxDepth ?? FOREIGN_WALK_DEPTH
  const found: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (err) {
      if (depth > 0 && errCode(err) === 'ENOENT') return
      throw err
    }
    const below: Promise<void>[] = []
    for (const e of entries) {
      if (e.isSymbolicLink()) continue
      const p = join(dir, e.name)
      if (e.name === '.git') {
        if (depth > 0) found.push(p)
        continue
      }
      if (!e.isDirectory() || FOREIGN_WALK_SKIP.includes(e.name)) continue
      if (depth + 1 < maxDepth) below.push(walk(p, depth + 1))
    }
    await Promise.all(below)
  }
  await walk(root, 0)
  return found.sort()
}

/** The paths of the `worktree <path>` lines of `git worktree list --porcelain`. */
export function parseWorktreeList(porcelain: string): string[] {
  return porcelain
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length).replace(/\r$/, ''))
    .filter(Boolean)
}

/**
 * Reads the real path of each distinct path once (lexically resolved first, so `..` is
 * taken as written, as Compose and the shell take it) and returns a synchronous lookup for
 * the pure comparisons. A path whose realpath fails, or one that was never read, comes back
 * unresolved with its lexical spelling: it may be an alias of anything, which the callers refuse.
 * The path keeps its own case; compare through `canonicalPathKey`, which folds it.
 */
export async function resolveRealPaths(
  paths: Iterable<string>,
  realpath: (p: string) => Promise<string>
): Promise<CanonicalPath> {
  const platform = process.platform
  const lexical = (p: string): { path: string; resolved: boolean } => ({
    path: canonicalPathSpelling(p, platform),
    resolved: false
  })
  const byLexical = new Map<string, Promise<{ path: string; resolved: boolean }>>()
  const read = (p: string): Promise<{ path: string; resolved: boolean }> => {
    const target = resolveLexically(p)
    let pending = byLexical.get(target)
    if (!pending) {
      pending = realpath(target).then(
        (real) => ({ path: canonicalPathSpelling(real, platform), resolved: true }),
        () => lexical(p)
      )
      byLexical.set(target, pending)
    }
    return pending
  }
  const known = new Map<string, { path: string; resolved: boolean }>()
  await Promise.all(
    [...new Set(paths)].filter(Boolean).map(async (p) => known.set(p, await read(p)))
  )
  return (p) => known.get(p) ?? lexical(p)
}

/** True when a folder of any listed container did not resolve and lies inside or above a root. */
function unresolvedNear(
  stacks: readonly StackGroup[],
  canonical: CanonicalPath,
  roots: readonly string[],
  platform: string
): boolean {
  return stacks.some((s) =>
    s.containers.some((c) =>
      containerFolderPaths(c).some(
        (f) =>
          !canonical(f).resolved && roots.some((r) => relatesTo(canonicalPathKey(f, platform), r))
      )
    )
  )
}

const folderPathsOf = (stacks: readonly StackGroup[]): string[] =>
  stacks.flatMap((s) => s.containers.flatMap(containerFolderPaths))

/**
 * The Reaper's two folder sets decide presence: `live` is a working or waiting session with
 * a running PTY, `inUse` is any running PTY. `live` cannot tell `working` from `needs-input`,
 * and the bucket treats both as in use, so one answer covers both. History-only and
 * hibernated sessions have no PTY, so they read `none`.
 *
 * A session in a folder under `path` counts as one in `path` itself: the worktree is live
 * whichever subfolder the session was started from. Containment is by path segment, so a
 * sibling `WT-other` never counts, and neither does a parent folder.
 */
export function presenceFromSets(
  path: string,
  sets: { live: Set<string>; inUse: Set<string> },
  canonical: CanonicalPath = AS_GIVEN
): SessionPresence {
  const platform = process.platform
  const key = (p: string): string => canonicalPathKey(canonical(p).path, platform)
  const root = key(path)
  const touches = (folders: Set<string>): boolean =>
    [...folders].some((f) => f !== '' && isInside(key(f), root))
  if (touches(sets.live)) return 'working'
  if (touches(sets.inUse)) return 'open-idle'
  return 'none'
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const DAEMON_DOWN =
  /cannot connect to the docker daemon|is the docker daemon running|error during connect|failed to connect to the docker API/i

/**
 * The docker daemon is down or unreachable. Its containers may come back with it, so this
 * says nothing about what runs from a worktree, and the reprobe refuses on it.
 */
export class DockerUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DockerUnavailableError'
  }
}

type ExecError = {
  code?: unknown
  killed?: unknown
  signal?: unknown
  stderr?: unknown
  message?: unknown
} | null

/** The docker CLI is not installed (ENOENT), so nothing can be running on this machine. */
export function dockerCliAbsent(err: unknown): boolean {
  const e = err as ExecError
  return !!e && typeof e === 'object' && e.code === 'ENOENT'
}

/**
 * The CLI ran but could not reach the daemon. A killed call (execFile's timeout) can carry
 * partial output that reads the same way; it never counts.
 */
export function dockerDaemonDown(err: unknown): boolean {
  const e = err as ExecError
  if (!e || typeof e !== 'object') return false
  if (e.killed === true || (typeof e.signal === 'string' && e.signal)) return false
  return [e.stderr, e.message].some((t) => typeof t === 'string' && DAEMON_DOWN.test(t))
}

/**
 * Either of the two above. Anything else, a timeout above all, says nothing about what
 * runs, so the listing must fail and the reprobe refuse.
 */
export function dockerIsUnavailable(err: unknown): boolean {
  return dockerCliAbsent(err) || dockerDaemonDown(err)
}

/** `working` and `needs-input` are one state to the fresh probe, so neither is a change from the other. */
const sameState = (p: SessionPresence): 'busy' | SessionPresence =>
  p === 'working' || p === 'needs-input' ? 'busy' : p

/**
 * True when every folder the container touches (working dir and bind mount sources) lies
 * inside `root`; false when it has none. The builder's exclusivity rule: a folder above the
 * worktree is not ignored here, so a stack the main checkout runs that reaches into the
 * worktree is shared at the scan and never vetted for stop and removal here.
 */
function containedIn(
  c: InspectedContainer,
  root: string,
  platform: string,
  canonical: CanonicalPath
): boolean {
  const dirs = containerFolders(c, platform, canonical)
  return dirs.length > 0 && dirs.every((d) => isInside(d, root))
}

/**
 * Stacks with any container folder at `root` or inside it, as a sorted id list. Same
 * attribution as the builder (`containerFolders`), so a stack the scan saw is seen here by
 * the same rule and the recheck agrees. A folder strictly above the worktree does not
 * attribute a stack, as in the builder (orchestrator ruling, delta 5, 2026-10-08): Sail
 * and most dev stacks bind-mount REPO, and a container that can merely see a proven-ready
 * nested worktree does not depend on it. An unresolved one still refuses, in
 * `unresolvedNear`.
 */
function stackIdsInside(
  stacks: readonly StackGroup[],
  root: string,
  platform: string,
  canonical: CanonicalPath
): string[] {
  return stacks
    .filter((s) =>
      s.containers.some((c) =>
        containerFolders(c, platform, canonical).some((d) => d !== '' && isInside(d, root))
      )
    )
    .map((s) => s.id)
    .sort()
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((x) => b.has(x))

/** A batch that errored, or finished fewer targets than asked, is a failed step. */
function assertBatch(what: string, result: DockerBatchResult, wanted: number): void {
  if (result.error) throw new Error(`${what}: ${result.error}`)
  if (result.done.length < wanted) {
    throw new Error(`${what}: only ${result.done.length} of ${wanted} completed`)
  }
}

/**
 * Which pipeline step a failed executor step belongs to. `remote-delete` cannot run here.
 * cleanItem's guard runs at the start of the archive phase, after the docker steps and
 * drop-deps already ran, so it maps to `archive`: `reprobe` would claim nothing was touched.
 */
const STEP_OF: Record<CleanStepId, GcStep> = {
  guard: 'archive',
  archive: 'archive',
  'trash-folder': 'trash',
  'worktree-prune': 'prune',
  'branch-delete': 'branch-delete',
  'remote-delete': 'branch-delete',
  'sidebar-detach': 'detach',
  journal: 'detach'
}

export function createGcOps(deps: GcShellDeps): GcOps {
  const platform = process.platform
  /**
   * What the last passing reprobe saw for each exclusive stack: the worktree it runs from
   * and its container ids. Ops receive only stack ids, so this is how stop and rm know the
   * containers they are about to touch are the ones the reprobe vetted.
   */
  const vetted = new Map<string, { root: string; ids: Set<string> }>()

  /** Real paths through the injected realpath; a null answer is a failed read. */
  const realPaths = (paths: Iterable<string>): Promise<CanonicalPath> =>
    resolveRealPaths(paths, async (p) => {
      const real = await deps.realpath(p)
      if (real === null) throw new Error(`cannot resolve ${p}`)
      return real
    })

  /**
   * The code to refuse with for the bots that need the folder now, or null. After a confirm only what
   * it did not name refuses: a bot made since, whatever its name, or a list that no longer reads.
   */
  const botRefusal = async (b: WorktreeBundle, path: string): Promise<string | null> => {
    if (!deps.botsAt) return null
    const { bots, unread } = await deps.botsAt(path)
    const now = { bots, ...(unread ? { botsUnread: true as const } : {}) }
    if (deps.botsConfirmed !== true) return botCode(now)
    return botsBeyond(now, b) ? 'changed-since-confirm' : null
  }

  /**
   * The nested-worktree probe (delta 6, F1): a worktree git lists strictly inside the bundle
   * would be trashed with it, uncommitted work included (Claude Code's worktree command run
   * inside a linked worktree puts one at `.claude/worktrees/*`). One that cannot be resolved
   * and lies inside or above the bundle may be such a worktree under another name. Returns
   * the refusal, or null; a listing that fails is probe-failed. No side effects.
   */
  const nestedRefusal = async (
    repoPath: string,
    root: string,
    roots: readonly string[]
  ): Promise<string | null> => {
    let listed: string[]
    try {
      listed = await deps.listWorktrees(repoPath)
    } catch (err) {
      return `probe-failed: ${messageOf(err)}`
    }
    if (!Array.isArray(listed)) return 'probe-failed: the worktree listing is not a list'
    const canonical = await realPaths(listed)
    for (const p of listed) {
      if (typeof p !== 'string' || !p) continue
      if (!canonical(p).resolved) {
        if (roots.some((r) => relatesTo(canonicalPathKey(p, platform), r))) {
          return 'path-unresolved'
        }
        continue
      }
      const k = canonicalPathKey(canonical(p).path, platform)
      if (k !== root && isInside(k, root)) return 'nested-worktree'
    }
    return null
  }

  /**
   * The foreign-checkout probe (delta 7): a worktree of another repo or a plain clone inside
   * the worktree, which the nested-worktree probe cannot see in this repo's listing, would
   * be trashed with it. Walks the real path. Returns the refusal, or null; a walk that
   * throws or answers something other than a list is probe-failed. No side effects.
   */
  const foreignRefusal = async (realRoot: string): Promise<string | null> => {
    let found: unknown
    try {
      found = await deps.findForeignCheckouts(realRoot)
    } catch (err) {
      return `probe-failed: ${messageOf(err)}`
    }
    if (!Array.isArray(found)) return 'probe-failed: the foreign-checkout walk is not a list'
    return found.length > 0 ? 'foreign-checkout' : null
  }

  /**
   * The stacks running now. A stopped daemon is no answer for a bundle that had stacks at the scan
   * (its containers come back with the daemon), but a bundle that had none has nothing a stopped
   * daemon could be hiding from this clean: it reads as "no stacks", so one outage does not turn
   * every unrelated clean into a refusal. Any other listing failure still throws.
   */
  const stacksNow = async (b: WorktreeBundle): Promise<{ stacks: StackGroup[] }> => {
    try {
      return await deps.listStacks()
    } catch (err) {
      const hadStacks = b.stackIds.length > 0 || b.sharedStackIds.length > 0
      if (err instanceof DockerUnavailableError && !hadStacks) return { stacks: [] }
      throw err
    }
  }

  /**
   * Container ids of the named stacks, from a listing taken now rather than at scan time.
   * Throws before any docker call unless each stack passed a reprobe and still has exactly
   * the containers that reprobe saw, all inside its worktree: a container that started in
   * between, perhaps from another worktree with the same compose project, is never touched.
   */
  const containersOf = async (stackIds: string[]): Promise<string[]> => {
    if (stackIds.length === 0) return []
    const { stacks } = await deps.listStacks()
    const targets = stacks.filter((s) => stackIds.includes(s.id))
    const canonical = await realPaths(folderPathsOf(targets))
    const out: string[] = []
    for (const id of stackIds) {
      const seen = vetted.get(id)
      if (!seen) throw new Error(`stack was not reprobed: ${id}`)
      const containers = stacks.find((s) => s.id === id)?.containers ?? []
      const fresh = new Set(containers.map((c) => c.id))
      if (
        !sameSet(fresh, seen.ids) ||
        // A folder that no longer resolves may be an alias of anything: not the one vetted.
        containers.some((c) => containerFolderPaths(c).some((f) => !canonical(f).resolved)) ||
        !containers.every((c) => containedIn(c, seen.root, platform, canonical))
      ) {
        throw new Error(`stack ${id} changed since the reprobe`)
      }
      out.push(...fresh)
    }
    return [...new Set(out)]
  }

  /**
   * Why a requested remote delete may not run now (or null), with the facts it was judged on.
   * Fails closed: a policy or a probe that cannot answer refuses.
   */
  async function remoteDecision(
    b: WorktreeBundle
  ): Promise<{ refusal: string | null; facts: RemoteFacts | null }> {
    if (deps.allowRemoteDelete !== true) return { refusal: 'not-allowed-here', facts: null }
    try {
      const policy = await deps.remotePolicy?.()
      if (!policy) return { refusal: 'policy-unknown', facts: null }
      const facts = (await deps.remoteFacts?.(b)) ?? null
      return { refusal: remoteDeleteRefusal(b, policy, facts), facts }
    } catch {
      return { refusal: 'unverified', facts: null }
    }
  }

  return {
    async reprobe(b: WorktreeBundle) {
      // Whatever an earlier pass vetted for these stacks no longer stands once we re-ask.
      for (const id of b.stackIds) vetted.delete(id)
      // Protection first, before any probe or docker call. A read that fails is no answer.
      try {
        // The path decides too, so a bundle whose flag says otherwise is still refused.
        if (b.isMainCheckout || isMainCheckoutByPath(b) || (await deps.isProtectedNow(b))) {
          return { ok: false, reason: 'protected-now' }
        }
      } catch (err) {
        return { ok: false, reason: `probe-failed: ${messageOf(err)}` }
      }
      // The scan could not see Docker, so its "no stacks" proves nothing about this worktree: refuse
      // before any probe, whatever Docker says now. A scan that saw Docker is what lifts it.
      if (b.dockerBlind === true) return { ok: false, reason: 'scan-blind' }
      const item = b.item
      // cleanItem refuses a non-harvestable item at its first guard, after the docker steps
      // would already have run, so refuse here before anything destructive.
      if (item.verdict !== 'harvestable') return { ok: false, reason: 'not-harvestable' }
      // A strong merge proof covers the scanned tip only. With no tip recorded there is
      // nothing to hold HEAD against, so the clean cannot be shown to match the proof.
      if (typeof b.localTip !== 'string') return { ok: false, reason: 'tip-unknown' }
      // Re-check the grace against the clock now, not the one the bucket was decided on: a
      // bundle bucketed long ago, or built by hand, must not clean on a stale decision. No
      // sign of life, or no recorded grace window, cannot show the window elapsed either,
      // and neither can a NaN, infinite or negative one (each makes the comparison false).
      const known = (n: number | null | undefined): n is number =>
        Number.isFinite(n) && (n as number) >= 0
      if (
        !known(b.lastSignOfLifeAt) ||
        !known(b.graceDays) ||
        deps.executor.now() - b.lastSignOfLifeAt < b.graceDays * 86_400_000
      ) {
        return { ok: false, reason: 'grace-not-elapsed' }
      }
      const path = item.path
      if (!path) return { ok: false, reason: 'changed-since-scan' }
      // An unfinished rebase or bisect lives in the folder and would be trashed with it.
      if (b.operation !== undefined || (deps.operationOf && (await deps.operationOf(path)))) {
        return { ok: false, reason: 'operation-in-progress' }
      }
      try {
        const bot = await botRefusal(b, path)
        if (bot) return { ok: false, reason: bot }
        // Real paths before any comparison: a symlinked worktree may be the main checkout,
        // and one whose path cannot be read may be an alias of anything.
        const own = await realPaths([path, item.repoPath])
        if (!own(path).resolved || !own(item.repoPath).resolved) {
          return { ok: false, reason: 'path-unresolved' }
        }
        const root = canonicalPathKey(own(path).path, platform)
        if (root === canonicalPathKey(own(item.repoPath).path, platform)) {
          return { ok: false, reason: 'protected-now' }
        }
        const roots = [root, canonicalPathKey(path, platform)]
        // Pre-flight everything cleanItem's guard would refuse: that guard runs only after
        // the docker steps and drop-deps, so refusing there is too late. Dirty or unknown
        // now refuses even when the scan already saw it dirty.
        const status = await deps.executor.probeStatus(path)
        const scanDirty = item.blockers.includes('dirty')
        if (status.trackedDirty !== false || scanDirty) {
          const same = status.trackedDirty === scanDirty
          return { ok: false, reason: same ? 'dirty' : 'changed-since-scan' }
        }
        // Same rule as cleanItem: only a merge signal waives the unpushed re-probe.
        if (item.justifiedBy === null && (await deps.executor.hasUnpushed(path))) {
          return { ok: false, reason: 'unpushed' }
        }
        // Any running session refuses, even one the scan already saw idle: dehydrateItem
        // refuses a live worktree, which would halt the run after the docker steps.
        const presence = await deps.presenceOf(path)
        // The one tolerated exception: an IDLE session that a guided action is about to close.
        const closing =
          b.assume?.closeSession === true && presence === 'open-idle' && b.session === 'open-idle'
        if (presence !== 'none' && !closing) {
          const changed = sameState(presence) !== sameState(b.session)
          return { ok: false, reason: changed ? 'changed-since-scan' : 'session-open' }
        }
        // New commits since the scan, or a HEAD we cannot read, mean the merge proof no
        // longer describes what we would archive.
        const head = await deps.headOf(path).catch(() => null)
        if (head !== b.localTip) return { ok: false, reason: 'changed-since-scan' }
        // A worktree nested inside this one, created after the scan, before any docker call.
        const nested = await nestedRefusal(item.repoPath, root, roots)
        if (nested) return { ok: false, reason: nested }
        // A worktree of another repo or a clone inside it, which that listing cannot see.
        const foreign = await foreignRefusal(own(path).path)
        if (foreign) return { ok: false, reason: foreign }
        // A worktree git cannot unregister (locked, no unique registration) would halt at the
        // trash, after the stack was stopped and the deps dropped: refuse before any of that.
        // With the unlock assumed (a guided dry run) the lock is waved but the rest of the question is
        // still asked: a missing or ambiguous registration refuses just the same.
        const registered =
          b.assume?.unlock === true
            ? await deps.executor.canUnregister(item.repoPath, path, { assumeUnlocked: true })
            : await deps.executor.canUnregister(item.repoPath, path)
        if (!registered) {
          return { ok: false, reason: 'cannot-unregister' }
        }
        const { stacks } = await stacksNow(b)
        // Every container folder on its real path. One that cannot be read and lies inside
        // the worktree or above it may run from it under another name.
        const canonical = await realPaths(folderPathsOf(stacks))
        if (unresolvedNear(stacks, canonical, roots, platform)) {
          return { ok: false, reason: 'path-unresolved' }
        }
        // Exclusivity is recomputed, not trusted: every container of every stack we are
        // about to remove must still run from inside this worktree and nowhere else.
        const pass = new Map<string, { root: string; ids: Set<string> }>()
        for (const id of b.stackIds) {
          const s = stacks.find((x) => x.id === id)
          if (!s || !s.containers.every((c) => containedIn(c, root, platform, canonical))) {
            return { ok: false, reason: 'changed-since-scan' }
          }
          pass.set(id, { root, ids: new Set(s.containers.map((c) => c.id)) })
        }
        // Shared stacks a guided action stops (or has stopped) are not a change of the stack set.
        const stopping = new Set(b.assume?.stoppedStacks ?? [])
        const fresh = stackIdsInside(stacks, root, platform, canonical).filter(
          (id) => !stopping.has(id)
        )
        const scanned = [...b.stackIds, ...b.sharedStackIds]
          .filter((id) => !stopping.has(id))
          .sort()
        if (fresh.length !== scanned.length || fresh.some((id, i) => id !== scanned[i])) {
          return { ok: false, reason: 'changed-since-scan' }
        }
        for (const [id, seen] of pass) vetted.set(id, seen)
        return { ok: true }
      } catch (err) {
        if (err instanceof DockerUnavailableError)
          return { ok: false, reason: 'docker-unavailable' }
        // Fail closed: a probe that cannot answer is not a green light.
        return { ok: false, reason: `probe-failed: ${messageOf(err)}` }
      }
    },

    async stopStacks(ids) {
      const containers = await containersOf(ids)
      if (containers.length === 0) return
      assertBatch('docker stop', await deps.docker.stop(containers), containers.length)
    },

    async removeContainers(ids) {
      const containers = await containersOf(ids)
      if (containers.length === 0) return
      assertBatch('docker rm', await deps.docker.removeContainers(containers), containers.length)
    },

    async removeVolumes(names) {
      if (names.length === 0) return
      // The owned list is from the scan. By now the bundle's own containers are removed, so
      // any container still mounting a volume (running or stopped, which docker would not
      // refuse) is someone else's: skip it. A listing that fails throws, so nothing goes.
      const { stacks } = await deps.listStacks()
      const mounted = new Set<string>()
      for (const s of stacks) {
        for (const c of s.containers) for (const m of c.mounts) if (m.name) mounted.add(m.name)
      }
      const skipped = names
        .filter((name) => mounted.has(name))
        .map((name) => ({ name, reason: 'volume-in-use' as const }))
      const free = names.filter((name) => !mounted.has(name))
      if (free.length > 0) {
        // Docker refuses a volume a container still mounts, which is the last safety net.
        assertBatch('docker volume rm', await deps.docker.removeVolumes(free), free.length)
      }
      return skipped.length > 0 ? { skipped } : undefined
    },

    async dropDeps(b) {
      const r = await dehydrateItem(b.item, deps.dehydrate)
      if (r.ok) return b.depsBytes ?? 0
      // A worktree with no installed deps is already as light as it gets.
      if (r.error === 'nothing removable' && r.removed.length === 0 && r.failed.length === 0) {
        return 0
      }
      const parts = [
        ...(r.error ? [r.error] : []),
        ...r.failed.map((f) => `${f.path}: ${f.error}`),
        ...(r.trackedChanged.length > 0
          ? [`tracked files changed: ${r.trackedChanged.join(', ')}`]
          : [])
      ]
      throw new Error(`drop deps: ${parts.join('; ') || 'failed'}`)
    },

    async recheck(b) {
      const path = b.item.path
      if (!path) return { ok: false, reason: 'changed-mid-run' }
      try {
        // Fail closed: a probe that cannot answer is not a green light either.
        if ((await deps.presenceOf(path)) !== 'none') return { ok: false, reason: 'session-open' }
        if ((await deps.headOf(path)) !== b.localTip) return { ok: false, reason: 'head-moved' }
        const bot = await botRefusal(b, path)
        if (bot) return { ok: false, reason: bot }
        // By now the exclusive stacks were removed and a shared one was refused at the
        // reprobe, so any stack still touching the worktree would run from a folder about to
        // be trashed, whatever its id: a `compose up` during drop-deps brings the same project
        // id back. Same attribution as the scan and the reprobe.
        const { stacks } = await stacksNow(b)
        const canonical = await realPaths([path, ...folderPathsOf(stacks)])
        if (!canonical(path).resolved) return { ok: false, reason: 'path-unresolved' }
        const root = canonicalPathKey(canonical(path).path, platform)
        const roots = [root, canonicalPathKey(path, platform)]
        if (unresolvedNear(stacks, canonical, roots, platform)) {
          return { ok: false, reason: 'path-unresolved' }
        }
        // A shared stack that was stopped for this removal stays listed (its containers still exist, but
        // stopped): it is not "present" unless something started it again.
        const stopped = new Set(b.assume?.stoppedStacks ?? [])
        const present = stackIdsInside(stacks, root, platform, canonical).filter(
          (id) =>
            !stopped.has(id) ||
            (stacks.find((s) => s.id === id)?.containers ?? []).some((c) => isHolding(c.state))
        )
        if (present.length > 0) {
          return { ok: false, reason: 'stack-present' }
        }
        // A worktree nested inside this one may be created mid-run too (delta 6, F1).
        const nested = await nestedRefusal(b.item.repoPath, root, roots)
        if (nested) return { ok: false, reason: nested }
        // And a worktree of another repo or a clone made inside it mid-run (delta 7).
        const foreign = await foreignRefusal(canonical(path).path)
        if (foreign) return { ok: false, reason: foreign }
        return { ok: true }
      } catch (err) {
        return { ok: false, reason: `probe-failed: ${messageOf(err)}` }
      }
    },

    async cleanGit(b, opts?: CleanGitOptions): Promise<CleanGitOutcome | void> {
      // The remote branch goes only when the operator asked, this run is an operator's, and the
      // protections still allow it right now. Anything else leaves the remote alone and says why.
      const wants = opts?.deleteRemote === true
      const decision = wants ? await remoteDecision(b) : null
      const allowed = decision !== null && decision.refusal === null && decision.facts !== null
      let bot: string | null = null
      const result = await cleanItem(
        b.item,
        {
          deleteRemote: allowed,
          remoteFailureFatal: false,
          // The branch's own upstream remote and its verified live tip, never an assumed origin.
          ...(allowed
            ? { remote: decision!.facts!.remote!, remoteSha: decision!.facts!.remoteSha }
            : {})
        },
        deps.botsAt
          ? { ...deps.executor, heldBy: async (path) => (bot = await botRefusal(b, path)) }
          : deps.executor
      )
      // What the folder held when it went to the OS trash, when the executor measured it.
      const trashed = result.trashedBytes === undefined ? {} : { trashedBytes: result.trashedBytes }
      if (!result.ok) {
        const failed = result.steps.find((s) => !s.ok)
        throw new GcStepError(
          failed ? STEP_OF[failed.id] : 'archive',
          // A refusal is said by its code, which the screen has a sentence for.
          bot ?? `${failed?.id ?? 'clean'}: ${failed?.error ?? 'failed'}`,
          trashed
        )
      }
      if (!wants) return result.trashedBytes === undefined ? undefined : trashed
      const branch = b.item.branch ?? ''
      if (!allowed) {
        return {
          ...trashed,
          remoteDelete: {
            branch,
            ok: false,
            error: `refused: ${decision!.refusal ?? 'unverified'}`
          }
        }
      }
      const step = result.steps.find((s) => s.id === 'remote-delete')
      if (!step || step.skipped) {
        return {
          ...trashed,
          remoteDelete: { branch, ok: false, error: 'refused: no-remote-branch' }
        }
      }
      return step.ok
        ? { ...trashed, remoteDelete: { branch, ok: true } }
        : { ...trashed, remoteDelete: { branch, ok: false, error: step.error ?? 'failed' } }
    }
  }
}

/**
 * Wires the real modules. env-bound (electron, docker, git) and so not unit-tested
 * (ADR-0001). The imports are dynamic so that loading this file for its pure parts never
 * loads electron.
 */
export async function defaultGcShellDeps(
  getWindow: () => BrowserWindow | null
): Promise<GcShellDeps> {
  const [{ computeFolderSets }, { buildDeps, buildHydrationDeps }, shell, fs] = await Promise.all([
    import('../reaper/scanner-shell'),
    import('../reaper/reaper-ipc'),
    import('../containers/containers-shell'),
    import('node:fs/promises')
  ])
  const executor = buildDeps(getWindow)
  const { readPrefs: readReaperPrefs } = await import('../reaper/prefs')
  // Every set member and the queried path on their real paths, so a session reached
  // through a symlink still counts for the worktree it runs in.
  const presenceOf = async (path: string): Promise<SessionPresence> => {
    const sets = await computeFolderSets()
    const canonical = await resolveRealPaths([path, ...sets.live, ...sets.inUse], (p) =>
      fs.realpath(p)
    )
    return presenceFromSets(path, sets, canonical)
  }
  const dehydrate = buildHydrationDeps().dehydrate
  const realpath = async (p: string): Promise<string | null> => {
    try {
      return await fs.realpath(p)
    } catch {
      return null
    }
  }
  return {
    executor,
    // Probed on every ask, never cached: what the remote holds can change any time.
    remoteFacts: async (b) => (await import('./gc-remote-shell')).realRemoteFacts(b),
    // Read on every ask, never cached: the kill switch and the protected list may change any time.
    remotePolicy: async () => {
      const prefs = await readReaperPrefs()
      return {
        neverDeleteRemote: prefs.neverDeleteRemote,
        protectedBranches: prefs.protectedBranches
      }
    },
    // dehydrateItem's own live check (isFolderInUse) matches the exact folder only; a
    // session in WT/api must keep WT's deps too, so it asks the segment-containing presence.
    dehydrate: {
      ...dehydrate,
      isSessionLive: async (path) => (await presenceOf(path)) !== 'none'
    },
    docker: shell.dockerActions,
    listStacks: async () => {
      try {
        return { stacks: groupStacks(await shell.inspectAll({ strict: true })) }
      } catch (err) {
        // No docker CLI means no stacks to stop: a bundle that had stacks then fails the
        // reprobe's stack comparison, one that had none still cleans. A stopped daemon is
        // not "none" (its containers come back with it), so the reprobe refuses it. Any
        // other failure rethrows, so the reprobe reports probe-failed.
        if (dockerCliAbsent(err)) return { stacks: [] }
        if (dockerDaemonDown(err)) throw new DockerUnavailableError(messageOf(err))
        throw err
      }
    },
    presenceOf,
    headOf: async (path) => (await executor.git(path, ['rev-parse', 'HEAD'])).trim() || null,
    // The scan-time flags for now; S3 replaces this with a live read of the prefs.
    isProtectedNow: (b) =>
      b.keep ||
      b.neverClean ||
      b.workerHold === true ||
      b.isMainCheckout ||
      isMainCheckoutByPath(b),
    realpath,
    // A git failure rejects, so the reprobe and the recheck refuse as probe-failed.
    listWorktrees: async (repoPath) =>
      parseWorktreeList(await executor.git(repoPath, ['worktree', 'list', '--porcelain'])),
    findForeignCheckouts,
    operationOf: gitOperationOf,
    botsAt: async (p) => (await import('./gc-bots')).botsAt(p)
  }
}
