/**
 * Where a link of a canvas box leads, and what can be linked (canvas links S-3, spec
 * `docs/specs/2026-12-30-canvas-links-text/spec.md`).
 *
 * A link on a board is not trusted: a session, or anyone who can write the file, wrote it. The pane
 * sends the board's path and the reference, never a path of its own, and everything is decided here.
 * Nothing of a reference ever reaches a shell: git is run with fixed arguments in the board's folder.
 */
import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { linkRefProblem, MAX_LINKS } from '../shared/canvas-box-extras'
import { DATA_DIR } from '../shared/data-dir'
import { spawnEnvOnce } from './appimage-env'
import { physical } from './canvas-export-target'
import { hasCanvasSuffix } from './canvas-core'
import {
  createLinkStatus,
  type LinkStateEntry,
  type LinkStatus,
  type LinkStatusDeps
} from './canvas-link-status'
import { leadsTo } from './canvas-read'
import { githubRepoFromRemote } from './github-remote'
import { markdownKnownRoots } from './markdown-read'
import { archiveDirFor, resolveRoadmap } from './roadmap-ipc'
import type { RoadmapCard } from './roadmap-core'
import { scanRoadmapDir } from './roadmap-watcher'
import { isPathWithinRoot } from './settings'
import { runFile } from './spawn-runner'

export type LinkStatus = 'ok' | 'archived' | 'missing' | 'outside' | 'no-repo' | 'bad'

export interface LinkAnswer {
  kind: string
  ref: string
  status: LinkStatus
  /** A card's file name, without `.md`. */
  slug?: string
  /** A file's path, resolved, inside the board's folder. */
  path?: string
  /** The GitHub page of a pull request, or the page's address as it was read. */
  url?: string
  /** A card or a pull request of another project than the one the pane's folder shows. */
  elsewhere?: true
}

export interface LinkLookup {
  /** `owner/name` of the project's GitHub repository. */
  repo: string | null
  links: LinkAnswer[]
}

export interface LinkSearch {
  cards: { id: string; title: string; column: RoadmapCard['column'] }[]
  files: { path: string }[]
  /** A later search took over: this one says nothing. */
  stale?: true
}

/** The most files one folder is listed with. */
export const MAX_LISTED_FILES = 50_000
const MAX_RESULTS = 8
/** The most files one step of a search looks at on disk: it bounds what holds the main process. */
const MAX_LOOKS_AT_ONCE = 128
const GIT_TIMEOUT_MS = 15_000
const GIT_MAX_BUFFER = 64 * 1024 * 1024

// ---- the board and its folder ----------------------------------------------

/** Is `dir/.git` what git writes there? An empty folder of that name is no checkout. */
async function isCheckout(dir: string): Promise<boolean> {
  const dotGit = join(dir, '.git')
  try {
    if ((await fs.stat(dotGit)).isDirectory()) {
      await fs.access(join(dotGit, 'HEAD'))
      return true
    }
    return (await fs.readFile(dotGit, 'utf8')).startsWith('gitdir:')
  } catch {
    return false
  }
}

/**
 * The folder of the board at `boardPath`: the root of the checkout it is in, else the known folder
 * that holds it. `null` when the path is no board of a folder Harnu knows.
 */
async function boardFolder(boardPath: unknown): Promise<string | null> {
  if (typeof boardPath !== 'string' || !isAbsolute(boardPath)) return null
  if (!hasCanvasSuffix(boardPath)) return null
  const real = leadsTo(boardPath)
  if (!hasCanvasSuffix(real)) return null
  const holding = (await markdownKnownRoots())
    .map(physical)
    .filter((root) => isPathWithinRoot(real, root))
    .sort((a, b) => b.length - a.length)
  if (holding.length === 0) return null
  try {
    if (!(await fs.stat(real)).isFile()) return null
  } catch {
    return null
  }
  for (let dir = dirname(real); dirname(dir) !== dir; dir = dirname(dir)) {
    if (await isCheckout(dir)) return dir
  }
  return holding[0]
}

/**
 * git in the board's folder, whose configuration is not trusted: a board may stand in a repository
 * that came with the project. `core.fsmonitor` names a program, and a partial clone would fetch an
 * object it lacks, over a command or a transport of its own. So neither, and no transport at all
 * (the last for a git too old to know `GIT_NO_LAZY_FETCH`).
 */
