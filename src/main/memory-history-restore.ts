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
import { atomicWriteBytes, createPageFile } from './mcp/atomic-write'
import { parseEntries } from './mcp/memory-entries'
import { globalRoot } from './mcp/memory-global-store'
import {
  historyDirFor,
  historyStatus,
  runHistoryGit,
  snapshotMemory,
  type HistoryStatus,
  type LeftOutFile
} from './mcp/memory-history-core'
import { restoreLockOf } from './mcp/memory-history-pack'
import { DECISIONS_SEED, HOT_SEED, indexAfterWrite, withPageFileLock } from './mcp/memory-store'
import { noteMemoryWrite } from './mcp/memory-write-note'

/**
 * Why a page was not written. `left-out`: the history does not take it as it is now. `link`: a link
 * stands where it is, the version asked for is a link, or the one to bring back leads out of the
 * memory. `in-the-way`: something that is no file stands there. `changed`: it has content the restore is not to replace.
 */
export type LeftWhy = 'left-out' | 'link' | 'in-the-way' | 'changed' | 'write-failed'

export type RestoreRefusal =
  /** `unchecked`: git could not say whether it tracks the link, so it is worth trying again. */
  | { ok: false; why: 'not-followed'; link: string; unchecked?: true }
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
  /** `join`: the old page, followed by the entries written since it was lost. */
  what: 'bring-back' | 'join'
}

export type RestoreMemoryAnswer =
  | { ok: true; written: string[]; left: { path: string; why: LeftWhy }[] }
  | { ok: false; why: 'confirm'; token: string; would: BringBack[]; source: RestoreSource }
  | RestoreRefusal

export interface HistoryRow {
  commit: string
  at: number
  page: string
  change: 'added' | 'changed' | 'removed'
  /** What the change replaced was a link: it is no version of a page to restore. */
  link?: true
}

export interface HistoryList {
  rows: HistoryRow[]
  /** The cursor of the next page, or null at the oldest row. */
  next: string | null
}

const PAGE_SIZE = 100
/** Pages of one memory brought back together. */
const AT_ONCE = 8
/** A restore lock older than this is nobody's, whatever process has its number now. */
const LOCK_STALE_MS = 10 * 60_000
/** The mode the history gives a link; its content is the link's target. */
const LINK = '120000'
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const SEEDS: Record<string, string> = { 'hot.md': HOT_SEED, 'decisions.md': DECISIONS_SEED }

// ---- The history ----------------------------------------------------------------

/** git on the history, a path being only itself: no pattern. */
const git = (dir: string, ...args: string[]): Promise<string> =>
  runHistoryGit(dir, ['--literal-pathspecs', ...args])

const headOf = (dir: string): Promise<string | null> =>
  git(dir, 'rev-parse', '-q', '--verify', 'HEAD^{commit}').then(
    (out) => out.trim(),
    () => null
  )

interface Entry {
  mode: string
  oid: string
}

/** What a commit holds, by path: all of it, or what is at and under `page`. */
async function treeOf(dir: string, commit: string, page?: string): Promise<Map<string, Entry>> {
  const only = page === undefined ? [] : [page]
  const out = await git(dir, 'ls-tree', '-r', '-z', commit, '--', ...only)
  return new Map(
    out
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const tab = line.indexOf('\t')
        const [mode, , oid] = line.slice(0, tab).split(' ')
        return [line.slice(tab + 1), { mode, oid }]
      })
  )
}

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
const blobId = (like: string, bytes: Buffer): string =>
  createHash(like.length === 40 ? 'sha1' : 'sha256')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex')

/** Whether the history holds these bytes as the page now; a snapshot is taken if it does not. */
async function isKept(dir: string, page: string, bytes: Buffer): Promise<boolean> {
  const held = async (): Promise<boolean> => {
    const entry = (await treeOf(dir, 'HEAD', page)).get(page)
    return entry !== undefined && entry.mode !== LINK && blobId(entry.oid, bytes) === entry.oid
  }
  if (await held()) return true
  // Whoever takes it, this run or one already under way: the history is what is asked.
  await snapshotMemory(dir)
  return held()
}

// ---- The folder -----------------------------------------------------------------

/** A path of a page inside a memory, and nothing that leads elsewhere. */
const isPagePath = (page: unknown): page is string =>
  typeof page === 'string' &&
  !path.isAbsolute(page) &&
  page
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')

type There = 'absent' | 'link' | 'in-the-way' | { bytes: Buffer; mode: number }

