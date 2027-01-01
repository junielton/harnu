/**
 * Memory U4 S-4 — the global layer on disk: `~/.harnu/global/`.
 *
 * ```
 * rules/<slug>.md  gotchas/<slug>.md   accepted pages
 * pending/<id>.md                      proposals waiting for the operator
 * rejected/<id>.md  retired/<slug>.md  kept, never deleted
 * origins.json                         repo-<hash8> → folder name, read by the pane only
 * sources.json                         proposal id → its checkout, read by the accept only
 * folders.json                         proposal id → the worktree that proposed, when another
 * became.json                          proposal id → the page its Accept wrote, so it writes one
 * ```
 *
 * Every write runs under one lock per root, and every page is claimed with an exclusive create, so
 * nothing is ever overwritten. A read creates nothing. The one file an operation removes is a
 * proposal whose content now lives somewhere else.
 *
 * The privacy check and the file formats are pure (`memory-global-core.ts`); this shell asks git
 * for the remotes and the files of the repository, reads the source memory's cards and pages and
 * reads the private denylist. When it cannot do one of these, it refuses.
 */

import { promises as fs, type Dirent } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { atomicWriteFile, createPageFile } from './atomic-write'
import { noteMemoryWrite } from './memory-write-note'
import { memoryNotFollowed } from './memory-folder-link'
import { memoryClosedMessage } from '../../shared/memory-closed'
import {
  centralMemoryFolderName,
  hash8,
  parseMemoryPage,
  resolveMemoryCheckout,
  resolveMemoryDir,
  resolvePageFile
} from './memory-core'
import { resolveEffectiveMemoryConfig } from '../memory-location'
import {
  asShown,
  buildGlobalPage,
  buildPendingPage,
  denyTermsFor,
  foldedName,
  GLOBAL_DIR_OF,
  globalSlug,
  isGlobalKind,
  locatePrivacy,
  normalizedTitle,
  oneLine,
  pageNeeds,
  spacedPathsIn,
  leadingParts,
  type ListedPath,
  parseGlobalPage,
  readAcceptedPage,
  readPendingPage,
  stripStamps,
  type GlobalDir,
  type GlobalKind,
  type PageText,
  type PrivacyContext,
  type PrivacyField,
  type PrivacyKind
} from './memory-global-core'
import { parseTypedPage } from './memory-pages-core'
import { serializeByKey } from '../roadmap-core'
import { DATA_DIR, dataDirReady } from '../data-dir'
import { probeGitMeta, readGitIdentity } from '../git-probe'
import { runFile } from '../spawn-runner'

const DIRS = ['rules', 'gotchas', 'pending', 'rejected', 'retired'] as const
const PAGE_DIRS: readonly GlobalDir[] = ['rules', 'gotchas']
const PROPOSAL_ID = /^p-[0-9a-f]{8}$/
const PAGE_FILE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/
const DIR_MODE = 0o700
const FILE_MODE = 0o600
const GIT_TIMEOUT_MS = 5_000
/** The most entries compared in a folder that has no git to list it. */
const WALK_MAX = 50_000

export function globalRoot(home: string = os.homedir()): string {
  return path.join(home, '.harnu', 'global')
}

const locks = new Map<string, Promise<unknown>>()
const locked = <T>(root: string, fn: () => Promise<T>): Promise<T> =>
  serializeByKey(locks, path.resolve(root), fn)

const listeners = new Set<() => void>()

/** Hear that a proposal or a page changed. Returns the way to stop. */
export function onGlobalChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function announce<T>(root: string, result: T): T {
  noteMemoryWrite(root)
  for (const listener of listeners) listener()
  return result
}

// ---- Files --------------------------------------------------------------------

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code

async function readMaybe(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return null
    throw err
  }
}

const skipped = new Set<string>()

/** One line for each file left out, however often it is met. */
function warnSkipped(root: string, dir: string, name: string, err: unknown): void {
  const file = path.join(root, dir, name)
  if (skipped.has(file)) return
  skipped.add(file)
  console.warn(
    `[global memory] skipped ${dir}/${name}: it could not be read (${codeOf(err) ?? 'error'})`
  )
}

/**
 * The content of one file of the root, or null when it is gone or cannot be read. One file that
 * cannot be read is said once in the log and left out, so it does not take the others with it.
 */
async function readOrSkip(root: string, dir: string, name: string): Promise<string | null> {
  try {
    return await readMaybe(path.join(root, dir, name))
  } catch (err) {
    warnSkipped(root, dir, name, err)
    return null
  }
}

