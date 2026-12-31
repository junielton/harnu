/**
 * The artifact store of a repo, `<main checkout>/.harnu/artifacts/` (spec "Store layout").
 *
 * One `art-<8 hex>/` per artifact: `meta.json` (the record, the source of truth) and `files/` (its
 * snapshot). `index.json` is a cache of every `meta.json`. All reads and writes of one store go through
 * one queue, so any number of worktrees can record at once. A read writes nothing; an index that was
 * missing, broken or behind is written with the next record.
 */
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep, parse } from 'node:path'
import { artifactKindOfFile } from '../../shared/artifact-rule'
import {
  ARTIFACT_ID_RE,
  type ArtifactChange,
  type ArtifactRecord,
  type ArtifactVia
} from '../../shared/artifacts'
import { parseSessionId } from '../../shared/session-id'
import { canvasStem } from '../canvas-core'
import { dataDirAt, mkdirDataDir, repoRoot } from '../data-dir'
import { isDeniedPagePath, isInsideFolder } from '../browser/page-url'
import { secretFileReason } from '../browser/upload-plan'
import { markdownKnownRoots } from '../markdown-read'
import { isFolderDenied } from '../mcp/permission-core'
import { readUserProjects } from '../user-projects'
import { sidecarPath } from '../browser/page-state'
import { readGitIdentity } from '../git-probe'
import { atomicWriteFile } from '../mcp/atomic-write'
import { onSessionRekey } from '../pty-session-index'
import {
  boardAssets,
  byNewest,
  docTitle,
  fileRefs,
  pageTitle,
  parseIndex,
  parseRecord,
  resolveRef,
  serialiseIndex
} from './index-core'
import { rawRm } from '../raw-fs'

/** A source over this is recorded by reference: no snapshot. */
export const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024
/** A page snapshot over either of these holds its entry file alone. */
export const MAX_PAGE_FILES = 200
export const MAX_PAGE_BYTES = 5 * 1024 * 1024
/** How many addresses of one page are looked at, so a generated page cannot keep the copy busy. */
const MAX_PAGE_REFS = 2000
/** The still picture of a canvas or a page, beside its snapshot. */
export const PREVIEW_FILE = 'preview.png'
/** A title is read from the head of the file only. */
const TITLE_BYTES = 64 * 1024
const READS_AT_ONCE = 32

export type ArtifactSource =
  /** `dataFile`: where the pane keeps the page's saved data, when not beside the file's checkout. */
  { file: string; dataFile?: string } | { walkId: string; title: string }

export interface RecordInput {
  /** The folder the call was made in. */
  worktree: string
  via: ArtifactVia
  sessionId: string | null
  sessionName: string | null
  target: ArtifactSource
  /** The id `reserveId` gave before the artifact was opened. */
  id?: string
  /** A title the caller chose. It stays until another one is given. */
  title?: string
}

/** Text Harnu writes into the store itself: an artifact with no source file. */
export interface ContentInput {
  /** The folder the call was made in. */
  worktree: string
  sessionId: string | null
  sessionName: string | null
  kind: 'doc' | 'page'
  title: string
  content: string
  /** The file name of a new artifact. An update keeps the name it has. */
  fileName: string
  /** The artifact to update; absent makes a new one. */
  artifactId?: string
}

export type ContentResult =
  | { ok: true; record: ArtifactRecord }
  /** No artifact made from content has that id, or it has the other kind. Nothing was written. */
  | { ok: false; error: 'NOT_FOUND' }
  | { ok: false; error: 'KIND'; kind: ArtifactRecord['kind'] }

export interface ArtifactStore {
  dir: string
  /** The id this target's record has or will have. Writes nothing. */
  reserveId(target: ArtifactSource): Promise<string>
  /** Create or update the record. `null`: a store file no record owns. */
  record(input: RecordInput): Promise<ArtifactRecord | null>
  /** Write text into `art-<id>/files/` and record it. */
  saveContent(input: ContentInput): Promise<ContentResult>
  /** Every record, newest first. */
  read(): Promise<ArtifactRecord[]>
  /** For each ask: its id when a record has it, else the id of its source's record, else `null`. */
  match(asks: readonly MatchAsk[]): Promise<Array<string | null>>
  /** The record was looked at. Nothing is written when it already was. */
  seen(id: string): Promise<void>
  /** Copy the source again when its size or mtime moved. A reopen, not a publish: `rev` stays. */
  refresh(id: string): Promise<void>
  /**
   * Move the artifact's directory, record and snapshot together, with `trash`. Nothing is removed when `trash`
   * fails. The source file and a walk are not the store's, and stay.
   */
  remove(
    id: string,
    trash: (dir: string) => Promise<void>
  ): Promise<{ ok: true } | { ok: false; error: 'NOT_FOUND' | 'TRASH_UNAVAILABLE' }>
}

