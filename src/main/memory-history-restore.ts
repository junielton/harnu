/**
 * Bringing a page or a whole memory back from its history (memory safe store S-3). A restore is the
 * one act that can destroy what it is meant to save, so it writes only after a snapshot, under the
 * page's lock, and only over bytes the history holds. It never writes through a link, and a link's
 * target is never written as a page. The answers are facts and codes: the words are the pane's.
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { mkdirDataDir } from './data-dir'
import { serializeByKey } from './roadmap-core'
import { atomicWriteBytes, createPageFile } from './mcp/atomic-write'
import { trackedMemoryLink } from './mcp/memory-folder-link'
import { globalRoot } from './mcp/memory-global-store'
import {
  acceptedAt,
  entriesAt,
  headOf,
  historyDirFor,
  historyStatus,
  LINK,
  runHistoryGit,
  SEEDS,
  snapshotMemory,
  spawnHistoryGit,
  type Entry,
  type HistoryStatus,
  type LeftOutFile
} from './mcp/memory-history-core'
import { clearAtWork, finishClear, restoreAtWork, restoreLockOf } from './mcp/memory-history-pack'
import { isEntryPage, PageEntries, pageText } from './mcp/memory-history-union'
import { indexAfterWrite, withPageFileLock } from './mcp/memory-store'
import { noteMemoryWrite } from './mcp/memory-write-note'

/**
 * Why a page was not written. `left-out`: the history does not take it as it is now. `link`: a link
 * stands where it is, the version asked for is a link, or the one to bring back leads out of the
 * memory. `in-the-way`: something that is no file stands there. `changed`: it has content the
 * restore is not to replace. `unreadable`: it cannot be read. `too-many-versions`: the page was
 * written, from its held version and its newest 500 only.
 */
export type LeftWhy =
  | 'left-out'
  | 'link'
  | 'in-the-way'
  | 'changed'
  | 'write-failed'
  | 'unreadable'
  | 'too-many-versions'

export type RestoreRefusal =
  /** `unchecked`: git could not say whether it tracks the link, so it is worth trying again. */
  | { ok: false; why: 'not-followed'; link: string; unchecked?: true; written?: Written[] }
  | {
      ok: false
      why:
        | 'no-history'
        | 'no-git'
        | 'snapshot-failed'
        | 'busy'
        | 'unknown-change'
        | 'no-earlier-version'
        | LeftWhy
    }

/** Whose history it is, for the confirmation that is asked when that cannot be taken for granted. */
export interface RestoreSource {
  projectKnown: boolean
  setAside: HistoryStatus['setAside']
}

export type RestorePageAnswer =
  /** `written` false: the page was already so. */
  | { ok: true; written: boolean }
  | {
      ok: false
      why: 'confirm'
      /** Give it back as `confirm`. It holds only while what was shown does. */
      token: string
      newest: boolean
      /** How many lines of the page as it is now would go. */
      linesLost: number
      source: RestoreSource
    }
  | RestoreRefusal

export interface BringBack {
  path: string
  /** `join`: the page as it is, with the entries it has lost. */
  what: 'bring-back' | 'join'
}

export interface Written {
  path: string
  /** For a page of entries: how many of them came back. */
  broughtBack?: number
}

export type RestoreMemoryAnswer =
  | { ok: true; written: Written[]; left: { path: string; why: LeftWhy }[] }
  | { ok: false; why: 'confirm'; token: string; would: BringBack[]; source: RestoreSource }
  | RestoreRefusal

export interface HistoryRow {
  commit: string
  at: number
  page: string
  change: 'added' | 'changed' | 'removed'
  /** What the change replaced was a link: it is no version of a page to restore. */
  link?: true
  /** A restore wrote this page: undoing it would take the restored text away again. */
  restored?: true
}

export interface HistoryList {
  rows: HistoryRow[]
  /** The cursor of the next page, or null at the oldest row. */
  next: string | null
}

const PAGE_SIZE = 100
/** Pages of one memory brought back together. */
const AT_ONCE = 8
/** The most versions of one page that are read; the held one is read beside them. */
const MAX_VERSIONS = 500
const BLOBS_MS = 2 * 60_000
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/