async function git(
  folder: string,
  args: string[],
  limits: { timeout: number; maxBuffer?: number }
): Promise<string> {
  const { stdout } = await runFile('git', ['-C', folder, '-c', 'core.fsmonitor=false', ...args], {
    windowsHide: true,
    ...limits,
    env: { ...(await spawnEnvOnce()), GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' }
  })
  return stdout
}

async function repoOf(folder: string): Promise<string | null> {
  try {
    const stdout = await git(folder, ['remote', 'get-url', 'origin'], { timeout: 5_000 })
    const ref = githubRepoFromRemote(stdout)
    return ref ? `${ref.owner}/${ref.repo}` : null
  } catch {
    return null
  }
}

// ---- one link --------------------------------------------------------------

type Found = Pick<LinkAnswer, 'status' | 'slug' | 'path' | 'url'>

/**
 * A file, by where it really is: it must end inside the board's folder and outside `.git`. A link
 * that leads out answers the same whether or not what it points at is there.
 */
async function fileAt(folder: string, ref: string): Promise<Found> {
  const real = leadsTo(resolve(folder, ref))
  const inside = isPathWithinRoot(real, folder)
  const inGit = relative(folder, real)
    .split(sep)
    .some((step) => step.toLowerCase() === '.git')
  if (!inside || inGit) return { status: 'outside' }
  try {
    return (await fs.stat(real)).isFile() ? { status: 'ok', path: real } : { status: 'bad' }
  } catch {
    return { status: 'missing' }
  }
}

async function cardsOf(folder: string): Promise<{ board: RoadmapCard[]; archive: RoadmapCard[] }> {
  const { roadmapDir } = await resolveRoadmap(folder)
  const [board, archive] = await Promise.all([
    scanRoadmapDir(roadmapDir),
    scanRoadmapDir(archiveDirFor(roadmapDir))
  ])
  return { board, archive }
}

function pageAt(ref: string): Found {
  const url = new URL(ref)
  const web = url.protocol === 'http:' || url.protocol === 'https:'
  if (!web || url.username !== '' || url.password !== '') return { status: 'bad' }
  return { status: 'ok', url: url.href }
}

/**
 * Does the folder of the pane show another project's roadmap than the board's folder has? A worktree
 * shows its repository's. The pane's path is only compared: nothing is opened or answered from it.
 */
async function isElsewhere(folder: string, pane: unknown): Promise<boolean> {
  if (typeof pane !== 'string' || !isAbsolute(pane)) return false
  const [here, there] = await Promise.all([resolveRoadmap(folder), resolveRoadmap(pane)])
  return physical(here.roadmapDir) !== physical(there.roadmapDir)
}

/** What each of `links`, written on the board at `boardPath`, leads to. */
export async function lookupCanvasLinks(
  boardPath: unknown,
  links: unknown,
  pane?: unknown
): Promise<LinkLookup> {
  const asked = (Array.isArray(links) ? links.slice(0, MAX_LINKS) : []).map((link) => {
    const { kind, ref } = (link ?? {}) as { kind?: unknown; ref?: unknown }
    return { kind: String(kind ?? ''), ref: typeof ref === 'string' ? ref : '' }
  })
  const folder = await boardFolder(boardPath)
  if (folder === null) {
    return { repo: null, links: asked.map((link) => ({ ...link, status: 'bad' })) }
  }
  const repo = await repoOf(folder)
  let cards: ReturnType<typeof cardsOf> | undefined

  const find = async (kind: string, ref: string): Promise<Found> => {
    if (linkRefProblem(kind, ref) !== null) return { status: 'bad' }
    if (kind === 'file') return fileAt(folder, ref)
    if (kind === 'url') return pageAt(ref)
    if (kind === 'pr') {
      return repo === null
        ? { status: 'no-repo' }
        : { status: 'ok', url: `https://github.com/${repo}/pull/${Number(ref)}` }
    }
    const { board, archive } = await (cards ??= cardsOf(folder))
    const here = board.find((c) => c.id === ref)
    if (here) return { status: 'ok', slug: here.slug }
    return { status: archive.some((c) => c.id === ref) ? 'archived' : 'missing' }
  }

  let elsewhere: Promise<boolean> | undefined
  const answers: LinkAnswer[] = []
  for (const link of asked) {
    const found: LinkAnswer = { ...link, ...(await find(link.kind, link.ref)) }
    const ofProject = found.status === 'ok' && (link.kind === 'card' || link.kind === 'pr')
    if (ofProject && (await (elsewhere ??= isElsewhere(folder, pane)))) found.elsewhere = true
    answers.push(found)
  }
  return { repo, links: answers }
}

// ---- the search ------------------------------------------------------------

/** Every file under `folder/at`, as a path from `folder`. No link is followed. */
async function walk(folder: string, at: string, into: Set<string>, max: number): Promise<void> {
  const dirs = [at]
  while (dirs.length > 0 && into.size < max) {
    const dir = dirs.shift()!
    const entries = await fs.readdir(join(folder, dir), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const path = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name !== '.git' && entry.name !== 'node_modules') dirs.push(path)
      } else if (entry.isFile()) {
        if (into.size >= max) return
        into.add(path)
      }
    }
  }
}