/** What stands where `page` is, without going through any link below the memory folder. */
async function look(dir: string, page: string): Promise<There> {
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

/**
 * Put `bytes` at `page`, over what `now` saw there, after one last look: false when something else
 * came to stand there. A page that was not there is created and never over anything; one that was
 * is replaced by a rename, which never writes through a link.
 */
async function write(
  dir: string,
  page: string,
  mode: string,
  bytes: Buffer,
  now: There
): Promise<boolean> {
  const still = await look(dir, page)
  const same =
    typeof now === 'string'
      ? still === now
      : typeof still !== 'string' && still.bytes.equals(now.bytes)
  if (!same) return false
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

const plain = (bytes: Buffer): string =>
  bytes
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\0/g, '')

/**
 * The old page followed by the entries written since it was lost, when `now` is the scaffold seed,
 * or the seed and whole entries of which the old page has none. Null for any other page.
 */
function joined(seed: string, old: Buffer, now: Buffer): Buffer | null {
  const top = seed.trimEnd()
  const text = plain(now)
  if (text.trimEnd() === top) return old
  if (!text.startsWith(`${top}\n`)) return null
  // Cut after each stamp, line by line: a pattern over the whole page takes time by its square.
  const blocks: string[] = []
  let open: string[] = []
  for (const line of text.slice(top.length).split('\n')) {
    open.push(line)
    if (!line.startsWith('> provenance:')) continue
    blocks.push(open.join('\n'))
    open = []
  }
  // What follows the last stamp is no entry.
  if (open.join('').trim() !== '') return null
  const was = plain(old)
  const fresh = [...new Set(blocks.map((b) => b.trim()))].filter((b) => !was.includes(b))
  const ids = new Set(parseEntries(was).map((e) => e.meta.id))
  // An entry the old page has in another form is an edit of it, not a new one.
  if (fresh.length === 0 || fresh.some((b) => parseEntries(b).some((e) => ids.has(e.meta.id)))) {
    return null
  }
  const gap = was.endsWith('\n') ? '\n' : '\n\n'
  return Buffer.concat([old, Buffer.from(`${gap}${fresh.join('\n\n')}\n`)])
}

/** How many lines of `now` are not in `then`, each counted as often as it is there. */
function linesLost(now: Buffer, then: Buffer): number {
  const left = new Map<string, number>()
  for (const line of plain(then).split('\n')) left.set(line, (left.get(line) ?? 0) + 1)
  return plain(now)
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
}

/** What a held page is to get back, as things stand: null when it has it already. */
async function weigh(
  dir: string,
  page: string,
  want: Entry,
  leftOut: LeftOutFile[]
): Promise<Step | LeftWhy | null> {
  const now = await look(dir, page)
  // Only what stands there can be written over: the list is old when the folder is gone.
  if (now !== 'absent' && isLeftOut(leftOut, page)) return 'left-out'
  if (now === 'link' || now === 'in-the-way') return now
  if (now === 'absent') {
    const bytes = (): Promise<Buffer> => bytesOf(dir, want.oid)
    if (want.mode === LINK && !(await staysInside(dir, page, (await bytes()).toString()))) {
      return 'link'
    }
    return { now, what: 'bring-back', bytes }
  }
  if (want.mode === LINK) return 'in-the-way'
  const old = await bytesOf(dir, want.oid)
  if (now.bytes.equals(old)) return null
  const next = SEEDS[page] ? joined(SEEDS[page], old, now.bytes) : null
  return next ? { now, what: 'join', bytes: async () => next } : 'changed'
}

/** Bring one held page back, under its lock. True when it was written. */
function bring(
  dir: string,
  page: string,
  want: Entry,
  leftOut: LeftOutFile[]
): Promise<boolean | LeftWhy> {
  return withPageFileLock(path.join(dir, page), async () => {
    // Twice: what came to stand there may be a page an agent has just started.
    for (let attempt = 0; attempt < 2; attempt++) {
      const step = await weigh(dir, page, want, leftOut)
      if (step === null) return false
      if (typeof step === 'string') return step
      const bytes = await step.bytes()
      if (typeof step.now !== 'string' && !(await isKept(dir, page, step.now.bytes))) continue
      if (await write(dir, page, want.mode, bytes, step.now)) return true
    }
    return 'changed'
  })
}

// ---- One restore at a time ------------------------------------------------------

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Null while a restore of this memory is at work, here or in another Harnu. */
async function lockRestore(gitDir: string): Promise<(() => Promise<void>) | null> {
  await fs.mkdir(gitDir, { recursive: true, mode: 0o700 })
  const lock = restoreLockOf(gitDir)
  const stat = await fs.stat(lock).catch(() => null)
  if (stat) {
    const pid = Number(await fs.readFile(lock, 'utf8').catch(() => ''))
    if (pid > 0 && alive(pid) && Date.now() - stat.mtimeMs < LOCK_STALE_MS) return null
    await fs.unlink(lock).catch(() => {})
  }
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
  return (await headOf(dir)) ? null : { ok: false, why: 'no-history' }
}

/** A restore: locked, after a snapshot, and a failure of the disk or of git is an answer. */
async function restoring<T>(dir: string, work: () => Promise<T>): Promise<T | RestoreRefusal> {
  let unlock: (() => Promise<void>) | null = null
  try {
    unlock = await lockRestore(historyDirFor(dir))
    if (!unlock) return { ok: false, why: 'busy' }
    return (await refused(dir)) ?? (await work())
  } catch (err) {
    console.warn('[memory history] a restore failed:', (err as Error).message)
    return { ok: false, why: 'write-failed' }
  } finally {
    await unlock?.()
  }
}

/** What follows a write: the history records it, so that it too can be restored back. */
async function settle(dir: string): Promise<void> {
  await snapshotMemory(dir)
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
  const after = (await treeOf(dir, commit, page)).get(page)
  const parent = (await git(dir, 'rev-list', '--parents', '-n', '1', commit)).trim().split(' ')[1]
  const before = parent ? (await treeOf(dir, parent, page)).get(page) : undefined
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
  return restoring<RestorePageAnswer>(dir, async () => {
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
        return (await write(dir, page, want.mode, old, now))
          ? { ok: true, written: true }
          : { ok: false, why: 'changed' }
      }
    )
    if (answer.ok && answer.written) await settle(dir)
    return answer
  })
}

