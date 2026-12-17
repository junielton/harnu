// Harnu's own record of the folders it removed (delta-2 item 1, proof (a)). A folder that is missing
// is not thereby gone (an unmounted drive is missing too), but one Harnu itself removed is known to
// be gone, however it was removed: this ledger is written at the one door every removal ends at
// (`detachFromSidebar`) and read when transcripts are judged. Small, bounded, best-effort: a damaged
// or unwritable file just means nothing is remembered (and so nothing is proven).

import { app } from 'electron'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { candidateRoots, goneRoots, withoutRemovedFolders } from './removed-folders-core'
import { fsPathExistence, type Existence } from './gc-orphan-existence'
import { SHELVED_FILE, readShelvedForUpdate } from './shelve-store'
import { shelvedLookup, spellingsOf } from './shelve-spellings'

export const MAX_REMOVED_FOLDERS = 2000
const FILE = 'removed-folders.json'

const file = (): string => path.join(app.getPath('userData'), FILE)

interface Ledger {
  version: 1
  /** Oldest first. */
  folders: string[]
}

export async function readRemovedFolders(): Promise<string[]> {
  try {
    const raw = JSON.parse(await fs.readFile(file(), 'utf8')) as Partial<Ledger>
    return Array.isArray(raw.folders)
      ? raw.folders.filter((f): f is string => typeof f === 'string' && f.length > 0)
      : []
  } catch {
    return []
  }
}

let queue: Promise<unknown> = Promise.resolve()

/** Records a removed folder (once, newest last). Serialized; never rejects. */
export function recordRemovedFolder(folder: string): Promise<void> {
  const run = queue.then(async () => {
    try {
      const next = (await readRemovedFolders()).filter((f) => f !== folder)
      next.push(folder)
      const body: Ledger = { version: 1, folders: next.slice(-MAX_REMOVED_FOLDERS) }
      const target = file()
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(`${target}.tmp`, JSON.stringify(body) + '\n', 'utf8')
      await fs.rename(`${target}.tmp`, target)
    } catch (err) {
      console.warn('[gc] could not record a removed folder', err)
    }
  })
  queue = run
  return run
}

/**
 * The sidebar's view of `folders` (T24): the folders Harnu removed, whose folder is still gone, are
 * left out, except a shelved worktree and the folders in it (see `removed-folders-core.ts`). Probes only the recorded roots that
 * hold a listed folder. Never rejects: on any failure, a shelved list that is there but cannot be
 * read included, the folders are returned unchanged.
 */
export async function hideRemovedFolders<F extends { path: string }>(folders: F[]): Promise<F[]> {
  try {
    const platform = process.platform
    const ledger = await readRemovedFolders()
    const candidates = candidateRoots(
      ledger,
      folders.map((f) => f.path),
      platform
    )
    if (candidates.length === 0) return folders
    const existence = new Map<string, Existence>()
    for (const r of candidates) existence.set(r, await fsPathExistence(r))
    const file = await readShelvedForUpdate(path.join(app.getPath('userData'), SHELVED_FILE))
    const shelved = (await shelvedLookup(file).roots()).flat()
    // Links are resolved only when something is shelved, and only for paths that could be hidden.
    const spell = async (paths: string[]): Promise<Map<string, string[]>> =>
      new Map(
        shelved.length === 0
          ? []
          : await Promise.all(paths.map(async (p) => [p, await spellingsOf(p)] as const))
      )
    const missing = candidates.filter((r) => existence.get(r) === 'missing')
    const gone = goneRoots(candidates, existence, shelved, platform, await spell(missing))
    const left = new Set(withoutRemovedFolders(folders, gone, platform))
    const doomed = folders.filter((f) => !left.has(f)).map((f) => f.path)
    return withoutRemovedFolders(folders, gone, platform, shelved, await spell(doomed))
  } catch (err) {
    console.warn('[gc] could not filter removed folders', err)
    return folders
  }
}
