/**
 * The history of a memory as one file, and as a fresh history (memory safe store S-5): writing the
 * git bundle of a backup, opening one that nothing is trusted of, joining it beside the history
 * here, and Clear history. What is written into the memory folder is `memory-backup.ts`'s. No
 * Electron; git runs in a child process, and no bundle is read into memory.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { atomicWriteFile, createPageFile } from './atomic-write'
import { asker, statMaybe } from './memory-folder-link'
import {
  checkoutOf,
  emptyState,
  ensureHistory,
  entriesAt,
  hashOf,
  hasVersion,
  headOf,
  historyDirFor,
  initHistory,
  inHistoryQueue,
  isFolder,
  LINK,
  LOCK_FILE,
  MAX_FILE_BYTES,
  projectAt,
  readState,
  remakeEmpty,
  runGitAt,
  takeLock,
  writeState,
  type Entry,
  type LeftOutFile,
  type State
} from './memory-history-core'
import {
  CAPS,
  clearMarkOf,
  finishClear,
  nextOf,
  oldOf,
  READY_FILE,
  restoreLockOf
} from './memory-history-pack'
import { rawRm } from '../raw-fs'
import { DISK_FULL } from '../../shared/disk-full'

/** Raised when a backup is written so that an older Harnu cannot read it. */
const FORMAT = 1
/** The commit that says what the file is: its parent is the history the file holds. */
const META_REF = 'refs/harnu/backup'
const HISTORY_REF = 'refs/heads/history'
/** A memory's history is far smaller: a file over this is not one. */
export const MAX_BUNDLE_BYTES = 1024 ** 3
const MAX_PAGES = 100_000
/** Where a file is opened before anything of it is trusted: in the history, so it goes with it. */
const INCOMING = 'harnu-incoming'

export const isDiskFull = (err: unknown): boolean =>
  DISK_FULL.test(
    err instanceof Error ? `${(err as NodeJS.ErrnoException).code} ${err.message}` : String(err)
  )

/** Bytes free on the disk `at` is on, or would be; null where the system does not say. */
async function freeAt(at: string): Promise<number | null> {
  try {
    const disk = await fs.statfs(at)
    return disk.blocks > 0 ? disk.bavail * disk.bsize : null
  } catch (err) {
    const up = path.dirname(at)
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || up === at) return null
    return freeAt(up)
  }
}

export async function hasRoom(at: string, bytes: number): Promise<boolean> {
  const free = await freeAt(at)
  return free === null || free >= bytes
}

/** The history's lock, in this Harnu's turn. Null while another one is at work. */
function locked<T>(gitDir: string, run: () => Promise<T>): Promise<T | 'busy'> {
  return inHistoryQueue(gitDir, async () => {
    const unlock = await takeLock(gitDir)
    if (!unlock) return 'busy'
    try {
      return await run()
    } finally {
      await unlock()
    }
  })
}

/** Each page of a commit, with its size. */
async function sizedAt(gitDir: string, commit: string): Promise<BackupEntry[]> {
  const listed = await runGitAt(gitDir, ['ls-tree', '-r', '-l', '-z', commit])
  return listed
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t')
      const [mode, , oid, size] = line.slice(0, tab).split(/ +/)
      // What is no file has no size: it is refused by its mode.
      return { path: line.slice(tab + 1), mode, oid, size: Number(size) || 0 }
    })
}

/**
 * Whether these pages are more than a load takes, so more than a save may offer. A blob counts
 * each time a page names it: that is what would be written.
 */
const tooLarge = (pages: BackupEntry[], limit = MAX_BUNDLE_BYTES): boolean =>
  pages.length > MAX_PAGES || pages.reduce((sum, page) => sum + page.size, 0) > limit

export const isHistoryTooLarge = async (memoryDir: string, limit?: number): Promise<boolean> =>
  tooLarge(await sizedAt(historyDirFor(memoryDir), 'HEAD'), limit)

// ---- Writing a backup -----------------------------------------------------------

/** Write the whole history to `file`, one git bundle. `global`: it is every project's memory. */
export function writeBundle(
  memoryDir: string,
  file: string,
  global: boolean
): Promise<'written' | 'busy'> {
  const gitDir = historyDirFor(memoryDir)
  const git = (args: string[], stdin?: string): Promise<string> => runGitAt(gitDir, args, { stdin })
  return locked(gitDir, async () => {
    const { project } = await readState(gitDir)
    const meta = { harnu: 'memory-backup', format: FORMAT, global, project: project.id }
    const tree = (await git(['mktree'], '')).trim()
    const note = (
      await git(['commit-tree', tree, '-p', 'HEAD', '-F', '-'], JSON.stringify(meta))
    ).trim()
    await git(['update-ref', META_REF, note])
    try {
      await git([...CAPS, 'bundle', 'create', '-q', file, HISTORY_REF, META_REF])
    } finally {
      await git(['update-ref', '-d', META_REF])
    }
    return 'written' as const
  })
}