/**
 * Bring back every held page. A missing one is written; `hot.md` or `decisions.md` started again
 * from its seed becomes the old page followed by the new entries. Any other page stays as it is.
 */
export function restoreMemory(
  memoryDir: string,
  { confirm }: { confirm?: string } = {}
): Promise<RestoreMemoryAnswer> {
  const dir = path.resolve(memoryDir)
  return restoring<RestoreMemoryAnswer>(dir, async () => {
    const status = await historyStatus(dir)
    const tip = (await headOf(dir))!
    const trees = new Map<string, Map<string, Entry>>()
    const left: { path: string; why: LeftWhy }[] = []
    const plan: (BringBack & { want: Entry; current: string })[] = []
    for (const held of status.held) {
      const commit = held.commit || tip
      if (!trees.has(commit)) trees.set(commit, await treeOf(dir, commit))
      const want = trees.get(commit)!.get(held.path)
      if (!want || !isPagePath(held.path)) continue
      const step = await weigh(dir, held.path, want, status.leftOut)
      if (typeof step === 'string') left.push({ path: held.path, why: step })
      else if (step) {
        const current = typeof step.now === 'string' ? '' : blobId(want.oid, step.now.bytes)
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

    const written: string[] = []
    for (let at = 0; at < plan.length; at += AT_ONCE) {
      await Promise.all(
        plan.slice(at, at + AT_ONCE).map(async ({ path: page, want }) => {
          const done = await bring(dir, page, want, status.leftOut).catch(
            () => 'write-failed' as const
          )
          if (done === true) written.push(page)
          else if (done) left.push({ path: page, why: done })
        })
      )
    }
    if (written.length > 0) await settle(dir)
    left.sort((a, b) => a.path.localeCompare(b.path))
    return { ok: true, written: written.sort(), left }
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
  const at = cursor === undefined ? null : /^([0-9a-f]{40,64}):(\d+)$/.exec(cursor)
  const start = cursor === undefined ? await headOf(dir) : at?.[1]
  if (!start) return none
  const skip = Number(at?.[2] ?? 0)
  const only = page === undefined ? [] : [page]
  const out = await git(
    dir,
    'log',
    '--no-renames',
    '--root',
    '-z',
    '--raw',
    '--format=%x01%H %ct',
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
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].replace(/^\n/, '')
    if (token.startsWith('\x01')) {
      const [id, seconds] = token.slice(1).split(' ')
      commit = id
      time = Number(seconds) * 1000
      position = 0
      continue
    }
    if (!token) continue
    // `:<old mode> <new mode> <old id> <new id> <status>`, then the path.
    const [from, , , , status] = token.slice(1).split(' ')
    const file = tokens[++i]
    const here = position++
    if (commit === start && here < skip) continue
    if (rows.length === PAGE_SIZE) return { rows, next: `${commit}:${here}` }
    const change = CHANGES[status] ?? 'changed'
    rows.push({ commit, at: time, page: file, change, ...(from === LINK && { link: true }) })
  }
  return { rows, next: null }
}