// ---- The history ----------------------------------------------------------------

/** git on the history, a path being only itself: no pattern. */
const git = (dir: string, ...args: string[]): Promise<string> =>
  runHistoryGit(dir, ['--literal-pathspecs', ...args])

/** The bytes of a blob, through a file of the history's own: git's output is read as text. */
async function bytesOf(dir: string, oid: string): Promise<Buffer> {
  const name = (await git(dir, 'unpack-file', oid)).trim()
  const file = path.join(historyDirFor(dir), name)
  try {
    return await fs.readFile(file)
  } finally {
    await fs.unlink(file).catch(() => {})
  }
}

/** The id git gives these bytes, in the hash the history uses. */
export const blobId = (like: string, bytes: Buffer): string =>
  createHash(like.length === 40 ? 'sha1' : 'sha256')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex')

/** The blobs `page` has been as a file since the commit `since`, oldest first. */
async function versionsOf(
  dir: string,
  page: string,
  since?: string
): Promise<{ oids: string[]; more: boolean }> {
  const out = await git(
    dir,
    'log',
    '--format=',
    '--raw',
    '--no-abbrev',
    '--no-renames',
    '-z',
    `-n${MAX_VERSIONS + 1}`,
    // This computer's own line: what a loaded backup brought is restored row by row only.
    '--first-parent',
    since ? `${since}..HEAD` : 'HEAD',
    '--',
    page
  )
  // `:<old mode> <new mode> <old id> <new id> <status>`, then the path.
  const oids = out.split('\0').flatMap((token) => {
    const meta = token.replace(/^\n/, '')
    if (!meta.startsWith(':')) return []
    const [, mode, , oid] = meta.slice(1).split(' ')
    return mode === '100644' ? [oid] : []
  })
  return { oids: oids.slice(0, MAX_VERSIONS).reverse(), more: oids.length > MAX_VERSIONS }
}

/** The content of each blob, in the order asked, through one git that streams. */
export function eachBlob(
  dir: string,
  oids: string[],
  take: (bytes: Buffer) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawnHistoryGit(dir, ['cat-file', '--batch'])
    let chunks: Buffer[] = []
    let have = 0
    let size = -1
    const fail = (err: Error): void => {
      child.kill()
      reject(err)
    }
    const timer = setTimeout(() => fail(new Error('cat-file: no answer in time')), BLOBS_MS)
    child.stdout!.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      have += chunk.length
      try {
        for (;;) {
          if (size < 0) {
            const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
            chunks = [all]
            const end = all.indexOf(10)
            if (end < 0) return
            // `<id> blob <size>`
            size = Number(all.toString('latin1', 0, end).split(' ')[2])
            if (!Number.isInteger(size)) throw new Error('cat-file: a version is missing')
            chunks = [all.subarray(end + 1)]
            have = chunks[0].length
          }
          if (have < size + 1) return
          const all = Buffer.concat(chunks)
          take(Buffer.from(all.subarray(0, size)))
          chunks = [all.subarray(size + 1)]
          have = chunks[0].length
          size = -1
        }
      } catch (err) {
        fail(err as Error)
      }
    })
    child.stderr?.resume()
    child.on('error', reject)
    child.on('close', (code: number | null) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(`cat-file: exit ${code}`))
    })
    child.stdin!.on('error', () => {})
    child.stdin!.end(`${oids.join('\n')}\n`)
  })
}

/** Whether the history holds these bytes as the page now; a snapshot is taken if it does not. */
export async function isKept(dir: string, page: string, bytes: Buffer): Promise<boolean> {
  const held = async (): Promise<boolean> => {
    const entry = (await entriesAt(dir, 'HEAD')).get(page)
    return entry !== undefined && entry.mode !== LINK && blobId(entry.oid, bytes) === entry.oid
  }
  if (await held()) return true
  // Whoever takes it, this run or one already under way: the history is what is asked.
  await snapshotMemory(dir)
  return held()
}

// ---- The folder -----------------------------------------------------------------

/** A path of a page inside a memory, and nothing that leads elsewhere. */
export const isPagePath = (page: unknown): page is string =>
  typeof page === 'string' &&
  !path.isAbsolute(page) &&
  page
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')

