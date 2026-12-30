/**
 * Memory safe store S-8: the check rules over one memory. It reads the pages, asks git about watched
 * paths that are not on disk, keeps the answer until something it came from changes, and holds the
 * operator's dismissals in `checks-dismissed.json`. The rules are `mcp/memory-checks-core.ts`.
 *
 * Git is asked only when a watched path is missing, once per `HEAD`, with bounded time and output,
 * and a caller waits at most 5 s for it. A call that fails leaves the path unflagged and is made
 * again a minute later, at the soonest.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { resolveGitdir } from './git-probe'
import { writePageFile } from './mcp/atomic-write'
import {
  baseDetail,
  capFlags,
  dismissalKey,
  flagPieces,
  goneDetail,
  headHolds,
  parseGitHistory,
  parseHeadTree,
  standingEntries,
  watchedPaths,
  watchTarget,
  type CheckInput,
  type Dismissal,
  type GitHistory,
  type GonePath,
  type HeadTree,
  type MemoryFlag,
  type Standing
} from './mcp/memory-checks-core'
import type { MemoryFile } from './mcp/memory-core'
import { localDate } from './mcp/memory-entries'
import { typedPageKind } from './mcp/memory-pages-core'
import { noteMemoryWrite } from './mcp/memory-write-note'
import { runFile } from './spawn-runner'

export type { MemoryFlag } from './mcp/memory-checks-core'

export interface MemoryChecks {
  flags: MemoryFlag[]
  /** False when git could not say whether watched code is gone. */
  codeChecked: boolean
}

/** The ids of the standing entries each checked page holds, by page. */
export type PageIds = ReadonlyMap<string, readonly string[]>

const GIT_TIMEOUT_MS = 15_000
const GIT_MAX_BYTES = 32 << 20
/** The longest a caller waits for git; a slower call goes on, and a later caller gets it. */
const CALLER_WAIT_MS = 5_000
/** A failed call is not an answer: it is made again, this long after at the soonest. */
const RETRY_MS = 60_000
/** Above this many entries the event loop gets a turn between pieces of the work. */
const TURN_ABOVE = 2_000

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code
const read = (file: string): Promise<string | null> => fs.readFile(file, 'utf8').catch(() => null)
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** `work`, or `late` when it has not answered by `until`. The work is not stopped. */
async function by<T, L>(until: number, work: Promise<T>, late: L): Promise<T | L> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<L>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, until - performance.now()), late)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

// ---- Git ----------------------------------------------------------------------

/** Git about `checkout` and nothing else, never fetching or asking. Null when it does not answer. */
async function git(checkout: string, args: string[]): Promise<string | null> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  )
  try {
    const { stdout } = await runFile('git', ['-C', checkout, ...args], {
      env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BYTES,
      windowsHide: true
    })
    return stdout
  } catch {
    return null
  }
}

/** One git question: its answer is kept, a failure only holds off the next try. */
interface Question<T> {
  answer?: Promise<T | null>
  failedAt?: number
}

function ask<T>(question: Question<T>, run: () => Promise<T | null>): Promise<T | null> {
  if (question.answer) return question.answer
  if (question.failedAt !== undefined && Date.now() - question.failedAt < RETRY_MS) {
    return Promise.resolve(null)
  }
  const answer = run().then((out) => {
    if (out === null) {
      question.answer = undefined
      question.failedAt = Date.now()
    }
    return out
  })
  question.answer = answer
  return answer
}

const revParses = new Map<string, Question<string>>()

/**
 * The commit `HEAD` is on, read from git's own files so that a cached answer costs no process. Null
 * without a repository or a commit, or when git does not say.
 */