/** The names of the regular files of `root/dir`, sorted; a link is not followed. */
async function filesIn(root: string, dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(path.join(root, dir), { withFileTypes: true })
    return entries
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort()
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return []
    throw err
  }
}

/** The root and its folders, each one the operator's alone. A folder that is a link is refused. */
async function prepare(root: string): Promise<void> {
  await fs.mkdir(root, { recursive: true, mode: DIR_MODE })
  await fs.chmod(root, DIR_MODE)
  for (const name of DIRS) {
    const dir = path.join(root, name)
    await fs.mkdir(dir, { mode: DIR_MODE }).catch((err) => {
      if (codeOf(err) !== 'EEXIST') throw err
    })
    const stat = await fs.lstat(dir)
    if (!stat.isDirectory()) throw new Error(`${name}/ of the global memory is not a folder`)
    // A folder the operator made read-only stays as it is: the write then says so.
    if ((stat.mode & 0o077) !== 0) await fs.chmod(dir, DIR_MODE)
  }
}

/** `<name>.md` in `dir`, or the first free `<name>-2.md`, `-3`, …. Returns the name taken. */
async function claimFree(root: string, dir: string, name: string, text: string): Promise<string> {
  for (let n = 1; ; n++) {
    const taken = n === 1 ? name : `${name}-${n}`
    if (await createPageFile(path.join(root, dir, `${taken}.md`), text, FILE_MODE)) return taken
  }
}

/** A small JSON object of strings under the root. Anything else reads as empty. */
async function readMap(root: string, file: string): Promise<Record<string, string>> {
  try {
    const raw: unknown = JSON.parse((await readMaybe(path.join(root, file))) ?? '{}')
    if (!raw || typeof raw !== 'object') return {}
    return Object.fromEntries(
      Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string')
    )
  } catch {
    return {}
  }
}

const writeMap = (root: string, file: string, map: Record<string, string>): Promise<void> =>
  atomicWriteFile(path.join(root, file), `${JSON.stringify(map, null, 2)}\n`, FILE_MODE)

// ---- Accepted pages -------------------------------------------------------------

export interface GlobalPage {
  page: string
  kind: GlobalKind
  title: string
  origin: string
  promotedAt: string
  content: string
}

/** A file that may be an accepted page. */
export interface GlobalFile {
  page: string
  file: string
  /** The page; null when the file is none, undefined when it cannot be read. */
  read: () => Promise<GlobalPage | null | undefined>
  /** Said once: the file cannot even be looked at. */
  unseen: (err: unknown) => void
}

/** Every file of the root that may be an accepted page, by page id. */
export async function globalPageFiles(root: string): Promise<GlobalFile[]> {
  const out: GlobalFile[] = []
  for (const dir of PAGE_DIRS) {
    for (const name of await filesIn(root, dir)) {
      if (!PAGE_FILE.test(name)) continue
      const parsed = parseGlobalPage(`global/${dir}/${name.slice(0, -'.md'.length)}`)
      if (!parsed.ok) continue
      const id = parsed.value.page
      out.push({
        page: id,
        file: path.join(root, dir, name),
        unseen: (err) => warnSkipped(root, dir, name, err),
        read: async () => {
          const content = await readOrSkip(root, dir, name)
          if (content === null) return undefined
          const page = readAcceptedPage(content)
          if (!page || GLOBAL_DIR_OF[page.kind] !== dir) return null
          const { kind, title, origin, promotedAt } = page
          return { page: id, kind, title, origin, promotedAt, content }
        }
      })
    }
  }
  return out.sort((a, b) => (a.page < b.page ? -1 : 1))
}

/** Every accepted page, by id. A file that is not an accepted page is not one. */
export async function readGlobalPages(root: string): Promise<GlobalPage[]> {
  const out: GlobalPage[] = []
  for (const file of await globalPageFiles(root)) {
    const page = await file.read()
    if (page) out.push(page)
  }
  return out
}

export async function listGlobalPages(root: string): Promise<string[]> {
  return (await readGlobalPages(root)).map((p) => p.page)
}

/** Newest first, then by id. */
export function newestFirst<T extends { page: string; promotedAt: string }>(pages: T[]): T[] {
  return [...pages].sort((a, b) =>
    a.promotedAt !== b.promotedAt
      ? a.promotedAt > b.promotedAt
        ? -1
        : 1
      : a.page < b.page
        ? -1
        : 1
  )
}

export type ReadGlobalResult =
  | { ok: true; page: string; content: string }
  | { ok: false; error: 'BAD_PAGE' | 'PAGE_NOT_FOUND'; detail: string }