type There = 'absent' | 'link' | 'in-the-way' | { bytes: Buffer; mode: number }

/** What stands where `page` is, without going through any link below the memory folder. */
export async function look(dir: string, page: string): Promise<There> {
  const parts = page.split('/')
  let at = dir
  let mode = 0
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part)
    const stat = await fs.lstat(at).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null
      throw err
    })
    if (!stat) return 'absent'
    if (stat.isSymbolicLink()) return 'link'
    if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) return 'in-the-way'
    mode = stat.mode & 0o7777
  }
  return { bytes: await fs.readFile(at), mode }
}

/** Whether a link at `page` with this target leads inside the memory, as things are now. */
async function staysInside(dir: string, page: string, target: string): Promise<boolean> {
  // A target may start with `..`, and has it nowhere else.
  const parts = target.split(path.sep === '/' ? '/' : /[\\/]/).filter((p) => p && p !== '.')
  const down = parts.findIndex((p) => p !== '..')
  if (down !== -1 && parts.indexOf('..', down) !== -1) return false
  const inside = (from: string, to: string): boolean =>
    isPagePath(path.relative(from, to).split(path.sep).join('/'))
  const to = path.resolve(dir, path.dirname(page), target)
  if (!inside(dir, to)) return false
  // What is on the disk on the way there counts too.
  let at = dir
  for (const part of path.relative(dir, to).split(path.sep)) {
    at = path.join(at, part)
    const stat = await fs.lstat(at).catch(() => null)
    if (!stat?.isSymbolicLink()) continue
    const end = await fs.realpath(at).catch(() => null)
    if (!end || !inside(await fs.realpath(dir), end)) return false
  }
  return true
}

/** Where the memory folder is on the disk, or would be made. */
async function placeOf(dir: string): Promise<string> {
  const real = await fs.realpath(dir).catch(() => null)
  if (real) return real
  const link = await fs.readlink(dir).catch(() => null)
  if (link !== null) return `${dir} -> ${link}`
  const up = path.dirname(dir)
  return up === dir ? dir : path.join(await placeOf(up), path.basename(dir))
}

/** The memory stays inside its project: a tracked link is not followed. */
export class Moved extends Error {}

/**
 * Put `bytes` at `page`, over what `now` saw there, after one last look: false when something else
 * came to stand there. A page that was not there is created and never over anything; one that was
 * is replaced by a rename, which never writes through a link.
 */
export async function write(
  dir: string,
  page: string,
  mode: string,
  bytes: Buffer,
  now: There,
  home: string
): Promise<boolean> {
  const still = await look(dir, page)
  const same =
    typeof now === 'string'
      ? still === now
      : typeof still !== 'string' && still.bytes.equals(now.bytes)
  if (!same) return false
  if ((await placeOf(dir)) !== home) throw new Moved()
  const file = path.join(dir, page)
  await mkdirDataDir(path.dirname(file))
  if (typeof now !== 'string') {
    await atomicWriteBytes(file, bytes, now.mode)
    return true
  }
  if (mode !== LINK) return createPageFile(file, bytes)
  return fs.symlink(bytes.toString(), file).then(
    () => true,
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'EEXIST') return false
      throw err
    }
  )
}

// ---- What to write --------------------------------------------------------------

/** How many lines of `now` are not in `then`, each counted as often as it is there. */
function linesLost(now: Buffer, then: Buffer): number {
  const left = new Map<string, number>()
  for (const line of pageText(then).split('\n')) left.set(line, (left.get(line) ?? 0) + 1)
  return pageText(now)
    .split('\n')
    .filter((line) => {
      const n = left.get(line) ?? 0
      left.set(line, n - 1)
      return n <= 0
    }).length
}

const isLeftOut = (leftOut: LeftOutFile[], page: string): boolean =>
  leftOut.some((f) => page === f.path || page.startsWith(`${f.path}/`))

interface Step {
  now: There
  what: BringBack['what']
  bytes: () => Promise<Buffer>
  broughtBack?: number
  /** Not every version of the page was read. */
  more?: boolean
}