async function headCommit(checkout: string, until: number): Promise<string | null> {
  const dotGit = path.join(checkout, '.git')
  const stat = await fs.stat(dotGit).catch(() => null)
  if (!stat) return null
  const gitDir = stat.isDirectory()
    ? dotGit
    : resolveGitdir((await read(dotGit)) ?? '', checkout, path)
  if (!gitDir) return null
  const head = (await read(path.join(gitDir, 'HEAD')))?.trim() ?? ''
  if (/^[0-9a-f]{40,}$/.test(head)) return head

  const ref = /^ref: (\S+)$/.exec(head)?.[1]
  if (ref) {
    const common = path.resolve(gitDir, (await read(path.join(gitDir, 'commondir')))?.trim() || '.')
    const loose = (await read(path.join(common, ref)))?.trim()
    if (loose && /^[0-9a-f]{40,}$/.test(loose)) return loose
    const packed = (await read(path.join(common, 'packed-refs')))
      ?.split('\n')
      .find((line) => line.trimEnd().endsWith(` ${ref}`))
    if (packed) return packed.slice(0, packed.indexOf(' '))
  }
  // Another ref store (reftable), or a branch with no commit yet. It is asked at each call, since
  // nothing here tells when the answer changed.
  let question = revParses.get(checkout)
  if (!question) revParses.set(checkout, (question = {}))
  const asked = ask(question, async () => {
    const out = await git(checkout, ['rev-parse', '--verify', '-q', 'HEAD'])
    return out?.trim() || null
  }).then((commit) => {
    question.answer = undefined
    return commit
  })
  return by(until, asked, null)
}

interface History {
  head: string
  tree: Question<HeadTree>
  changes: Question<GitHistory>
}

const histories = new Map<string, History>()

function historyAt(checkout: string, head: string): History {
  let known = histories.get(checkout)
  if (known?.head !== head) histories.set(checkout, (known = { head, tree: {}, changes: {} }))
  return known
}

const headTree = (checkout: string, { head, tree }: History): Promise<HeadTree | null> =>
  ask(tree, async () => {
    const out = await git(checkout, ['ls-tree', '-r', '-t', '-z', '--full-tree', head])
    return out === null ? null : parseHeadTree(out)
  })

/** No pathspec: with one, git reads a rename as a removal. */
const headHistory = (checkout: string, { head, changes }: History): Promise<GitHistory | null> =>
  ask(changes, async () => {
    const out = await git(checkout, [
      'log',
      '--diff-filter=DR',
      '--name-status',
      '-M',
      '-z',
      '--format=%x01%cs',
      '--topo-order',
      '--no-show-signature',
      head
    ])
    return out === null ? null : parseGitHistory(out)
  })

const onDisk = (checkout: string, watch: string): Promise<boolean> =>
  fs.lstat(path.join(checkout, watchTarget(watch))).then(
    () => true,
    // Anything but "not there" says nothing, so the path counts as present.
    (err) => !['ENOENT', 'ENOTDIR'].includes(codeOf(err) ?? '')
  )

interface Gone {
  /** Each watched path that is gone. */
  gone: Map<string, GonePath>
  /** Whether git answered everything asked. */
  codeChecked: boolean
  /** When an answer git did not give is due to be asked for again. */
  retryAt?: number
}

const unasked = (retryAt?: number): Gone => ({ gone: new Map(), codeChecked: false, retryAt })

/** What `HEAD` and its history say of the paths that are not on disk. */
async function askHistory(checkout: string, head: string, missing: string[]): Promise<Gone> {
  const history = historyAt(checkout, head)
  const failed = ({ failedAt }: { failedAt?: number }): Gone => unasked(failedAt! + RETRY_MS)
  const gone = new Map<string, GonePath>()

  const tree = await headTree(checkout, history)
  if (!tree) return failed(history.tree)
  const left = missing.filter((w) => !headHolds(tree, w))
  if (left.length === 0) return { gone, codeChecked: true }

  const changes = await headHistory(checkout, history)
  if (!changes) return failed(history.changes)
  for (const watch of left) {
    const found = goneDetail(watch, changes, tree)
    if (found) gone.set(watch, found)
  }
  return { gone, codeChecked: true }
}

async function goneWatches(
  checkout: string,
  head: string | null,
  watches: string[],
  until: number
): Promise<Gone> {
  if (head === null) return unasked()
  const present = await Promise.all(watches.map((w) => onDisk(checkout, w)))
  const missing = watches.filter((_, i) => !present[i])
  if (missing.length === 0) return { gone: new Map(), codeChecked: true }
  // A call still running has not failed: the next caller joins it, at once if it has answered.
  return by(until, askHistory(checkout, head, missing), unasked(0))
}

// ---- The pages ------------------------------------------------------------------