export async function readGlobalPage(root: string, page: string): Promise<ReadGlobalResult> {
  const parsed = parseGlobalPage(page)
  if (!parsed.ok) return { ok: false, error: 'BAD_PAGE', detail: parsed.detail }
  const { dir, slug } = parsed.value
  const file = path.resolve(root, dir, `${slug}.md`)
  if (!file.startsWith(path.resolve(root) + path.sep)) {
    return { ok: false, error: 'BAD_PAGE', detail: 'page escapes the global memory' }
  }
  const stat = await fs.lstat(file).catch(() => null)
  if (!stat?.isFile()) {
    return {
      ok: false,
      error: 'PAGE_NOT_FOUND',
      detail: `page "${parsed.value.page}" does not exist`
    }
  }
  const content = await readOrSkip(root, dir, `${slug}.md`)
  if (content === null) {
    return {
      ok: false,
      error: 'PAGE_NOT_FOUND',
      detail: `page "${parsed.value.page}" could not be read`
    }
  }
  return { ok: true, page: parsed.value.page, content }
}

// ---- The privacy context ----------------------------------------------------------

/** A check that could not be made. The page is refused, not passed. */
class Unchecked extends Error {}

/**
 * What git prints for `args` in the checkout, or null for a folder that is in no repository. Any
 * other failure is a check that cannot be made.
 */
async function gitOut(checkout: string, args: string[], failed: string): Promise<string | null> {
  // Untranslated, so the warning below is read as written.
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' }
  for (const name of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE']) delete env[name]
  try {
    const run = await runFile('git', ['-C', checkout, ...args], {
      env,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 64 << 20
    })
    // git lists what it can and only warns about a folder it could not open.
    if (/could not open directory/.test(String(run.stderr))) throw new Unchecked(failed)
    return String(run.stdout)
  } catch (err) {
    if (err instanceof Unchecked) throw err
    if ((await readGitIdentity(checkout)).kind === 'not-a-repo') return null
    throw new Unchecked(failed)
  }
}

/** Every URL `git remote -v` prints. A folder that is in no repository has none. */
async function remotesOf(checkout: string): Promise<string[]> {
  const stdout = await gitOut(
    checkout,
    ['remote', '-v'],
    'git could not list the remotes of the repository'
  )
  return (stdout ?? '')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const m = /^[^\t]+\t(.+) \((?:fetch|push)\)(?: \[[^\]]*\])?$/.exec(line.trimEnd())
      if (!m) throw new Unchecked('git printed a remote Harnu could not read')
      return m[1]
    })
}

/** The entries of one folder, or null when there is no such folder. */
async function readDir(dir: string): Promise<Dirent[] | null> {
  try {
    return await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR') return null
    throw new Unchecked('a folder of the repository could not be read')
  }
}

/** What a folder with no git holds, its dependencies aside. A link is listed and not followed. */
async function diskFiles(folder: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (rel: string): Promise<void> => {
    for (const entry of (await readDir(path.join(folder, rel))) ?? []) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      if (out.length >= WALK_MAX) {
        throw new Unchecked('the folder holds too many files to compare the page with')
      }
      const at = rel === '' ? entry.name : `${rel}/${entry.name}`
      out.push(at)
      if (entry.isDirectory()) await walk(at)
    }
  }
  await walk('')
  return out
}

/** Git's own list of a folder: what it tracks and what it would add. Without git, the disk. */
async function filesOf(folder: string): Promise<string[]> {
  const stdout = await gitOut(
    folder,
    ['ls-files', '-z', '-co', '--exclude-standard'],
    'git could not list the files of the repository'
  )
  return stdout === null ? diskFiles(folder) : stdout.split('\0').filter(Boolean)
}

interface WantedPath {
  asked: string
  parts: string[]
  fileOnly: boolean
  anywhere: boolean
}

/**
 * Those of `paths` that name a file or a folder of one of `folders`. A path of two segments or more
 * counts wherever a listed one holds it, as it does when written from inside a package. One written
 * from `/` counts only as the end of a file, since a route looks the same.
 */
