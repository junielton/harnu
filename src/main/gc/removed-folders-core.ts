// Keeps folders Harnu removed out of the sidebar's folder list (T24). Removing a worktree unpins
// it and drops its rows, but its transcripts stay under `~/.claude/projects`, so every later
// `folders:load` (the renderer's reload after `folders:removed`, a rescan, a restart) listed it
// again. A folder is left out when it lies in a root Harnu recorded as removed
// (`gc-removed-folders.ts`), that root is missing on disk right now, and neither the root nor the
// folder is a shelved worktree or inside one (shelving removes a folder on purpose and keeps its
// rows in the Shelved section).
// A root that exists again (a new worktree, or an ordinary folder, at the same path) lists normally,
// unless it is hollow ({@link RootState}). Pure.

import { canonicalPathKey } from './bundle-core'

const inside = (key: string, root: string): boolean =>
  key === root || key.startsWith(root === '/' ? '/' : `${root}/`)

/** The recorded roots worth probing: those that hold at least one listed folder. */
export function candidateRoots(
  ledger: readonly string[],
  folderPaths: readonly string[],
  platform: string
): string[] {
  if (ledger.length === 0 || folderPaths.length === 0) return []
  const keys = folderPaths.map((p) => canonicalPathKey(p, platform))
  const seen = new Set<string>()
  const out: string[] = []
  for (const root of ledger) {
    const rk = canonicalPathKey(root, platform)
    if (!rk || seen.has(rk)) continue
    if (keys.some((k) => inside(k, rk))) {
      seen.add(rk)
      out.push(root)
    }
  }
  return out
}

/**
 * What the shell found at a recorded root. `hollow`: a folder is there again, but it is only the way
 * down to a worktree restored inside it, so the removed worktree itself is still gone.
 */
export type RootState = 'exists' | 'missing' | 'unknown' | 'hollow'

export const isGone = (state: RootState | undefined): boolean =>
  state === 'missing' || state === 'hollow'

/** The spellings of a path, when the shell resolved them; else the path as it is written. */
export type Spellings = ReadonlyMap<string, readonly string[]>

/** True when any spelling of `p` is a shelved worktree or lies inside one (`shelved`: keys). */
const isShelved = (
  p: string,
  shelved: readonly string[],
  platform: string,
  spellings?: Spellings
): boolean =>
  (spellings?.get(p) ?? [p]).some((form) => {
    const k = canonicalPathKey(form, platform)
    return shelved.some((s) => inside(k, s))
  })

/**
 * Of the candidate roots, the ones that are gone: confirmed missing or hollow (an `unknown` probe keeps the
 * folder, as an unmounted drive must not hide rows) and not a shelved worktree or inside one. A root
 * that only contains a shelved worktree is gone: {@link withoutRemovedFolders} keeps the rows of
 * the shelved one. `shelvedPaths` holds every spelling of every shelved path.
 */
export function goneRoots(
  candidates: readonly string[],
  existence: ReadonlyMap<string, RootState>,
  shelvedPaths: readonly string[],
  platform: string,
  spellings?: Spellings
): string[] {
  const shelved = shelvedPaths.map((p) => canonicalPathKey(p, platform))
  return candidates
    .filter((r) => isGone(existence.get(r)) && !isShelved(r, shelved, platform, spellings))
    .map((r) => canonicalPathKey(r, platform))
}

/**
 * The folders that lie in none of the gone roots, plus those at or under a shelved worktree and those
 * the shell says to `keep` (paths as listed). Returns the same array when nothing drops.
 */
export function withoutRemovedFolders<F extends { path: string }>(
  folders: F[],
  gone: readonly string[],
  platform: string,
  shelvedPaths: readonly string[] = [],
  spellings?: Spellings,
  keep?: ReadonlySet<string>
): F[] {
  if (gone.length === 0) return folders
  const shelved = shelvedPaths.map((p) => canonicalPathKey(p, platform))
  const kept = folders.filter((f) => {
    if (keep?.has(f.path)) return true
    const k = canonicalPathKey(f.path, platform)
    return !gone.some((g) => inside(k, g)) || isShelved(f.path, shelved, platform, spellings)
  })
  return kept.length === folders.length ? folders : kept
}
