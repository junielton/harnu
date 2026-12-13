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
   * True when a process Harnu runs (a session or a terminal) sits in the folder or under it. Such a
   * folder is left alone and not marked handled, so a later listing retries it once the process ends.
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
   * Every worktree path (canonical) git listed in this run of the app. Under the main checkout only
   * a folder that was a worktree is a candidate: a pinned plain subfolder a branch switch deleted
   * is not. Grows with each listing.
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
  mainPath?: string
): Promise<string[]> {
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
    const byCanon = new Map<string, string>()
    for (const m of memberPaths) {
      const c = await canon(m)
      if (!byCanon.has(c)) byCanon.set(c, m)
    }
    for (const l of listed) deps.knownWorktrees?.add(l)
    const unlisted = unlistedMembers([...byCanon.keys()], listed, main, [
      ...(deps.knownWorktrees ?? listed)
    ])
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
      if (await deps.isLive(member)) continue
      const insideGone = gone.some((g) => isInside(member, g))
      if (!insideGone && !(await deps.parentReadable(member))) continue
      gone.push(member)
    }
    if (gone.length === 0) return []
    // The model first: the reconcile's `folders:removed` makes the sidebar reload, and that reload
    // must already read the folder as gone, or its recent sessions bring it back as active.
    await deps.recheck(gone)
    for (const p of gone) {
      deps.handled?.add(p)
      await deps.reconcile(p)
    }
    return gone
  } catch (err) {
    console.warn('[worktree-ghosts] reconcile failed', err)
    return []
  }
}

/** The production deps, with one `handled` set for the life of the app. */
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
    // Lazy: pty.ts pulls in node-pty, which this module's tests never load.
    isLive: async (p) => {
      const { livePtyFolders } = await import('../pty')
      return livePtyFolders().some((f) => isInside(f, p))
    },
    isShelved: isShelvedOnPurpose,
    recheck: (paths) => recheckDiskExistence(paths),
    reconcile: (p) => removeGhostFoldersUnder(getWindow, p),
    handled: new Set(),
    knownWorktrees: new Set()
  }
}