export interface MatchAsk {
  artifactId?: string
  target: ArtifactSource
}

/* ---- What the process remembers --------------------------------------------------------------- */

interface StoreState {
  /** The index was rebuilt from the directories once in this run. */
  loaded: boolean
  /** Records newer than `index.json`, waiting for the next write. */
  repaired: ArtifactRecord[] | null
  /** `index.json` was written by a newer Harnu: left as it is. */
  newer: boolean
  /** Ids handed out and not yet recorded, by the target's key. */
  reserved: Map<string, string>
}

const states = new Map<string, StoreState>()
const chains = new Map<string, Promise<unknown>>()
const listeners = new Set<(change: ArtifactChange) => void>()
/** What an artifact shows was written again: its still picture has to be made again. */
export type ArtifactContent = { dir: string; record: ArtifactRecord }
const contentListeners = new Set<(content: ArtifactContent) => void>()
const pictureListeners = new Set<(id: string) => void>()
/** How many times each artifact's content changed in this run, by `dir\0id`. */
const tickets = new Map<string, number>()
/** Row ids (`synthetic-…`) that got their real id in this run. */
const renamed = new Map<string, string>()
const RENAMED_CAP = 512

export function resetArtifactStores(): void {
  states.clear()
  chains.clear()
  renamed.clear()
  tickets.clear()
}

export function onArtifactsChanged(listener: (change: ArtifactChange) => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function tell<T>(to: ReadonlySet<(value: T) => void>, value: T): void {
  for (const listener of to) {
    try {
      listener(value)
    } catch {
      /* a listener must never fail a write */
    }
  }
}

const emit = (change: ArtifactChange): void => tell(listeners, change)

export function onArtifactContent(listener: (content: ArtifactContent) => void): () => void {
  contentListeners.add(listener)
  return () => void contentListeners.delete(listener)
}

export function onPictureSaved(listener: (id: string) => void): () => void {
  pictureListeners.add(listener)
  return () => void pictureListeners.delete(listener)
}

function stateOf(dir: string): StoreState {
  let state = states.get(dir)
  if (!state) {
    state = { loaded: false, repaired: null, newer: false, reserved: new Map() }
    states.set(dir, state)
  }
  return state
}

function queued<T>(dir: string, job: () => Promise<T>): Promise<T> {
  const run = (chains.get(dir) ?? Promise.resolve()).then(job, job)
  chains.set(
    dir,
    run.catch(() => undefined)
  )
  return run
}

/* ---- Reading ---------------------------------------------------------------------------------- */

const readText = (file: string): Promise<string | null> =>
  fs.readFile(file, 'utf8').catch(() => null)

/** Run `job` over `items`, a few at a time. */
export async function eachLimited<T, R>(
  items: readonly T[],
  job: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await job(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, items.length) }, worker))
  return out
}

async function readMeta(dir: string, id: string): Promise<ArtifactRecord | null> {
  const body = await readText(join(dir, id, 'meta.json'))
  if (body === null) return null
  try {
    const record = parseRecord(JSON.parse(body))
    return record?.id === id ? record : null
  } catch {
    return null
  }
}

async function rebuild(dir: string): Promise<ArtifactRecord[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const records = await eachLimited(
    names.filter((n) => ARTIFACT_ID_RE.test(n)),
    (id) => readMeta(dir, id)
  )
  return records.filter((r): r is ArtifactRecord => r !== null).sort(byNewest)
}

async function load(dir: string): Promise<ArtifactRecord[]> {
  const state = stateOf(dir)
  if (state.repaired) return state.repaired
  const body = await readText(join(dir, 'index.json'))
  const parsed = body === null ? null : parseIndex(body)
  state.newer = parsed?.state === 'newer'
  if (state.loaded && parsed?.state === 'ok') return parsed.records
  const records = await rebuild(dir)
  state.loaded = true
  if (records.length > 0 && serialiseIndex(records) !== body) state.repaired = records
  return records
}

/* ---- Writing ---------------------------------------------------------------------------------- */

