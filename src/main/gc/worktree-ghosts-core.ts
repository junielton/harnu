// Worktrees removed outside Harnu (T24 item 2). A worktree removed by hand in a terminal (with
// git, or with `rm -rf`) never reaches Harnu's removal door (`detachFromSidebar`), so the folder's pinned entry
// and its session rows stayed in the sidebar as ghosts. The worktree tracker lists each known repo
// with git whenever its worktrees change; a member folder git no longer lists is the candidate.
// Pure: the shell (worktree-ghosts.ts) probes the disk and the shelved store and reconciles.

import * as path from 'node:path'

/** True when `child` is `parent` or lies under it, by path segment (a sibling `parent-x` is not). */
export function isInside(child: string, parent: string): boolean {
  if (child === parent) return true
  const base = parent.endsWith(path.sep) ? parent : parent + path.sep
  return child.startsWith(base)
}

/**
 * The member folders of a repo that no worktree git lists contains: neither a listed worktree nor
 * a folder inside one (a session started in `WT/api` is its own folder). Both sides must already be
 * in one spelling (the shell canonicalizes). The main worktree covers only itself for a folder that
 * was a linked worktree (linked worktrees usually live inside it, `<main>/.claude/worktrees/x`):
 * one under `<main>/.claude/worktrees/`, or inside a path in `knownWorktrees` (what git listed
 * earlier). Any other folder under the main checkout is a plain subfolder that a branch switch can
 * delete, never a candidate. Git's own listing succeeding is the proof the repo is reachable; the
 * shell still requires the folder to be missing on disk and not shelved before it acts.
 */
export function unlistedMembers(
  memberPaths: readonly string[],
  listedPaths: readonly string[],
  mainPath?: string,
  knownWorktrees: readonly string[] = []
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const claudeWorktrees =
    mainPath === undefined ? undefined : path.join(mainPath, '.claude', 'worktrees')
  const wasWorktree = (m: string): boolean =>
    (claudeWorktrees !== undefined && isInside(m, claudeWorktrees) && m !== claudeWorktrees) ||
    knownWorktrees.some((k) => k !== mainPath && isInside(m, k))
  for (const m of memberPaths) {
    if (seen.has(m)) continue
    seen.add(m)
    if (
      listedPaths.some((l) =>
        l === mainPath ? m === l || (isInside(m, l) && !wasWorktree(m)) : isInside(m, l)
      )
    )
      continue
    out.push(m)
  }
  return out
}
