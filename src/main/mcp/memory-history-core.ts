/**
 * The history of a memory (memory safe store S-2): a git directory under `~/.harnu/history/`, with
 * a copy of everything the memory folder holds, so that neither a bad edit nor a lost folder loses a
 * page. This module reads the folder itself and hands git the files to hash, one path through "which
 * files, and why not": git never walks the folder. The project's own repository is only asked for
 * its first commit, never written. No Electron; git runs in a child process.
 */

import { createHash } from 'node:crypto'
import { promises as fs, type Stats } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DATA_DIR } from '../data-dir'
import { rawRm } from '../raw-fs'
import { serializeByKey } from '../roadmap-core'
import { atomicWriteFile, createPageFile } from './atomic-write'
import { centralMemoryFolderName, isCentralMemoryFolderName, WHERE_FILE } from './memory-core'
import { globalRoot } from './memory-global-store'
import {
  asker,
  trackedMemoryLink,
  emptyConfig,
  emptyHooks,
  ensureEmpty,
  gitIn,
  spawnGit,
  statMaybe,
  within,
  type Ask,
  type NotFollowed
} from './memory-folder-link'
import {
  clearAtWork,
  finishClear,
  lockOwnerGone,
  packHistory,
  READY_FILE,
  STALE_LOCK_MS
} from './memory-history-pack'
import { goneFrom, isEntryPage, linesLost, partsOf } from './memory-history-union'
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
  /**
   * Why the folder's `path` (a file, or a folder with all in it) is not in the history as it is now.
   * A file the history already had of it is kept. A link is kept as its text and never followed;
   * `outside`: it leads out of the memory's own folder, or into a `.git`, and what is there is not
   * kept. `in-the-way`: it stands where a held page was.
   */
  why:
    | 'too-big'
    | 'nested-repo'
    | 'unreadable'
    | 'not-a-file'
    | 'broken-link'
    | 'outside'
    | 'in-the-way'
}

export type { NotFollowed }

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
  /** Names `held` as it is now: what Accept removal is given, to say what was seen. */
  heldToken: string
  leftOut: LeftOutFile[]
  /** The memory folder is a link that is not followed: no snapshot. Told until one succeeds. */
  notFollowed: NotFollowed | null
  /** False when what is at this path cannot be compared with what the history was taken from. */
  projectKnown: boolean
  /** The history of another project that was at this path: its name, beside this one. */
  setAside: { at: number; name: string } | null
}

/** `confirm`: more or less is held than the accept was given; nothing was accepted. */
export type SnapshotOutcome =
  'committed' | 'unchanged' | 'missing' | 'not-followed' | 'busy' | 'off' | 'failed' | 'confirm'

/** What one snapshot is asked for. */
interface Asked {
  accept: boolean
  /** The `heldToken` of what the person saw. */
  seen?: string
  wrote: ReadonlySet<string>
}

/** An `emptied` record remembers the good version; a `missing` one is still in `HEAD`. */
type Held = { why: 'missing' } | { why: 'emptied'; commit: string; oid: string; bytes: number }

type Failure = NonNullable<HistoryStatus['lastFailure']>

/** The project a history is of: told by the id of its first commit. */
export interface Project {
  checkout: string | null
  id: string | null
  known: boolean
}

export interface State {
  lastSnapshotAt: number | null
  pages: number
  held: Record<string, Held>
  /** The folder was found missing and no run has seen it back yet. */
  missing: boolean
  leftOut: LeftOutFile[]
  project: Project
  setAside: HistoryStatus['setAside']
  /** The commit of the last Accept removal: nothing older comes back by itself. */
  accepted?: string
}

export const BRANCH = 'history'
const STATE_FILE = 'harnu-state.json'
/** A file of its own: it is written without the lock, so it must not rewrite what a run holds. */
const FAILURE_FILE = 'harnu-failure.json'
/** What each file was when it was last hashed, so that an unchanged one is not read again. */
const SEEN_FILE = 'harnu-seen.json'
/** The memory this history is owed a snapshot of: quit could not take it. */
const OWED_FILE = 'harnu-owed.json'
export const LOCK_FILE = 'harnu.lock'
const GIT_LOCKS = ['index.lock', 'HEAD.lock', 'config.lock', 'packed-refs.lock']
/** A lock dated further ahead than this was left before the clock was set back. */
const AHEAD_MS = 5_000
/** A file changed this recently could change again and keep its times: it is read again. */
const UNSETTLED_MS = 2_000
export const MAX_FILE_BYTES = 20 * 1024 * 1024
/** How many paths are asked of the disk at once: what bounds the work between two turns of the loop. */
export const BATCH = 64
/** `hash-object` syncs each object by itself: several at once share the wait for the disk. */
const HASHERS = 4
/** How many memories are snapshotted at once. */
const AT_ONCE = 3
/** How a file and a link are marked in a git tree. */
const FILE = '100644'
export const LINK = '120000'
/** A link of this name is one git refuses to store. */
const UNSTORABLE_LINK = /^\.gitmodules$/i
const TEMP_FILE = /\.tmp$|\.harnu-tmp-\d+-\d+$/
export const SEEDS: Record<string, string> = { 'hot.md': HOT_SEED, 'decisions.md': DECISIONS_SEED }

export const historyRoot = (): string => path.join(os.homedir(), '.harnu', 'history')