async function gitList(folder: string, args: string[]): Promise<string[]> {
  const stdout = await git(folder, ['ls-files', '-z', ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER
  })
  return stdout.split('\0').filter((path) => path !== '')
}

/**
 * The files of `folder` that can be linked: those git lists, tracked or not and not ignored, and
 * those of Harnu's output directory; in a folder without git, all but `.git` and `node_modules`.
 */
export async function listFolderFiles(folder: string, max = MAX_LISTED_FILES): Promise<string[]> {
  const found = new Set<string>()
  let listed: string[] | null = null
  let gone: Set<string> = new Set()
  if (await isCheckout(folder)) {
    try {
      listed = await gitList(folder, ['--cached', '--others', '--exclude-standard'])
      gone = new Set(await gitList(folder, ['--deleted']))
    } catch {
      listed = null
    }
  }
  if (listed === null) {
    await walk(folder, '', found, max)
    return [...found]
  }
  // The output directory first: it is ignored by git, and is where boards and drafts are.
  const out = join(DATA_DIR, 'out')
  // A link in its place would list what is not in the folder.
  if (physical(join(folder, out)) === join(physical(folder), out)) {
    await walk(folder, `${DATA_DIR}/out`, found, max)
  }
  for (const path of listed) {
    if (found.size >= max) break
    if (!gone.has(path)) found.add(path)
  }
  return [...found]
}

/**
 * The `items` whose text holds every word, best first: those that `starts`, then by `compare`. They
 * come from a heap, one as it is asked for, so that a few cost one pass over the list and thousands
 * never rank it again.
 */
export function* linkMatches<T>(
  items: readonly T[],
  words: readonly string[],
  text: (item: T) => string,
  starts: (item: T) => boolean,
  compare: (a: T, b: T) => number
): Generator<T, void> {
  type Entry = { item: T; first: boolean; at: number }
  const heap: Entry[] = []
  items.forEach((item, at) => {
    const hay = text(item).toLowerCase()
    if (words.every((word) => hay.includes(word))) heap.push({ item, first: starts(item), at })
  })
  const before = (a: Entry, b: Entry): boolean =>
    (Number(b.first) - Number(a.first) || compare(a.item, b.item) || a.at - b.at) < 0
  const sink = (from: number): void => {
    for (let at = from; ;) {
      let best = at
      for (const child of [2 * at + 1, 2 * at + 2]) {
        if (child < heap.length && before(heap[child], heap[best])) best = child
      }
      if (best === at) return
      ;[heap[at], heap[best]] = [heap[best], heap[at]]
      at = best
    }
  }
  for (let at = (heap.length >> 1) - 1; at >= 0; at--) sink(at)
  while (heap.length > 0) {
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length > 0) {
      heap[0] = last
      sink(0)
    }
    yield top.item
  }
}