/** The files that hold checked entries, and a stamp that changes when any of them does. */
async function checkedPages(memoryDir: string): Promise<{ names: string[]; stamp: string }> {
  const typed = (await fs.readdir(path.join(memoryDir, 'pages')).catch((): string[] => []))
    .filter((n) => n.endsWith('.md') && typedPageKind(n.slice(0, -3)) !== null)
    .sort()
  const all = ['decisions.md', ...typed.map((n) => `pages/${n}`)]
  const stats = await Promise.all(
    all.map((n) => fs.stat(path.join(memoryDir, n)).catch(() => null))
  )
  const names = all.filter((_, i) => stats[i])
  const stamp = all.map((n, i) => `${n}:${stats[i]?.mtimeMs}:${stats[i]?.size}`).join('|')
  return { names, stamp }
}

async function readPages(memoryDir: string, names: string[]): Promise<MemoryFile[]> {
  const out: MemoryFile[] = []
  for (const name of names) {
    const content = await read(path.join(memoryDir, name))
    if (content !== null) {
      out.push({ page: name.slice(0, -3), content: content.replace(/^\uFEFF/, '') })
    }
  }
  return out
}

// ---- Cached answer ----------------------------------------------------------------

/** What the pane says of one entry. */
interface Named {
  id: string
  page: string
  title: string
  validFrom: string
  /** Its place among the standing entries: what two entries of one day are ordered by. */
  order: number
}

/** Where an entry starts, as its flags say it: an id may stand twice, a place does not. */
const spot = (page: string, startLine: number): string => `${page}\n${startLine}`

interface Answer extends MemoryChecks {
  ids: PageIds
  /** By {@link spot}, in the order the entries stand. */
  named: ReadonlyMap<string, Named>
  /** The paths flagged as gone: one made again must drop its flag with no commit. */
  gonePaths: string[]
  retryAt?: number
}

const answers = new Map<string, { key: string; answer: Promise<Answer> }>()

/** The rules, pausing between pieces when there are many entries. */
async function applyRules(input: CheckInput, standing: Standing): Promise<MemoryFlag[]> {
  const pieces = flagPieces(input, standing)
  for (;;) {
    const piece = pieces.next()
    if (piece.done) return piece.value
    if (standing.length > TURN_ABOVE) await turn()
  }
}

async function compute(
  memoryDir: string,
  checkout: string,
  head: string | null,
  names: string[],
  today: string,
  until: number
): Promise<Answer> {
  const files = await readPages(memoryDir, names)
  const standing = standingEntries(files)
  if (standing.length > TURN_ABOVE) await turn()
  const watches = watchedPaths(standing, today)
  const { gone, codeChecked, retryAt } = await goneWatches(checkout, head, watches, until)
  const flags = await applyRules({ files, today, gone }, standing)
  const ids = new Map<string, string[]>()
  const named = new Map<string, Named>()
  for (const [order, { page, entry }] of standing.entries()) {
    const of = ids.get(page)
    if (of) of.push(entry.meta.id)
    else ids.set(page, [entry.meta.id])
    named.set(spot(page, entry.fromLine ?? entry.startLine), {
      id: entry.meta.id,
      page,
      title: entry.title.slice(0, TITLE_MAX),
      validFrom: entry.meta.validFrom ?? '',
      order
    })
  }
  return { flags, ids, named, codeChecked, retryAt, gonePaths: [...gone.keys()] }
}

async function answerFor(memoryDir: string, checkout: string, now: number): Promise<Answer> {
  const until = performance.now() + CALLER_WAIT_MS
  const [head, pages] = await Promise.all([headCommit(checkout, until), checkedPages(memoryDir)])
  const today = localDate(now)
  const slot = `${memoryDir}\0${checkout}`
  const key = `${head}|${today}|${pages.stamp}`

  const kept = answers.get(slot)
  if (kept?.key === key) {
    const answer = await kept.answer
    const due = answer.retryAt !== undefined && Date.now() >= answer.retryAt
    const back = await Promise.all(answer.gonePaths.map((w) => onDisk(checkout, w)))
    if (!due && !back.includes(true)) return answer
    // Whoever waited on the same answer and got here first has already asked again: that one is it.
    const newer = answers.get(slot)
    if (newer && newer !== kept && newer.key === key) return newer.answer
  }
  const fresh = compute(memoryDir, checkout, head, pages.names, today, until)
  answers.set(slot, { key, answer: fresh })
  return fresh
}

// ---- Dismissed ------------------------------------------------------------------

const DISMISSED = 'checks-dismissed.json'
const LOCK = 'checks-dismissed.lock.tmp'
const STALE_LOCK_MS = 10_000
const LOCK_WAIT_MS = 5_000

