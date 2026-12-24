/**
 * Memory U4 S-4 — the global layer on disk: `~/.harnu/global/`.
 *
 * ```
 * rules/<slug>.md  gotchas/<slug>.md   accepted pages
 * pending/<id>.md                      proposals waiting for the operator
 * rejected/<id>.md  retired/<slug>.md  kept, never deleted
 * origins.json                         repo-<hash8> → folder name, read by the pane only
 * sources.json                         proposal id → its checkout, read by the accept only
 * ```
 *
 * Every write runs under one lock per root, and every page is claimed with an exclusive create, so
 * nothing is ever overwritten. A read creates nothing. The one file an operation removes is a
 * proposal whose content now lives somewhere else.
 *
 * The privacy check and the file formats are pure (`memory-global-core.ts`); this shell asks git
 * for the remotes and reads the private denylist. When it cannot do either, it refuses.
 */

import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicWriteFile } from './atomic-write'
import { centralMemoryFolderName, hash8, parseMemoryPage, resolvePageFile } from './memory-core'
import {
  buildGlobalPage,
  buildPendingPage,
  checkPagePrivacy,
  denyTermsFor,
  GLOBAL_DIR_OF,
  globalSlug,
  isGlobalKind,
  normalizedTitle,
  parseGlobalPage,
  readAcceptedPage,
  readPendingPage,
  stripStamps,
  type GlobalDir,
  type GlobalKind,
  type PrivacyContext,
  type PrivacyKind
} from './memory-global-core'
import { parseTypedPage } from './memory-pages-core'
import { serializeByKey } from '../roadmap-core'
import { DATA_DIR, dataDirReady } from '../data-dir'
import { readGitIdentity } from '../git-probe'
import { runFile } from '../spawn-runner'

const DIRS = ['rules', 'gotchas', 'pending', 'rejected', 'retired'] as const
const PAGE_DIRS: readonly GlobalDir[] = ['rules', 'gotchas']
const PROPOSAL_ID = /^p-[0-9a-f]{8}$/
const PAGE_FILE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/
const DIR_MODE = 0o700
const FILE_MODE = 0o600
const GIT_TIMEOUT_MS = 5_000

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

function announce<T>(result: T): T {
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

/** Create `file` with `text` unless the name is taken. Never writes over anything. */
async function claim(file: string, text: string): Promise<boolean> {
  const tmp = path.join(path.dirname(file), `.${randomUUID()}.tmp`)
  try {
    await fs.writeFile(tmp, text, { flag: 'wx', mode: FILE_MODE })
    await fs.chmod(tmp, FILE_MODE)
    try {
      await fs.link(tmp, file)
    } catch (err) {
      if (codeOf(err) === 'EEXIST') return false
      // A file system with no hard links: an exclusive create overwrites nothing either.
      await fs.writeFile(file, text, { flag: 'wx', mode: FILE_MODE })
      await fs.chmod(file, FILE_MODE)
    }
    return true
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}

/** `<name>.md` in `dir`, or the first free `<name>-2.md`, `-3`, …. Returns the name taken. */
async function claimFree(root: string, dir: string, name: string, text: string): Promise<string> {
  for (let n = 1; ; n++) {
    const taken = n === 1 ? name : `${name}-${n}`
    if (await claim(path.join(root, dir, `${taken}.md`), text)) return taken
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

/** Every accepted page, by id. A file that is not an accepted page is not one. */
export async function readGlobalPages(root: string): Promise<GlobalPage[]> {
  const out: GlobalPage[] = []
  for (const dir of PAGE_DIRS) {
    for (const name of await filesIn(root, dir)) {
      if (!PAGE_FILE.test(name)) continue
      const parsed = parseGlobalPage(`global/${dir}/${name.slice(0, -'.md'.length)}`)
      if (!parsed.ok) continue
      const content = await readMaybe(path.join(root, dir, name))
      const page = content === null ? null : readAcceptedPage(content)
      if (content === null || !page || GLOBAL_DIR_OF[page.kind] !== dir) continue
      const { kind, title, origin, promotedAt } = page
      out.push({ page: parsed.value.page, kind, title, origin, promotedAt, content })
    }
  }
  return out.sort((a, b) => (a.page < b.page ? -1 : 1))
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
  return { ok: true, page: parsed.value.page, content: await fs.readFile(file, 'utf8') }
}

// ---- The privacy context ----------------------------------------------------------

/** A check that could not be made. The page is refused, not passed. */
class Unchecked extends Error {}

/** Every URL `git remote -v` prints. A folder that is in no repository has none. */
async function remotesOf(checkout: string): Promise<string[]> {
  const env = { ...process.env }
  for (const name of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE']) delete env[name]
  let stdout: string
  try {
    stdout = String(
      (
        await runFile('git', ['-C', checkout, 'remote', '-v'], {
          env,
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: 1 << 20
        })
      ).stdout
    )
  } catch {
    if ((await readGitIdentity(checkout)).kind === 'not-a-repo') return []
    throw new Unchecked('git could not list the remotes of the repository')
  }
  return stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const m = /^[^\t]+\t(.+) \((?:fetch|push)\)(?: \[[^\]]*\])?$/.exec(line.trimEnd())
      if (!m) throw new Unchecked('git printed a remote Harnu could not read')
      return m[1]
    })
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

async function privacyContext(checkout: string, home: string): Promise<PrivacyContext> {
  if (!(await fs.stat(checkout).catch(() => null))?.isDirectory()) {
    throw new Unchecked('the repository the page came from is not there')
  }
  const [remotes, denylist] = await Promise.all([remotesOf(checkout), denylistOf(checkout)])
  return {
    checkout,
    centralFolderName: centralMemoryFolderName(checkout),
    remotes,
    denyTerms: denyTermsFor({ checkout, home, remotes, denylist })
  }
}

// ---- Refusals ---------------------------------------------------------------------

export type GlobalError =
  | 'BAD_PAGE'
  | 'BAD_ARGS'
  | 'PAGE_NOT_FOUND'
  | 'PROPOSAL_NOT_FOUND'
  | 'PROPOSAL_UNREADABLE'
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
  existing?: { where: 'rules' | 'gotchas' | 'pending'; id: string }
}

const refuse = (error: GlobalError, detail: string): GlobalRefusal => ({ ok: false, error, detail })

const privacyRefusal = (kinds: PrivacyKind[]): GlobalRefusal => ({
  ...refuse(
    'PROMOTE_PRIVACY',
    `the page would name the repository or client it came from (${kinds.join(', ')}). ` +
      'Edit the source page so that it says nothing of either, then propose it again.'
  ),
  kinds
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

// ---- Propose ------------------------------------------------------------------

export interface ProposeInput {
  /** The repository's memory and main checkout, as `resolveMemoryLocation` gives them. */
  memoryDir: string
  checkout: string
  page: string
  note?: string
  proposedBy: 'agent' | 'worker'
  now: Date
  home?: string
}

export type ProposeResult =
  { ok: true; proposalId: string; kind: GlobalKind; title: string; slug: string } | GlobalRefusal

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
    const pending = readPendingPage((await readMaybe(path.join(root, 'pending', name))) ?? '')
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

    const ctx = await privacyContext(input.checkout, input.home ?? os.homedir())
    const title = page.fields.title.trim()
    const slug = globalSlug(title)
    const body = stripStamps(page.body)
    const note = input.note?.trim() || undefined
    const kinds = checkPagePrivacy({ title, slug, body, ...(note ? { note } : {}) }, ctx)
    if (kinds.length > 0) return privacyRefusal(kinds)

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
          ...(note ? { note } : {})
        },
        body
      )
      if (!(await claim(path.join(root, 'pending', `${id}.md`), pending))) {
        return duplicate({ where: 'pending', id })
      }
      const [origins, sources] = await Promise.all([
        readMap(root, 'origins.json'),
        readMap(root, 'sources.json')
      ])
      await writeMap(root, 'origins.json', { ...origins, [origin]: path.basename(input.checkout) })
      await writeMap(root, 'sources.json', { ...sources, [id]: input.checkout })
      return announce({ ok: true as const, proposalId: id, kind, title, slug })
    })
  } catch (err) {
    return failure(err)
  }
}