const configArgs = (): string[] =>
  [
    `core.hooksPath=${emptyHooks()}`,
    `core.attributesFile=${emptyConfig()}`,
    `core.excludesFile=${emptyConfig()}`,
    // Names git would refuse to check out (`git~1`) are pages like any other: nothing is checked out.
    'core.protectNTFS=false',
    'core.protectHFS=false',
    'core.longpaths=true',
    // A commit graph left half written would stop every later `gc`.
    'gc.writeCommitGraph=false',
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
  return path.join(historyRoot(), `${name}.git`)
}

// ---- git ----------------------------------------------------------------------

/** git on a git directory of ours, set up as a history is. */
export const runGitAt = (
  gitDir: string,
  args: string[],
  opts: { stdin?: string } = {}
): Promise<string> => gitIn(gitDir, [`--git-dir=${gitDir}`, ...configArgs(), ...args], opts)

/** git on the history of `memoryDir`. It needs no work tree, so it works with the folder gone. */
export const runHistoryGit = (
  memoryDir: string,
  args: string[],
  opts: { stdin?: string } = {}
): Promise<string> => runGitAt(historyDirFor(memoryDir), args, opts)

const hasGit = (): Promise<boolean> =>
  gitIn(undefined, ['--version']).then(
    () => true,
    () => false
  )

/** {@link runHistoryGit}, its output taken as it comes. */
export function spawnHistoryGit(memoryDir: string, args: string[]): ReturnType<typeof spawnGit> {
  const gitDir = historyDirFor(memoryDir)
  return spawnGit(gitDir, [`--git-dir=${gitDir}`, ...configArgs(), ...args])
}

const nulList = (out: string): string[] => out.split('\0').filter(Boolean)

/** The commit the history is at, or null before the first one. */
export const headOf = (memoryDir: string): Promise<string | null> =>
  runHistoryGit(memoryDir, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']).then(
    (out) => out.trim(),
    (err: { code?: unknown }) => {
      if (err.code === 1) return null
      throw err
    }
  )

export interface Entry {
  mode: string
  oid: string
}

/** What a commit of the history holds, by path. */
export async function entriesAt(memoryDir: string, commit: string): Promise<Map<string, Entry>> {
  const out = await runHistoryGit(memoryDir, ['ls-tree', '-r', '-z', commit])
  return new Map(
    nulList(out).map((line) => {
      const tab = line.indexOf('\t')
      const [mode, , oid] = line.slice(0, tab).split(' ')
      return [line.slice(tab + 1), { mode, oid }]
    })
  )
}

const isPage = (file: string): boolean => file.endsWith('.md')

/** A page's text, without the NUL bytes a crash or a slip can put in it. */
const textOf = async (memoryDir: string, oid: string): Promise<string> =>
  (await runHistoryGit(memoryDir, ['cat-file', 'blob', oid])).replace(/\0/g, '')

// ---- State, lock and set-up ---------------------------------------------------

