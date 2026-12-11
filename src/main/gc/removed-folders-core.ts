// Keeps folders Harnu removed out of the sidebar's folder list (T24). Removing a worktree unpins
// it and drops its rows, but its transcripts stay under `~/.claude/projects`, so every later
// `folders:load` (the renderer's reload after `folders:removed`, a rescan, a restart) listed it
// again. A folder is left out when it lies in a root Harnu recorded as removed
// (`gc-removed-folders.ts`), that root is missing on disk right now, and it is not a shelved
// worktree (shelving removes a folder on purpose and keeps its rows in the Shelved section).
// A root that exists again (a new worktree at the same path) lists normally. Pure.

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
 * Of the candidate roots, the ones that are gone: confirmed missing (an `unknown` probe keeps the
 * folder, as an unmounted drive must not hide rows) and not a shelved worktree or inside one.
 */
export function goneRoots(
  candidates: readonly string[],
  existence: ReadonlyMap<string, 'exists' | 'missing' | 'unknown'>,
  shelvedPaths: readonly string[],
  platform: string
): string[] {
  const shelved = shelvedPaths.map((p) => canonicalPathKey(p, platform))
  return candidates
    .filter((r) => existence.get(r) === 'missing')
    .map((r) => canonicalPathKey(r, platform))
    .filter((rk) => !shelved.some((s) => inside(rk, s) || inside(s, rk)))
}

/** The folders that lie in none of the gone roots. Returns the same array when nothing drops. */
export function withoutRemovedFolders<F extends { path: string }>(
  folders: F[],
  gone: readonly string[],
  platform: string
): F[] {
  if (gone.length === 0) return folders
  const kept = folders.filter((f) => {
    const k = canonicalPathKey(f.path, platform)
    return !gone.some((g) => inside(k, g))
  })
  return kept.length === folders.length ? folders : kept
}