/** `art-<id>/`, made if missing. A link or a file in its place is never written through. */
async function recordDir(dir: string, id: string): Promise<string> {
  const path = join(dir, id)
  const st = await fs.lstat(path).catch(() => null)
  if (st && !st.isDirectory()) throw new Error(`${id} is not a directory: nothing is written there`)
  await mkdirDataDir(path)
  return path
}

async function writeRecord(
  dir: string,
  record: ArtifactRecord,
  records: ArtifactRecord[]
): Promise<void> {
  await atomicWriteFile(
    join(await recordDir(dir, record.id), 'meta.json'),
    JSON.stringify(record, null, 2) + '\n',
    0o600
  )
  await writeIndex(dir, records)
}

async function writeIndex(dir: string, records: ArtifactRecord[]): Promise<void> {
  const state = stateOf(dir)
  if (state.newer) {
    state.repaired = records
    return
  }
  await atomicWriteFile(join(dir, 'index.json'), serialiseIndex(records), 0o600)
  state.repaired = null
}

/* ---- The still picture ------------------------------------------------------------------------ */

/** Taken before a picture is drawn, and handed to `savePicture` with it. */
export const pictureTicket = (dir: string, id: string): number => tickets.get(`${dir}\0${id}`) ?? 0

const spendTicket = (dir: string, id: string): void =>
  void tickets.set(`${dir}\0${id}`, pictureTicket(dir, id) + 1)

/** The content is about to change: the old picture goes first, so a stale one is never shown. */
async function forgetPicture(dir: string, id: string): Promise<void> {
  spendTicket(dir, id)
  await rawRm(join(await recordDir(dir, id), PREVIEW_FILE), { recursive: true, force: true })
}

/**
 * Keep `png` as the artifact's picture, unless its content changed since `ticket` was taken, or it is gone.
 * Written beside and renamed over, so a link in the picture's place is replaced and never written through.
 */
export function savePicture(
  dir: string,
  id: string,
  ticket: number,
  png: Buffer
): Promise<boolean> {
  return queued(dir, async () => {
    if (pictureTicket(dir, id) !== ticket) return false
    if (!(await load(dir)).some((r) => r.id === id)) return false
    const own = join(dir, id)
    if (!(await fs.lstat(own).catch(() => null))?.isDirectory()) return false
    const next = join(own, 'preview.next.png')
    await rawRm(next, { recursive: true, force: true })
    await fs.writeFile(next, png, { flag: 'wx', mode: 0o600 })
    const path = join(own, PREVIEW_FILE)
    if ((await fs.lstat(path).catch(() => null))?.isDirectory()) {
      await rawRm(path, { recursive: true, force: true })
    }
    await fs.rename(next, path)
    tell(pictureListeners, id)
    return true
  })
}

/* ---- The snapshot ----------------------------------------------------------------------------- */

interface Copy {
  from: string
  /** Segments under `files/`. */
  to: string[]
}

const fileSize = async (file: string): Promise<number | null> => {
  try {
    const st = await fs.stat(file)
    return st.isFile() ? st.size : null
  } catch {
    return null
  }
}

/* ---- What a snapshot may take ------------------------------------------------------------------ */

/** Whether `path` goes through a store: `.harnu/artifacts`, at any depth. */
function isStorePath(path: string): boolean {
  const parts = path.toLowerCase().split(sep)
  return parts.some((part, i) => part === '.harnu' && parts[i + 1] === 'artifacts')
}

const realOf = (path: string): Promise<string> => fs.realpath(path).catch(() => resolve(path))

/**
 * The checkout a source is really in: going down its path, the innermost one that no link has left. A
 * checkout reached through a linked path is its own; a link from inside a checkout, or from inside a folder
 * of `roots`, to somewhere else does not make that place the source's.
 */
async function ownCheckout(source: string, roots: () => Promise<string[]>): Promise<string | null> {
  const full = resolve(source)
  let at = parse(full).root
  let own: string | null = null
  for (const part of full.slice(at.length).split(sep)) {
    at = join(at, part)
    const st = await fs.lstat(at).catch(() => null)
    if (!st) break
    if (st.isSymbolicLink()) {
      const target = await realOf(at)
      if (own !== null && !isInsideFolder(own, target)) break
      // The same from a folder with no git: the link sits in a known folder and leads out of all of them.
      const all = await roots()
      const within = (p: string): boolean =>
        all.some((root) => root === p || isInsideFolder(root, p))
      if (!within(target) && within(await realOf(dirname(at)))) break
    }
    if (await fs.stat(join(at, '.git')).catch(() => null)) own = await realOf(at)
  }
  return own
}

