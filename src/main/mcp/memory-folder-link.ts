/**
 * Whether a project's memory is reached by, or holds, a link that git tracks, and how git is run for
 * the memory: with none of the machine's own set-up. It only reads the project. No Electron.
 */

import { promises as fs, type Stats } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DATA_DIR, LEGACY_DATA_DIRS } from '../data-dir'
import { runFile, spawnChild, type SpawnedChild } from '../spawn-runner'
import { memoryClosedMessage, type NotFollowed } from '../../shared/memory-closed'
import { createPageFile } from './atomic-write'

export type { NotFollowed }

/** The memory of a project is closed: nothing of it is read or written. */
export class MemoryNotFollowedError extends Error {
  readonly link: string
  readonly why: NotFollowed['why']

  constructor(
    readonly closed: NotFollowed,
    /** Where the memory would be, for what shows it. */
    readonly place: { memoryDir: string; checkout: string; branch?: string }
  ) {
    super(memoryClosedMessage(closed))
    this.name = 'MemoryNotFollowedError'
    this.link = closed.link
    this.why = closed.why
  }
}

/** All the questions of one look at the project together: they are small, or they never answer. */
const PROJECT_MS = 5_000
/** The listing of one memory's folders: past it, it could not be checked. */
const WALK_MS = 5_000
const GIT_TIMEOUT_MS = 2 * 60_000
const MAX_OUTPUT = 64 * 1024 * 1024

