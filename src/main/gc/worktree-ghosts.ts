// Shell of the outside-removal reconcile (T24 item 2): when the worktree tracker's git listing of a
// repo no longer holds one of its member folders, and that folder is gone from disk and is not a
// shelved worktree, tell the fleet model it is gone (so an unpinned folder classifies stale) and
// reconcile it through the same door the `remove_folder` verb uses (so a pinned one is unpinned).
// It never touches disk or git: `removeGhostFoldersUnder` refuses any folder that still exists.

import type { BrowserWindow } from 'electron'
import { promises as fs, constants as fsConstants } from 'node:fs'
import * as path from 'node:path'
import { isInside, unlistedMembers } from './worktree-ghosts-core'
import { fsPathExistence } from './gc-orphan-existence'
import { isShelvedOnPurpose, normalizePath, removeGhostFoldersUnder } from '../user-projects'
import { runningIn } from '../running-processes'
import { recheckDiskExistence } from '../fleet-model'

export interface WorktreeGhostDeps {
  /** `normalizePath`: the tracker reports listed paths canonicalized, members are compared alike. */
  canonicalize(p: string): Promise<string>
  /** `missing` only on ENOENT/ENOTDIR; anything else is `exists` or `unknown`, never acted on. */
  existence(p: string): Promise<'exists' | 'missing' | 'unknown'>
  /**
   * True when the folder's parent directory exists and can be read. Git marks a worktree on an
   * unmounted drive `prunable` and the tracker leaves it out of the listing, exactly like a removed
   * one; only a parent that is still there tells "removed" from "drive not mounted right now".
   */
  parentReadable(p: string): Promise<boolean>
  /**
   * True when a session or a terminal Harnu runs, or is starting, sits in the folder or under it.
   * Such a folder is left alone and not marked handled; the reconciler retries it when a process
   * ends.
   */
  isLive(p: string): Promise<boolean>
  /** True when the folder is a shelved worktree or inside one (gone on purpose, restored on demand). */
  isShelved(p: string): Promise<boolean>
  /** The fleet model's `recheckDiskExistence`. */
  recheck(paths: string[]): Promise<unknown>
  /** `removeGhostFoldersUnder`: unpins, unhides and announces `folders:removed`. */
  reconcile(p: string): Promise<unknown>
  /**
   * Folders already reconciled in this run of the app. A listing is re-sent on a page reload and on
   * every change in the repo; a folder already handled is skipped while it stays missing, and leaves
   * the set the moment it exists again, so a re-created worktree that goes away again is handled.
   */
  handled?: Set<string>
  /**
   * Every worktree path (canonical) git listed for this repo in this run of the app. Under the main
   * checkout only a folder that was a worktree is a candidate: a pinned plain subfolder a branch
   * switch deleted is not. Grows with each listing. One repo's only: the reconciler keeps one set
   * per repo, so a repo nested in another never borrows the outer repo's paths.
   */
  knownWorktrees?: Set<string>
}

/**
 * Reconciles the member folders of one repo that its fresh git listing no longer holds. Returns the
 * folders it treated as removed. Never throws: a failure is logged and the sidebar is left as it was.
 */
export async function reconcileUnlistedWorktrees(
  deps: WorktreeGhostDeps,
  memberPaths: readonly string[],
  listedPaths: readonly string[],
  /** The repo's main worktree as listed: it covers only itself (linked worktrees live inside it). */
  mainPath?: string,
  /** The repo's common dir: a main listed as it (a submodule, a bare repo) covers nothing. */
  commonDir?: string
): Promise<string[]> {
  return (await reconcileOnce(deps, memberPaths, listedPaths, mainPath, commonDir)).gone
}

interface ReconcileResult {
  gone: string[]
  /** True when a missing folder was left only because a process still runs in it. */
  liveSkipped: boolean
}