async function ownPathsOf(
  folders: readonly string[],
  paths: readonly string[],
  said: string
): Promise<Set<string>> {
  const out = new Set<string>()
  if (paths.length === 0 && !said.includes('/')) return out
  const listed: string[] = []
  for (const folder of folders) for (const name of await filesOf(folder)) listed.push(name)
  const deepest = listed.reduce((max, name) => Math.max(max, name.split('/').length), 0)
  // `/…` names a file by its whole name; `../name` is one name, looked for anywhere (`pathsOf`).
  const wanted = new Map<string, WantedPath[]>()
  for (const asked of new Set(paths.flatMap((path) => leadingParts(path, deepest)))) {
    const anywhere = asked.startsWith('../')
    const fileOnly = asked.startsWith('/')
    const parts = asked.slice(anywhere ? 3 : fileOnly ? 1 : 0).split('/')
    const last = parts[parts.length - 1]
    const same = wanted.get(last) ?? []
    same.push({ asked, parts, fileOnly, anywhere })
    wanted.set(last, same)
  }
  const spaced: ListedPath[] = []
  for (const name of listed) {
    // git ends an untracked repository inside this one with a `/`.
    const parts = foldedName(name.replace(/\/$/, '')).toLowerCase().split('/')
    if (name.includes(' ')) spaced.push({ parts, isFile: !name.endsWith('/') })
    // A folder with an index file is imported by the folder's name.
    const indexed = !name.endsWith('/') && /^index\./.test(parts[parts.length - 1])
    for (let at = 0; at < parts.length; at++) {
      const isFile = at === parts.length - 1 && !name.endsWith('/')
      // A file is also named without its extension; the memory's pages are linked, not imported.
      const dot = isFile && parts[0] !== '.harnu' ? parts[at].lastIndexOf('.') : -1
      for (const reading of dot > 0 ? [parts[at], parts[at].slice(0, dot)] : [parts[at]]) {
        for (const want of wanted.get(reading) ?? []) {
          const start = at - want.parts.length + 1
          const single = want.parts.length === 1
          if (start < 0 || (single && start > 0 && !want.anywhere)) continue
          if (want.anywhere && !isFile && !(indexed && at === parts.length - 2)) continue
          if (want.fileOnly && (!isFile || reading !== parts[at])) continue
          if (want.parts.slice(0, -1).every((part, i) => parts[start + i] === part)) {
            out.add(want.asked)
          }
        }
      }
    }
  }
  for (const path of spacedPathsIn(spaced, said)) out.add(path)
  return out
}

const CARD_FOLDERS = new Set(['roadmap', 'roadmap-archive'])

/**
 * The names the source memory answers to: the ids of its cards (from the file name and the
 * frontmatter), and every spelling a link reaches one of its pages by. All in lower case.
 */
async function memoryNamesOf(
  memoryDir: string
): Promise<{ cardIds: Set<string>; memoryPages: Set<string> }> {
  const cardIds = new Set<string>()
  const memoryPages = new Set<string>()
  const walk = async (rel: string): Promise<void> => {
    for (const entry of (await readDir(path.join(memoryDir, rel))) ?? []) {
      const at = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) await walk(at)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      const stem = entry.name.slice(0, -'.md'.length).toLowerCase()
      memoryPages.add(at.slice(0, -'.md'.length).toLowerCase()).add(stem)
      if (!CARD_FOLDERS.has(rel.split('/')[0])) continue
      const named = /^(?:[a-z]{1,6}-[0-9]{1,6}|t[0-9]{1,5})(?=-|$)/.exec(stem)?.[0]
      const content = await readMaybe(path.join(memoryDir, at))
      const id = /^id:[ \t]*["']?([A-Za-z0-9-]+)/m.exec(content?.slice(0, 2_000) ?? '')?.[1]
      for (const card of [named, id?.toLowerCase()]) {
        if (card) {
          cardIds.add(card)
          memoryPages.add(card)
        }
      }
    }
  }
  try {
    await walk('')
  } catch (err) {
    if (err instanceof Unchecked) throw err
    throw new Unchecked("the repository's memory could not be read")
  }
  return { cardIds, memoryPages }
}

/** Where the memory of a checkout is now, as `resolveMemoryLocation` says it. */
async function memoryDirOf(checkout: string): Promise<string> {
  let dir: string
  try {
    const { repoId } = await probeGitMeta(checkout)
    const owner = resolveMemoryCheckout(checkout, repoId)
    await dataDirReady(owner)
    dir = resolveMemoryDir(checkout, repoId, await resolveEffectiveMemoryConfig(owner))
  } catch {
    throw new Unchecked("the repository's memory could not be found")
  }
  const closed = await memoryNotFollowed(dir)
  if (closed) throw new Unchecked(memoryClosedMessage(closed))
  return dir
}

async function denylistOf(checkout: string): Promise<string[]> {
  await dataDirReady(checkout)
  try {
    const file = path.join(checkout, DATA_DIR, 'private-denylist.txt')
    return (await fs.readFile(file, 'utf8')).split('\n')
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return []
    throw new Unchecked("the repository's private-denylist.txt could not be read")
  }
}