/** The next `count` of `matches`, or all that are left. */
function take<T>(matches: Generator<T, void>, count: number): T[] {
  const taken: T[] = []
  while (taken.length < count) {
    const next = matches.next()
    if (next.done) break
    taken.push(next.value)
  }
  return taken
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const cardNumber = (id: string): number => Number(id.match(/\d+$/)?.[0] ?? 0)

interface Listing {
  key: string
  read: Promise<{ folder: string; files: string[]; cards: RoadmapCard[] } | null>
}

/** The folder as it was listed for the popover that is open: one listing, however many keys. */
let listing: Listing | null = null
/** The searches begun for each listing, to know when one has been passed by. */
let begun = 0

async function readFolder(boardPath: unknown): Listing['read'] {
  const folder = await boardFolder(boardPath)
  if (folder === null) return null
  const [files, cards] = await Promise.all([
    listFolderFiles(folder),
    cardsOf(folder).then((all) => all.board)
  ])
  return { folder, files, cards }
}

/**
 * The first {@link MAX_RESULTS} of `matches` that a press would open. A listing holds symbolic
 * links too, and one that leaves the folder or ends in a directory is not a file of it. They are
 * looked at on disk in order, in batches that grow while too many are refused.
 */
async function bestThatOpen(
  folder: string,
  matches: Generator<string, void>,
  wanted: () => boolean
): Promise<string[]> {
  const best: string[] = []
  for (let size = MAX_RESULTS; best.length < MAX_RESULTS && wanted(); size *= 2) {
    const batch = take(matches, Math.min(size, MAX_LOOKS_AT_ONCE))
    if (batch.length === 0) break
    const found = await Promise.all(batch.map((path) => fileAt(folder, path)))
    best.push(...batch.filter((_, i) => found[i].status === 'ok'))
  }
  return best.slice(0, MAX_RESULTS)
}

/**
 * The cards and files of the board's folder that hold every word of `text`. `opening` names one
 * opening of the popover: the folder is listed once for it.
 */
export async function searchCanvasLinks(
  boardPath: unknown,
  text: unknown,
  opening: unknown
): Promise<LinkSearch> {
  const mine = ++begun
  const nothing: LinkSearch = { cards: [], files: [] }
  const typed = typeof text === 'string' ? text.trim().toLowerCase() : ''
  const words = typed.split(/\s+/).filter((word) => word !== '')
  const key = `${String(boardPath)}\0${String(opening)}`
  if (listing?.key !== key) listing = { key, read: readFolder(boardPath) }
  const read = await listing.read
  if (mine !== begun) return { ...nothing, stale: true }
  if (read === null || words.length === 0) return nothing

  const cards = take(
    linkMatches(
      read.cards,
      words,
      (c) => `${c.id} ${c.title}`,
      (c) => c.id.toLowerCase().startsWith(typed),
      (a, b) => cardNumber(b.id) - cardNumber(a.id) || byText(a.id, b.id)
    ),
    MAX_RESULTS
  )
  const files = await bestThatOpen(
    read.folder,
    linkMatches(
      read.files,
      words,
      (path) => path,
      (path) => basename(path).toLowerCase().startsWith(typed),
      byText
    ),
    () => mine === begun
  )
  if (mine !== begun) return { ...nothing, stale: true }
  return {
    cards: cards.map((c) => ({ id: c.id, title: c.title, column: c.column })),
    files: files.map((path) => ({ path }))
  }
}

export const canvasLinkStatus: LinkStatus = createLinkStatus({} as LinkStatusDeps)

export function watchCanvasLinks(
  key: string,
  boardPath: unknown,
  links: unknown,
  send: (changed: LinkStateEntry[]) => void
): Promise<LinkStateEntry[]> {
  return canvasLinkStatus.watch(key, boardPath, links, send)
}

export function dropCanvasLinkPane(key: string): void {
  canvasLinkStatus.drop(key)
}

export function registerCanvasLinkHandlers(): void {
  ipcMain.handle(
    'canvas:links',
    (_e, args: { path?: unknown; links?: unknown; pane?: unknown }): Promise<LinkLookup> =>
      lookupCanvasLinks(args?.path, args?.links, args?.pane)
  )
  ipcMain.handle(
    'canvas:link-search',
    (_e, args: { path?: unknown; text?: unknown; opening?: unknown }): Promise<LinkSearch> =>
      searchCanvasLinks(args?.path, args?.text, args?.opening)
  )
}
