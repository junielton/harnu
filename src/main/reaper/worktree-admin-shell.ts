// Unregisters one worktree from git, and nothing else (T441 delta 3b, item 11; delta 4, N4). A
// plain `git worktree prune` also drops the registration of any unlocked worktree whose folder
// is temporarily missing; this removes only the admin directory whose `gitdir` file points at
// the worktree that is being cleaned, absolute or relative. No electron: node fs and an
// injected git runner.

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { matchAdminDir } from './executor-core'
import { readPlain } from '../plain-file'
import { rawRm } from '../raw-fs'

/**
 * The admin directory of the worktree at `worktreePath`, or null: nothing is registered for it,
 * the match is ambiguous, or the worktree is locked (a lock is the user's way of saying "keep
 * this registered", as with `git worktree prune`). Locked entries count toward ambiguity, so a
 * stale unlocked duplicate of a locked worktree can never become the unique match.
 */
export async function findAdminDir(
  repoPath: string,
  worktreePath: string,
  git: (repo: string, args: string[]) => Promise<string>,
  /**
   * `assumeUnlocked`: judge the target's own registration as if its lock were already gone (a guided
   * "Unlock and remove" dry run). Ambiguity, a stale duplicate, a missing registration still refuse.
   */
  opts: { assumeUnlocked?: boolean } = {}
): Promise<string | null> {
  const common = (
    await git(repoPath, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  ).trim()
  const base = path.join(common, 'worktrees')
  let names: string[]
  try {
    names = await fs.readdir(base)
  } catch {
    return null // no worktree is registered at all
  }
  // Compare real locations: the item can be spelled through a symlinked parent while git
  // recorded the real path (or the other way round).
  const target = await realOrGiven(worktreePath)
  const entries: Array<{ dir: string; gitdir: string; locked: boolean }> = []
  for (const name of names) {
    const dir = path.join(base, name)
    const locked = await fs.stat(path.join(dir, 'locked')).then(
      () => true,
      () => false
    )
    try {
      const written = (await readPlain(path.join(dir, 'gitdir'))).trim()
      const absolute = path.isAbsolute(written) ? written : path.resolve(dir, written)
      // `<worktree>/.git`: resolve the worktree part, which is the one that can be a symlink.
      const gitdir = `${await realOrGiven(path.dirname(absolute))}/.git`
      entries.push({
        dir,
        gitdir,
        locked: locked && !(opts.assumeUnlocked === true && gitdir === `${target}/.git`)
      })
    } catch {
      // Not an admin dir we can read: it is not ours to remove.
    }
  }
  return matchAdminDir(entries, target)
}

/**
 * The real path, even when the folder itself is gone (it is, once trashed): the nearest
 * existing ancestor is resolved and the missing tail is appended, so a symlinked parent
 * still compares equal to its real spelling.
 */
async function realOrGiven(p: string): Promise<string> {
  try {
    return await fs.realpath(p)
  } catch {
    const parent = path.dirname(p)
    if (parent === p) return p
    return path.join(await realOrGiven(parent), path.basename(p))
  }
}

export async function canUnregister(
  repoPath: string,
  worktreePath: string,
  git: (repo: string, args: string[]) => Promise<string>,
  opts: { assumeUnlocked?: boolean } = {}
): Promise<boolean> {
  return (await findAdminDir(repoPath, worktreePath, git, opts)) !== null
}

/** Removes the worktree's own admin dir; false when there is none to remove. */
export async function removeWorktreeAdmin(
  repoPath: string,
  worktreePath: string,
  git: (repo: string, args: string[]) => Promise<string>
): Promise<boolean> {
  const mine = await findAdminDir(repoPath, worktreePath, git)
  if (!mine) return false
  await rawRm(mine, { recursive: true, force: true })
  return true
}
