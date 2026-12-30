/**
 * Save the history of a memory to one file, load one back and clear the history (memory safe store
 * S-5). Each takes the restore's lock and a snapshot first. Loading writes only pages that are not
 * there; the answers are facts and codes, and the words are the pane's.
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  entriesAt,
  historyDirFor,
  historyRoot,
  historyStatus,
  isLeftOutByName,
  LINK,
  SEEDS,
  type LeftOutFile
} from './mcp/memory-history-core'
import {
  historySize,
  hasRoom,
  isDiskFull,
  isHistoryTooLarge,
  MAX_BUNDLE_BYTES,
  joinHistory,
  isProjectOf,
  openBundle,
  rebuildHistory,
  unreadablePages,
  writeBundle,
  type BackupEntry,
  type BadBackup,
  type OpenedBackup
} from './mcp/memory-history-bundle'
import { within } from './mcp/memory-folder-link'
import { WHERE_FILE } from './mcp/memory-core'
import { pageText } from './mcp/memory-history-union'
import { withPageFileLock } from './mcp/memory-store'
import {
  blobId,
  eachBlob,
  isKept,
  isPagePath,
  look,
  Moved,
  moved,
  restoring,
  settle,
  write,
  type RestoreRefusal,
  type RestoreSource
} from './memory-history-restore'
import { rawRm } from './raw-fs'
import { isPidAlive } from './mcp/memory-history-pack'

export type SaveBackupAnswer =
  /** `leftOut`: what of the folder is not in the file, or will not come back from it. */
  | { ok: true; leftOut: { path: string; why: LeftOutFile['why'] | 'link' }[] }
  /** `too-big`: the pages are more than a load takes. `history-too-big`: the whole file is. */
  | {
      ok: false
      why: 'inside-memory' | 'disk-full' | 'save-failed' | 'too-big' | 'history-too-big'
    }
  | RestoreRefusal

/**
 * Why a page of the file was not written. `there`: the folder has a page of its own. `link`: the
 * file has a link, or one stands there. `name`: this computer cannot hold that name.
 */
export type BackupLeftWhy =
  'there' | 'link' | 'name' | 'in-the-way' | 'unreadable' | 'write-failed' | 'disk-full'

export type LoadBackupAnswer =
  | { ok: true; written: string[]; left: { path: string; why: BackupLeftWhy }[] }
  | {
      ok: false
      /** The file is another project's memory: give `token` back as `confirm`. */
      why: 'confirm'
      token: string
      would: { path: string; what: 'bring-back' }[]
      source: RestoreSource
    }
  | { ok: false; why: BadBackup }
  | RestoreRefusal

/** Older histories of this path that Clear history does not touch, and where to find them. */
export interface KeptApart {
  count: number
  /** The one history, or the folder that holds several; under `~` when it is in the home. */
  path: string
}

export type ClearHistoryAnswer =
  | { ok: true }
  /** `versions` saved since `since` would go; `apart` would stay, `unreadable` pages drop out. */
  | {
      ok: false
      why: 'confirm'
      token: string
      versions: number
      since: number
      apart: KeptApart | null
      unreadable: number
    }
  | { ok: false; why: 'held' }
  | RestoreRefusal

const tokenOf = (shown: unknown): string =>
  createHash('sha256').update(JSON.stringify(shown)).digest('hex')

// ---- Save -----------------------------------------------------------------------

/** Where the folder of `file` really is, against the folders nothing is saved into. */
async function isInside(file: string, folders: string[]): Promise<boolean> {
  const real = (dir: string): Promise<string> => fs.realpath(dir).catch(() => path.resolve(dir))
  const at = await real(path.dirname(path.resolve(file)))
  for (const folder of folders) if (within(at, await real(folder))) return true
  return false
}

/** The start of the name of the folder a save of `file` works in: the process's number follows. */
const workOf = (file: string): string => `.${path.basename(file).slice(0, 64)}.`

