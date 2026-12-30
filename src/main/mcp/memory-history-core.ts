/**
 * The history of a memory (memory safe store S-2): a git directory under `~/.harnu/history/`, with
 * the memory folder as its work tree, so that neither a bad edit nor a lost folder loses a page.
 * Only git's plumbing is used, always with the git directory named: the repository around a memory
 * is never discovered, read or written. No Electron; git runs in a child process.
 */

import { createHash } from 'node:crypto'
import { promises as fs, type Stats } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DATA_DIR } from '../data-dir'
import { serializeByKey } from '../roadmap-core'
import { runFile } from '../spawn-runner'
import { atomicWriteFile } from './atomic-write'
import { centralMemoryFolderName, isCentralMemoryFolderName } from './memory-core'
import { globalRoot } from './memory-global-store'
import { DECISIONS_SEED, HOT_SEED } from './memory-store'

export interface HeldPage {
  /** Path inside the memory folder, e.g. `roadmap/T1-card.md`. */
  path: string
  /** `missing`: its removal was not committed. `emptied`: it lost its content. */
  why: 'missing' | 'emptied'
  /** The commit of the history that holds the content to bring back. */
  commit: string
}

export interface LeftOutFile {
  path: string
  why: 'too-big' | 'nested-repo'
}

export interface HistoryStatus {
  /** False without `git`: there is no history then. */
  enabled: boolean
  folderMissing: boolean
  /** When a snapshot last succeeded, whether or not it found a change. */
  lastSnapshotAt: number | null
  lastFailure: { at: number; message: string } | null
  /** How many Markdown pages the history holds now. */
  pages: number
  held: HeldPage[]
  leftOut: LeftOutFile[]
}

export type SnapshotOutcome = 'committed' | 'unchanged' | 'missing' | 'busy' | 'off' | 'failed'

/** An `emptied` record remembers the good version; a `missing` one is still in `HEAD`. */
type Held = { why: 'missing' } | { why: 'emptied'; commit: string; oid: string; bytes: number }

type Failure = NonNullable<HistoryStatus['lastFailure']>

interface State {
  lastSnapshotAt: number | null
  pages: number
  held: Record<string, Held>
  /** The folder was found missing and no run has seen it back yet. */
  missing: boolean
  leftOut: LeftOutFile[]
}

const BRANCH = 'history'
const STATE_FILE = 'harnu-state.json'
/** A file of its own: it is written without the lock, so it must not rewrite what a run holds. */
const FAILURE_FILE = 'harnu-failure.json'
const LOCK_FILE = 'harnu.lock'
const GIT_LOCKS = ['index.lock', 'HEAD.lock', `refs/heads/${BRANCH}.lock`]
/** A lock older than this belongs to a run that died with its process. */
const STALE_LOCK_MS = 5 * 60_000
const GIT_TIMEOUT_MS = 2 * 60_000
const MAX_OUTPUT = 64 * 1024 * 1024
const MAX_FILE_BYTES = 20 * 1024 * 1024
const STAT_BATCH = 64
/** The memory's own `.gitattributes` must not convert a byte. */
const ATTRIBUTES = '* -text -filter -ident !eol !working-tree-encoding\n'
const TEMP_FILE = /\.tmp$|\.harnu-tmp-\d+-\d+$/
const SEEDS: Record<string, string> = { 'hot.md': HOT_SEED, 'decisions.md': DECISIONS_SEED }
const CONFIG = [
  'core.bare=false',
  `core.hooksPath=${os.devNull}`,
  `core.excludesFile=${os.devNull}`,
  `core.attributesFile=${os.devNull}`,
  'core.autocrlf=false',
  'core.safecrlf=false',
  'core.fsmonitor=false',
  'core.untrackedCache=false',
  'core.longpaths=true',
  // A lid closed in the middle of a commit must not leave an empty object.
  'core.fsync=all',
  'core.fsyncMethod=batch',
  'gc.autoDetach=false'
].flatMap((c) => ['-c', c])