// ---- Opening one ----------------------------------------------------------------

export interface BackupEntry extends Entry {
  path: string
  size: number
}

export type BadBackup =
  'file-unreadable' | 'not-backup' | 'newer' | 'damaged' | 'too-big' | 'disk-full' | 'other-format'

export interface OpenedBackup {
  /** Its own git directory, to be removed with {@link OpenedBackup.close}. */
  gitDir: string
  tip: string
  format: string
  global: boolean
  /** The first commit of the project it was saved from, when it was known. */
  project: string | null
  /** What the file's newest snapshot holds: every path is checked by the caller. */
  entries: BackupEntry[]
  close: () => Promise<void>
}

/** The refs a bundle says it holds, and its hash. Null for what is not a bundle we write. */
async function headerOf(
  file: string
): Promise<{ format: string; refs: Map<string, string> } | null> {
  const handle = await fs.open(file, 'r')
  let text: string
  try {
    const buffer = Buffer.alloc(16 * 1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    text = buffer.toString('latin1', 0, bytesRead)
  } finally {
    await handle.close()
  }
  const end = text.indexOf('\n\n')
  const [signature, ...lines] = text.slice(0, end).split('\n')
  if (end < 0 || !/^# v[23] git bundle$/.test(signature)) return null
  let format = 'sha1'
  const refs = new Map<string, string>()
  for (const line of lines) {
    const hash = /^@object-format=(sha1|sha256)$/.exec(line)
    if (hash) {
      format = hash[1]
      continue
    }
    // Anything else, a file that needs another to be read among it, is not ours.
    const ref = /^([0-9a-f]{40,64}) (\S+)$/.exec(line)
    if (!ref) return null
    refs.set(ref[2], ref[1])
  }
  return { format, refs }
}

/** What the file says of itself, from the message of its own commit. */
function metaOf(
  commit: string,
  tip: string
): { global: boolean; project: string | null } | 'newer' | null {
  const split = commit.indexOf('\n\n')
  const parents = [...commit.slice(0, split).matchAll(/^parent (\S+)$/gm)].map((m) => m[1])
  let meta: { harnu?: unknown; format?: unknown; global?: unknown; project?: unknown }
  try {
    meta = JSON.parse(commit.slice(split + 2))
  } catch {
    return null
  }
  if (parents.length !== 1 || parents[0] !== tip || meta?.harnu !== 'memory-backup') return null
  if (typeof meta.format !== 'number') return null
  if (meta.format > FORMAT) return 'newer'
  const project = typeof meta.project === 'string' && /^[0-9a-f]{40,64}$/.test(meta.project)
  return { global: meta.global === true, project: project ? (meta.project as string) : null }
}

/**
 * Unpack `file` into a git directory of its own beside the history of `memoryDir`, and check it
 * whole. No hook or setting comes with a bundle, and git here fetches from nowhere.
 */
export async function openBundle(
  memoryDir: string,
  file: string
): Promise<OpenedBackup | BadBackup> {
  const stat = await fs.stat(file).catch(() => null)
  if (!stat?.isFile()) return 'file-unreadable'
  if (stat.size > MAX_BUNDLE_BYTES) return 'too-big'
  const header = await headerOf(file).catch(() => 'file-unreadable' as const)
  if (header === 'file-unreadable') return header
  const tip = header?.refs.get(HISTORY_REF)
  const note = header?.refs.get(META_REF)
  if (!header || !tip || !note || header.refs.size !== 2) return 'not-backup'
  // Versions of two hashes cannot stand in one history: asked before anything is unpacked.
  const here = historyDirFor(memoryDir)
  const ours = await hashOf(here)
  if (ours && ours !== header.format && (await hasVersion(here))) return 'other-format'

  const gitDir = path.join(historyDirFor(memoryDir), INCOMING)
  const close = (): Promise<void> => rawRm(gitDir, { recursive: true, force: true })
  const git = (...args: string[]): Promise<string> => runGitAt(gitDir, args)
  const open = async (): Promise<OpenedBackup | BadBackup> => {
    await close()
    try {
      await initHistory(gitDir, header.format)
    } catch (err) {
      // A git that cannot make that hash cannot read the file either.
      const message = (err as Error).message
      if (header.format === 'sha1' || /ENOENT/.test(message) || isDiskFull(err)) throw err
      return 'other-format'
    }
    await git(...CAPS, 'bundle', 'unbundle', path.resolve(file))
    const meta = metaOf(await git('cat-file', 'commit', note), tip)
    if (!meta) return 'not-backup'
    if (meta === 'newer') return meta
    // Harnu records no file over its limit, in any version.
    const objects = await git('cat-file', '--batch-check', '--batch-all-objects')
    for (const line of objects.split('\n')) {
      const [, type, size] = line.split(' ')
      if (type === 'blob' && Number(size) > MAX_FILE_BYTES) return 'not-backup'
    }
    await git('rev-list', '--objects', '--verify-objects', '--quiet', note)
    const entries = await sizedAt(gitDir, tip)
    if (tooLarge(entries)) return 'too-big'
    return { gitDir, tip, format: header.format, ...meta, entries, close }
  }
  try {
    const opened = await open()
    if (typeof opened === 'string') await close()
    return opened
  } catch (err) {
    await close()
    console.warn('[memory history] a backup was not opened:', (err as Error).message)
    // Without git it is not the file that is at fault.
    if (/ENOENT/.test((err as Error).message)) throw err
    return isDiskFull(err) ? 'disk-full' : 'damaged'
  }
}

/** Whether the project at `memoryDir` has the commit a backup was saved from. */
export async function isProjectOf(memoryDir: string, id: string | null): Promise<boolean> {
  const dir = path.resolve(memoryDir)
  const checkout = (await checkoutOf(dir)) ?? (await readState(historyDirFor(dir))).project.checkout
  if (!id || !checkout || !(await statMaybe(path.join(checkout, '.git')))) return false
  return (await asker()(checkout, ['cat-file', '-e', `${id}^{commit}`])) !== null
}

/**
 * Bring what `opened` holds beside the history here: its commits join, and none of ours goes. With
 * no history here, the file's becomes it.
 */
export function joinHistory(
  memoryDir: string,
  opened: OpenedBackup
): Promise<'joined' | 'busy' | 'other-format'> {
  const dir = path.resolve(memoryDir)
  const gitDir = historyDirFor(dir)
  const git = (args: string[], stdin?: string): Promise<string> => runGitAt(gitDir, args, { stdin })
  const { tip } = opened
  return locked(gitDir, async () => {
    const ours = await hashOf(gitDir)
    if (ours && ours !== opened.format) {
      // Asked again under the lock: a version may have been saved since.
      if (await hasVersion(gitDir)) return 'other-format'
      await remakeEmpty(gitDir, opened.format)
    }
    await ensureHistory(gitDir, opened.format)
    // Taken from the directory that was checked, not from the file again.
    await runGitAt(
      opened.gitDir,
      [...CAPS, 'pack-objects', '--revs', '-q', path.join(gitDir, 'objects', 'pack', 'pack')],
      { stdin: `${tip}\n` }
    )
    const head = await headOf(dir)
    if (head === null) {
      const { another: _, ...project } = await projectAt(dir, emptyState().project, asker())
      await writeState(gitDir, { ...(await readState(gitDir)), project })
      await git(['update-ref', 'HEAD', tip, ''])
      return 'joined' as const
    }
    const held = await git(['merge-base', '--is-ancestor', tip, head]).then(
      () => true,
      () => false
    )
    if (held) return 'joined' as const
    // Our tree as it is: the join changes no page, it only keeps theirs beside ours.
    const tree = (await git(['rev-parse', `${head}^{tree}`])).trim()
    const commit = (
      await git(['commit-tree', tree, '-p', head, '-p', tip, '-F', '-'], 'backup\n')
    ).trim()
    await git(['update-ref', 'HEAD', commit, head])
    return 'joined' as const
  })
}

// ---- Clear history --------------------------------------------------------------

/** Whether the snapshot kept `file` from before, because the folder's could not be taken. */
function isStale(leftOut: LeftOutFile[], file: string, { mode }: Entry): boolean {
  return leftOut.some(({ path: skipped, why }) => {
    if (file !== skipped) return file.startsWith(`${skipped}/`)
    // A link that leads away is named, and kept as it is now.
    return !(mode === LINK && (why === 'outside' || why === 'broken-link'))
  })
}

/** The pages a history with no past would not hold, because they cannot be read now. */
export async function unreadablePages(memoryDir: string): Promise<number> {
  const { leftOut } = await readState(historyDirFor(memoryDir))
  const unread = leftOut.filter((f) => f.why === 'unreadable')
  if (unread.length === 0) return 0
  // What history has of them is left behind, and what it never had does not come in.
  const kept = [...(await entriesAt(memoryDir, 'HEAD'))]
    .filter(([file, entry]) => isStale(unread, file, entry))
    .map(([file]) => file)
  const never = unread.filter(
    ({ path: at }) => !kept.some((file) => file === at || file.startsWith(`${at}/`))
  )
  return kept.length + never.length
}

/** A history at `next` with what the folder holds now, as the last snapshot took it, and no past. */
async function build(dir: string, next: string, state: State): Promise<void> {
  const gitDir = historyDirFor(dir)
  const head = await headOf(dir)
  await rawRm(next, { recursive: true, force: true })
  await initHistory(next, (await hashOf(gitDir)) ?? undefined)
  const entries = [...(await entriesAt(dir, head!))].filter(
    ([file, entry]) => !isStale(state.leftOut, file, entry)
  )
  const git = (args: string[], stdin?: string): Promise<string> => runGitAt(next, args, { stdin })
  if (entries.length > 0) {
    await runGitAt(
      gitDir,
      [...CAPS, 'pack-objects', '-q', path.join(next, 'objects', 'pack', 'pack')],
      { stdin: `${entries.map(([, e]) => e.oid).join('\n')}\n` }
    )
  }
  await git(
    ['update-index', '-z', '--index-info'],
    entries.map(([file, e]) => `${e.mode} ${e.oid}\t${file}\0`).join('')
  )
  const tree = (await git(['write-tree'])).trim()
  const commit = (await git(['commit-tree', tree, '-F', '-'], 'snapshot\n')).trim()
  await git(['update-ref', 'HEAD', commit, ''])
  await writeState(next, {
    ...emptyState(),
    lastSnapshotAt: Date.now(),
    pages: entries.filter(([file]) => file.endsWith('.md')).length,
    leftOut: state.leftOut,
    project: state.project,
    setAside: state.setAside
  })
  // It takes the place of a history that is locked: it is locked too, until it is there.
  for (const lock of [path.join(next, LOCK_FILE), restoreLockOf(next)]) {
    await createPageFile(lock, `${process.pid}\n`, 0o600)
  }
  await atomicWriteFile(path.join(next, READY_FILE), '', 0o600)
}

/** Rename `next` to `gitDir`. Another Harnu may have started an empty folder there. */
async function putInPlace(next: string, gitDir: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(next, gitDir)
      return
    } catch (err) {
      if (attempt === 40) throw err
      await fs.rmdir(gitDir).catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

/** What Clear history takes away: how many versions, and since when. */
export async function historySize(memoryDir: string): Promise<{ versions: number; since: number }> {
  const out = await runGitAt(historyDirFor(memoryDir), [
    'log',
    '--no-merges',
    '--format=%ct',
    'HEAD'
  ])
  const times = out.split('\n').filter(Boolean).map(Number)
  return { versions: times.length, since: times.reduce((a, b) => Math.min(a, b)) * 1000 }
}

/**
 * Put a history with no past in the history's place. It is built beside, then they change places:
 * cut short at any point, the next look finds the old one or the new one, whole. `held`: history
 * has the only copy of something.
 */
export function rebuildHistory(memoryDir: string): Promise<'cleared' | 'held' | 'busy'> {
  const dir = path.resolve(memoryDir)
  const gitDir = historyDirFor(dir)
  return inHistoryQueue(gitDir, async () => {
    const mark = clearMarkOf(gitDir)
    if (!(await createPageFile(mark, `${process.pid}\n`, 0o600))) return 'busy'
    let unlock: (() => Promise<void>) | null = null
    try {
      unlock = await takeLock(gitDir, true)
      if (!unlock) return 'busy'
      const state = await readState(gitDir)
      // Asked under the lock: a snapshot may have held something since the question.
      if (state.missing || Object.keys(state.held).length > 0 || !(await isFolder(dir))) {
        return 'held'
      }
      await build(dir, nextOf(gitDir), state)
      await fs.rename(gitDir, oldOf(gitDir))
      await putInPlace(nextOf(gitDir), gitDir)
      await rawRm(oldOf(gitDir), { recursive: true, force: true })
      return 'cleared'
    } finally {
      await unlock?.()
      await fs.unlink(mark).catch(() => {})
      // Whatever stopped it, one history is left standing.
      await finishClear(gitDir)
    }
  })
}