/** A held page: its good version, and the commit that has it. */
interface Want {
  entry: Entry
  since: string
}

/** A page of entries: what it has had since it was whole, and what it has now. */
async function entriesBack(
  dir: string,
  page: string,
  now: Exclude<There, 'link' | 'in-the-way'>,
  { entry, since }: Want
): Promise<Step | null> {
  const union = new PageEntries(SEEDS[page])
  const { oids, more } = await versionsOf(dir, page, since)
  await eachBlob(dir, [entry.oid, ...oids], (bytes) => union.add(bytes))
  const joined = union.join(now === 'absent' ? null : now.bytes)
  if (!joined) return null
  const what = now === 'absent' ? 'bring-back' : 'join'
  const { bytes, broughtBack } = joined
  return { now, what, bytes: async () => bytes, broughtBack, more }
}

/** A page rewritten whole: with no text left, it gets the newest version that has some. */
async function wholeBack(
  dir: string,
  page: string,
  now: Exclude<There, 'link' | 'in-the-way'>,
  { entry }: Want
): Promise<Step | null> {
  const hasText = (bytes: Buffer): boolean => {
    const text = pageText(bytes)
    return text.trim() !== '' && text !== SEEDS[page]
  }
  if (now !== 'absent' && hasText(now.bytes)) return null
  const newest = async (): Promise<Buffer> => {
    const held = await bytesOf(dir, entry.oid)
    if (hasText(held)) return held
    let found: Buffer | null = null
    // Nothing from before an accepted removal comes back by itself.
    const accepted = (await acceptedAt(dir)) ?? undefined
    const then = accepted ? (await entriesAt(dir, accepted)).get(page) : undefined
    const { oids } = await versionsOf(dir, page, accepted)
    await eachBlob(dir, [...(then ? [then.oid] : []), ...oids], (bytes) => {
      if (hasText(bytes)) found = bytes
    })
    return found ?? held
  }
  if (now === 'absent') return { now, what: 'bring-back', bytes: newest }
  const next = await newest()
  return next.equals(now.bytes) ? null : { now, what: 'bring-back', bytes: async () => next }
}

/** What a held page is to get back, as things stand: null when it has it already. */
async function weigh(
  dir: string,
  page: string,
  want: Want,
  leftOut: LeftOutFile[]
): Promise<Step | LeftWhy | null> {
  const now = await look(dir, page)
  // Only what stands there can be written over: the list is old when the folder is gone.
  if (now !== 'absent' && isLeftOut(leftOut, page)) return 'left-out'
  if (now === 'link' || now === 'in-the-way') return now
  if (want.entry.mode === LINK) {
    if (now !== 'absent') return 'in-the-way'
    const bytes = await bytesOf(dir, want.entry.oid)
    if (!(await staysInside(dir, page, bytes.toString()))) return 'link'
    return { now, what: 'bring-back', bytes: async () => bytes }
  }
  return isEntryPage(page) ? entriesBack(dir, page, now, want) : wholeBack(dir, page, now, want)
}

/** Bring one held page back, under its lock. Null when there was nothing to write. */
function bring(
  dir: string,
  page: string,
  want: Want,
  leftOut: LeftOutFile[],
  home: string
): Promise<{ written: Written; more?: boolean } | LeftWhy | null> {
  return withPageFileLock(path.join(dir, page), async () => {
    // Twice: what came to stand there may be a page an agent has just started.
    for (let attempt = 0; attempt < 2; attempt++) {
      const step = await weigh(dir, page, want, leftOut)
      if (step === null) return null
      if (typeof step === 'string') return step
      const bytes = await step.bytes()
      if (typeof step.now !== 'string' && !(await isKept(dir, page, step.now.bytes))) continue
      if (!(await write(dir, page, want.entry.mode, bytes, step.now, home))) continue
      const { broughtBack, more } = step
      return {
        written: { path: page, ...(broughtBack !== undefined && { broughtBack }) },
        more
      }
    }
    return 'changed'
  })
}

// ---- One restore at a time ------------------------------------------------------

/** Who asked first is served first, in this Harnu. */
const lockQueues = new Map<string, Promise<unknown>>()