interface DismissedFile {
  /** What the file holds, so that a key somebody else wrote there survives. */
  held: Record<string, unknown>
  dismissed: Dismissal[]
  /** There, readable, and not the shape written here. */
  damaged: boolean
}

async function readDismissed(file: string): Promise<DismissedFile> {
  const none: DismissedFile = { held: {}, dismissed: [], damaged: false }
  let text: string
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return none
    throw err
  }
  try {
    const held = JSON.parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>
    if (Array.isArray(held?.dismissed)) {
      const dismissed = (held.dismissed as Dismissal[]).filter(
        (d) => typeof d?.entryId === 'string' && typeof d?.detail === 'string'
      )
      return { held, dismissed, damaged: false }
    }
  } catch {
    /* not JSON */
  }
  return { ...none, damaged: true }
}

/** One writer at a time, across instances: the lock is a file that only one can create. */
async function locked<T>(memoryDir: string, run: () => Promise<T>): Promise<T> {
  const lock = path.join(memoryDir, LOCK)
  const until = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      await (await fs.open(lock, 'wx')).close()
      break
    } catch (err) {
      // Windows answers EPERM for a lock that is on its way out.
      if (!['EEXIST', 'EPERM'].includes(codeOf(err) ?? '') || Date.now() > until) throw err
    }
    const stat = await fs.stat(lock).catch(() => null)
    if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
      // A dead writer's. Of those who saw it, one rename succeeds.
      const aside = `${lock}.${process.pid}`
      await fs.rename(lock, aside).then(
        () => fs.unlink(aside),
        () => {}
      )
    } else {
      await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20))
    }
  }
  try {
    return await run()
  } finally {
    await fs.unlink(lock).catch(() => {})
  }
}

/**
 * Stop showing a flag, to the operator and to agents, until its detail changes. A clash is one
 * judgement about two entries, so both sides go.
 */
export async function dismissMemoryFlag(
  memoryDir: string,
  flag: Pick<MemoryFlag, 'entryId' | 'kind' | 'detail' | 'other'>
): Promise<void> {
  const { entryId, kind, detail, other } = flag
  // Without the count of the flags behind it, which changes while the flag does not.
  const said = baseDetail(detail)
  const wanted: Dismissal[] = [{ entryId, kind, detail: said }]
  if (other) wanted.push({ entryId: other, kind, detail: said })
  const file = path.join(memoryDir, DISMISSED)

  await locked(memoryDir, async () => {
    const { held, dismissed, damaged } = await readDismissed(file)
    const have = new Set(dismissed.map(dismissalKey))
    const added = wanted.filter((d) => !have.has(dismissalKey(d)))
    if (added.length === 0) return
    // What could not be read is kept: a person may be able to read it.
    if (damaged) await fs.copyFile(file, `${file}.damaged`)
    const next = { ...held, dismissed: [...dismissed, ...added] }
    await writePageFile(file, `${JSON.stringify(next, null, 2)}\n`)
    noteMemoryWrite(memoryDir)
  })
}

// ---- What the callers ask -------------------------------------------------------

/** The flags still shown, with the reading they came from. It throws when the pages cannot be checked. */
async function shown(memoryDir: string, checkout: string, now: number): Promise<Answer> {
  try {
    const answer = await answerFor(memoryDir, checkout, now)
    const { dismissed } = await readDismissed(path.join(memoryDir, DISMISSED)).catch(() => ({
      dismissed: [] as Dismissal[]
    }))
    const hidden = new Set(dismissed.map(dismissalKey))
    return { ...answer, flags: capFlags(answer.flags.filter((f) => !hidden.has(dismissalKey(f)))) }
  } catch (err) {
    console.warn('[memory] checks failed:', (err as Error).message)
    answers.delete(`${memoryDir}\0${checkout}`)
    throw err
  }
}

/**
 * {@link checkMemory}, with the ids each page holds, from the same reading of the pages: a caller
 * that may read only some of them need not read them again.
 */
export async function checkMemoryWithIds(
  memoryDir: string,
  checkout: string,
  now: number = Date.now()
): Promise<MemoryChecks & { ids: PageIds }> {
  try {
    const { flags, ids, codeChecked } = await shown(memoryDir, checkout, now)
    // What the screen says of a flag stays out of what sessions are given.
    const given = flags.map((found) => {
      const flag = { ...found }
      delete flag.seen
      return flag
    })
    return { flags: given, ids, codeChecked }
  } catch {
    return { flags: [], ids: new Map(), codeChecked: false }
  }
}