/** What saves of `file` left when they were killed: folders of that name whose process is gone. */
async function dropKilledSaves(file: string): Promise<void> {
  const folder = path.dirname(file)
  const start = workOf(file)
  for (const entry of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !entry.name.startsWith(start)) continue
    const pid = /^(\d+)\.tmp-[A-Za-z0-9]{6}$/.exec(entry.name.slice(start.length))?.[1]
    if (!pid || isPidAlive(Number(pid))) continue
    await rawRm(path.join(folder, entry.name), { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Write the memory's history to `file`, over what is there, by a temporary file and a rename.
 * Nothing that a load would refuse is saved: `limit` is what a load takes.
 */
export function saveBackup(
  memoryDir: string,
  file: string,
  { global, limit = MAX_BUNDLE_BYTES }: { global: boolean; limit?: number }
): Promise<SaveBackupAnswer> {
  const dir = path.resolve(memoryDir)
  return restoring<SaveBackupAnswer>(dir, async () => {
    if (await isInside(file, [dir, historyRoot()])) return { ok: false, why: 'inside-memory' }
    const status = await historyStatus(dir)
    if (await isHistoryTooLarge(dir, limit)) return { ok: false, why: 'too-big' }
    await dropKilledSaves(file)
    // Git writes the file, and its partial one, in a folder that only this person may open.
    let own: string | null = null
    try {
      own = await fs.mkdtemp(path.join(path.dirname(file), `${workOf(file)}${process.pid}.tmp-`))
      const tmp = path.join(own, 'backup')
      if ((await writeBundle(dir, tmp, global)) === 'busy') return { ok: false, why: 'busy' }
      // Only the written file says how large the old versions make it.
      if ((await fs.stat(tmp)).size > limit) return { ok: false, why: 'history-too-big' }
      // It holds every version of a private memory.
      await fs.chmod(tmp, 0o600).catch(() => {})
      await fs.rename(tmp, file)
    } catch (err) {
      console.warn('[memory history] a backup was not saved:', (err as Error).message)
      return { ok: false, why: isDiskFull(err) ? 'disk-full' : 'save-failed' }
    } finally {
      if (own) await rawRm(own, { recursive: true, force: true }).catch(() => {})
    }
    // A link is in the file as its text, and a load makes none.
    const links = [...(await entriesAt(dir, 'HEAD'))].filter(([, e]) => e.mode === LINK)
    const named = new Set(status.leftOut.map((f) => f.path))
    return {
      ok: true,
      leftOut: [
        ...status.leftOut.map(({ path: at, why }) => ({ path: at, why })),
        ...links
          .filter(([at]) => !named.has(at))
          .map(([at]) => ({ path: at, why: 'link' as const }))
      ]
    }
  })
}

// ---- Load -----------------------------------------------------------------------

/** Names Windows keeps for itself, and characters it cannot put in one. */
const WINDOWS_NAME = /[<>:"\\|?*\p{Cc}]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)|^git~\d/iu

const canHold = (page: string): boolean =>
  page
    .split('/')
    .every(
      (part) =>
        Buffer.byteLength(part) <= 255 && (process.platform !== 'win32' || !WINDOWS_NAME.test(part))
    )

/** A page of the file to write. `seed`: the bytes of the untouched seed it takes the place of. */
interface Missing {
  entry: BackupEntry
  seed?: Buffer
}

/** What the file would write here, and what it leaves with the reason. */
async function planOf(
  dir: string,
  opened: OpenedBackup
): Promise<{ plan: Missing[]; left: { path: string; why: BackupLeftWhy }[] }> {
  const plan: Missing[] = []
  const left: { path: string; why: BackupLeftWhy }[] = []
  for (const entry of opened.entries) {
    const { path: page } = entry
    // Harnu's own, made again on each computer: the index, and where the project is.
    if (isLeftOutByName(page) || page === WHERE_FILE) continue
    const leave = (why: BackupLeftWhy): void => void left.push({ path: page, why })
    if (!canHold(page)) {
      leave('name')
      continue
    }
    let now = await look(dir, page).catch(() => 'unreadable' as const)
    // A link on the way to the page is in its way: the page itself is no link.
    if (now === 'link' && page.includes('/')) {
      if ((await look(dir, path.posix.dirname(page))) === 'link') now = 'in-the-way'
    }
    if (entry.mode === LINK) {
      // No link is made from a file. One that is there already with the same target is the same.
      const same = async (): Promise<boolean> =>
        blobId(entry.oid, Buffer.from(await fs.readlink(path.join(dir, page)))) === entry.oid
      if (now !== 'link' || !(await same().catch(() => false))) leave('link')
    } else if (now === 'unreadable' || now === 'link' || now === 'in-the-way') leave(now)
    else if (now === 'absent') plan.push({ entry })
    else if (blobId(entry.oid, now.bytes) !== entry.oid) {
      // The page Harnu starts a memory with holds nothing of anyone's.
      if (pageText(now.bytes) === SEEDS[page]) plan.push({ entry, seed: now.bytes })
      else leave('there')
    }
  }
  return { plan, left }
}

/** Pages read from the history and written together. */
const BATCH_PAGES = 16
const BATCH_BYTES = 32 * 1024 * 1024

function batches(plan: Missing[]): Missing[][] {
  const out: Missing[][] = []
  let bytes = 0
  for (const step of plan) {
    const last = out[out.length - 1]
    if (!last || last.length === BATCH_PAGES || bytes + step.entry.size > BATCH_BYTES) {
      out.push([step])
      bytes = step.entry.size
    } else {
      last.push(step)
      bytes += step.entry.size
    }
  }
  return out
}

/** One missing page, under its lock: never over anything but the seed that was there. */
function writeMissing(
  dir: string,
  { entry, seed }: Missing,
  bytes: Buffer,
  home: string
): Promise<BackupLeftWhy | null> {
  const { path: page, mode } = entry
  return withPageFileLock(path.join(dir, page), async () => {
    const now = await look(dir, page)
    if (now === 'link' || now === 'in-the-way') return now
    if (now !== 'absent') {
      if (!seed || !now.bytes.equals(seed) || !(await isKept(dir, page, seed))) return 'there'
    }
    return (await write(dir, page, mode, bytes, now, home)) ? null : 'there'
  })
}

/** With less than this free, a load that failed is told as a full disk. */
const NO_ROOM = 1024 * 1024

/**
 * Load the backup at `file`: its history joins the one here, and the pages that are not in the
 * folder are written. A file of another project needs a second call with the `confirm` it is given.
 */
export async function loadBackup(
  memoryDir: string,
  file: string,
  { global, confirm }: { global: boolean; confirm?: string }
): Promise<LoadBackupAnswer> {
  const dir = path.resolve(memoryDir)
  const full = { ok: false, why: 'disk-full' } as const
  // The file is unpacked beside the history: without room for it, nothing is begun.
  const size = (await fs.stat(file).catch(() => null))?.size ?? 0
  if (size <= MAX_BUNDLE_BYTES && !(await hasRoom(historyRoot(), size))) return full
  const answer = await restoring<LoadBackupAnswer>(
    dir,
    async (home) => {
      const opened = await openBundle(dir, file)
      if (typeof opened === 'string') return { ok: false, why: opened }
      try {
        // The whole file is refused: Harnu never writes such a path or mode.
        const bad = opened.entries.some(
          (e) => !isPagePath(e.path) || (e.mode !== '100644' && e.mode !== LINK)
        )
        if (bad) return { ok: false, why: 'not-backup' }
        const { plan, left } = await planOf(dir, opened)
        const need = plan.reduce((sum, p) => sum + p.entry.size, 0)
        if (!(await hasRoom(dir, need + need / 10))) return full
        const same = global
          ? opened.global
          : !opened.global && (await isProjectOf(dir, opened.project))
        if (!same) {
          const token = tokenOf([dir, opened.tip, plan.map((p) => p.entry.path)])
          if (confirm !== token) {
            const would = plan.map(({ entry }) => ({
              path: entry.path,
              what: 'bring-back' as const
            }))
            const source = { projectKnown: false, setAside: null }
            return { ok: false, why: 'confirm', token, would, source }
          }
        }
        try {
          const joined = await joinHistory(dir, opened)
          if (joined !== 'joined') return { ok: false, why: joined }
        } catch (err) {
          if (isDiskFull(err)) return { ok: false, why: 'disk-full' }
          throw err
        }

        const written: string[] = []
        let stopped = false
        for (const batch of batches(plan)) {
          const bytes: Buffer[] = []
          await eachBlob(
            dir,
            batch.map((p) => p.entry.oid),
            (blob) => bytes.push(blob)
          )
          await Promise.all(
            batch.map(async (step, i) => {
              const page = step.entry.path
              const why = await writeMissing(dir, step, bytes[i], home).catch((err) => {
                if (err instanceof Moved) stopped = true
                return isDiskFull(err) ? 'disk-full' : ('write-failed' as const)
              })
              if (why) left.push({ path: page, why })
              else written.push(page)
            })
          )
          if (stopped) return moved(dir)
        }
        written.sort((a, b) => a.localeCompare(b))
        left.sort((a, b) => a.path.localeCompare(b.path))
        // Also with nothing written: the list shows what joined.
        await settle(dir, written)
        return { ok: true, written, left }
      } finally {
        await opened.close()
      }
    },
    { empty: true }
  )
  // Neither git nor the system always says that it was the room.
  if (
    !answer.ok &&
    ['write-failed', 'snapshot-failed', 'damaged'].includes(answer.why) &&
    !((await hasRoom(historyRoot(), NO_ROOM)) && (await hasRoom(dir, NO_ROOM)))
  ) {
    return full
  }
  return answer
}

// ---- Clear history --------------------------------------------------------------

/**
 * The histories set aside because another project stood at this path. They are not this memory's,
 * so they stay; asked of the disk, as a clear writes the history's state anew.
 */
async function keptApart(dir: string): Promise<KeptApart | null> {
  const gitDir = historyDirFor(dir)
  const root = path.dirname(gitDir)
  const prefix = `${path.basename(gitDir, '.git')}.aside-`
  const names = (await fs.readdir(root).catch(() => [])).filter(
    (name) => name.startsWith(prefix) && name.endsWith('.git')
  )
  if (!names.length) return null
  const at = names.length === 1 ? path.join(root, names[0]) : root
  const home = os.homedir()
  const shown = at.startsWith(home + path.sep) ? `~${at.slice(home.length)}` : at
  return { count: names.length, path: shown }
}

/**
 * Remove every earlier version and keep what the folder holds now. It asks first, with what is
 * lost, and refuses while history has the only copy of something.
 */
export function clearHistory(
  memoryDir: string,
  { confirm }: { confirm?: string } = {}
): Promise<ClearHistoryAnswer> {
  const dir = path.resolve(memoryDir)
  return restoring<ClearHistoryAnswer>(dir, async () => {
    const status = await historyStatus(dir)
    if (status.folderMissing || status.held.length > 0) return { ok: false, why: 'held' }
    const size = await historySize(dir)
    const unreadable = await unreadablePages(dir)
    const token = tokenOf([dir, size, unreadable])
    if (confirm !== token) {
      const apart = await keptApart(dir)
      return { ok: false, why: 'confirm', token, ...size, apart, unreadable }
    }
    const done = await rebuildHistory(dir)
    return done === 'cleared' ? { ok: true } : { ok: false, why: done }
  })
}