/** Null while a restore of this memory is at work, here or in another Harnu. */
const lockRestore = (gitDir: string): Promise<(() => Promise<void>) | null> =>
  serializeByKey(lockQueues, gitDir, () => acquireRestore(gitDir))

async function acquireRestore(gitDir: string): Promise<(() => Promise<void>) | null> {
  await finishClear(gitDir)
  if (await clearAtWork(gitDir)) return null
  await fs.mkdir(gitDir, { recursive: true, mode: 0o700 })
  if (await restoreAtWork(gitDir)) return null
  const lock = restoreLockOf(gitDir)
  if (!(await createPageFile(lock, `${process.pid}\n`, 0o600))) return null
  return async () => {
    await fs.unlink(lock).catch(() => {})
    // A folder that never had a history is not left with an empty one.
    await fs.rmdir(gitDir).catch(() => {})
  }
}

/** The snapshot a restore needs before it writes anything; the refusal when there is none. */
async function refused(dir: string): Promise<RestoreRefusal | null> {
  const outcome = await snapshotMemory(dir)
  if (outcome === 'not-followed') {
    const { notFollowed } = await historyStatus(dir)
    const link = notFollowed?.link ?? ''
    return {
      ok: false,
      why: 'not-followed',
      link,
      ...(notFollowed?.why === 'unknown' && { unchecked: true })
    }
  }
  if (outcome === 'busy') return { ok: false, why: 'busy' }
  if (outcome === 'off') return { ok: false, why: 'no-git' }
  if (outcome === 'failed') return { ok: false, why: 'snapshot-failed' }
  return (await headOf(dir).catch(() => null)) ? null : { ok: false, why: 'no-history' }
}

/** The answer for a memory folder the restore does not follow. */
export async function moved(dir: string, written?: Written[]): Promise<RestoreRefusal> {
  const link = (await trackedMemoryLink(dir))?.link ?? path.basename(dir)
  return { ok: false, why: 'not-followed', link, ...(written && { written }) }
}

/**
 * A restore: locked, after a snapshot, and a failure of the disk or of git is an answer. `empty`:
 * it goes on with no history, as loading a backup on a new computer does.
 */
export async function restoring<T>(
  dir: string,
  work: (home: string) => Promise<T>,
  { empty = false }: { empty?: boolean } = {}
): Promise<T | RestoreRefusal> {
  let unlock: (() => Promise<void>) | null = null
  try {
    unlock = await lockRestore(historyDirFor(dir))
    if (!unlock) return { ok: false, why: 'busy' }
    const no = await refused(dir)
    if (no && !(empty && no.why === 'no-history')) return no
    return await work(await placeOf(dir))
  } catch (err) {
    if (err instanceof Moved) return moved(dir)
    // git is asked for before anything else is done: without it, that is what is said.
    if (/spawn git ENOENT/.test((err as Error).message)) return { ok: false, why: 'no-git' }
    console.warn('[memory history] a restore failed:', (err as Error).message)
    return { ok: false, why: 'write-failed' }
  } finally {
    await unlock?.()
  }
}

/** What follows a write: the history records it, so that it too can be restored back. */
export async function settle(dir: string, wrote: string[]): Promise<void> {
  await snapshotMemory(dir, { wrote })
  noteMemoryWrite(dir)
  if (dir !== path.resolve(globalRoot())) await indexAfterWrite(dir, Date.now())
}

const sourceOf = ({ projectKnown, setAside }: HistoryStatus): RestoreSource => ({
  projectKnown,
  setAside
})

/** Whether what comes back may be another project's: it is shown first then. */
const unsure = (source: RestoreSource): boolean => !source.projectKnown || source.setAside !== null

const tokenOf = (shown: unknown): string =>
  createHash('sha256').update(JSON.stringify(shown)).digest('hex')

// ---- The doors ------------------------------------------------------------------