/** Where the history of a memory lives: keyed by the checkout, however the folder is stored. */
export function historyDirFor(memoryDir: string): string {
  const dir = path.resolve(memoryDir)
  const parent = path.dirname(dir)
  let name: string
  if (dir === path.resolve(globalRoot())) name = 'global'
  else if (path.basename(dir) === 'memory' && path.basename(parent) === DATA_DIR) {
    name = centralMemoryFolderName(path.dirname(parent))
  } else if (isCentralMemoryFolderName(path.basename(dir))) name = path.basename(dir)
  else name = centralMemoryFolderName(dir)
  return path.join(os.homedir(), '.harnu', 'history', `${name}.git`)
}

// ---- git ----------------------------------------------------------------------

/** The machine's own git set-up, and whatever `GIT_*` Harnu inherited, stay out. */
function gitEnv(): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_'))
  return {
    ...Object.fromEntries(inherited),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Harnu',
    GIT_AUTHOR_EMAIL: 'history@harnu.local',
    GIT_COMMITTER_NAME: 'Harnu',
    GIT_COMMITTER_EMAIL: 'history@harnu.local'
  }
}

async function gitIn(cwd: string | undefined, args: string[], stdin?: string): Promise<string> {
  const run = await runFile('git', args, {
    cwd,
    env: gitEnv(),
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT,
    stdin
  })
  return run.stdout
}

/**
 * git on the history of `memoryDir`. `workTree` is for the commands that look at the folder; the
 * ones that only read the history work without it, so they work when the folder is gone.
 */
export function runHistoryGit(
  memoryDir: string,
  args: string[],
  opts: { stdin?: string; workTree?: boolean } = {}
): Promise<string> {
  const gitDir = historyDirFor(memoryDir)
  const tree = opts.workTree ? [`--work-tree=${path.resolve(memoryDir)}`] : []
  return gitIn(gitDir, [`--git-dir=${gitDir}`, ...tree, ...CONFIG, ...args], opts.stdin)
}

const hasGit = (): Promise<boolean> =>
  gitIn(undefined, ['--version']).then(
    () => true,
    () => false
  )

const nulList = (out: string): string[] => out.split('\0').filter(Boolean)

/** The commit the history is at, or null before the first one. */
const headOf = (memoryDir: string): Promise<string | null> =>
  runHistoryGit(memoryDir, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']).then(
    (out) => out.trim(),
    (err: { code?: unknown }) => {
      if (err.code === 1) return null
      throw err
    }
  )

const filesAt = async (memoryDir: string, commit: string): Promise<string[]> =>
  nulList(await runHistoryGit(memoryDir, ['ls-tree', '-r', '-z', '--name-only', commit]))

const isPage = (file: string): boolean => file.endsWith('.md')