export interface CopyRule {
  /** The source's own checkout, or `null`. */
  own: string | null
  /** The real path of `file` when a snapshot may take it, else `null`. */
  may(file: string): Promise<string | null>
}

/**
 * The one rule for every file a snapshot takes, judged on where it really is: no secret by either name, no
 * file of a store, never in a folder the operator blocked, and inside the source's own checkout or a folder
 * Harnu knows (the asking one included).
 */
export async function copyRule(source: string, asking: string): Promise<CopyRule> {
  const { projects } = await readUserProjects()
  const denied = await Promise.all(
    projects.filter((p) => p.agentDenied === true).map((p) => realOf(p.path))
  )
  let known: Promise<string[]> | null = null
  const roots = (): Promise<string[]> =>
    (known ??= markdownKnownRoots().then((all) => Promise.all([asking, ...all].map(realOf))))
  const own = await ownCheckout(source, roots)

  return {
    own,
    async may(file) {
      const real = await fs.realpath(file).catch(() => null)
      if (real === null || isStorePath(real)) return null
      if (secretFileReason(basename(file)) || secretFileReason(basename(real))) return null
      if (isFolderDenied(real, denied, homedir())) return null
      if (own !== null && isInsideFolder(own, real)) return real
      return (await roots()).some((root) => isInsideFolder(root, real)) ? real : null
    }
  }
}

/** Whether showing `file` leaves a record: the rule for the entry. A file of a store is not copied again. */
export async function mayRecord(folder: string, file: string): Promise<boolean> {
  if (storeFileOwner(file)) return true
  return (await (await copyRule(file, folder)).may(file)) !== null
}

/** A file of `realRoot` the rule allows, with its real path and size. */
async function inside(
  rule: CopyRule,
  realRoot: string,
  file: string
): Promise<{ real: string; size: number } | null> {
  const real = await rule.may(file)
  if (real === null || !isInsideFolder(realRoot, real)) return null
  if (isDeniedPagePath(relative(realRoot, real).split(sep))) return null
  const size = await fileSize(real)
  return size === null ? null : { real, size }
}

async function canvasCopies(rule: CopyRule, source: string): Promise<Copy[]> {
  const copies: Copy[] = [{ from: source, to: [basename(source)] }]
  const assets = await fs.realpath(join(dirname(source), 'assets')).catch(() => null)
  const checkout = rule.own ?? (await realOf(dirname(source)))
  // An `assets` that is a link out of the board's checkout: the board goes alone.
  if (assets === null || !isInsideFolder(checkout, assets)) return copies
  for (const src of boardAssets((await readText(source)) ?? '')) {
    const found = await inside(rule, assets, join(dirname(source), src))
    if (found) copies.push({ from: found.real, to: src.split('/') })
  }
  return copies
}

/** The entry and the files its HTML and stylesheets name, at the same places under the page root. */
async function pageCopies(
  rule: CopyRule,
  root: string,
  source: string,
  size: number,
  dataFile: string
): Promise<{ copies: Copy[]; partial: boolean }> {
  const rel = relative(root, source).split(sep)
  const entry: Copy = { from: source, to: rel }
  // The saved data is Harnu's own file: a link that leads out of its directory is not it.
  const dataDir = await fs.realpath(dirname(dataFile)).catch(() => null)
  const data = dataDir === null ? null : await inside(rule, dataDir, dataFile)
  const sidecar: Copy[] =
    data === null
      ? []
      : [{ from: data.real, to: relative(root, sidecarPath(root, rel.join('/'))).split(sep) }]
  const realRoot = await fs.realpath(root)
  const copies = [entry, ...sidecar]
  let bytes = size + (data?.size ?? 0)
  const seen = new Set([rel.join('/')])
  const scan: { file: string; dir: string[]; type: 'html' | 'css' }[] = [
    { file: source, dir: rel.slice(0, -1), type: 'html' }
  ]
  let looked = 0
  const alone = { copies: [entry], partial: true }
  if (bytes > MAX_PAGE_BYTES) return alone
  while (scan.length > 0) {
    const page = scan.shift()!
    for (const ref of fileRefs((await readText(page.file)) ?? '', page.type)) {
      const to = resolveRef(page.dir, ref)
      if (!to || seen.has(to.join('/'))) continue
      seen.add(to.join('/'))
      if (++looked > MAX_PAGE_REFS) return alone
      const found = await inside(rule, realRoot, join(root, ...to))
      if (!found) continue
      copies.push({ from: found.real, to })
      bytes += found.size
      if (copies.length > MAX_PAGE_FILES || bytes > MAX_PAGE_BYTES) return alone
      if (/\.css$/i.test(to.at(-1)!)) {
        scan.push({ file: found.real, dir: to.slice(0, -1), type: 'css' })
      }
    }
  }
  return { copies, partial: false }
}

