/**
 * Memory chapter 6, search spec S-3 — the pages of each memory, kept between queries: each page cut
 * into words, what the link graph reads of it and its entries. One cache for each memory root.
 * Env-bound (`node:fs`, a timer).
 *
 * Every load looks at each file's size, modification time and change time and reads again what
 * changed. Only what was read from a page is kept, never an answer about it. A root is dropped when
 * idle, when the least recently used one must make room, when a load of it fails, and when it is
 * gone or blocked. The link index built over a root's pages is kept and counted with them.
 */

import { existsSync, lstatSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { serializeByKey } from '../roadmap-core'
import { entriesOf, type ParsedEntry } from './memory-entries'
import { parsePage, type LinkIndex, type PageEntry } from './memory-links-core'
import { cutPage, keptBytes, PAGES_PER_PAUSE, type KeptPage } from './memory-words-core'

const IDLE_MS = 30 * 60_000
/** Over all roots, as counted here. The process grows by somewhat more than the count. */
const MAX_BYTES = 180e6
/** What one memory may take when its links are what takes it over: see {@link linksPass}. */
const ONE_BYTES = 100e6
/** What a kept page takes beside its cut form and its links: its entries and its stamp. */
const PAGE_EXTRA = 1500
/** What a file that is no page takes: its name and its stamp. */
const NO_PAGE_BYTES = 200
/** One link as a page's entry keeps it, one edge and one unresolved link of the index. */
const LINK_BYTES = 80
const EDGE_BYTES = 80
const UNRESOLVED_BYTES = 180
/** The cut form of a page takes about this much for each byte of its file. */
const CUT_GROWS = 1.45
/**
 * A file changed this shortly before it was read is read again the next time: two writes so close
 * can leave the same times behind. Some file systems keep them to two seconds.
 */
const RACY_MS = 2000
/** The longest stretch of reading before the process gets a turn. */
const STRETCH_MS = 25

export interface PageFile {
  page: string
  file: string
  /** The page's content; null when it is no page, undefined when it could not be read this time. */
  read: () => Promise<string | null | undefined>
  /** Told when the file cannot be looked at, and the file is left out. Unset: the load fails. */
  unseen?: (err: unknown) => void
}

export interface CachedPage {
  page: string
  /** The page cut into words. A page over the limit has its `content` here in its place. */
  kept?: KeptPage
  content?: string
  entry: PageEntry
  /** Set for a page that can hold an entry. */
  entries?: ParsedEntry[]
  /** A file, not a link to one: a page of the link graph. */
  regular: boolean
}

export interface KeptPages {
  /** As found now, in the order asked. */
  pages: CachedPage[]
  /** Another number whenever a page was read, added or dropped. */
  version: number
  /** The link index last built over these pages; it is dropped with them. */
  memo: { links?: KeptLinks }
}

/** What is remembered of the last link index built over a memory's pages. */
export interface KeptLinks {
  version: number
  globals?: string
  /** The global pages the index was built with. */
  named: readonly string[]
  /** The stamp of `links.json` once it was seen to hold this index. */
  seen?: string
  builtAt: string
  /** Gone when the memory has no room for it: it is then built again for each query. */
  index?: LinkIndex
}

interface Stamp {
  dev: number
  ino: number
  size: number
  mtimeMs: number
  ctimeMs: number
  regular: boolean
}

interface Held {
  /** Unset for a file that is no page, and for a page there was no room for. */
  page?: CachedPage
  /**
   * A page that is not held: read again each time, and a change only when its file does. `links`:
   * let go as the links took the memory over its limit, so it is not cut again either.
   */
  passed?: 'room' | 'links'
  /** What a page passed over for room takes when kept, once it was cut and did not fit. */
  cost?: number
  stamp: Stamp
  bytes: number
  /** The part of `bytes` that the page's links take. */
  links: number
}

interface Root {
  pages: Map<string, Held>
  /** The folders that searched this memory. */
  askers: Set<string>
  /** Of the pages, and of them what their links take. */
  bytes: number
  linkBytes: number
  /** Of the kept link index. */
  indexBytes: number
  version: number
  memo: KeptPages['memo']
  idle?: NodeJS.Timeout
}

/** By path, the one used longest ago first. */
const roots = new Map<string, Root>()
const locks = new Map<string, Promise<unknown>>()
const DEFAULTS = { idleMs: IDLE_MS, maxBytes: MAX_BYTES, oneBytes: ONE_BYTES }
let limits = DEFAULTS

/** Other limits, for a test or a measurement; with none, the app's. */
export function configurePageCache(next: Partial<typeof limits> = {}): void {
  limits = { ...DEFAULTS, ...next }
}

function drop(key: string): void {
  clearTimeout(roots.get(key)?.idle)
  roots.delete(key)
}

export function releasePageCache(): void {
  for (const key of [...roots.keys()]) drop(key)
}

/** The counted bytes of every root: what the search of past sessions has to leave room for. */
export function pageCacheBytes(): number {
  let total = 0
  for (const root of roots.values()) total += root.bytes + root.indexBytes
  return total
}

let grown: () => void = () => undefined
/** `told` runs after what is kept may have grown, so what shares the ceiling can give way. */
export const onPagesGrown = (told: () => void): void => {
  grown = told
}

/** What is kept: each root, its pages, its counted bytes and whether its link index is kept. */
export function pageCacheContents(): {
  root: string
  pages: string[]
  bytes: number
  links: boolean
}[] {
  return [...roots].map(([root, { pages, bytes, indexBytes, memo }]) => ({
    root,
    pages: [...pages].filter(([, held]) => held.page).map(([page]) => page),
    bytes: bytes + indexBytes,
    links: memo.links?.index !== undefined
  }))
}

/**
 * Drop every memory that is gone, or whose folder or a folder that searched it is now blocked. The
 * ones of `asked` are about to be looked at.
 */
export function dropStaleRoots(
  asked: readonly (string | undefined)[],
  denied?: (folder: string) => boolean
): void {
  const now = new Set(asked.filter((dir) => dir !== undefined).map((dir) => path.resolve(dir)))
  for (const [key, root] of roots) {
    if (now.has(key)) continue
    if (!existsSync(key) || (denied && [key, ...root.askers].some(denied))) drop(key)
  }
}

/**
 * Drop the least recently used roots but `keep` until its `bytes` fit beside the others; false when
 * they do not.
 */
function makeRoom(bytes: number, keep: Root): boolean {
  let total = bytes
  for (const root of roots.values()) if (root !== keep) total += root.bytes + root.indexBytes
  for (const [key, root] of roots) {
    if (total <= limits.maxBytes) break
    if (root === keep || !root.bytes) continue
    total -= root.bytes + root.indexBytes
    drop(key)
  }
  return total <= limits.maxBytes
}

/** What the links of a page's entry take. */
const entryBytes = (entry: PageEntry): number =>
  entry.links.reduce((sum, link) => sum + LINK_BYTES + link.raw.length, entry.headings.length * 8)

const indexSize = (index: LinkIndex): number =>
  index.unresolved.reduce(
    (sum, link) => sum + UNRESOLVED_BYTES + link.target.length + link.candidates.length * 8,
    index.edges.length * EDGE_BYTES
  )

/**
 * Whether `bytes`, of which `links` are taken by links, are over the limit for one memory because
 * of them. A memory that is over without its links is held to the limit over all roots alone.
 */
const linksPass = (bytes: number, links: number): boolean =>
  bytes > limits.oneBytes && bytes - links <= limits.oneBytes

/**
 * Remember the link index built over `kept`. It is not kept when there is no room for it, or when
 * the links are what takes its memory over the limit for one.
 */
export function keepLinkIndex(kept: KeptPages, links: KeptLinks): void {
  kept.memo.links = links
  const root = [...roots.values()].find((each) => each.memo === kept.memo)
  if (!root || !links.index) return
  const size = indexSize(links.index)
  const all = root.bytes + size
  const fits = !linksPass(all, root.linkBytes + size) && makeRoom(all, root)
  if (!fits) delete links.index
  root.indexBytes = fits ? size : 0
  grown()
}

/** A file's times and size; null when there is none. */
function look(file: string): Stamp | null {
  try {
    let stat = lstatSync(file)
    const regular = stat.isFile()
    if (stat.isSymbolicLink()) stat = statSync(file)
    const { dev, ino, size, mtimeMs, ctimeMs } = stat
    return { dev, ino, size, mtimeMs, ctimeMs, regular }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

const same = (a: Stamp, b: Stamp): boolean =>
  a.ctimeMs === b.ctimeMs &&
  a.mtimeMs === b.mtimeMs &&
  a.size === b.size &&
  a.ino === b.ino &&
  a.dev === b.dev &&
  a.regular === b.regular

/**
 * A copy with strings of its own. A string cut from a page keeps the whole page in memory with it.
 */
const ownStrings = <T>(value: T): T => JSON.parse(JSON.stringify(value))

export const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** A turn for the process every {@link PAGES_PER_PAUSE} calls, or sooner when they are slow. */
function pacer(): () => Promise<void> | void {
  let calls = 0
  let since = performance.now()
  return () => {
    if (++calls % PAGES_PER_PAUSE && performance.now() - since < STRETCH_MS) return
    return turn().then(() => void (since = performance.now()))
  }
}

/** Drop `root` once it has been idle for long enough. */
function release(key: string, root: Root): void {
  // Dropped while it was read, to make room for another: the answer stands, nothing is kept.
  if (roots.get(key) !== root || !Number.isFinite(limits.idleMs)) return
  clearTimeout(root.idle)
  root.idle = setTimeout(() => drop(key), limits.idleMs)
  root.idle.unref()
}

async function load(key: string, files: readonly PageFile[], asker?: string): Promise<KeptPages> {
  // A memory with no page takes no place.
  if (!files.length) {
    drop(key)
    return { pages: [], version: 0, memo: {} }
  }
  const root: Root = roots.get(key) ?? {
    pages: new Map(),
    askers: new Set(),
    bytes: 0,
    linkBytes: 0,
    indexBytes: 0,
    version: 0,
    memo: {}
  }
  // Last in the map: the one used last.
  roots.delete(key)
  roots.set(key, root)
  if (asker) root.askers.add(asker)
  clearTimeout(root.idle)
  try {
    const kept = await refresh(root, files)
    release(key, root)
    grown()
    return kept
  } catch (err) {
    // What was kept may no longer be what the files hold, and nothing will look again.
    if (roots.get(key) === root) drop(key)
    throw err
  }
}

/** The pages of `root` as `files` name them now. */
async function refresh(root: Root, files: readonly PageFile[]): Promise<KeptPages> {
  // Every file is looked at first: what is to be read says how much room to make.
  const pause = pacer()
  const started = Date.now()
  const stamps: (Stamp | null)[] = []
  const unchanged: CachedPage[] = []
  let still = 0
  let incoming = 0
  for (const { page, file, unseen } of files) {
    await pause()
    let stamp: Stamp | null = null
    try {
      stamp = look(file)
    } catch (err) {
      if (!unseen) throw err
      unseen(err)
    }
    stamps.push(stamp)
    const held = root.pages.get(page)
    const known = stamp !== null && held !== undefined && same(held.stamp, stamp)
    if (known && !held.passed) {
      still++
      if (held.page) unchanged.push(held.page)
      // No room is made for a page passed over for its links: it will be passed over again.
    } else if (stamp && !(known && held.passed === 'links')) {
      incoming += stamp.size * CUT_GROWS + PAGE_EXTRA
    }
  }
  // The same files as last time, all kept and unchanged: there is nothing to do over.
  const asBefore = still === files.length && files.length === root.pages.size
  if (asBefore && root.bytes <= limits.maxBytes) {
    return { pages: unchanged, version: root.version, memo: root.memo }
  }
  makeRoom(root.bytes + incoming, root)

  const next = new Map<string, Held>()
  const pages: CachedPage[] = []
  let bytes = 0
  let linkBytes = 0
  let changed = false
  const keep = (page: string, held: Held): boolean => {
    if (!makeRoom(bytes + held.bytes, root)) return false
    next.set(page, held)
    bytes += held.bytes
    linkBytes += held.links
    root.bytes = Math.max(root.bytes, bytes)
    return true
  }
  for (let i = 0; i < files.length; i++) {
    const stamp = stamps[i]
    if (!stamp) continue
    const { page, read } = files[i]
    const held = root.pages.get(page)
    const known = held !== undefined && same(held.stamp, stamp)
    if (known && !held.passed) {
      if (held.page) pages.push(held.page)
      keep(page, held)
      continue
    }
    await pause()
    const content = await read()
    if (content === undefined) continue
    if (!known) changed = true
    // A file just changed is not trusted to show the next change in its times.
    const trusted = stamp.ctimeMs < started - RACY_MS
    const as = trusted ? stamp : { ...stamp, ctimeMs: NaN }
    if (content === null) {
      keep(page, { stamp: as, bytes: NO_PAGE_BYTES, links: 0 })
      continue
    }
    const { mtimeMs, size } = stamp
    const about = {
      page,
      entry: ownStrings(parsePage({ page, content, mtimeMs, size })),
      ...(page.startsWith('pages/') || content.includes('> entry:')
        ? { entries: ownStrings(entriesOf({ page, content })) }
        : {}),
      regular: stamp.regular
    }
    const links = entryBytes(about.entry)
    const passed = known && held.passed === 'links' ? 'links' : 'room'
    let cost = known ? held.cost : undefined
    // Over the limit for sure: it is not cut, only to be thrown away.
    const cut =
      passed === 'room' && makeRoom(bytes + (cost ?? PAGE_EXTRA + links), root)
        ? cutPage(content)
        : undefined
    if (cut) {
      const cached = { ...about, kept: cut }
      cost = keptBytes(cut) + PAGE_EXTRA + links
      if (keep(page, { page: cached, stamp: as, bytes: cost, links })) {
        pages.push(cached)
        continue
      }
    }
    pages.push({ ...about, content })
    next.set(page, { stamp: as, bytes: 0, links: 0, passed, cost })
  }
  // Judged on the whole memory: the links are what takes it over, so the pages past the limit go.
  if (linksPass(bytes, linkBytes)) {
    for (const [page, held] of [...next].reverse()) {
      if (bytes <= limits.oneBytes) break
      if (!held.page) continue
      next.set(page, { stamp: held.stamp, bytes: 0, links: 0, passed: 'links' })
      bytes -= held.bytes
      linkBytes -= held.links
    }
  }

  if (changed || next.size !== root.pages.size) {
    root.version++
    delete root.memo.links
    root.indexBytes = 0
  }
  root.pages = next
  root.bytes = bytes
  root.linkBytes = linkBytes
  return { pages, version: root.version, memo: root.memo }
}

/**
 * The pages of the memory at `root` as `files` name them now, read where they changed. Two loads of
 * one memory run one after the other, so nothing is read twice.
 */
export function keptPages(
  root: string,
  files: readonly PageFile[],
  asker?: string
): Promise<KeptPages> {
  const key = path.resolve(root)
  return serializeByKey(locks, key, () => load(key, files, asker))
}