/**
 * The flags of the memory at `memoryDir`, whose repository is checked out at `checkout`, without the
 * dismissed ones. Never writes, and never throws: no answer is no flag.
 */
export async function checkMemory(
  memoryDir: string,
  checkout: string,
  now?: number
): Promise<MemoryChecks> {
  const { flags, codeChecked } = await checkMemoryWithIds(memoryDir, checkout, now)
  return { flags, codeChecked }
}

/** {@link checkMemory}, the flags alone. */
export async function memoryChecks(
  memoryDir: string,
  checkout: string,
  now?: number
): Promise<MemoryFlag[]> {
  return (await checkMemory(memoryDir, checkout, now)).flags
}

// ---- The operator's list --------------------------------------------------------

/** The longest title a row carries. */
const TITLE_MAX = 300

/** One entry a row names, and the file that holds it. */
export interface CheckedEntry {
  id: string
  page: string
  title: string
  file: string
}

/** One thing to look at: a flag, or the two of a clash. */
export interface CheckRow {
  /** What a Dismiss sends back. */
  flag: Pick<MemoryFlag, 'entryId' | 'kind' | 'detail' | 'other'>
  /** The entries this row flags. */
  entryIds: string[]
  /** The older and then the newer of a clash, else the flagged one. */
  entries: CheckedEntry[]
  /** The watched path that is gone, and where a rename took it. */
  path?: string
  movedTo?: string
  /** The last day of an expired entry; absent when what was written is no date. */
  expires?: string
}

export interface CheckList {
  rows: CheckRow[]
  /** Missing code is then not checked. */
  gitMissing: boolean
}

let gitFound = false

/**
 * Whether there is no git at all. It is asked until git is found once, and after that only when a
 * check could not be made. So an install is seen at the next answer, and a removal only once a
 * check needs git and gets none: a history already read answers without it.
 */
async function gitMissing(codeChecked: boolean): Promise<boolean> {
  if (codeChecked && gitFound) return false
  gitFound = await runFile('git', ['--version'], {
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true
  }).then(
    () => true,
    () => false
  )
  return !gitFound
}

/**
 * {@link checkMemory} as the pane lists it, with each entry's title. Unlike it, this throws when the
 * pages cannot be checked: the pane says so.
 */
export async function memoryCheckList(
  memoryDir: string,
  checkout: string,
  now: number = Date.now()
): Promise<CheckList> {
  const { flags, named, codeChecked } = await shown(memoryDir, checkout, now)
  const missing = await gitMissing(codeChecked)
  /** The other side of a clash is known by its id alone: the last one, when an id stands twice. */
  const byId = new Map([...named.values()].map((n) => [n.id, n]))
  const age = ({ validFrom, order }: Named): string =>
    `${validFrom} ${String(order).padStart(9, '0')}`
  const listed = ({ id, page, title }: Named): CheckedEntry => ({
    id,
    page,
    title,
    file: path.join(memoryDir, `${page}.md`)
  })

  const rows = new Map<string, { row: Omit<CheckRow, 'entries'>; sides: Map<string, Named> }>()
  for (const { entryId, page, startLine, kind, detail, other, seen } of flags) {
    const pair = other ? [entryId, other].sort() : [entryId]
    const key = `${pair.join(' ')}\n${kind}\n${baseDetail(detail)}`
    let at = rows.get(key)
    if (!at) {
      const flag = { entryId, kind, detail, ...(other ? { other } : {}) }
      const sides = new Map<string, Named>(other ? [[other, byId.get(other)!]] : [])
      rows.set(key, (at = { row: { flag, entryIds: [], ...seen }, sides }))
    }
    if (at.row.entryIds.includes(entryId)) continue
    at.row.entryIds.push(entryId)
    // The entry that was flagged, not another of its id.
    at.sides.set(entryId, named.get(spot(page, startLine))!)
  }
  return {
    rows: [...rows.values()].map(({ row, sides }) => ({
      ...row,
      entries: [...sides.values()].sort((a, b) => age(a).localeCompare(age(b))).map(listed)
    })),
    gitMissing: missing
  }
}