async function reconcileOnce(
  deps: WorktreeGhostDeps,
  memberPaths: readonly string[],
  listedPaths: readonly string[],
  mainPath?: string,
  commonDir?: string
): Promise<ReconcileResult> {
  let liveSkipped = false
  try {
    const canon = async (p: string): Promise<string> => {
      try {
        return await deps.canonicalize(p)
      } catch {
        return p
      }
    }
    const listed = await Promise.all(listedPaths.map(canon))
    const main = mainPath === undefined ? undefined : await canon(mainPath)
    const mainIsCommonDir =
      main !== undefined && commonDir !== undefined && (await canon(commonDir)) === main
    const byCanon = new Map<string, string>()
    for (const m of memberPaths) {
      const c = await canon(m)
      if (!byCanon.has(c)) byCanon.set(c, m)
    }
    for (const l of listed) deps.knownWorktrees?.add(l)
    const unlisted = unlistedMembers(
      [...byCanon.keys()],
      listed,
      main,
      [...(deps.knownWorktrees ?? listed)],
      mainIsCommonDir
    )
    // A member git lists again (a re-created worktree) may be handled anew when it goes away again.
    const unlistedSet = new Set(unlisted)
    for (const [c, m] of byCanon) if (!unlistedSet.has(c)) deps.handled?.delete(m)
    const gone: string[] = []
    // Outermost first, so a folder inside a removed worktree inherits its parent's proof.
    const ordered = unlisted.map((c) => byCanon.get(c) ?? c).sort((a, b) => a.length - b.length)
    for (const member of ordered) {
      const existence = await deps.existence(member)
      if (existence === 'exists') deps.handled?.delete(member)
      if (existence !== 'missing' || deps.handled?.has(member)) continue
      if (await deps.isShelved(member)) continue
      if (await deps.isLive(member)) {
        liveSkipped = true
        continue
      }
      const insideGone = gone.some((g) => isInside(member, g))
      if (!insideGone && !(await deps.parentReadable(member))) continue
      gone.push(member)
    }
    if (gone.length === 0) return { gone, liveSkipped }
    // The model first: the reconcile's `folders:removed` makes the sidebar reload, and that reload
    // must already read the folder as gone, or its recent sessions bring it back as active.
    await deps.recheck(gone)
    for (const p of gone) {
      deps.handled?.add(p)
      await deps.reconcile(p)
      // Something started while this pass ran, so the removal was refused: retry when it ends.
      if (await deps.isLive(p)) {
        deps.handled?.delete(p)
        liveSkipped = true
      }
    }
    return { gone, liveSkipped }
  } catch (err) {
    console.warn('[worktree-ghosts] reconcile failed', err)
    return { gone: [], liveSkipped }
  }
}

export interface WorktreeGhostReconciler {
  /** A fresh listing of one repo, with its member folders as last tracked. */
  onListing(
    repoId: string,
    memberPaths: readonly string[],
    listedPaths: readonly string[],
    mainPath?: string
  ): Promise<string[]>
  /**
   * A process Harnu ran has ended: re-run each repo's last listing that left a folder only because
   * a process still ran in it. Ending a session changes nothing in git, so no new listing comes.
   */
  retryLive(): Promise<void>
}

/**
 * Runs the reconcile per repo and keeps the last listing of each repo that had a live skip, so
 * {@link WorktreeGhostReconciler.retryLive} can run it again once the process is gone. Runs of one
 * repo are serialized. Each repo gets its own known-worktrees set (`deps.knownWorktrees` is not
 * used), and its `repoId`, the common dir, tells a submodule's main apart. `subscribeLiveEnded`
 * wires `retryLive` to the PTY exits.
 */
export function createWorktreeGhostReconciler(
  deps: WorktreeGhostDeps,
  subscribeLiveEnded?: (cb: () => void) => void
): WorktreeGhostReconciler {
  type Listing = { members: string[]; listed: string[]; main?: string }
  const deferred = new Map<string, Listing>()
  const chains = new Map<string, Promise<unknown>>()
  const known = new Map<string, Set<string>>()
  const depsFor = (repoId: string): WorktreeGhostDeps => {
    let set = known.get(repoId)
    if (!set) known.set(repoId, (set = new Set()))
    return { ...deps, knownWorktrees: set }
  }
  const run = (repoId: string, l: Listing): Promise<string[]> => {
    const next = (chains.get(repoId) ?? Promise.resolve()).then(async () => {
      const r = await reconcileOnce(depsFor(repoId), l.members, l.listed, l.main, repoId)
      if (r.liveSkipped) deferred.set(repoId, l)
      else if (deferred.get(repoId) === l) deferred.delete(repoId)
      return r.gone
    })
    chains.set(
      repoId,
      next.catch(() => undefined)
    )
    return next
  }
  const reconciler: WorktreeGhostReconciler = {
    onListing(repoId, memberPaths, listedPaths, mainPath) {
      const l: Listing = { members: [...memberPaths], listed: [...listedPaths], main: mainPath }
      // A newer listing replaces the deferred one; it is deferred again if it skips too.
      deferred.delete(repoId)
      return run(repoId, l)
    },
    async retryLive() {
      await Promise.all([...deferred].map(([repoId, l]) => run(repoId, l)))
    }
  }
  subscribeLiveEnded?.(() => void reconciler.retryLive())
  return reconciler
}

/** Production: `retryLive` runs whenever a session or terminal PTY ends. */
export function subscribePtyGone(cb: () => void): void {
  // Lazy: pty.ts pulls in node-pty, which this module's tests never load.
  void import('../pty').then(({ onPtyGone }) => onPtyGone(cb))
}

/** The production deps, with one `handled` set for the life of the app (the reconciler keeps the known worktrees). */
export function worktreeGhostDeps(getWindow: () => BrowserWindow | null): WorktreeGhostDeps {
  return {
    canonicalize: normalizePath,
    existence: fsPathExistence,
    parentReadable: async (p) => {
      try {
        const parent = path.dirname(p)
        if (parent === p) return false
        await fs.access(parent, fsConstants.R_OK | fsConstants.X_OK)
        return (await fs.stat(parent)).isDirectory()
      } catch {
        return false
      }
    },
    isLive: async (p) => (await runningIn(p)).length > 0,
    isShelved: isShelvedOnPurpose,
    recheck: (paths) => recheckDiskExistence(paths),
    reconcile: (p) => removeGhostFoldersUnder(getWindow, p),
    handled: new Set()
  }
}