export const within = (file: string, folder: string): boolean =>
  file === folder || file.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`)

/** Whether a disk error says only that nothing is there. */
const gone = (err: unknown): boolean =>
  ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')

export async function statMaybe(file: string): Promise<Stats | null> {
  try {
    return await fs.stat(file)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw err
  }
}

/**
 * An empty config file and an empty hooks folder of our own, beside the history: what git is told
 * to use in the user's place. No device name, which Git for Windows refuses.
 */
const emptyDir = (): string => path.join(os.homedir(), '.harnu', 'history-empty')
export const emptyConfig = (): string => path.join(emptyDir(), 'config')
export const emptyHooks = (): string => path.join(emptyDir(), 'hooks')
/** For the one question of what is tracked: a project another user owns still answers it. */
const ownerConfig = (): string => path.join(emptyDir(), 'config-any-owner')

/** Once: on a full disk, what is already there is enough to ask git a question. */
async function writeOnce(file: string, text: string): Promise<void> {
  if (!(await statMaybe(file))) await createPageFile(file, text, 0o600)
}

export async function ensureEmpty(): Promise<void> {
  await fs.mkdir(emptyHooks(), { recursive: true })
  await writeOnce(emptyConfig(), '')
  await writeOnce(ownerConfig(), '[safe]\n\tdirectory = *\n')
}

/** The machine's own git set-up, and whatever `GIT_*` Harnu inherited, stay out. */
function gitEnv(): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_'))
  return {
    ...Object.fromEntries(inherited),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_SYSTEM: emptyConfig(),
    GIT_CONFIG_GLOBAL: emptyConfig(),
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_LAZY_FETCH: '1',
    // For a git that does not know the line above: no transport, so no program of a partial clone.
    GIT_ALLOW_PROTOCOL: '',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Harnu',
    GIT_AUTHOR_EMAIL: 'history@harnu.local',
    GIT_COMMITTER_NAME: 'Harnu',
    GIT_COMMITTER_EMAIL: 'history@harnu.local'
  }
}

/** git whose output is taken as it comes, run as {@link gitIn} runs it. */
export const spawnGit = (cwd: string, args: string[]): SpawnedChild =>
  spawnChild('git', args, { cwd, env: gitEnv() })

export async function gitIn(
  cwd: string | undefined,
  args: string[],
  opts: { stdin?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {}
): Promise<string> {
  const run = await runFile('git', args, {
    cwd,
    env: { ...gitEnv(), ...opts.env },
    timeout: opts.timeout ?? GIT_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT,
    stdin: opts.stdin
  })
  return run.stdout
}

/** A question to a repository of the project. It only reads; null when git cannot answer. */
export type Ask = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<string | null>

/** The questions of one look at the project: all of them share `PROJECT_MS`, by a clock that never jumps. */
export function asker(): Ask {
  const until = performance.now() + PROJECT_MS
  return async (cwd, args, env) => {
    const timeout = Math.ceil(until - performance.now())
    if (timeout <= 0) return null
    return gitIn(cwd, args, { timeout, env }).then(
      (out) => out.trim(),
      () => null
    )
  }
}

/** Where a link points, or null for anything that is no link. */
const target = (file: string): Promise<string | null> => fs.readlink(file).catch(() => null)

/** `of`, asked once for each path: a walk meets the same folders again and again. */
function once<T>(of: (file: string) => Promise<T>): (file: string) => Promise<T> {
  const known = new Map<string, Promise<T>>()
  return (file) => {
    let answer = known.get(file)
    if (!answer) known.set(file, (answer = of(file)))
    return answer
  }
}

/**
 * The way from `root` along `parts`: the links met on it that `keep` takes, however far each one
 * leads, and where it ends, made yet or not. The end is null when it cannot be told: a loop.
 */
async function follow(
  root: string,
  parts: string[],
  keep: (link: string) => boolean,
  read = target
): Promise<{ links: string[]; end: string | null }> {
  const links: string[] = []
  const rest = [...parts]
  let at = root
  for (let hops = 0; rest.length > 0;) {
    const name = rest.shift()!
    if (name === '' || name === '.') continue
    if (name === '..') {
      at = path.dirname(at)
      continue
    }
    const next = path.join(at, name)
    const to = await read(next)
    if (to === null) {
      at = next
      continue
    }
    if (keep(next)) links.push(next)
    if (++hops > 40) return { links, end: null }
    const from = path.parse(to).root
    if (from) at = from
    rest.unshift(...to.slice(from.length).split(path.sep === '/' ? '/' : /[\\/]/))
  }
  return { links, end: at }
}

/** The nearest folder at or above `folder` that has a `.git`, or null. */
async function repoOf(folder: string): Promise<string | null> {
  for (let at = folder; ; at = path.dirname(at)) {
    if (await statMaybe(path.join(at, '.git'))) return at
    if (path.dirname(at) === at) return null
  }
}

/** One link to ask git about: where it is, and the name an answer gives it. */
interface Link {
  file: string
  name: string
}

const posix = (file: string): string => file.split(path.sep).join('/')

/** A name a project chose, fit to be shown: no line break and no control character. */
const shown = (name: string): string => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?')

/** A path that means itself in any shell. */
const PLAIN = /^(?!-)[A-Za-z0-9._/-]+$/

/** The same file, however a disk or git spells it. */
const spelled = (file: string): string => file.normalize('NFC').toLowerCase()

/** The index entries of an `ls-files -s -z` answer that are links, as spelled. */
const indexLinks = (answer: string): string[] =>
  answer
    .split('\0')
    .filter((entry) => entry.startsWith('120000 '))
    .map((entry) => spelled(entry.slice(entry.indexOf('\t') + 1)))

/** The deepest folder that holds every one of these repository paths; '' for the repository. */
function commonFolder(paths: string[]): string {
  const [first, ...rest] = paths.map((p) => p.split('/').slice(0, -1))
  let n = 0
  while (n < first!.length && rest.every((parts) => parts[n] === first![n])) n++
  return first!.slice(0, n).join('/')
}

/** `folder` as the person knows it. */
const fromHome = (folder: string): string => {
  const home = os.homedir()
  return shown(within(folder, home) ? `~${folder.slice(home.length)}` : folder)
}

/**
 * The first link, in the order given, that git's index holds as a link; else the first it could not
 * say that of. Each repository that holds some is asked once, or `oneByOne`.
 */
async function firstNotFollowed(
  links: Link[],
  ask: Ask,
  project: string,
  oneByOne: boolean
): Promise<NotFollowed | null> {
  let unasked: NotFollowed | null = null
  const cannot = (link: Link): void => void (unasked ??= { link: shown(link.name), why: 'unknown' })
  const repos = new Map<string, Link[]>()
  const repoAt = once((folder) => repoOf(folder).catch(() => undefined))
  for (const link of links) {
    const repo = await repoAt(path.dirname(link.file))
    if (repo === undefined) cannot(link)
    else if (repo !== null) repos.set(repo, [...(repos.get(repo) ?? []), link])
  }
  // A file of ours that cannot be written is git's to judge, by answering or not.
  if (repos.size > 0) await ensureEmpty().catch(() => {})
  const tracked = new Map<Link, { repo: string; at: string }>()
  for (const [repo, held] of repos) {
    const paths = held.map((link) => posix(path.relative(repo, link.file)))
    const size = oneByOne ? 1 : held.length
    for (let from = 0; from < held.length; from += size) {
      const asked = held.slice(from, from + size)
      const at = paths.slice(from, from + size)
      // One question for many links: the folder that holds them all, not a path each.
      const about = oneByOne ? at[0]! : commonFolder(at)
      const answer = await ask(
        repo,
        [
          '-c',
          'core.fsmonitor=false',
          'ls-files',
          '-s',
          '-z',
          '--',
          ...(about ? [`:(icase,literal)${about}`] : [])
        ],
        { GIT_CONFIG_GLOBAL: ownerConfig() }
      )
      if (answer === null) asked.forEach(cannot)
      if (!answer) continue
      const found = indexLinks(answer)
      const names = new Set(found)
      asked.forEach((link, i) => {
        const of = spelled(at[i]!)
        // Asked about one path, a link the answer holds that is not under it is that path,
        // spelled another way.
        const otherwise = oneByOne && found.some((entry) => !entry.startsWith(`${of}/`))
        if (names.has(of) || otherwise) tracked.set(link, { repo, at: at[i]! })
      })
    }
  }
  const first = links.find((link) => tracked.has(link))
  if (!first) return unasked
  const { repo, at } = tracked.get(first)!
  const where =
    repo !== project ? { folder: fromHome(repo) } : PLAIN.test(at) ? { untrack: at } : {}
  return { link: shown(first.name), why: 'tracked', ...where }
}

/**
 * The links on the way to `<project>/<data>/memory`, the one nearest its end first. A plain file
 * on the way counts too: a disk without links checks a link out as one.
 */
async function linksToMemory(project: string, data: string): Promise<Link[]> {
  const { links } = await follow(project, [data, 'memory'], (link) => within(link, project))
  const files: string[] = []
  for (const way of [path.join(project, data, 'memory'), path.join(project, data)]) {
    if ((await fs.lstat(way).catch(() => null))?.isFile()) files.push(way)
  }
  return [...links.reverse(), ...files].map((file) => ({
    file,
    name: posix(path.relative(project, file))
  }))
}

/** The project whose `<data>/memory` this is, for the data folders named, or null. */
async function projectOf(
  memoryDir: string,
  names: readonly string[]
): Promise<{ project: string; data: string } | null> {
  const dir = path.resolve(memoryDir)
  const parent = path.dirname(dir)
  const data = path.basename(parent)
  if (path.basename(dir) !== 'memory' || !names.includes(data)) return null
  const project = await fs.realpath(path.dirname(parent)).catch(() => null)
  return project ? { project, data } : null
}

/**
 * The link the memory folder is reached by when it is not followed, wherever it leads: git tracks
 * it, or could not be asked. A person's own link is followed. Null then, and for any other folder
 * than `<project>/.harnu/memory`. It never throws.
 */
export async function trackedMemoryLink(
  memoryDir: string,
  ask: Ask = asker()
): Promise<NotFollowed | null> {
  const of = await projectOf(memoryDir, [DATA_DIR])
  if (!of) return null
  // One question a link: there are few, and one that gets no answer hides none that is tracked.
  const closed = await firstNotFollowed(
    await linksToMemory(of.project, of.data),
    ask,
    of.project,
    true
  )
  // The history only says which link and why: what to do about it is the memory's to say.
  return closed && { link: closed.link, why: closed.why }
}

/**
 * The links under these folders that lead out of the memory, by the real path, found by the entry
 * types of the folders' own listings, so a page that is no link is never looked at; and the folders
 * they lead to inside the project. `missed` is a folder that could not be listed, or not in time.
 */
async function linksOut(
  folders: string[],
  { memory, project, data }: { memory: string; project: string; data: string },
  seen: Set<string>,
  until: number
): Promise<{ links: Link[]; folders: string[]; missed: string | null }> {
  const links = new Map<string, Link>()
  const out: string[] = []
  const read = once(target)
  const statAt = once((file) => statMaybe(file).catch(() => null))
  let missed: string | null = null
  const miss = (dir: string): void => void (missed ??= nameOf(dir))
  const nameOf = (file: string): string =>
    posix(
      within(file, memory)
        ? path.join(data, 'memory', path.relative(memory, file))
        : path.relative(project, file)
    )
  const walk = async (dir: string): Promise<void> => {
    if (seen.has(dir)) return
    seen.add(dir)
    if (performance.now() > until) return miss(dir)
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((err) => {
      if (!gone(err)) miss(dir)
      return []
    })
    const below: Promise<void>[] = []
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name !== '.git') below.push(walk(path.join(dir, entry.name)))
        continue
      }
      if (!entry.isSymbolicLink()) continue
      if (performance.now() > until) return miss(dir)
      const way = await follow(
        dir,
        [entry.name],
        (link) => within(link, memory) || within(link, project),
        read
      )
      if (way.end !== null && within(way.end, memory)) continue
      for (const file of way.links.reverse()) links.set(file, { file, name: nameOf(file) })
      if (way.end === null || !within(way.end, project)) continue
      if ((await statAt(way.end))?.isDirectory()) out.push(way.end)
    }
    await Promise.all(below)
  }
  await Promise.all(folders.map(walk))
  return {
    links: [...links.values()].sort((a, b) => a.name.localeCompare(b.name)),
    folders: out,
    missed
  }
}

/**
 * Why a project's memory is closed, or null when it is open: a link on the way to it is not
 * followed, or one inside it that leads out of it. A folder a followed link leads to inside the
 * project is part of it, so it is looked through as well. Null for a folder that is not a
 * project's memory (central storage, say). It never throws.
 */
export async function memoryNotFollowed(
  memoryDir: string,
  ask: Ask = asker(),
  walkMs = WALK_MS
): Promise<NotFollowed | null> {
  const of = await projectOf(memoryDir, [DATA_DIR, ...LEGACY_DATA_DIRS])
  if (!of) return null
  const way = await linksToMemory(of.project, of.data)
  const closed = await firstNotFollowed(way, ask, of.project, true)
  if (closed) return closed
  const unchecked = (link: string): NotFollowed => ({ link: shown(link), why: 'unknown' })
  let memory: string
  try {
    memory = await fs.realpath(memoryDir)
  } catch (err) {
    return gone(err) ? null : unchecked(`${of.data}/memory`)
  }
  const until = performance.now() + walkMs
  const seen = new Set<string>()
  let missed: string | null = null
  for (let folders = [memory]; folders.length > 0;) {
    const found = await linksOut(folders, { memory, ...of }, seen, until)
    const inside = await firstNotFollowed(found.links, ask, of.project, false)
    if (inside) return inside
    missed ??= found.missed
    folders = found.folders
  }
  return missed === null ? null : unchecked(missed)
}

/**
 * The same rule for any path of a project: the link on the way from its top folder along `parts`
 * that is not followed. `project` is the folder's real path. Only links are asked about.
 */
export async function trackedLink(
  project: string,
  parts: string[],
  ask: Ask = asker()
): Promise<NotFollowed | null> {
  const { links } = await follow(project, parts, (link) => within(link, project))
  const way = links.reverse().map((file) => ({ file, name: posix(path.relative(project, file)) }))
  const closed = await firstNotFollowed(way, ask, project, true)
  return closed && { link: closed.link, why: closed.why }
}
