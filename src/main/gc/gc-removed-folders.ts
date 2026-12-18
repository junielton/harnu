// Harnu's own record of the folders it removed (delta-2 item 1, proof (a)). A folder that is missing
// is not thereby gone (an unmounted drive is missing too), but one Harnu itself removed is known to
// be gone, however it was removed: this ledger is written at the one door every removal ends at
// (`detachFromSidebar`) and read when transcripts are judged. Small, bounded, best-effort: a damaged
// or unwritable file just means nothing is remembered (and so nothing is proven).

import { app } from 'electron'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  candidateRoots,
  goneRoots,
  isGone,
  withoutRemovedFolders,
  type RootState
} from './removed-folders-core'
import { canonicalPathKey } from './bundle-core'
import { fsPathExistence } from './gc-orphan-existence'
import { SHELVED_FILE, readShelvedForUpdate } from './shelve-store'
import { shelvedLookup, spellingsOf } from './shelve-spellings'
import { withOwner } from '../monitor/stall-owner'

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

const MAX_HOLLOW_DIRS = 200

const isWorktree = (dir: string): Promise<boolean> =>
  fs.lstat(path.join(dir, '.git')).then(
    (s) => s.isFile(), // a linked worktree's `.git` is a file; a clone's is a folder
    () => false
  )

/**
 * True when `root` is there but holds nothing except the way down to linked worktrees: what is left
 * of a removed worktree once one nested in it was restored (`mkdir -p` made the parents again). Only
 * a `.git` that is surely absent counts. Anything else in it (a file, a link, an empty folder, a
 * clone), a folder that cannot be read, or too many of them, makes it an ordinary folder.
 */
async function isHollow(root: string): Promise<boolean> {
  const noGit = await fs.lstat(path.join(root, '.git')).then(
    () => false,
    (err: NodeJS.ErrnoException) => err.code === 'ENOENT'
  )
  if (!noGit) return false
  const queue = [root]
  try {
    if (!(await fs.lstat(root)).isDirectory()) return false // a link somebody made here
    for (let i = 0; i < queue.length; i++) {
      if (i >= MAX_HOLLOW_DIRS) return false
      const entries = await fs.readdir(queue[i]!, { withFileTypes: true })
      if (entries.length === 0) return false
      for (const e of entries) {
        if (!e.isDirectory()) return false
        const dir = path.join(queue[i]!, e.name)
        if (!(await isWorktree(dir))) queue.push(dir)
      }
    }
    return true
  } catch {
    return false
  }
}

/** A listed folder, with what its sessions say about when it was last used. */
interface ListedFolder {
  path: string
  sessions?: ReadonlyArray<{ fileMtime?: number }>
}

/**
 * Of the rows a hollow root would hide, the ones to keep: a folder under it that is not surely gone,
 * and any folder with a session used since the root was made again (or at a time nobody knows).
 */
async function inUseUnder(
  hollow: readonly string[],
  rows: readonly ListedFolder[],
  platform: string
): Promise<Set<string>> {
  const keep = new Set<string>()
  for (const root of hollow) {
    const madeAt = (await fs.lstat(root)).birthtimeMs
    const left = new Set(
      withoutRemovedFolders([...rows], [canonicalPathKey(root, platform)], platform)
    )
    for (const row of rows) {
      if (left.has(row)) continue
      const isRoot = canonicalPathKey(row.path, platform) === canonicalPathKey(root, platform)
      const used = (row.sessions ?? []).some(({ fileMtime: at }) => !at || at >= madeAt)
      if (used || (!isRoot && (await fsPathExistence(row.path)) !== 'missing')) keep.add(row.path)
    }
  }
  return keep
}

/**
 * The sidebar's view of `folders` (T24): the folders Harnu removed, whose folder is still gone, are
 * left out, except a shelved worktree and the folders in it (see `removed-folders-core.ts`). A
 * folder that is back only as the way to a restored worktree counts as gone ({@link isHollow}).
 * Probes only the recorded roots that hold a listed folder. Never rejects: on any failure, a shelved
 * list that is there but cannot be read included, the folders are returned unchanged.
 */
export function hideRemovedFolders<F extends ListedFolder>(folders: F[]): Promise<F[]> {
  // Named as the stall owner `gc:hideRemovedFolders` (T893): the canonical-path helpers it calls
  // (`canonicalPathKey`, `inside`, `isShelved`) are only ever its share, so they are not named alone.
  return withOwner('gc:hideRemovedFolders', 'job', () => hideRemovedFoldersBody(folders))
}

async function hideRemovedFoldersBody<F extends ListedFolder>(folders: F[]): Promise<F[]> {
  try {
    const platform = process.platform
    const ledger = await readRemovedFolders()
    const candidates = candidateRoots(
      ledger,
      folders.map((f) => f.path),
      platform
    )
    if (candidates.length === 0) return folders
    const existence = new Map<string, RootState>()
    for (const r of candidates) {
      const found = await fsPathExistence(r)
      existence.set(r, found === 'exists' && (await isHollow(r)) ? 'hollow' : found)
    }
    const file = await readShelvedForUpdate(path.join(app.getPath('userData'), SHELVED_FILE))
    const shelved = (await shelvedLookup(file).roots()).flat()
    // Links are resolved only when something is shelved, and only for paths that could be hidden.
    const spell = async (paths: string[]): Promise<Map<string, string[]>> =>
      new Map(
        shelved.length === 0
          ? []
          : await Promise.all(paths.map(async (p) => [p, await spellingsOf(p)] as const))
      )
    const absent = candidates.filter((r) => isGone(existence.get(r)))
    const gone = goneRoots(candidates, existence, shelved, platform, await spell(absent))
    const left = new Set(withoutRemovedFolders(folders, gone, platform))
    const doomed = folders.filter((f) => !left.has(f))
    const hollow = candidates.filter((r) => existence.get(r) === 'hollow')
    const keep = await inUseUnder(hollow, doomed, platform)
    const spellings = await spell(doomed.map((f) => f.path))
    return withoutRemovedFolders(folders, gone, platform, shelved, spellings, keep)
  } catch (err) {
    console.warn('[gc] could not filter removed folders', err)
    return folders
  }
}