/** What the page's check needs to know about its repository, as it is now. */
async function privacyContext(
  checkout: string,
  home: string,
  page: PageText,
  from: { folder?: string; memoryDir?: string } = {}
): Promise<PrivacyContext> {
  const there = async (dir: string): Promise<boolean> =>
    !!(await fs.stat(dir).catch(() => null))?.isDirectory()
  if (!(await there(checkout))) {
    throw new Unchecked('the repository the page came from is not there')
  }
  // A file of the proposing worktree's branch counts too; a worktree that is gone does not.
  const { folder } = from
  const folders =
    folder && folder !== checkout && (await there(folder)) ? [checkout, folder] : [checkout]
  const needs = pageNeeds(page)
  const [remotes, denylist, ownPaths, names] = await Promise.all([
    remotesOf(checkout),
    denylistOf(checkout),
    ownPathsOf(folders, needs.paths, needs.said),
    needs.ids.length > 0 || needs.links
      ? memoryNamesOf(from.memoryDir ?? (await memoryDirOf(checkout)))
      : { cardIds: new Set<string>(), memoryPages: new Set<string>() }
  ])
  return {
    checkout,
    centralFolderName: centralMemoryFolderName(checkout),
    remotes,
    denyTerms: denyTermsFor({ checkout, home, remotes, denylist }),
    ownPaths,
    ...names
  }
}

// ---- Refusals ---------------------------------------------------------------------

export type GlobalError =
  | 'BAD_PAGE'
  | 'BAD_ARGS'
  | 'PAGE_NOT_FOUND'
  | 'PROPOSAL_NOT_FOUND'
  | 'PROPOSAL_UNREADABLE'
  | 'PROPOSAL_CHANGED'
  | 'PROPOSAL_ACCEPTED'
  | 'PROMOTE_NOT_PROMOTABLE'
  | 'PROMOTE_PRIVACY'
  | 'PROMOTE_UNCHECKED'
  | 'PROMOTE_DUPLICATE'
  | 'GLOBAL_WRITE_FAILED'

export interface GlobalRefusal {
  ok: false
  error: GlobalError
  detail: string
  kinds?: PrivacyKind[]
  /** The fields of the page that hold them. */
  where?: PrivacyField[]
  existing?: { where: 'rules' | 'gotchas' | 'pending'; id: string }
}

const refuse = (error: GlobalError, detail: string): GlobalRefusal => ({ ok: false, error, detail })

const privacyRefusal = (kinds: PrivacyKind[], where: PrivacyField[]): GlobalRefusal => ({
  ...refuse(
    'PROMOTE_PRIVACY',
    `the page would name the repository or client it came from (${kinds.join(', ')}), ` +
      `in its ${where.join(', ')}. ` +
      'Edit the source page so that it says nothing of either, then propose it again.'
  ),
  kinds,
  where
})

const uncheckedRefusal = (err: Unchecked): GlobalRefusal =>
  refuse(
    'PROMOTE_UNCHECKED',
    `the page could not be checked, so it is refused: ${err.message}. Fix that, then propose it again.`
  )

/** A refusal for a check or a write that failed; the file system's message holds a path, so it is not passed on. */
function failure(err: unknown): GlobalRefusal {
  if (err instanceof Unchecked) return uncheckedRefusal(err)
  return refuse(
    'GLOBAL_WRITE_FAILED',
    `the global memory could not be written (${codeOf(err) ?? 'unknown error'}); nothing was lost`
  )
}

// ---- What travels -------------------------------------------------------------

/** A page's text as it is checked, shown and written. */
function textOf(from: { title: string; body: string; note?: string }): PageText {
  const title = oneLine(from.title)
  const note = from.note ? oneLine(from.note) : ''
  return {
    title,
    slug: globalSlug(title),
    body: stripStamps(asShown(from.body)),
    ...(note ? { note } : {})
  }
}

// ---- Propose ------------------------------------------------------------------

export interface ProposeInput {
  /** The repository's memory and main checkout, as `resolveMemoryLocation` gives them. */
  memoryDir: string
  checkout: string
  /** The folder that proposes, when it is a worktree of the checkout. */
  folder?: string
  page: string
  note?: string
  proposedBy: 'agent' | 'worker'
  now: Date
  home?: string
}

export type ProposeResult =
  { ok: true; proposalId: string; kind: GlobalKind; title: string; slug: string } | GlobalRefusal

/** Global memory has no way to end a rule, so one with an end date would be told for ever. */
const endsRefusal = (): GlobalRefusal =>
  refuse(
    'PROMOTE_NOT_PROMOTABLE',
    'the page has an end date (`expires`), which the global memory would not keep; ' +
      'take the date off first, or keep the rule in this project'
  )