/** The version of `page` before what `commit` did to it. */
async function beforeChange(
  dir: string,
  commit: unknown,
  page: unknown
): Promise<Entry | 'unknown-change' | 'no-earlier-version' | 'link'> {
  if (typeof commit !== 'string' || !COMMIT.test(commit) || !isPagePath(page)) {
    return 'unknown-change'
  }
  const ours = await git(dir, 'merge-base', '--is-ancestor', commit, 'HEAD').then(
    () => true,
    () => false
  )
  if (!ours) return 'unknown-change'
  const after = (await entriesAt(dir, commit)).get(page)
  const parent = (await git(dir, 'rev-list', '--parents', '-n', '1', commit)).trim().split(' ')[1]
  const before = parent ? (await entriesAt(dir, parent)).get(page) : undefined
  if (before?.oid === after?.oid) return 'unknown-change'
  if (!before) return 'no-earlier-version'
  return before.mode === LINK ? 'link' : before
}

/**
 * Write `page` as it was before the change `commit` made. One that is not the page's newest change,
 * or a history that may be another project's, needs a second call with the `confirm` it is given.
 */
export function restorePage(
  memoryDir: string,
  { commit, page, confirm }: { commit: string; page: string; confirm?: string }
): Promise<RestorePageAnswer> {
  const dir = path.resolve(memoryDir)
  return restoring<RestorePageAnswer>(dir, async (home) => {
    const want = await beforeChange(dir, commit, page)
    if (typeof want === 'string') return { ok: false, why: want }
    const status = await historyStatus(dir)
    const answer = await withPageFileLock(
      path.join(dir, page),
      async (): Promise<RestorePageAnswer> => {
        const old = await bytesOf(dir, want.oid)
        const now = await look(dir, page)
        if (now !== 'absent' && isLeftOut(status.leftOut, page)) {
          return { ok: false, why: 'left-out' }
        }
        if (now === 'link' || now === 'in-the-way') return { ok: false, why: now }
        if (now !== 'absent') {
          if (now.bytes.equals(old)) return { ok: true, written: false }
          if (!(await isKept(dir, page, now.bytes))) return { ok: false, why: 'changed' }
        }
        // Asked after the page as it is now is in the history: an edit of a moment ago counts.
        const newest = (await git(dir, 'log', '-1', '--format=%H', 'HEAD', '--', page)).trim()
        const source = sourceOf(status)
        if (newest !== commit || unsure(source)) {
          const current = now === 'absent' ? '' : blobId(want.oid, now.bytes)
          const token = tokenOf([commit, page, current, source])
          if (confirm !== token) {
            return {
              ok: false,
              why: 'confirm',
              token,
              newest: newest === commit,
              linesLost: now === 'absent' ? 0 : linesLost(now.bytes, old),
              source
            }
          }
        }
        return (await write(dir, page, want.mode, old, now, home))
          ? { ok: true, written: true }
          : { ok: false, why: 'changed' }
      }
    )
    if (answer.ok && answer.written) await settle(dir, [page])
    return answer
  })
}

/**
 * Bring back every held page. A page of entries gets all it has had since it was whole; one that is
 * rewritten whole, with no text left, the newest version that has some.
 */
export function restoreMemory(
  memoryDir: string,
  { confirm }: { confirm?: string } = {}
): Promise<RestoreMemoryAnswer> {
  const dir = path.resolve(memoryDir)
  return restoring<RestoreMemoryAnswer>(dir, async (home) => {
    const status = await historyStatus(dir)
    const tip = (await headOf(dir))!
    const trees = new Map<string, Map<string, Entry>>()
    const left: { path: string; why: LeftWhy }[] = []
    const plan: (BringBack & { want: Want; current: string })[] = []
    for (const held of status.held) {
      const since = held.commit || tip
      if (!trees.has(since)) trees.set(since, await entriesAt(dir, since))
      const entry = trees.get(since)!.get(held.path)
      if (!entry || !isPagePath(held.path)) continue
      const want = { entry, since }
      // One page that cannot be read does not stop the others.
      const step = await weigh(dir, held.path, want, status.leftOut).catch(
        () => 'unreadable' as const
      )
      if (typeof step === 'string') left.push({ path: held.path, why: step })
      else if (step) {
        const current = typeof step.now === 'string' ? '' : blobId(entry.oid, step.now.bytes)
        plan.push({ path: held.path, what: step.what, want, current })
      }
    }

    const source = sourceOf(status)
    if (plan.length > 0 && unsure(source)) {
      const token = tokenOf([plan, source])
      if (confirm !== token) {
        const would = plan.map(({ path: page, what }) => ({ path: page, what }))
        return { ok: false, why: 'confirm', token, would, source }
      }
    }

    const written: Written[] = []
    let stopped = false
    for (let at = 0; at < plan.length && !stopped; at += AT_ONCE) {
      await Promise.all(
        plan.slice(at, at + AT_ONCE).map(async ({ path: page, want }) => {
          const done = await bring(dir, page, want, status.leftOut, home).catch((err) => {
            if (!(err instanceof Moved)) return 'write-failed' as const
            stopped = true
            return null
          })
          if (typeof done === 'string') left.push({ path: page, why: done })
          else if (done) {
            written.push(done.written)
            if (done.more) left.push({ path: page, why: 'too-many-versions' })
          }
        })
      )
    }
    const byPath = (a: { path: string }, b: { path: string }): number =>
      a.path.localeCompare(b.path)
    written.sort(byPath)
    if (stopped) return moved(dir, written)
    if (written.length > 0) {
      await settle(
        dir,
        written.map((w) => w.path)
      )
    }
    return { ok: true, written, left: left.sort(byPath) }
  })
}