export const emptyState = (): State => ({
  lastSnapshotAt: null,
  pages: 0,
  held: {},
  missing: false,
  leftOut: [],
  project: { checkout: null, id: null, known: false },
  setAside: null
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

export const readState = async (gitDir: string): Promise<State> => ({
  ...emptyState(),
  ...(await readJson<State>(path.join(gitDir, STATE_FILE)))
})

export const writeState = (gitDir: string, state: State): Promise<void> =>
  writeJson(path.join(gitDir, STATE_FILE), state)

/** An empty git directory of ours, with its branch. `format`: git's hash, when not its default. */
export async function initHistory(gitDir: string, format?: string): Promise<void> {
  const init = (hash: string[]): Promise<string> =>
    gitIn(undefined, ['init', '-q', '--bare', '--template=', ...hash, gitDir])
  await init(format ? [`--object-format=${format}`] : []).catch((err) => {
    // A git from before the option makes sha1, its only one.
    if (format !== 'sha1') throw err
    return init([])
  })
  // Named by us, not by git's default, which an older git takes from nowhere we control.
  await gitIn(undefined, [`--git-dir=${gitDir}`, 'symbolic-ref', 'HEAD', `refs/heads/${BRANCH}`])
}

/** The hash a git directory is written in; null where there is none. */
export const hashOf = (gitDir: string): Promise<string | null> =>
  runGitAt(gitDir, ['rev-parse', '--show-object-format']).then(
    (out) => (out.trim() === 'sha256' ? 'sha256' : 'sha1'),
    () => null
  )

/** Whether it holds any version. One that cannot be asked is taken to hold one. */
export const hasVersion = (gitDir: string): Promise<boolean> =>
  runGitAt(gitDir, ['for-each-ref', '--count=1']).then(
    (out) => out !== '',
    () => true
  )

/** Make a history with no version anew, in another hash. What is Harnu's beside git's stays. */
export async function remakeEmpty(gitDir: string, format: string): Promise<void> {
  const gits = ['HEAD', 'config', 'index', 'packed-refs', 'objects', 'refs']
  for (const name of [READY_FILE, SEEN_FILE, ...gits]) {
    await rawRm(path.join(gitDir, name), { recursive: true, force: true })
  }
  await ensureHistory(gitDir, format)
}

/** A git directory of ours, whole: a set-up cut short is finished by the next one. */
export async function ensureHistory(gitDir: string, format?: string): Promise<void> {
  const ready = path.join(gitDir, READY_FILE)
  if (await statMaybe(ready)) return
  await initHistory(gitDir, format)
  await atomicWriteFile(ready, '', 0o600)
}

const isStale = (stat: Stats): boolean => {
  const age = Date.now() - stat.mtimeMs
  return age > STALE_LOCK_MS || age < -AHEAD_MS
}

/**
 * Null while another instance is at work on this history. `clearing`: the caller is the Clear
 * history that has marked it.
 */
export async function takeLock(
  gitDir: string,
  clearing = false
): Promise<(() => Promise<void>) | null> {
  const branches = await fs.readdir(path.join(gitDir, 'refs', 'heads')).catch((): string[] => [])
  const lock = path.join(gitDir, LOCK_FILE)
  // With its owner gone, git's own locks beside it are leftovers too.
  const dead = await lockOwnerGone(lock)
  for (const file of [
    ...GIT_LOCKS.map((name) => path.join(gitDir, name)),
    ...branches
      .filter((n) => n.endsWith('.lock'))
      .map((n) => path.join(gitDir, 'refs', 'heads', n)),
    lock
  ]) {
    const stat = await statMaybe(file)
    if (!stat) continue
    // Ours is made whole or not at all, so an empty one belongs to nobody.
    if (dead || isStale(stat) || (file === lock && stat.size === 0)) {
      await fs.unlink(file).catch(() => {})
    } else return null
  }
  if (!(await createPageFile(lock, `${process.pid}\n`, 0o600))) return null
  const unlock = (): Promise<void> => fs.unlink(lock).catch(() => {})
  // A directory on its way out is not to be written.
  if (clearing || !(await clearAtWork(gitDir))) return unlock
  await unlock()
  return null
}

// ---- Whose history it is --------------------------------------------------------

/** The checkout a memory belongs to: around it, or as its `where.md` says in central storage. */
export async function checkoutOf(dir: string): Promise<string | null> {
  const parent = path.dirname(dir)
  if (path.basename(dir) === 'memory' && path.basename(parent) === DATA_DIR) {
    return path.dirname(parent)
  }
  const where = await fs.readFile(path.join(dir, WHERE_FILE), 'utf8').catch(() => '')
  return /^- \*\*Project:\*\* `(.+)`\r?$/m.exec(where)?.[1] ?? null
}

/** The project now at the memory's path, and whether it is another than the history's. */
export async function projectAt(
  dir: string,
  was: Project,
  ask: Ask
): Promise<Project & { another: boolean }> {
  if (dir === path.resolve(globalRoot())) {
    return { checkout: null, id: null, known: true, another: false }
  }
  const checkout = (await checkoutOf(dir)) ?? was.checkout
  const unknown = { ...was, checkout, known: false, another: false }
  if (!checkout || !(await statMaybe(path.join(checkout, '.git')))) return unknown
  if ((await ask(checkout, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'])) === null) {
    return unknown
  }
  // A history that cannot say which project it belongs to is asked about first.
  if (was.id === null && (await headOf(dir).catch(() => null)) !== null) return unknown
  // Asked of the objects, not of the branch: a branch with a first commit of its own is no other project.
  if (was.id && (await ask(checkout, ['cat-file', '-e', `${was.id}^{commit}`])) !== null) {
    return { checkout, id: was.id, known: true, another: false }
  }
  // A shallow clone does not have its first commit.
  if ((await ask(checkout, ['rev-parse', '--is-shallow-repository'])) !== 'false') return unknown
  const id = (await ask(checkout, ['rev-list', '--max-parents=0', 'HEAD']))?.split('\n').at(-1)
  // The same first commit is the same project, whatever the question above said.
  return id ? { checkout, id, known: true, another: was.id !== null && id !== was.id } : unknown
}

/**
 * Look at the project, once for a run. A history taken from another project is set aside under a
 * dated name, and never deleted. Null when another instance is at work and it cannot be done now.
 */
async function faceProject(dir: string, ask: Ask): Promise<Project | null> {
  const gitDir = historyDirFor(dir)
  const { project: was } = await readState(gitDir)
  const { another, ...now } = await projectAt(dir, was, ask)
  if (!another) return now
  const unlock = await takeLock(gitDir)
  if (!unlock) return null
  // Another instance may have set it aside while we looked.
  if ((await readState(gitDir)).project.id !== was.id) {
    await unlock()
    return null
  }
  const at = Date.now()
  const date = new Date(at).toISOString().replace(/[-:.]/g, '')
  const aside = `${gitDir.slice(0, -'.git'.length)}.aside-${date}.git`
  try {
    await fs.rename(gitDir, aside)
  } catch (err) {
    await unlock()
    throw err
  }
  await fs.unlink(path.join(aside, LOCK_FILE)).catch(() => {})
  await fs.unlink(path.join(aside, OWED_FILE)).catch(() => {})
  await fs.mkdir(gitDir, { recursive: true, mode: 0o700 })
  await writeState(gitDir, {
    ...emptyState(),
    project: now,
    setAside: { at, name: path.basename(aside) }
  })
  return now
}

// ---- What the folder holds ------------------------------------------------------

interface Found {
  real: string
  stat: Stats
  /** The text of a link: kept as a link, the way git does. */
  link?: string
}

export const isLeftOutByName = (file: string): boolean =>
  file === 'index.md' || file.split('/').includes('.index') || TEMP_FILE.test(file)

const isGitDir = (name: string): boolean => name.toLowerCase() === '.git'

/**
 * Every file and link of the folder by its path in the memory, and what cannot be taken with the
 * reason. No link is followed: what one leads to inside the memory is found at its own path. A path that cannot be read never stops the others. A repository inside the folder
 * is left out, unless the history already has pages there (`ours`).
 */
async function walk(
  dir: string,
  ours: Set<string>
): Promise<{ files: Map<string, Found>; leftOut: LeftOutFile[] }> {
  const files = new Map<string, Found>()
  const leftOut: LeftOutFile[] = []
  const skip = (file: string, why: LeftOutFile['why']): void =>
    void leftOut.push({ path: file, why })

  const enter = async (real: string, rel: string): Promise<void> => {
    let names: string[]
    try {
      names = await fs.readdir(real)
    } catch (err) {
      if (!rel) throw err
      return skip(rel, 'unreadable')
    }
    if (rel && !ours.has(rel) && names.some(isGitDir)) return skip(rel, 'nested-repo')
    const folders: [string, string][] = []
    const look = async (name: string): Promise<void> => {
      const file = rel ? `${rel}/${name}` : name
      if (isGitDir(name) || isLeftOutByName(file)) return
      const at = path.join(real, name)
      let stat: Stats
      try {
        stat = await fs.lstat(at)
      } catch (err) {
        // Gone since it was listed, unless its name is one that cannot be said back to the disk.
        const gone = (err as NodeJS.ErrnoException).code === 'ENOENT' && !name.includes('\uFFFD')
        return gone ? undefined : skip(file, 'unreadable')
      }
      if (stat.isSymbolicLink()) {
        if (UNSTORABLE_LINK.test(name)) return skip(file, 'not-a-file')
        const link = await fs.readlink(at).catch(() => null)
        if (link === null || link.includes('\uFFFD')) return skip(file, 'unreadable')
        files.set(file, { real: at, stat, link })
        // Only where it ends is asked, to name what is not kept.
        const end = await fs.realpath(at).catch(() => null)
        if (end === null) skip(file, 'broken-link')
        else if (
          !within(end, memory) ||
          path.relative(memory, end).split(path.sep).some(isGitDir)
        ) {
          skip(file, 'outside')
        }
        return
      }
      if (stat.isDirectory()) folders.push([at, file])
      else if (!stat.isFile()) skip(file, 'not-a-file')
      else if (stat.size > MAX_FILE_BYTES) skip(file, 'too-big')
      else files.set(file, { real: at, stat })
    }
    for (let at = 0; at < names.length; at += BATCH) {
      await Promise.all(names.slice(at, at + BATCH).map(look))
      // Answers that come in within one poll phase would start the next batch in the same turn.
      await breathe()
    }
    for (const [at, file] of folders) await enter(at, file)
  }

  const memory = await fs.realpath(dir)
  const history = await fs.realpath(historyRoot()).catch(() => historyRoot())
  // A linked memory folder is the person's choice, but one that holds the history is no memory.
  if (within(history, memory) || within(memory, history)) {
    throw new Error(`the memory folder holds the history itself: ${memory}`)
  }
  await enter(memory, '')
  return { files, leftOut }
}

type Seen = Record<string, [stamp: string, oid: string]>

const stampOf = ({ stat }: Found): string =>
  `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`

/** The folder as a walk found it, told by names and stats alone. */
const lookOf = (files: Map<string, Found>, leftOut: LeftOutFile[]): string =>
  createHash('sha1')
    .update(
      [
        ...[...files].map(([file, found]) => `${file}\0${stampOf(found)}\0${found.link ?? ''}`),
        ...leftOut.map(({ path, why }) => `${path}\0${why}`)
      ]
        .sort()
        .join('\n')
    )
    .digest('hex')

/** Let the main process do something else between two walks over every path. */
const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** Store the content of the files and say its ids. One that cannot be read joins `leftOut`. */
async function hashFiles(
  dir: string,
  files: Map<string, Found>,
  seen: Seen,
  leftOut: LeftOutFile[]
): Promise<Map<string, string>> {
  const oids = new Map<string, string>()
  const listed: string[] = []
  const single: string[] = []
  const linked: string[] = []
  for (const [file, found] of files) {
    const known = seen[file]
    if (known && known[0] === stampOf(found)) oids.set(file, known[1])
    else if (found.link !== undefined) linked.push(file)
    // A path with a line break cannot be given on a line of its own.
    else (/[\n\r]/.test(found.real) ? single : listed).push(file)
  }
  const hash = async (some: string[]): Promise<void> => {
    if (some.length === 0) return
    const reals = some.map((file) => files.get(file)!.real)
    const args = ['hash-object', '-w', '--no-filters']
    try {
      const out = /[\n\r]/.test(reals[0])
        ? await runHistoryGit(dir, [...args, '--', reals[0]])
        : await runHistoryGit(dir, [...args, '--stdin-paths'], { stdin: `${reals.join('\n')}\n` })
      out.split('\n').forEach((oid, i) => {
        if (oid) oids.set(some[i], oid)
      })
    } catch (err) {
      // Halved until the file that cannot be read stands alone.
      if (some.length > 1) {
        await hash(some.slice(0, some.length >> 1))
        await hash(some.slice(some.length >> 1))
        return
      }
      // Readable by us, so the failure is git's own, as on a full disk: the run fails.
      await fs.readFile(reals[0]).then(
        () => {
          throw err
        },
        () => void leftOut.push({ path: some[0], why: 'unreadable' })
      )
    }
  }
  const share = Math.ceil(listed.length / HASHERS)
  await Promise.all(
    Array.from({ length: HASHERS }, (_, i) => hash(listed.slice(i * share, (i + 1) * share)))
  )
  for (const file of single) await hash([file])

  // Taken only when the path read is still its own after the read.
  const read = [...listed, ...single]
  for (let at = 0; at < read.length; at += BATCH) {
    await Promise.all(
      read.slice(at, at + BATCH).map(async (file) => {
        const { real } = files.get(file)!
        if (!oids.has(file) || (await fs.realpath(real).catch(() => null)) === real) return
        oids.delete(file)
        leftOut.push({ path: file, why: 'unreadable' })
      })
    )
    await breathe()
  }

  // A link is kept as its text: one object for each text.
  const texts = new Map<string, string>()
  for (const file of linked) {
    const text = files.get(file)!.link!
    const oid =
      texts.get(text) ??
      (
        await runHistoryGit(dir, ['hash-object', '-w', '--no-filters', '--stdin'], { stdin: text })
      ).trim()
    texts.set(text, oid)
    oids.set(file, oid)
  }
  return oids
}

/** The folders a path is in, nearest first. */
function* foldersOf(file: string): Generator<string> {
  for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
    yield file.slice(0, end)
  }
}

// ---- Snapshot -------------------------------------------------------------------

/** Removals, without the files that only moved: a new file of the same content took its place. */
function removalsOf(gone: [string, Entry][], added: string[]): [string, Entry][] {
  const twins = new Map<string, number>()
  for (const oid of added) twins.set(oid, (twins.get(oid) ?? 0) + 1)
  return gone.filter(([, { oid }]) => {
    const left = twins.get(oid) ?? 0
    if (left === 0) return true
    twins.set(oid, left - 1)
    return false
  })
}

const lf = (text: string): string => text.replace(/\r\n/g, '\n')

const entriesIn = (text: string): string[] => partsOf(lf(text)).entries

/** A page of the memory: a board card is not one, nor is the index. */
const isMemoryPage = (file: string): boolean =>
  isPage(file) && !file.startsWith('roadmap/') && file !== 'index.md'

/** What is held, as it is shown. With the folder gone, that is every file the history has. */
function heldList(
  held: Record<string, Held>,
  files: Iterable<string>,
  gone: boolean
): [string, Held][] {
  const all = new Map(Object.entries(held))
  if (gone) for (const file of files) if (!all.has(file)) all.set(file, { why: 'missing' })
  return [...all]
}

const tokenOfHeld = (held: [string, Held][]): string =>
  createHash('sha256')
    .update(JSON.stringify(held.map(([file, h]) => [file, h.why]).sort()))
    .digest('hex')

/** A page rewritten whole with nothing of the person's in it. */
const hasNoText = (text: string, seed: string): boolean => text.trim() === '' || text === seed

/**
 * Whether a page was gutted: what it was, and what it is now. A page rewritten whole is, only with
 * no text left; being shorter is what rewriting does.
 */
async function wasEmptied(dir: string, file: string, from: string, to: string): Promise<boolean> {
  const seed = SEEDS[file] ?? ''
  const before = await textOf(dir, from)
  // A seed has nothing to lose, though what takes its place may well be shorter.
  if (hasNoText(before, seed)) return false
  const after = await textOf(dir, to)
  if (hasNoText(after, seed)) return true
  if (!isEntryPage(file)) return false
  // A session or a lesson page with none of its entries left, whole, was started again. They are
  // folded only when none is there as it is: an append leaves every one.
  if (!seed) {
    const had = entriesIn(before)
    return had.length > 0 && had.every(goneFrom(file, lf(before), lf(after)))
  }
  if (Buffer.byteLength(after) * 2 < Buffer.byteLength(before)) return true
  // Decisions are only added to: the seed plus new entries, with little of the old, is a new page.
  const { written, lost } = linesLost(before, after, seed)
  return lost * 2 > written
}

/** Whether a page that was gutted has its content again. */
async function isBack(
  dir: string,
  file: string,
  oid: string,
  held: Extract<Held, { why: 'emptied' }>
): Promise<boolean> {
  const after = await textOf(dir, oid)
  if (!isEntryPage(file)) return !hasNoText(after, SEEDS[file] ?? '')
  const before = await textOf(dir, held.oid)
  if (file === 'decisions.md') return linesLost(before, after, SEEDS[file]).lost === 0
  const gone = goneFrom(file, lf(before), lf(after))
  return !entriesIn(before).some(gone)
}

export const isFolder = async (dir: string): Promise<boolean> =>
  (await statMaybe(dir))?.isDirectory() === true

const realpathOf = (dir: string): Promise<string | null> => fs.realpath(dir).catch(() => null)

async function snapshot(dir: string, asked: Asked): Promise<SnapshotOutcome> {
  const gitDir = historyDirFor(dir)
  await ensureEmpty()
  await finishClear(gitDir)
  if (await clearAtWork(gitDir)) return 'busy'
  const ask = asker()
  const real = await realpathOf(dir)
  // Before anything else: nothing already kept is touched.
  const way = await trackedMemoryLink(dir, ask)
  if (way) {
    refused.set(gitDir, way)
    return 'not-followed'
  }
  // A folder with no memory gets no history.
  if (!(await isFolder(dir)) && !(await statMaybe(path.join(gitDir, 'HEAD')))) return 'missing'
  const project = await faceProject(dir, ask)
  if (!project) return 'busy'
  // A project that waits for git holds no turn: only the work on the memory takes one. A folder
  // that leads elsewhere after the wait is asked about again, by the next run.
  return inTurn(async () => ((await realpathOf(dir)) === real ? keep(dir, asked, project) : 'busy'))
}

/** Take into the history what the folder holds, its project already asked. */
async function keep(dir: string, asked: Asked, project: Project): Promise<SnapshotOutcome> {
  const { accept, seen: shown, wrote } = asked
  const gitDir = historyDirFor(dir)
  const real = await realpathOf(dir)
  const there = await isFolder(dir)
  await fs.mkdir(gitDir, { recursive: true, mode: 0o700 })
  const unlock = await takeLock(gitDir)
  if (!unlock) return 'busy'
  try {
    await ensureHistory(gitDir)
    const state = await readState(gitDir)
    const head = await headOf(dir)
    const at = head ? await entriesAt(dir, head) : new Map<string, Entry>()
    // What a person accepts is what they were shown.
    const agrees = (held: Record<string, Held>): boolean =>
      accept && (shown === undefined || shown === tokenOfHeld(heldList(held, at.keys(), !there)))
    if (!there && !agrees(state.held)) {
      await writeState(gitDir, { ...state, missing: true })
      taken.set(gitDir, { real, ours: new Set(), look: '', outcome: 'missing' })
      return accept ? 'confirm' : 'missing'
    }

    // With the folder gone, an accepted removal is made from the history alone.
    const ours = new Set([...at.keys()].flatMap((file) => [...foldersOf(file)]))
    const { files, leftOut } = there
      ? await walk(dir, ours)
      : { files: new Map<string, Found>(), leftOut: [] }
    // As it was before anything was read: what changes from here on is seen by the next look.
    const look = lookOf(files, leftOut)
    const seenFile = path.join(gitDir, SEEN_FILE)
    const seen = (await readJson<Seen>(seenFile)) ?? {}
    await breathe()
    const now = await hashFiles(dir, files, seen, leftOut)
    await breathe()

    // What is left out is kept as the history has it: it is there, only not to be taken.
    const skipped = new Set(leftOut.map((f) => f.path))
    for (const file of skipped) if (at.get(file)?.mode === FILE) now.delete(file)
    const covered = (file: string): boolean =>
      skipped.has(file) || [...foldersOf(file)].some((folder) => skipped.has(folder))
    const gone = [...at].filter(([file]) => !now.has(file) && !covered(file))
    const removals = removalsOf(
      gone,
      [...now].filter(([file]) => !at.has(file)).map(([, oid]) => oid)
    )

    const held: Record<string, Held> = {}
    let gutted = false
    if (head) {
      // A page of entries, changed or already held, may have lost the ones it had.
      const changed = [...now].filter(([f, oid]) => at.has(f) && at.get(f)!.oid !== oid)
      const entryPages = [...Object.keys(state.held), ...changed.map(([f]) => f)].filter(
        isEntryPage
      )
      for (const file of new Set([...Object.keys(SEEDS), ...entryPages])) {
        const oid = now.get(file)
        const was = state.held[file]
        if (was?.why === 'emptied') {
          // A page that has its content again was not gutted by the change that brought it back.
          if (oid && (await isBack(dir, file, oid, was))) continue
          held[file] = was
        }
        const old = at.get(file)
        // What a restore wrote is the person's own doing.
        if (wrote.has(file) || !oid || old?.mode !== FILE || oid === old.oid) continue
        if (!(await wasEmptied(dir, file, old.oid, oid))) continue
        gutted = true
        held[file] ??= {
          why: 'emptied',
          commit: head,
          oid: old.oid,
          bytes: Buffer.byteLength(await textOf(dir, old.oid))
        }
      }
    }

    await breathe()
    const before = [...at.keys()].filter(isPage).length
    const lostPages = removals.filter(([file]) => isPage(file)).length
    const atOnce = before >= 3 && lostPages * 2 > before
    // The last of its pages gone is held however few they were.
    const removed = new Set(removals.map(([file]) => file))
    const pages = [...at.keys()].filter(isMemoryPage)
    const noneLeft =
      pages.length > 0 &&
      pages.every((file) => removed.has(file)) &&
      ![...now.keys()].some(isMemoryPage)
    const holdAll = state.missing || gutted || atOnce || noneLeft
    const holding = new Set(removals.map(([file]) => file).filter((f) => holdAll || state.held[f]))
    for (const file of holding) held[file] ??= { why: 'missing' }
    // Only the page coming back or Accept removal releases it, not its path being left out.
    for (const [file, h] of Object.entries(state.held)) {
      if (h.why === 'missing' && covered(file)) held[file] = h
    }

    // With the whole folder found gone, what a folder of it now hides is as gone as the rest.
    if (state.missing) {
      for (const file of at.keys()) {
        const hidden = [...foldersOf(file)].some((folder) => skipped.has(folder))
        if (hidden && !now.has(file)) held[file] ??= { why: 'missing' }
      }
    }

    // With the folder gone it was agreed above, on what was shown.
    const agreed = there ? agrees(held) : true
    if (agreed) {
      for (const file of Object.keys(held)) delete held[file]
      holding.clear()
    }

    await breathe()
    const next = new Map(at)
    for (const [file] of gone) if (!holding.has(file)) next.delete(file)
    // What stays without being in the folder: a new path cannot be both a file and a folder.
    const stays = [...next.keys()].filter((file) => !now.has(file))
    const folders = new Set(stays.flatMap((file) => [...foldersOf(file)]))
    const inTheWay = (file: string): boolean =>
      folders.has(file) || [...foldersOf(file)].some((f) => next.has(f) && !now.has(f))
    for (const [file, oid] of now) {
      if (stays.length > 0 && inTheWay(file)) {
        if (!skipped.has(file)) leftOut.push({ path: file, why: 'in-the-way' })
      } else next.set(file, { mode: files.get(file)!.link === undefined ? FILE : LINK, oid })
    }

    const record: State = { ...state, held, leftOut, missing: false, project }
    // Written before the commit, so that a stop in between does not forget what is held.
    await writeState(gitDir, record)

    const changed =
      next.size !== at.size ||
      [...next].some(([file, e]) => at.get(file)?.oid !== e.oid || at.get(file)?.mode !== e.mode)
    let tip = head
    if (changed) {
      await runHistoryGit(dir, ['read-tree', '--empty'])
      await runHistoryGit(dir, ['update-index', '-z', '--index-info'], {
        stdin: [...next].map(([file, e]) => `${e.mode} ${e.oid}\t${file}\0`).join('')
      })
      const tree = (await runHistoryGit(dir, ['write-tree'])).trim()
      const parent = head ? ['-p', head] : []
      // A restore's commit names the pages it wrote, never what is in them.
      const message = wrote.size > 0 ? `restore\n\n${[...wrote].join('\n')}\n` : 'snapshot\n'
      const commit = (
        await runHistoryGit(dir, ['commit-tree', tree, ...parent, '-F', '-'], { stdin: message })
      ).trim()
      // Only over the commit this run started from.
      await runHistoryGit(dir, ['update-ref', 'HEAD', commit, head ?? ''])
      tip = commit
    }
    await writeState(gitDir, {
      ...record,
      ...(agreed && tip && { accepted: tip }),
      pages: [...next.keys()].filter(isPage).length,
      lastSnapshotAt: Date.now()
    })
    await breathe()
    // Only content the history now holds is sure to stay in it.
    const settled = Date.now() - UNSETTLED_MS
    const read: Seen = {}
    let news = 0
    for (const [file, oid] of now) {
      const found = files.get(file)!
      if (next.get(file)?.oid !== oid || found.stat.ctimeMs >= settled) continue
      read[file] = [stampOf(found), oid]
      if (seen[file]?.[0] !== read[file][0] || seen[file][1] !== oid) news += 1
    }
    await breathe()
    if (news > 0 || Object.keys(seen).length !== Object.keys(read).length) {
      await writeJson(seenFile, read)
    }
    if (changed) await packHistory(gitDir, (args) => runHistoryGit(dir, args)).catch(() => {})
    // A file that changed a moment ago, or one that could not be read, is not told by its stats.
    const told =
      there &&
      !leftOut.some((f) => f.why === 'unreadable') &&
      [...files.values()].every((found) => found.stat.ctimeMs < settled)
    if (told) taken.set(gitDir, { real, ours, look, outcome: 'unchanged' })
    else taken.delete(gitDir)
    if (accept && !agreed) return 'confirm'
    return changed ? 'committed' : 'unchanged'
  } finally {
    await unlock()
  }
}

// ---- The doors ----------------------------------------------------------------

const queues = new Map<string, Promise<unknown>>()
/** What each history was last taken from, so that a sweep does not take the same twice. */
const taken = new Map<string, Taken>()

interface Taken {
  real: string | null
  /** The folders the history had pages in: a walk goes into them whatever they hold. */
  ours: Set<string>
  look: string
  /** What a run that finds the folder so would answer. */
  outcome: 'unchanged' | 'missing'
}
/** The link each history was last not taken for, until a snapshot gets past it. */
const refused = new Map<string, NotFollowed>()

let free = AT_ONCE
const waiting: (() => void)[] = []

/** `run`, when one of the `AT_ONCE` turns is free. */
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (free > 0) free -= 1
  else await new Promise<void>((resolve) => waiting.push(resolve))
  try {
    return await run()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else free += 1
  }
}

/**
 * What the last run answered, when the folder is still as it left it; null when it has to run.
 * Only stats are read: no git is started and nothing is written. A folder that now leads elsewhere
 * is not looked into before the run has asked about it.
 */
async function asTaken(dir: string, gitDir: string): Promise<SnapshotOutcome | null> {
  const last = taken.get(gitDir)
  if (!last || (await realpathOf(dir)) !== last.real) return null
  if (!(await statMaybe(path.join(gitDir, 'HEAD')))) return null
  if (last.real === null) return last.outcome
  const { files, leftOut } = await walk(dir, last.ours)
  return lookOf(files, leftOut) === last.look ? last.outcome : null
}

/** `run` when no snapshot of this history is under way in this Harnu. */
export const inHistoryQueue = <T>(gitDir: string, run: () => Promise<T>): Promise<T> =>
  serializeByKey(queues, gitDir, run)

/** A failure the disk could not be told, as when it is full. */
const unsaved = new Map<string, Failure>()

async function recordFailure(gitDir: string, err: unknown): Promise<void> {
  const failure = { at: Date.now(), message: err instanceof Error ? err.message : String(err) }
  console.warn('[memory history] snapshot failed:', failure.message)
  unsaved.set(gitDir, failure)
  // Whatever it was, the next run reads every file again.
  await fs.unlink(path.join(gitDir, SEEN_FILE)).catch(() => {})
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
 * `accept` commits the removals that were held. With `ifChanged`, the sweep's way, a folder that is
 * as the last run left it is not taken again.
 */
export function snapshotMemory(
  memoryDir: string,
  opts: { accept?: boolean; ifChanged?: boolean; seen?: string; wrote?: readonly string[] } = {}
): Promise<SnapshotOutcome> {
  const dir = path.resolve(memoryDir)
  const gitDir = historyDirFor(dir)
  const run = async (): Promise<SnapshotOutcome> => {
    // A look that fails says nothing: the run itself meets the failure and records it.
    const same = opts.ifChanged ? await inTurn(() => asTaken(dir, gitDir)).catch(() => null) : null
    if (same) return same
    try {
      const accept = opts.accept === true
      const outcome = await snapshot(dir, { accept, seen: opts.seen, wrote: new Set(opts.wrote) })
      if (outcome === 'committed' || outcome === 'unchanged' || outcome === 'confirm') {
        await forgetFailure(gitDir)
      }
      if (outcome !== 'busy') {
        await fs.unlink(path.join(gitDir, OWED_FILE)).catch(() => {})
        if (outcome !== 'not-followed') refused.delete(gitDir)
        else taken.delete(gitDir)
      }
      return outcome
    } catch (err) {
      taken.delete(gitDir)
      if (!(await hasGit())) return 'off'
      await recordFailure(gitDir, err)
      return 'failed'
    }
  }
  return serializeByKey(queues, gitDir, run)
}

/** The commit of the last Accept removal of this memory, or null. */
export const acceptedAt = async (memoryDir: string): Promise<string | null> =>
  (await readState(historyDirFor(memoryDir))).accepted ?? null

/**
 * The operator's "Accept removal": what is held is committed as it is now. `seen` is the
 * `heldToken` they were shown; if more or less is held, nothing is accepted and the answer is
 * `confirm`. The door for a person always gives one.
 */
export const acceptRemoval = (memoryDir: string, seen?: string): Promise<SnapshotOutcome> =>
  snapshotMemory(memoryDir, { accept: true, seen })

/** Record that a memory is owed a snapshot, so that the next start takes it first. */
export async function oweSnapshot(memoryDir: string): Promise<void> {
  const dir = path.resolve(memoryDir)
  // A memory with no history yet has nowhere to record it, and nothing of it to lose.
  await writeJson(path.join(historyDirFor(dir), OWED_FILE), dir).catch(() => {})
}

/** Finish every Clear history that was cut short, of any memory. */
export async function finishClears(): Promise<void> {
  const names = await fs.readdir(historyRoot()).catch((): string[] => [])
  const cut = new Set(names.flatMap((n) => /^(.+\.git)\.(next|old|clearing)$/.exec(n)?.[1] ?? []))
  for (const name of cut) await finishClear(path.join(historyRoot(), name))
}

/** The memories owed a snapshot. */
export async function owedMemories(): Promise<string[]> {
  const names = await fs.readdir(historyRoot()).catch((): string[] => [])
  const owed = await Promise.all(
    names.map((name) => readJson<string>(path.join(historyRoot(), name, OWED_FILE)))
  )
  return owed.filter((dir): dir is string => typeof dir === 'string')
}

export async function historyStatus(memoryDir: string): Promise<HistoryStatus> {
  const dir = path.resolve(memoryDir)
  const gitDir = historyDirFor(dir)
  const enabled = await hasGit()
  await finishClear(gitDir)
  // Never another project's pages as this one's to restore, even before a snapshot.
  const ask = asker()
  const tracked = await trackedMemoryLink(dir, ask)
  const project = await serializeByKey(queues, gitDir, () => faceProject(dir, ask)).catch(
    () => null
  )
  const state = await readState(gitDir)
  // What a link that is not followed leads to is not looked at.
  const folderMissing = !tracked && (await statMaybe(dir))?.isDirectory() !== true
  // A history that cannot be read is told by `lastFailure`, not by a status that fails.
  const head = await headOf(dir).catch(() => null)
  const files =
    head && folderMissing ? (await entriesAt(dir, head).catch(() => new Map())).keys() : []
  const held = heldList(state.held, files, folderMissing)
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
    heldToken: tokenOfHeld(held),
    leftOut: state.leftOut,
    notFollowed: tracked ?? refused.get(gitDir) ?? null,
    // Told apart now, not by an earlier run: the folder at this path may have changed since.
    projectKnown: project?.known === true,
    setAside: state.setAside
  }
}