/** Whether the page a proposal came from, as it is now, has an end date. */
async function sourceEnds(checkout: string, sourcePage: string): Promise<boolean> {
  const parsed = parseMemoryPage(sourcePage)
  if (!parsed.ok) return false
  const file = resolvePageFile(await memoryDirOf(checkout), parsed.value)
  const content = file ? await readMaybe(file) : null
  return Boolean(content !== null && parseTypedPage(content)?.fields.expires)
}

async function duplicateOf(
  root: string,
  title: string
): Promise<GlobalRefusal['existing'] | undefined> {
  const wanted = normalizedTitle(title)
  for (const page of await readGlobalPages(root)) {
    if (normalizedTitle(page.title) === wanted) {
      return { where: GLOBAL_DIR_OF[page.kind], id: page.page }
    }
  }
  for (const name of await filesIn(root, 'pending')) {
    const id = name.slice(0, -'.md'.length)
    if (!PROPOSAL_ID.test(id)) continue
    const pending = readPendingPage((await readOrSkip(root, 'pending', name)) ?? '')
    if (pending && normalizedTitle(pending.title) === wanted) return { where: 'pending', id }
  }
  return undefined
}

/**
 * File a repository's rule or gotcha page as a proposal. What it holds is read from the page, never
 * taken from the caller, and nothing but `pending/` and the two local maps is written.
 */
export async function proposeGlobalPage(root: string, input: ProposeInput): Promise<ProposeResult> {
  const parsed = parseMemoryPage(input.page)
  if (!parsed.ok) return refuse('BAD_PAGE', parsed.detail)
  const file = resolvePageFile(input.memoryDir, parsed.value)
  if (!file) return refuse('BAD_PAGE', 'page escapes the memory directory')

  try {
    const content = await readMaybe(file)
    if (content === null) {
      return refuse('PAGE_NOT_FOUND', `page "${parsed.value.page}" does not exist yet`)
    }
    const page = parseTypedPage(content)
    const kind = page?.fields.kind
    if (!page || !isGlobalKind(kind)) {
      return refuse('PROMOTE_NOT_PROMOTABLE', 'only a rule or a gotcha page can be promoted')
    }
    if (page.fields.retracted || page.fields.superseded_by) {
      return refuse(
        'PROMOTE_NOT_PROMOTABLE',
        'the page was retracted or replaced; promote its successor'
      )
    }
    if (page.fields.expires) return endsRefusal()

    const text = textOf({ title: page.fields.title, body: page.body, note: input.note })
    const { title, slug, body, note } = text
    const home = input.home ?? os.homedir()
    const ctx = await privacyContext(input.checkout, home, text, input)
    const found = locatePrivacy(text, ctx)
    if (found.kinds.length > 0) return privacyRefusal(found.kinds, found.where)

    const origin = `repo-${hash8(input.checkout)}`
    const sourcePage = parsed.value.page
    const id = `p-${hash8(`${origin}\n${sourcePage}\n${title}`)}`
    return await locked(root, async (): Promise<ProposeResult> => {
      const existing = await duplicateOf(root, title)
      const duplicate = (at: NonNullable<GlobalRefusal['existing']>): GlobalRefusal => ({
        ...refuse('PROMOTE_DUPLICATE', 'a page or a proposal already has this title'),
        existing: at
      })
      if (existing) return duplicate(existing)

      await prepare(root)
      const pending = buildPendingPage(
        {
          kind,
          title,
          validFrom: page.fields.valid_from,
          origin,
          sourcePage,
          slug,
          proposedBy: input.proposedBy,
          proposedAt: input.now.toISOString(),
          ...(note ? { note } : {}),
          ...(page.fields.taint ? { taint: page.fields.taint } : {})
        },
        body
      )
      if (!(await createPageFile(path.join(root, 'pending', `${id}.md`), pending, FILE_MODE))) {
        return duplicate({ where: 'pending', id })
      }
      const [origins, sources] = await Promise.all([
        readMap(root, 'origins.json'),
        readMap(root, 'sources.json')
      ])
      await writeMap(root, 'origins.json', { ...origins, [origin]: path.basename(input.checkout) })
      await writeMap(root, 'sources.json', { ...sources, [id]: input.checkout })
      // An id comes back when the same page is proposed again; what it once became does not count.
      await forget(root, 'became.json', id)
      await forget(root, 'folders.json', id)
      if (input.folder && input.folder !== input.checkout) {
        const folders = await readMap(root, 'folders.json')
        await writeMap(root, 'folders.json', { ...folders, [id]: input.folder })
      }
      return announce(root, { ok: true as const, proposalId: id, kind, title, slug })
    })
  } catch (err) {
    return failure(err)
  }
}