/**
 * The directory `base/…segments`, each level a real one: a link or a file in the way is removed (itself,
 * never what it points to), so nothing is written through it.
 */
async function ownDir(base: string, segments: readonly string[]): Promise<string> {
  let dir = base
  for (const segment of segments) {
    dir = join(dir, segment)
    const st = await fs.lstat(dir).catch(() => null)
    if (st?.isDirectory()) continue
    if (st) await rawRm(dir, { force: true })
    await fs.mkdir(dir)
  }
  return dir
}

/** Remove from `dir` every file not in `keep` (lower-cased paths) and every directory that leaves empty. */
async function prune(
  dir: string,
  under: readonly string[],
  keep: ReadonlySet<string>
): Promise<void> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    const at = [...under, entry.name]
    if (entry.isDirectory()) {
      await prune(path, at, keep)
      await fs.rmdir(path).catch(() => undefined) // not empty: it stays
    } else if (!keep.has(at.join('/').toLowerCase())) await rawRm(path, { force: true })
  }
}

/**
 * Put `copies` in `art-<id>/files/`. Everything is copied aside first, then each file is renamed over the old
 * one, the entry last: the entry is there at every moment, so a crash can mix old and new files but never
 * leaves a record without its copy.
 */
async function writeSnapshot(artifactDir: string, copies: readonly Copy[]): Promise<void> {
  const next = join(artifactDir, 'files.next')
  await rawRm(next, { recursive: true, force: true })
  await mkdirDataDir(next)
  for (const [i, copy] of copies.entries()) await fs.copyFile(copy.from, join(next, String(i)))
  for (let i = copies.length - 1; i >= 0; i--) {
    const { to } = copies[i]!
    const dir = await ownDir(artifactDir, ['files', ...to.slice(0, -1)])
    const path = join(dir, to.at(-1)!)
    // A folder where this file goes held the files of an older copy.
    if ((await fs.lstat(path).catch(() => null))?.isDirectory()) {
      await rawRm(path, { recursive: true, force: true })
    }
    await fs.rename(join(next, String(i)), path)
  }
  await prune(
    join(artifactDir, 'files'),
    [],
    new Set(copies.map((c) => c.to.join('/').toLowerCase()))
  )
  await rawRm(next, { recursive: true, force: true })
}

/** Copy `file`, as far as `rule` allows, into `artifactDir`, or drop the old copy of one too big to keep. */
async function takeSnapshot(
  rule: CopyRule,
  args: {
    artifactDir: string
    id: string
    file: string
    kind: ArtifactRecord['kind']
    size: number
    source: NonNullable<ArtifactRecord['source']>
    dataFile?: string
  }
): Promise<{ snapshot: string | null; partial: boolean }> {
  const { artifactDir, id, file, kind, size, source } = args
  await mkdirDataDir(artifactDir)
  if (size > MAX_SNAPSHOT_BYTES) {
    await rawRm(join(artifactDir, 'files'), { recursive: true, force: true })
    return { snapshot: null, partial: false }
  }
  let copies: Copy[] = [{ from: file, to: [basename(file)] }]
  let partial = false
  if (kind === 'canvas') copies = await canvasCopies(rule, file)
  if (kind === 'page') {
    const root = source.worktree
    const dataFile = args.dataFile ?? sidecarPath(root, source.path)
    ;({ copies, partial } = await pageCopies(rule, root, file, size, dataFile))
  }
  await writeSnapshot(artifactDir, copies)
  return { snapshot: [id, 'files', ...copies[0]!.to].join('/'), partial }
}

/* ---- Where a file belongs ---------------------------------------------------------------------- */

/** The checkout that holds `dir` (the nearest directory with a `.git` entry), or `null`. */
export async function checkoutOf(dir: string): Promise<string | null> {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (await fs.stat(join(at, '.git')).catch(() => null)) return at
    if (dirname(at) === at) return null
  }
}

/** The `art-<id>/files/` directory `file` lies in, or `null` for a file that is not a snapshot's. */
export function snapshotRootOf(file: string): string | null {
  const owner = storeFileOwner(file)
  return owner ? join(owner.dir, owner.id, 'files') : null
}

