/**
 * Memory safe store S-8: the check rules over one memory. It reads the pages, asks git about watched
 * paths that are not on disk, keeps the answer until something it came from changes, and holds the
 * operator's dismissals in `checks-dismissed.json`. The rules are `mcp/memory-checks-core.ts`.
 *
 * Git is asked only when a watched path is missing, once per `HEAD`, with bounded time and output.
 * A call that fails leaves the path unflagged.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { resolveGitdir } from './git-probe'
import { writePageFile } from './mcp/atomic-write'
import {
  checkFlags,
  dismissalKey,
  goneDetail,
  headHolds,
  parseGitChanges,
  parseHeadTree,
  watchedPaths,
  watchTarget,
  type Dismissal,
  type GitChange,
  type HeadTree,
  type MemoryFlag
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

const GIT_TIMEOUT_MS = 15_000
const GIT_MAX_BYTES = 32 << 20

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code
const read = (file: string): Promise<string | null> => fs.readFile(file, 'utf8').catch(() => null)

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

/**
 * The commit `HEAD` is on, read from git's own files so that a cached answer costs no process. Null
 * without a repository or a commit.
 */
async function headCommit(checkout: string): Promise<string | null> {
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
  // Another ref store (reftable), or a branch with no commit yet.
  return (await git(checkout, ['rev-parse', '--verify', '-q', 'HEAD']))?.trim() || null
}

interface History {
  head: string
  tree?: Promise<HeadTree | null>
  changes?: Promise<GitChange[] | null>
}

const histories = new Map<string, History>()

function historyAt(checkout: string, head: string): History {
  let known = histories.get(checkout)
  if (known?.head !== head) histories.set(checkout, (known = { head }))
  return known
}

const headTree = (checkout: string, head: string): Promise<HeadTree | null> =>
  (historyAt(checkout, head).tree ??= git(checkout, [
    'ls-tree',
    '-r',
    '-t',
    '-z',
    '--full-tree',
    head
  ]).then((out) => (out === null ? null : parseHeadTree(out))))

/** No pathspec: with one, git reads a rename as a removal. */
const headChanges = (checkout: string, head: string): Promise<GitChange[] | null> =>
  (historyAt(checkout, head).changes ??= git(checkout, [
    'log',
    '--diff-filter=DR',
    '--name-status',
    '-M',
    '-z',
    '--format=',
    '--topo-order',
    '--no-show-signature',
    head
  ]).then((out) => (out === null ? null : parseGitChanges(out))))

const onDisk = (checkout: string, watch: string): Promise<boolean> =>
  fs.lstat(path.join(checkout, watchTarget(watch))).then(
    () => true,
    // Anything but "not there" says nothing, so the path counts as present.
    (err) => !['ENOENT', 'ENOTDIR'].includes(codeOf(err) ?? '')
  )

/** The sentence for each watched path that is gone, and whether git answered everything asked. */
async function goneWatches(
  checkout: string,
  head: string | null,
  watches: string[]
): Promise<{ gone: Map<string, string>; codeChecked: boolean }> {
  const gone = new Map<string, string>()
  if (head === null) return { gone, codeChecked: false }
  const present = await Promise.all(watches.map((w) => onDisk(checkout, w)))
  const missing = watches.filter((_, i) => !present[i])
  if (missing.length === 0) return { gone, codeChecked: true }

  const tree = await headTree(checkout, head)
  if (!tree) return { gone, codeChecked: false }
  const left = missing.filter((w) => !headHolds(tree, w))
  if (left.length === 0) return { gone, codeChecked: true }

  const changes = await headChanges(checkout, head)
  if (!changes) return { gone, codeChecked: false }
  for (const watch of left) {
    const detail = goneDetail(watch, changes, tree)
    if (detail) gone.set(watch, detail)
  }
  return { gone, codeChecked: true }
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

interface Answer extends MemoryChecks {
  /** The paths flagged as gone: one made again must drop its flag with no commit. */
  gonePaths: string[]
}

const answers = new Map<string, { key: string; answer: Promise<Answer> }>()

async function compute(
  memoryDir: string,
  checkout: string,
  head: string | null,
  names: string[],
  today: string
): Promise<Answer> {
  const files = await readPages(memoryDir, names)
  const { gone, codeChecked } = await goneWatches(checkout, head, watchedPaths(files, today))
  return { flags: checkFlags({ files, today, gone }), codeChecked, gonePaths: [...gone.keys()] }
}

async function answerFor(memoryDir: string, checkout: string, now: number): Promise<Answer> {
  const [head, pages] = await Promise.all([headCommit(checkout), checkedPages(memoryDir)])
  const today = localDate(now)
  const slot = `${memoryDir}\0${checkout}`
  const key = `${head}|${today}|${pages.stamp}`

  const kept = answers.get(slot)
  if (kept?.key === key) {
    const answer = await kept.answer
    const back = await Promise.all(answer.gonePaths.map((w) => onDisk(checkout, w)))
    if (!back.includes(true)) return answer
  }
  const fresh = compute(memoryDir, checkout, head, pages.names, today)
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
  const wanted: Dismissal[] = [{ entryId, kind, detail }]
  if (other) wanted.push({ entryId: other, kind, detail })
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

/**
 * The flags of the memory at `memoryDir`, whose repository is checked out at `checkout`, without the
 * dismissed ones. Never writes, and never throws: no answer is no flag.
 */
export async function checkMemory(
  memoryDir: string,
  checkout: string,
  now: number = Date.now()
): Promise<MemoryChecks> {
  try {
    const { flags, codeChecked } = await answerFor(memoryDir, checkout, now)
    const { dismissed } = await readDismissed(path.join(memoryDir, DISMISSED)).catch(() => ({
      dismissed: [] as Dismissal[]
    }))
    const hidden = new Set(dismissed.map(dismissalKey))
    return {
      flags: flags.filter((f) => !hidden.has(dismissalKey(f))).map((f) => ({ ...f })),
      codeChecked
    }
  } catch (err) {
    console.warn('[memory] checks failed:', (err as Error).message)
    answers.delete(`${memoryDir}\0${checkout}`)
    return { flags: [], codeChecked: false }
  }
}

/** {@link checkMemory}, the flags alone. */
export async function memoryChecks(
  memoryDir: string,
  checkout: string,
  now?: number
): Promise<MemoryFlag[]> {
  return (await checkMemory(memoryDir, checkout, now)).flags
}