// ---- The operator's doors -----------------------------------------------------

async function forget(root: string, file: string, id: string): Promise<void> {
  const map = await readMap(root, file)
  if (!(id in map)) return
  delete map[id]
  await writeMap(root, file, map)
}

/** Take a proposal out of `pending/`. False when it is still there, so nothing of it is forgotten. */
async function clearProposal(root: string, id: string): Promise<boolean> {
  try {
    await fs.unlink(path.join(root, 'pending', `${id}.md`))
  } catch (err) {
    if (codeOf(err) !== 'ENOENT') return false
  }
  for (const file of ['sources.json', 'folders.json']) await forget(root, file, id).catch(() => {})
  return true
}

/** The accepted page a proposal becomes, for the day it is accepted on. */
function pageBuilder(
  pending: NonNullable<ReturnType<typeof readPendingPage>>,
  checkout: string
): (promotedAt: string) => string {
  const { title, body } = textOf(pending)
  return (promotedAt) =>
    buildGlobalPage(
      {
        kind: pending.kind,
        title,
        ...(pending.validFrom ? { validFrom: pending.validFrom } : {}),
        origin: `repo-${hash8(checkout)}`,
        promotedAt
      },
      body
    )
}

/**
 * The page a proposal already became, when an Accept wrote it and could not take the proposal away.
 * Only the very page that Accept would write counts.
 */
async function publishedAs(
  root: string,
  id: string,
  kind: GlobalKind,
  pageWith: (promotedAt: string) => string
): Promise<string | null> {
  const noted = (await readMap(root, 'became.json'))[id]
  if (!noted) return null
  const read = await readGlobalPage(root, noted)
  if (!read.ok) return null
  const written = readAcceptedPage(read.content)
  if (!written || written.kind !== kind) return null
  return pageWith(written.promotedAt) === read.content ? read.page : null
}

/** The content of a proposal, or the refusal that says why there is none. */
async function proposal(root: string, id: string): Promise<{ content: string } | GlobalRefusal> {
  if (!PROPOSAL_ID.test(id)) return refuse('BAD_ARGS', 'not a proposal id')
  const file = path.join(root, 'pending', `${id}.md`)
  const stat = await fs.lstat(file).catch(() => null)
  if (!stat?.isFile()) return refuse('PROPOSAL_NOT_FOUND', 'no proposal is waiting under this id')
  return { content: await fs.readFile(file, 'utf8') }
}

/**
 * The operator's Accept. The pending file may have been edited, so it is read and checked again
 * against its repository as it is now; a file that is not the `version` the operator was shown is
 * not accepted. The page is written first; only then does the proposal go.
 */
export async function acceptProposal(
  root: string,
  id: string,
  opts: { now: Date; home?: string; version?: string }
): Promise<{ ok: true; page: string; uncleared?: true } | GlobalRefusal> {
  try {
    return await locked(root, async () => {
      const read = await proposal(root, id)
      if ('ok' in read) return read
      if (opts.version !== undefined && opts.version !== hash8(read.content)) {
        return refuse('PROPOSAL_CHANGED', 'the proposal changed since it was shown; read it again')
      }
      const pending = readPendingPage(read.content)
      if (!pending) {
        return refuse(
          'PROPOSAL_UNREADABLE',
          'the proposal file no longer reads as one; reject it, then propose the page again'
        )
      }
      // The repository comes from Harnu's own record, not from a file that can be edited.
      const checkout = (await readMap(root, 'sources.json'))[id]
      if (!checkout) throw new Unchecked('Harnu has no record of the repository it came from')
      const text = textOf(pending)
      const { slug } = text
      const pageWith = pageBuilder(pending, checkout)
      // The proposal stays only when it could not be removed; its page is not written twice.
      const answer = async (
        page: string
      ): Promise<{ ok: true; page: string; uncleared?: true }> => {
        const cleared = await clearProposal(root, id)
        return announce(root, { ok: true as const, page, ...(cleared ? {} : { uncleared: true }) })
      }
      const before = await publishedAs(root, id, pending.kind, pageWith)
      if (before) return answer(before)
      if (await sourceEnds(checkout, pending.sourcePage)) return endsRefusal()

      const ctx = await privacyContext(checkout, opts.home ?? os.homedir(), text, {
        folder: (await readMap(root, 'folders.json'))[id]
      })
      const found = locatePrivacy(text, ctx)
      if (found.kinds.length > 0) return privacyRefusal(found.kinds, found.where)

      await prepare(root)
      const dir = GLOBAL_DIR_OF[pending.kind]
      const page = pageWith(opts.now.toISOString().slice(0, 10))
      for (let n = 1; ; n++) {
        const name = n === 1 ? slug : `${slug}-${n}`
        const became = await readMap(root, 'became.json')
        // Noted first: whatever stops this Accept, the next one finds the page it wrote.
        await writeMap(root, 'became.json', { ...became, [id]: `global/${dir}/${name}` })
        if (await createPageFile(path.join(root, dir, `${name}.md`), page, FILE_MODE)) {
          return answer(`global/${dir}/${name}`)
        }
      }
    })
  } catch (err) {
    return failure(err)
  }
}