/** The store and record a file of a snapshot belongs to, or `null` for any other file. */
function storeFileOwner(file: string): { dir: string; id: string } | null {
  const parts = resolve(file).split(sep)
  for (let i = parts.length - 4; i >= 2; i--) {
    if (
      parts[i + 2] === 'files' &&
      ARTIFACT_ID_RE.test(parts[i + 1]!) &&
      parts[i] === 'artifacts' &&
      parts[i - 1] === '.harnu'
    ) {
      return { dir: parts.slice(0, i + 1).join(sep), id: parts[i + 1]! }
    }
  }
  return null
}

async function sourceOf(file: string): Promise<{ worktree: string; path: string }> {
  const worktree = (await checkoutOf(dirname(file))) ?? dirname(file)
  return { worktree, path: relative(worktree, file).split(sep).join('/') }
}

async function branchOf(worktree: string): Promise<string> {
  const git = await readGitIdentity(worktree)
  return git.kind === 'repo' ? git.branch : ''
}

async function head(file: string): Promise<string> {
  const handle = await fs.open(file, 'r')
  try {
    const buffer = Buffer.alloc(TITLE_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, TITLE_BYTES, 0)
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

async function titleOf(file: string, kind: ArtifactRecord['kind']): Promise<string> {
  const name = basename(file)
  if (kind === 'canvas') return canvasStem(name)
  if (kind === 'page') {
    const title = pageTitle(await head(file))
    if (title) return title
  }
  if (kind === 'doc' && /\.(md|markdown|mdx)$/i.test(name)) {
    const title = docTitle(await head(file))
    if (title) return title
  }
  return name.replace(/(?<=.)\.[^.]*$/, '')
}

/* ---- The store --------------------------------------------------------------------------------- */

export function createArtifactStore(
  folder: string,
  opts: { now?: () => number } = {}
): ArtifactStore {
  const own = join(dataDirAt(repoRoot(folder)), 'artifacts')
  const now = opts.now ?? Date.now

  const mint = async (dir: string, records: ArtifactRecord[]): Promise<string> => {
    for (;;) {
      const id = `art-${randomBytes(4).toString('hex')}`
      if (records.some((r) => r.id === id)) continue
      if (!(await fs.stat(join(dir, id)).catch(() => null))) return id
    }
  }

  /** Where the target's record is, or would be. */
  async function locate(target: ArtifactSource): Promise<{
    dir: string
    key: string
    stored: string | null
    source: ArtifactRecord['source']
    match(record: ArtifactRecord): boolean
  }> {
    if ('walkId' in target) {
      return {
        dir: own,
        key: `walk:${target.walkId}`,
        stored: null,
        source: null,
        match: (r) => r.walk?.walkId === target.walkId
      }
    }
    const owner = storeFileOwner(target.file)
    if (owner) {
      return {
        dir: owner.dir,
        key: `store:${owner.id}`,
        stored: owner.id,
        source: null,
        match: (r) => r.id === owner.id
      }
    }
    const source = await sourceOf(resolve(target.file))
    return {
      dir: own,
      key: `file:${source.worktree}\0${source.path}`,
      stored: null,
      source,
      match: (r) => r.source?.worktree === source.worktree && r.source.path === source.path
    }
  }

  async function reserveId(target: ArtifactSource): Promise<string> {
    const at = await locate(target)
    if (at.stored) return at.stored
    return queued(at.dir, async () => {
      const records = await load(at.dir)
      const known = records.find(at.match)
      if (known) return known.id
      const { reserved } = stateOf(at.dir)
      const id = reserved.get(at.key) ?? (await mint(at.dir, records))
      reserved.set(at.key, id)
      return id
    })
  }

  async function record(input: RecordInput): Promise<ArtifactRecord | null> {
    const at = await locate(input.target)
    const worktree = (await checkoutOf(input.worktree)) ?? resolve(input.worktree)
    const branch = await branchOf(worktree)
    return queued(at.dir, async () => {
      const records = await load(at.dir)
      const known = records.find(at.match) ?? (at.stored ? await readMeta(at.dir, at.stored) : null)
      if (at.stored && !known) return null
      const { reserved } = stateOf(at.dir)
      const offered = reserved.get(at.key) ?? input.id
      const id =
        known?.id ??
        (offered && !records.some((r) => r.id === offered) ? offered : await mint(at.dir, records))
      const stamp = new Date(now()).toISOString()
      const sessionId = input.sessionId && (renamed.get(input.sessionId) ?? input.sessionId)

      let content: Pick<
        ArtifactRecord,
        'kind' | 'title' | 'source' | 'snapshot' | 'bytes' | 'sourceMtime' | 'partial'
      >
      let walk: ArtifactRecord['walk']
      if ('walkId' in input.target) {
        walk = { walkId: input.target.walkId }
        content = {
          kind: 'walk',
          title: input.target.title,
          source: null,
          snapshot: null,
          bytes: 0,
          sourceMtime: null,
          partial: false
        }
      } else {
        const file = resolve(input.target.file)
        const st = await fs.stat(file)
        if (at.stored) {
          // Shown from the store itself: the record moves on, its source and snapshot stay.
          content = {
            kind: known!.kind,
            title: await titleOf(file, known!.kind),
            source: known!.source,
            snapshot: known!.snapshot,
            bytes: known!.source ? known!.bytes : st.size,
            sourceMtime: known!.sourceMtime,
            partial: known!.partial
          }
        } else {
          const kind = artifactKindOfFile(file)
          const rule = await copyRule(file, input.worktree)
          if (!(await rule.may(file))) return null
          await forgetPicture(at.dir, id)
          const { snapshot, partial } = await takeSnapshot(rule, {
            artifactDir: join(at.dir, id),
            id,
            file,
            kind,
            size: st.size,
            source: at.source!,
            dataFile: input.target.dataFile
          })
          content = {
            kind,
            title: await titleOf(file, kind),
            source: at.source,
            snapshot,
            bytes: st.size,
            sourceMtime: st.mtime.toISOString(),
            partial
          }
        }
      }

      const next: ArtifactRecord = {
        ...known,
        id,
        ...content,
        title: input.title ?? (known?.titleSet ? known.title : content.title),
        ...(input.title === undefined ? {} : { titleSet: true }),
        via: input.via,
        ...(walk ? { walk } : {}),
        worktree: { path: worktree, branch },
        sessionId,
        sessionName: input.sessionName,
        createdAt: known?.createdAt ?? stamp,
        updatedAt: stamp,
        rev: (known?.rev ?? 0) + 1,
        seenAt: null
      }
      // Every other recording replaces the content too: a walk, or a file shown from the store itself.
      if ('walkId' in input.target || at.stored) await forgetPicture(at.dir, id)
      await writeRecord(at.dir, next, [next, ...records.filter((r) => r.id !== id)])
      reserved.delete(at.key)
      emit({ id, reason: 'recorded', record: next })
      tell(contentListeners, { dir: at.dir, record: next })
      return next
    })
  }

  async function saveContent(input: ContentInput): Promise<ContentResult> {
    const worktree = (await checkoutOf(input.worktree)) ?? resolve(input.worktree)
    const branch = await branchOf(worktree)
    return queued(own, async () => {
      const records = await load(own)
      const known =
        input.artifactId === undefined ? undefined : records.find((r) => r.id === input.artifactId)
      if (input.artifactId !== undefined) {
        // Only an artifact written here has no source and a copy: every other one belongs to its file.
        if (!known || known.source || !known.snapshot) return { ok: false, error: 'NOT_FOUND' }
        if (known.kind !== input.kind) return { ok: false, error: 'KIND', kind: known.kind }
      }
      const id = known?.id ?? (await mint(own, records))
      const name = known ? basename(known.snapshot!) : input.fileName
      const files = await ownDir(await recordDir(own, id), ['files'])
      const path = join(files, name)
      if ((await fs.lstat(path).catch(() => null))?.isDirectory()) {
        await rawRm(path, { recursive: true, force: true })
      }
      await forgetPicture(own, id)
      // Written beside and renamed over: a link in the file's place is replaced, never written through.
      await atomicWriteFile(path, input.content, 0o600)

      const stamp = new Date(now()).toISOString()
      const sessionId = input.sessionId && (renamed.get(input.sessionId) ?? input.sessionId)
      const next: ArtifactRecord = {
        id,
        kind: input.kind,
        title: input.title,
        titleSet: true,
        via: 'save_artifact',
        source: null,
        snapshot: [id, 'files', name].join('/'),
        worktree: { path: worktree, branch },
        sessionId,
        sessionName: input.sessionName,
        createdAt: known?.createdAt ?? stamp,
        updatedAt: stamp,
        rev: (known?.rev ?? 0) + 1,
        seenAt: null,
        bytes: Buffer.byteLength(input.content),
        sourceMtime: null,
        partial: false
      }
      await writeRecord(own, next, [next, ...records.filter((r) => r.id !== id)])
      emit({ id, reason: 'recorded', record: next })
      tell(contentListeners, { dir: own, record: next })
      return { ok: true, record: next }
    })
  }

  const read = (): Promise<ArtifactRecord[]> => queued(own, () => load(own))

  async function match(asks: readonly MatchAsk[]): Promise<Array<string | null>> {
    const records = await read()
    return eachLimited(asks, async ({ artifactId, target }) => {
      if (artifactId && records.some((r) => r.id === artifactId)) return artifactId
      const at = await locate(target)
      // A file of another repo's store: its record is not one of these.
      return at.dir === own ? (records.find(at.match)?.id ?? null) : null
    })
  }

  /** Run `job` on the record of `id`, in the store's queue. */
  const onRecord = <T>(
    id: string,
    job: (known: ArtifactRecord | undefined, records: ArtifactRecord[]) => Promise<T>
  ): Promise<T> =>
    queued(own, async () => {
      const records = await load(own)
      return job(
        records.find((r) => r.id === id),
        records
      )
    })

  const replace = async (next: ArtifactRecord, records: ArtifactRecord[]): Promise<void> =>
    writeRecord(
      own,
      next,
      records.map((r) => (r.id === next.id ? next : r))
    )

  const seen = (id: string): Promise<void> =>
    onRecord(id, async (known, records) => {
      if (!known || known.seenAt !== null) return
      const next = { ...known, seenAt: new Date(now()).toISOString() }
      await replace(next, records)
      emit({ id, reason: 'seen', record: next })
    })

  const refresh = (id: string): Promise<void> =>
    onRecord(id, async (known, records) => {
      if (!known?.source) return
      const file = join(known.source.worktree, known.source.path)
      const st = await fs.stat(file).catch(() => null)
      if (!st?.isFile()) return
      const sourceMtime = st.mtime.toISOString()
      if (st.size === known.bytes && sourceMtime === known.sourceMtime) return
      // Judged again: since it was recorded the source may have become a link to a secret or elsewhere.
      const rule = await copyRule(file, known.worktree.path)
      if (!(await rule.may(file))) return
      await forgetPicture(own, id)
      const taken = await takeSnapshot(rule, {
        artifactDir: await recordDir(own, id),
        id,
        file,
        kind: known.kind,
        size: st.size,
        source: known.source
      })
      const next = { ...known, ...taken, bytes: st.size, sourceMtime }
      await replace(next, records)
      tell(contentListeners, { dir: own, record: next })
    })

  const remove: ArtifactStore['remove'] = (id, trash) =>
    onRecord(id, async (known, records) => {
      if (!known) return { ok: false, error: 'NOT_FOUND' }
      try {
        await trash(join(own, id))
      } catch {
        return { ok: false, error: 'TRASH_UNAVAILABLE' }
      }
      spendTicket(own, id)
      await writeIndex(
        own,
        records.filter((r) => r.id !== id)
      )
      emit({ id, reason: 'removed', record: known })
      return { ok: true }
    })

  return { dir: own, reserveId, record, saveContent, read, match, seen, refresh, remove }
}

/* ---- A row id got its real id ------------------------------------------------------------------ */

/**
 * Records follow one move only: from the row id Harnu minted (`synthetic-…`) to the real one. Any later
 * change of a terminal's session (`/clear`) leaves them with the session that made them.
 */
export async function rekeyArtifactSession(fromId: string, toId: string): Promise<void> {
  if (parseSessionId(fromId)?.shape !== 'synthetic') return
  if (renamed.get(fromId) === toId) return chainsIdle()
  renamed.set(fromId, toId)
  if (renamed.size > RENAMED_CAP) renamed.delete(renamed.keys().next().value!)
  await Promise.all(
    [...states.keys()].map((dir) =>
      queued(dir, async () => {
        let records = await load(dir)
        for (const record of records.filter((r) => r.sessionId === fromId)) {
          const next = { ...record, sessionId: toId }
          const moved = records.map((r) => (r.id === record.id ? next : r))
          try {
            await writeRecord(dir, next, moved)
          } catch (err) {
            console.warn(`[artifacts] could not move ${next.id} to the new session id:`, err)
            continue
          }
          records = moved
          emit({ id: next.id, reason: 'rekeyed', record: next })
        }
      })
    )
  )
}

/** Every write already queued has run. */
export async function chainsIdle(): Promise<void> {
  await Promise.all([...chains.values()])
}

onSessionRekey((from, to) => {
  void rekeyArtifactSession(from, to).catch((err: unknown) =>
    console.warn('[artifacts] could not move records to the new session id:', err)
  )
})