const blobId = (content: string): string =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0${content}`)
    .digest('hex')

const sizeOf = async (memoryDir: string, oid: string): Promise<number> =>
  Number(await runHistoryGit(memoryDir, ['cat-file', '-s', oid]))

/** How many lines of blob `from` are not in blob `to`. */
async function linesGone(memoryDir: string, from: string, to: string): Promise<number> {
  const out = await runHistoryGit(memoryDir, [
    'diff',
    '--numstat',
    '--no-ext-diff',
    '--no-textconv',
    from,
    to
  ])
  return Number(out.split('\t')[1] ?? 0) || 0
}

// ---- State, lock and set-up ---------------------------------------------------

const emptyState = (): State => ({
  lastSnapshotAt: null,
  pages: 0,
  held: {},
  missing: false,
  leftOut: []
})

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch {
    return null
  }
}

const writeJson = (file: string, value: unknown): Promise<void> =>
  atomicWriteFile(file, `${JSON.stringify(value)}\n`, 0o600)

const readState = async (gitDir: string): Promise<State> => ({
  ...emptyState(),
  ...(await readJson<State>(path.join(gitDir, STATE_FILE)))
})

const writeState = (gitDir: string, state: State): Promise<void> =>
  writeJson(path.join(gitDir, STATE_FILE), state)

async function statMaybe(file: string): Promise<Stats | null> {
  try {
    return await fs.stat(file)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw err
  }
}

/** A git directory of ours, whole: a set-up cut short is finished by the next one. */
async function ensureHistory(gitDir: string): Promise<void> {
  const attributes = path.join(gitDir, 'info', 'attributes')
  if (await statMaybe(attributes)) return
  await gitIn(undefined, [
    '-c',
    `init.defaultBranch=${BRANCH}`,
    'init',
    '-q',
    '--bare',
    '--template=',
    gitDir
  ])
  await fs.mkdir(path.dirname(attributes), { recursive: true })
  await atomicWriteFile(attributes, ATTRIBUTES, 0o600)
}

/** Null while another instance is at work on this history. */
async function takeLock(gitDir: string): Promise<(() => Promise<void>) | null> {
  for (const name of [...GIT_LOCKS, LOCK_FILE]) {
    const file = path.join(gitDir, name)
    const stat = await statMaybe(file)
    if (!stat) continue
    if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) await fs.unlink(file).catch(() => {})
    else return null
  }
  const lock = path.join(gitDir, LOCK_FILE)
  try {
    await fs.writeFile(lock, `${process.pid}\n`, { flag: 'wx' })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null
    throw err
  }
  return () => fs.unlink(lock).catch(() => {})
}

// ---- Snapshot -----------------------------------------------------------------

const isLeftOutByName = (file: string): boolean =>
  file === 'index.md' || file.split('/').includes('.index') || TEMP_FILE.test(file)

/**
 * Put the folder's additions, changes and removals in the history's index. What is left out keeps
 * the version the history already had.
 */
async function stage(dir: string): Promise<LeftOutFile[]> {
  const untracked = nulList(
    await runHistoryGit(dir, ['ls-files', '-z', '--others'], { workTree: true })
  )
  const changed = nulList(
    await runHistoryGit(dir, ['diff-files', '-z', '--name-only'], { workTree: true })
  )
  const leftOut: LeftOutFile[] = []
  const paths: string[] = []
  const all = [...untracked, ...changed]
  for (let at = 0; at < all.length; at += STAT_BATCH) {
    await Promise.all(
      all.slice(at, at + STAT_BATCH).map(async (file) => {
        // A repository inside the folder is listed as its directory.
        if (file.endsWith('/')) {
          leftOut.push({ path: file.slice(0, -1), why: 'nested-repo' })
          return
        }
        if (isLeftOutByName(file)) return
        const stat = await fs.lstat(path.join(dir, file)).catch(() => null)
        if (stat?.isFile() && stat.size > MAX_FILE_BYTES) {
          leftOut.push({ path: file, why: 'too-big' })
        } else paths.push(file)
      })
    )
  }
  if (paths.length > 0) {
    await runHistoryGit(dir, ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], {
      workTree: true,
      stdin: `${paths.join('\0')}\0`
    })
  }
  return leftOut
}

interface Change {
  status: string
  path: string
  mode: string
  from: string
  to: string
}

/** What the index holds against `commit`. */
async function changesSince(dir: string, commit: string, workTree: boolean): Promise<Change[]> {
  const out = await runHistoryGit(
    dir,
    ['diff-index', '--cached', '--raw', '-z', '--no-renames', '--abbrev=40', commit],
    { workTree }
  )
  const fields = nulList(out)
  const changes: Change[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [mode, , from, to, status] = fields[i].slice(1).split(' ')
    changes.push({ status, path: fields[i + 1], mode, from, to })
  }
  return changes
}

/** Removals, without the files that only moved: a new file of the same content took its place. */
function removalsOf(changes: Change[]): Change[] {
  const added = new Map<string, number>()
  for (const c of changes) if (c.status === 'A') added.set(c.to, (added.get(c.to) ?? 0) + 1)
  return changes.filter((c) => {
    if (c.status !== 'D') return false
    const twins = added.get(c.from) ?? 0
    if (twins === 0) return true
    added.set(c.from, twins - 1)
    return false
  })
}

/** Whether `after` lost most of what was written in `before`, the lines Harnu writes aside. */
function startedAgain(before: string, after: string, seed: string): boolean {
  const scaffold = new Set(seed.split('\n'))
  const kept = new Set(after.split('\n'))
  const written = before
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('>') && !scaffold.has(line))
  return written.filter((line) => !kept.has(line)).length * 2 > written.length
}

/** Whether `hot.md` or `decisions.md` was gutted by this change. */
async function wasEmptied(dir: string, c: Change): Promise<boolean> {
  const seed = SEEDS[c.path]
  if (c.status !== 'M' || seed === undefined) return false
  if (c.to === blobId(seed)) return true
  if ((await sizeOf(dir, c.to)) * 2 < (await sizeOf(dir, c.from))) return true
  // Decisions are only added to: the seed plus new entries, with little of the old, is a new page.
  if (c.path !== 'decisions.md' || (await linesGone(dir, c.from, c.to)) === 0) return false
  const [before, after] = await Promise.all(
    [c.from, c.to].map((oid) => runHistoryGit(dir, ['cat-file', 'blob', oid]))
  )
  return startedAgain(before, after, seed)
}

/** Whether a page that was gutted has its content again. */
async function isBack(
  dir: string,
  file: string,
  held: Extract<Held, { why: 'emptied' }>
): Promise<boolean> {
  const staged = await runHistoryGit(dir, ['ls-files', '-s', '-z', '--', file], { workTree: true })
  const oid = staged.split(' ')[1]
  if (!oid) return false
  if (file === 'decisions.md') return (await linesGone(dir, held.oid, oid)) === 0
  return oid !== blobId(SEEDS[file]) && (await sizeOf(dir, oid)) * 2 >= held.bytes
}

async function snapshot(dir: string, accept: boolean): Promise<SnapshotOutcome> {
  const gitDir = historyDirFor(dir)
  const there = (await statMaybe(dir))?.isDirectory() === true
  // A folder with no memory gets no history.
  if (!there && !(await statMaybe(path.join(gitDir, 'HEAD')))) return 'missing'
  await fs.mkdir(gitDir, { recursive: true, mode: 0o700 })
  const unlock = await takeLock(gitDir)
  if (!unlock) return 'busy'
  try {
    await ensureHistory(gitDir)
    const state = await readState(gitDir)
    const head = await headOf(dir)
    if (!there && !accept) {
      await writeState(gitDir, { ...state, missing: true })
      return 'missing'
    }

    // With the folder gone, an accepted removal is made from the history alone.
    const workTree = there
    let leftOut: LeftOutFile[] = []
    if (there) {
      // The index starts from the last commit, whatever a run that died left in it.
      await runHistoryGit(dir, ['read-tree', ...(head ? ['-m', head] : ['--empty'])], { workTree })
      leftOut = await stage(dir)
    } else await runHistoryGit(dir, ['read-tree', '--empty'], { workTree })

    const changes = head ? await changesSince(dir, head, workTree) : []
    const removals = removalsOf(changes)
    const held: Record<string, Held> = {}
    let gutted = false

    if (!accept && head) {
      // A page that has its content again was not gutted by the change that brought it back.
      const back = new Set<string>()
      for (const [file, was] of Object.entries(state.held)) {
        if (was.why !== 'emptied') continue
        if (await isBack(dir, file, was)) back.add(file)
        else held[file] = was
      }
      for (const c of changes) {
        if (back.has(c.path) || !(await wasEmptied(dir, c))) continue
        gutted = true
        held[c.path] ??= {
          why: 'emptied',
          commit: head,
          oid: c.from,
          bytes: await sizeOf(dir, c.from)
        }
      }
    }

    const before = head ? (await filesAt(dir, head)).filter(isPage).length : 0
    const lostPages = removals.filter((c) => isPage(c.path)).length
    const atOnce = before >= 3 && lostPages * 2 > before
    const holdAll = state.missing || gutted || atOnce
    const holding = accept ? [] : removals.filter((c) => holdAll || state.held[c.path])
    for (const c of holding) held[c.path] ??= { why: 'missing' }
    if (holding.length > 0) {
      await runHistoryGit(dir, ['update-index', '-z', '--index-info'], {
        workTree,
        stdin: holding.map((c) => `${c.mode} ${c.from}\t${c.path}\0`).join('')
      })
    }

    const added = changes.filter((c) => c.status === 'A' && isPage(c.path)).length
    const deleted = changes.filter((c) => c.status === 'D' && isPage(c.path)).length
    const kept = holding.filter((c) => isPage(c.path)).length
    const next: State = { ...state, held, leftOut, missing: false }
    // Written before the commit, so that a stop in between does not forget what is held.
    await writeState(gitDir, next)

    const tree = (await runHistoryGit(dir, ['write-tree'], { workTree })).trim()
    const headTree = head
      ? (await runHistoryGit(dir, ['rev-parse', `${head}^{tree}`])).trim()
      : null
    const names =
      headTree === null ? nulList(await runHistoryGit(dir, ['ls-files', '-z'], { workTree })) : null
    const changed = headTree === null ? names!.length > 0 : tree !== headTree
    if (changed) {
      const parent = head ? ['-p', head] : []
      const commit = (
        await runHistoryGit(dir, ['commit-tree', tree, ...parent, '-m', 'snapshot'])
      ).trim()
      // Only over the commit this run started from.
      await runHistoryGit(dir, ['update-ref', 'HEAD', commit, head ?? ''])
    }
    await writeState(gitDir, {
      ...next,
      pages: names ? names.filter(isPage).length : before + added - deleted + kept,
      lastSnapshotAt: Date.now()
    })
    if (changed) await runHistoryGit(dir, ['gc', '--auto', '-q']).catch(() => {})
    return changed ? 'committed' : 'unchanged'
  } finally {
    await unlock()
  }
}

// ---- The doors ----------------------------------------------------------------

const queues = new Map<string, Promise<unknown>>()
/** A failure the disk could not be told, as when it is full. */
const unsaved = new Map<string, Failure>()

async function recordFailure(gitDir: string, err: unknown): Promise<void> {
  const failure = { at: Date.now(), message: err instanceof Error ? err.message : String(err) }
  console.warn('[memory history] snapshot failed:', failure.message)
  unsaved.set(gitDir, failure)
  await writeJson(path.join(gitDir, FAILURE_FILE), failure).then(
    () => unsaved.delete(gitDir),
    () => {}
  )
}

async function forgetFailure(gitDir: string): Promise<void> {
  unsaved.delete(gitDir)
  await fs.unlink(path.join(gitDir, FAILURE_FILE)).catch(() => {})
}

/**
 * Keep what the folder holds now. Never throws: a failure is told by {@link historyStatus}.
 * `accept` commits the removals that were held.
 */
export function snapshotMemory(
  memoryDir: string,
  opts: { accept?: boolean } = {}
): Promise<SnapshotOutcome> {
  const dir = path.resolve(memoryDir)
  const gitDir = historyDirFor(dir)
  return serializeByKey(queues, gitDir, async () => {
    try {
      const outcome = await snapshot(dir, opts.accept === true)
      if (outcome === 'committed' || outcome === 'unchanged') await forgetFailure(gitDir)
      return outcome
    } catch (err) {
      if (!(await hasGit())) return 'off'
      await recordFailure(gitDir, err)
      return 'failed'
    }
  })
}

/** The operator's "Accept removal": what is held is committed as it is now. */
export const acceptRemoval = (memoryDir: string): Promise<SnapshotOutcome> =>
  snapshotMemory(memoryDir, { accept: true })

export async function historyStatus(memoryDir: string): Promise<HistoryStatus> {
  const dir = path.resolve(memoryDir)
  const gitDir = historyDirFor(dir)
  const enabled = await hasGit()
  const state = await readState(gitDir)
  const folderMissing = (await statMaybe(dir))?.isDirectory() !== true
  // A history that cannot be read is told by `lastFailure`, not by a status that fails.
  const head = await headOf(dir).catch(() => null)
  const held = new Map<string, Held>(Object.entries(state.held))
  // With the folder gone, every page the history holds is one to bring back.
  if (head && folderMissing) {
    for (const file of await filesAt(dir, head).catch((): string[] => [])) {
      if (!held.has(file)) held.set(file, { why: 'missing' })
    }
  }
  return {
    enabled,
    folderMissing,
    lastSnapshotAt: state.lastSnapshotAt,
    lastFailure: unsaved.get(gitDir) ?? (await readJson<Failure>(path.join(gitDir, FAILURE_FILE))),
    pages: state.pages,
    held: [...held].map(([file, h]) => ({
      path: file,
      why: h.why,
      commit: h.why === 'emptied' ? h.commit : (head ?? '')
    })),
    leftOut: state.leftOut
  }
}
