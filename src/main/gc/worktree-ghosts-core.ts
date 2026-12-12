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
 * in one spelling (the shell canonicalizes). The main worktree covers only itself: linked worktrees
 * usually live inside it (`<main>/.claude/worktrees/x`), so being under it proves nothing; a missing
 * folder under it that no linked worktree holds is a candidate, and the shell's disk checks decide. Git's own listing succeeding is the proof the repo is
 * reachable, so a folder on an unmounted drive whose repo is unmounted too never gets here; the
 * shell still requires the folder to be missing on disk and not shelved before it acts.
 */
export function unlistedMembers(
  memberPaths: readonly string[],
  listedPaths: readonly string[],
  mainPath?: string
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of memberPaths) {
    if (seen.has(m)) continue
    seen.add(m)
    if (listedPaths.some((l) => (l === mainPath ? m === l : isInside(m, l)))) continue
    out.push(m)
  }
  return out
}
