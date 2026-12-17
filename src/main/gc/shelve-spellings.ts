// The shelved list compared in every spelling of a path (AC-17). One folder can be named through a
// symlink or by its real path: the sidebar's rows, the transcripts and the shelved store each keep
// the spelling they were given, so comparing one text with another misses a shelved worktree.
// `shelve-store.ts` stays pure; this is the half that asks the disk.

import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { isInside } from '../containers/containers-core'
import { canonicalPathKey } from './bundle-core'
import { isShelvedFolder, type ShelvedFile } from './shelve-store'

export function stripTrailingSeparator(p: string): string {
  // Don't strip the root: `/` or `C:\` must keep their separator.
  if (p.length <= 1) return p
  if (process.platform === 'win32' && /^[A-Za-z]:\\$/.test(p)) return p
  if (p.endsWith(path.sep) && p !== path.sep) return p.slice(0, -1)
  return p
}

/**
 * Every spelling of a (possibly missing) folder: as given, and with its nearest existing ancestor
 * resolved through symlinks. Rows are stored under either, depending on how the folder was reached.
 */
export async function spellingsOf(rootPath: string): Promise<string[]> {
  const expanded = rootPath.startsWith('~') ? path.join(os.homedir(), rootPath.slice(1)) : rootPath
  const given = stripTrailingSeparator(path.normalize(path.resolve(expanded)))
  const rest: string[] = []
  let cur = given
  for (;;) {
    try {
      const real = await fs.realpath(cur)
      return [...new Set([given, stripTrailingSeparator(path.join(real, ...rest))])]
    } catch {
      const parent = path.dirname(cur)
      if (parent === cur) return [given]
      rest.unshift(path.basename(cur))
      cur = parent
    }
  }
}

const key = (p: string): string => canonicalPathKey(p, process.platform)

/** True when any of a folder's spellings is, or lies inside, one of `roots`. */
export function insideAny(forms: readonly string[], roots: readonly string[]): boolean {
  const keys = roots.map(key)
  return forms.some((f) => keys.some((r) => isInside(key(f), r)))
}

export interface ShelvedLookup {
  /** True when `folder` is a shelved worktree or lies inside one, whatever either is spelled like. */
  covers(folder: string): Promise<boolean>
  /** The spellings of each shelved worktree's path, one list per entry. Resolved once, on first use. */
  roots(): Promise<string[][]>
}

/** Answers for one read of the shelved list. Asks the disk only when the plain comparison says no. */
export function shelvedLookup(file: ShelvedFile): ShelvedLookup {
  let resolved: Promise<string[][]> | null = null
  const roots = (): Promise<string[][]> =>
    (resolved ??= Promise.all(file.entries.map((e) => spellingsOf(e.worktreePath))))
  return {
    roots,
    async covers(folder) {
      if (file.entries.length === 0) return false
      if (isShelvedFolder(file, folder)) return true
      return insideAny(await spellingsOf(folder), (await roots()).flat())
    }
  }
}

/**
 * Every spelling of the shelved worktrees that lie strictly inside a folder (`folder`: its own
 * spellings). One that is the folder itself, or contains it, is left out.
 */
export async function shelvedRootsInside(
  shelved: ShelvedLookup,
  folder: readonly string[]
): Promise<string[]> {
  const own = new Set(folder.map(key))
  return (await shelved.roots())
    .filter((forms) => insideAny(forms, folder) && !forms.some((f) => own.has(key(f))))
    .flat()
}