/** The operator's Reject: the proposal moves to `rejected/`. */
export async function rejectProposal(
  root: string,
  id: string
): Promise<{ ok: true; id: string; file: string } | GlobalRefusal> {
  try {
    return await locked(root, async () => {
      const read = await proposal(root, id)
      if ('ok' in read) return read
      const pending = readPendingPage(read.content)
      const checkout = (await readMap(root, 'sources.json'))[id]
      if (pending && checkout) {
        const published = await publishedAs(root, id, pending.kind, pageBuilder(pending, checkout))
        if (published) {
          return refuse(
            'PROPOSAL_ACCEPTED',
            'this proposal was already accepted; accept it again to clear it, or retire its page'
          )
        }
      }
      await prepare(root)
      const name = await claimFree(root, 'rejected', id, read.content)
      await fs.unlink(path.join(root, 'pending', `${id}.md`))
      await forget(root, 'sources.json', id)
      await forget(root, 'folders.json', id)
      return announce(root, {
        ok: true as const,
        id,
        file: path.join(root, 'rejected', `${name}.md`)
      })
    })
  } catch (err) {
    return failure(err)
  }
}

/** The operator's Retire: an accepted page moves to `retired/`. */
export async function retireGlobalPage(
  root: string,
  page: string
): Promise<{ ok: true; page: string; file: string } | GlobalRefusal> {
  const parsed = parseGlobalPage(page)
  if (!parsed.ok) return refuse('BAD_ARGS', parsed.detail)
  try {
    return await locked(root, async () => {
      const read = await readGlobalPage(root, parsed.value.page)
      if (!read.ok) return refuse(read.error, read.detail)
      await prepare(root)
      const name = await claimFree(root, 'retired', parsed.value.slug, read.content)
      await fs.unlink(path.join(root, parsed.value.dir, `${parsed.value.slug}.md`))
      return announce(root, {
        ok: true as const,
        page: parsed.value.page,
        file: path.join(root, 'retired', `${name}.md`)
      })
    })
  } catch (err) {
    return failure(err)
  }
}

// ---- The pane ---------------------------------------------------------------------

export interface AcceptedRow {
  page: string
  kind: GlobalKind
  title: string
  originLabel: string
  promotedAt: string
}

export interface PendingRow {
  id: string
  kind: GlobalKind
  title: string
  slug: string
  body: string
  note: string | null
  originLabel: string
  proposedBy: 'agent' | 'worker'
  proposedAt: string
  /** The page quotes a tool's output, which can carry instructions from outside. */
  tainted: boolean
  /** Of the file as listed: Accept hands it back, so what is written is what was on screen. */
  version: string
}

/** What the Global tab lists: accepted newest first, pending oldest first. */
export async function listGlobal(
  root: string
): Promise<{ accepted: AcceptedRow[]; pending: PendingRow[] }> {
  const origins = await readMap(root, 'origins.json')
  const label = (origin: string): string => origins[origin] ?? 'another repo'
  const accepted = newestFirst(await readGlobalPages(root)).map(
    ({ page, kind, title, origin, promotedAt }) => ({
      page,
      kind,
      title,
      originLabel: label(origin),
      promotedAt
    })
  )
  const pending: PendingRow[] = []
  for (const name of await filesIn(root, 'pending')) {
    const id = name.slice(0, -'.md'.length)
    if (!PROPOSAL_ID.test(id)) continue
    const content = (await readOrSkip(root, 'pending', name)) ?? ''
    const p = readPendingPage(content)
    if (!p) continue
    const { kind, title, slug, body, origin, proposedBy, proposedAt } = p
    pending.push({
      id,
      kind,
      title,
      slug,
      body,
      note: p.note ?? null,
      originLabel: label(origin),
      proposedBy,
      proposedAt,
      tainted: p.taint === 'tool-output',
      version: hash8(content)
    })
  }
  pending.sort((a, b) =>
    a.proposedAt !== b.proposedAt ? (a.proposedAt < b.proposedAt ? -1 : 1) : a.id < b.id ? -1 : 1
  )
  return { accepted, pending }
}
