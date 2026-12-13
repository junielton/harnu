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
 * earlier) that is itself inside the main checkout (a repo nested in another must not borrow the
 * outer repo's paths). Any other folder under the main checkout is a plain subfolder that a branch
 * switch can delete, never a candidate. When the listed main is the repo's common dir (a submodule
 * lists `.git/modules/<name>`, a bare repo lists itself), it covers nothing, so only a folder inside
 * a path git listed as a worktree before is a candidate. Git's own listing succeeding is the proof
 * the repo is reachable; the shell still requires the folder to be missing on disk and not shelved
 * before it acts.
 */
export function unlistedMembers(
  memberPaths: readonly string[],
  listedPaths: readonly string[],
  mainPath?: string,
  knownWorktrees: readonly string[] = [],
  /** True when `mainPath` is the repo's common dir, not a checkout (a submodule, a bare repo). */
  mainIsCommonDir = false
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const claudeWorktrees =
    mainPath === undefined || mainIsCommonDir
      ? undefined
      : path.join(mainPath, '.claude', 'worktrees')
  const wasWorktree = (m: string): boolean =>
    (claudeWorktrees !== undefined && isInside(m, claudeWorktrees) && m !== claudeWorktrees) ||
    knownWorktrees.some(
      (k) =>
        k !== mainPath &&
        (mainPath === undefined || mainIsCommonDir || isInside(k, mainPath)) &&
        isInside(m, k)
    )
  for (const m of memberPaths) {
    if (seen.has(m)) continue
    seen.add(m)
    const covered = listedPaths.some((l) =>
      l !== mainPath
        ? isInside(m, l)
        : !mainIsCommonDir && (m === l || (isInside(m, l) && !wasWorktree(m)))
    )
    if (covered) continue
    if (mainIsCommonDir && !wasWorktree(m)) continue
    out.push(m)
  }
  return out
}