const CHANGES: Record<string, HistoryRow['change']> = { A: 'added', D: 'removed' }

/**
 * The changes of a memory, newest first, 100 a page; with `page`, of that page only. The first page
 * takes a snapshot first; one that fails is told by the status, and the list is still given.
 */
export async function listHistory(
  memoryDir: string,
  { page, cursor }: { page?: string; cursor?: string } = {}
): Promise<HistoryList> {
  const dir = path.resolve(memoryDir)
  const none: HistoryList = { rows: [], next: null }
  if (page !== undefined && !isPagePath(page)) return none
  if (cursor === undefined) await snapshotMemory(dir)
  // The commit the list started at, the commits gone by since, and the rows of the next one.
  const at = cursor === undefined ? null : /^([0-9a-f]{40,64}):(\d+):(\d+)$/.exec(cursor)
  const start = cursor === undefined ? await headOf(dir).catch(() => null) : at?.[1]
  if (!start) return none
  const passed = Number(at?.[2] ?? 0)
  const skip = Number(at?.[3] ?? 0)
  const only = page === undefined ? [] : [page]
  const out = await git(
    dir,
    'log',
    '--no-renames',
    '--root',
    // A loaded backup is a second line of history: every commit of both, by its time.
    '--no-merges',
    '--date-order',
    '--full-history',
    `--skip=${passed}`,
    '-z',
    '--raw',
    // The message, between two marks: a restore's names the pages it wrote.
    '--format=%x01%H %ct%x02%B%x02',
    // Every commit has a row at least, so this many hold one page and the row after it.
    `-n${PAGE_SIZE + 2}`,
    start,
    '--',
    ...only
  ).catch(() => '')

  const rows: HistoryRow[] = []
  const tokens = out.split('\0')
  let commit = ''
  let time = 0
  let position = 0
  let seen = 0
  let wrote: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].replace(/^\n/, '')
    if (token.startsWith('\x01')) {
      const [head, message = ''] = token.slice(1).split('\x02')
      const [id, seconds] = head.split(' ')
      const [subject, ...named] = message.split('\n')
      wrote = subject === 'restore' ? named : []
      commit = id
      seen++
      time = Number(seconds) * 1000
      position = 0
      continue
    }
    if (!token) continue
    // `:<old mode> <new mode> <old id> <new id> <status>`, then the path.
    const [from, , , , status] = token.slice(1).split(' ')
    const file = tokens[++i]
    const here = position++
    if (seen === 1 && here < skip) continue
    if (rows.length === PAGE_SIZE) return { rows, next: `${start}:${passed + seen - 1}:${here}` }
    const change = CHANGES[status] ?? 'changed'
    const restored = wrote.includes(file)
    rows.push({
      commit,
      at: time,
      page: file,
      change,
      ...(from === LINK && { link: true }),
      ...(restored && { restored: true })
    })
  }
  return { rows, next: null }
}