// ---- The operator's doors -----------------------------------------------------

async function forgetSource(root: string, id: string): Promise<void> {
  const sources = await readMap(root, 'sources.json')
  delete sources[id]
  await writeMap(root, 'sources.json', sources)
}

/** The content of a proposal, or the refusal that says why there is none. */
async function proposal(root: string, id: string): Promise<{ content: string } | GlobalRefusal> {
  if (!PROPOSAL_ID.test(id)) return refuse('BAD_ARGS', 'not a proposal id')
  const stat = await fs.lstat(path.join(root, 'pending', `${id}.md`)).catch(() => null)
  if (!stat?.isFile()) return refuse('PROPOSAL_NOT_FOUND', 'no proposal is waiting under this id')
  return { content: await fs.readFile(path.join(root, 'pending', `${id}.md`), 'utf8') }
}

/**
 * The operator's Accept. The pending file may have been edited, so it is read and checked again
 * against its repository as it is now. The page is written first; only then does the proposal go.
 */
export async function acceptProposal(
  root: string,
  id: string,
  opts: { now: Date; home?: string }
): Promise<{ ok: true; page: string } | GlobalRefusal> {
  try {
    return await locked(root, async () => {
      const read = await proposal(root, id)
      if ('ok' in read) return read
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
      const ctx = await privacyContext(checkout, opts.home ?? os.homedir())
      const title = pending.title.trim()
      const slug = globalSlug(title)
      const body = stripStamps(pending.body)
      const note = pending.note ? { note: pending.note } : {}
      const kinds = checkPagePrivacy({ title, slug, body, ...note }, ctx)
      if (kinds.length > 0) return privacyRefusal(kinds)

      await prepare(root)
      const dir = GLOBAL_DIR_OF[pending.kind]
      const page = buildGlobalPage(
        {
          kind: pending.kind,
          title,
          ...(pending.validFrom ? { validFrom: pending.validFrom } : {}),
          origin: `repo-${hash8(checkout)}`,
          promotedAt: opts.now.toISOString().slice(0, 10)
        },
        body
      )
      const name = await claimFree(root, dir, slug, page)
      await fs.unlink(path.join(root, 'pending', `${id}.md`))
      await forgetSource(root, id)
      return announce({ ok: true as const, page: `global/${dir}/${name}` })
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
      await prepare(root)
      const name = await claimFree(root, 'rejected', id, read.content)
      await fs.unlink(path.join(root, 'pending', `${id}.md`))
      await forgetSource(root, id)
      return announce({ ok: true as const, id, file: path.join(root, 'rejected', `${name}.md`) })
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
      return announce({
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
    const p = readPendingPage((await readMaybe(path.join(root, 'pending', name))) ?? '')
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
      proposedAt
    })
  }
  pending.sort((a, b) =>
    a.proposedAt !== b.proposedAt ? (a.proposedAt < b.proposedAt ? -1 : 1) : a.id < b.id ? -1 : 1
  )
  return { accepted, pending }
}
