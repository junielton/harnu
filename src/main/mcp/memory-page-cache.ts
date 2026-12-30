/**
 * Memory chapter 6, search spec S-3 — the pages of each memory, kept between queries: each page cut
 * into words, what the link graph reads of it and its entries. One cache for each memory root.
 * Env-bound (`node:fs`, a timer).
 *
 * Every load looks at each file's size, modification time and change time and reads again what
 * changed. Only what was read from a page is kept, never an answer about it. A root is dropped when
 * idle, when the least recently used one must make room, and when it is gone or blocked.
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
/** What a kept page takes beside its cut form: its link entry, its entries and its stamp. */
const PAGE_EXTRA = 1500
/** The cut form of a page takes about this much for each byte of its file. */
const CUT_GROWS = 1.45
/**
 * A file changed this shortly before it was read is read again the next time: two writes so close
 * can leave the same times behind.
 */
const RACY_MS = 50
/** The longest stretch of reading before the process gets a turn. */
const STRETCH_MS = 25

export interface PageFile {
  page: string
  file: string
  /** The page's content; null when it is gone or is no page. */
  read: () => Promise<string | null>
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
  memo: { links?: { index: LinkIndex; version: number; globals?: string; seen?: string } }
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
  page: CachedPage
  stamp: Stamp
  bytes: number
}

interface Root {
  pages: Map<string, Held>
  /** The folders that searched this memory. */
  askers: Set<string>
  bytes: number
  used: number
  version: number
  memo: KeptPages['memo']
  idle?: NodeJS.Timeout
}

const roots = new Map<string, Root>()
const locks = new Map<string, Promise<unknown>>()
let limits = { idleMs: IDLE_MS, maxBytes: MAX_BYTES }
let clock = 0

/** Other limits, for a test or a measurement; with none, the app's. */
export function configurePageCache(next: Partial<typeof limits> = {}): void {
  limits = { idleMs: IDLE_MS, maxBytes: MAX_BYTES, ...next }
}

function drop(key: string): void {
  clearTimeout(roots.get(key)?.idle)
  roots.delete(key)
}

export function releasePageCache(): void {
  for (const key of [...roots.keys()]) drop(key)
}

/** What is kept: each root, its pages and its counted bytes. */
export function pageCacheContents(): { root: string; pages: string[]; bytes: number }[] {
  return [...roots].map(([root, { pages, bytes }]) => ({ root, pages: [...pages.keys()], bytes }))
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

/** Drop the least recently used roots but `keep` until `more` bytes fit, as far as that goes. */
function makeRoom(more: number, keep: Root): void {
  for (;;) {
    let total = more
    for (const root of roots.values()) total += root.bytes
    if (total <= limits.maxBytes) return
    let oldest: [string, Root] | undefined
    for (const each of roots) {
      if (each[1] !== keep && each[1].bytes && (!oldest || each[1].used < oldest[1].used)) {
        oldest = each
      }
    }
    if (!oldest) return
    drop(oldest[0])
  }
}

/** Whether `bytes` more fit beside the other roots. */
function fits(bytes: number, keep: Root): boolean {
  makeRoom(bytes - keep.bytes, keep)
  let total = bytes
  for (const root of roots.values()) if (root !== keep) total += root.bytes
  return total <= limits.maxBytes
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

/** A turn for the process every {@link PAGES_PER_PAUSE} calls, or sooner when they are slow. */
function pacer(): () => Promise<void> | void {
  let calls = 0
  let since = performance.now()
  return () => {
    if (++calls % PAGES_PER_PAUSE && performance.now() - since < STRETCH_MS) return
    return new Promise((resolve) =>
      setImmediate(() => {
        since = performance.now()
        resolve()
      })
    )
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
  let root = roots.get(key)
  if (!root) {
    root = { pages: new Map(), askers: new Set(), bytes: 0, used: 0, version: 0, memo: {} }
    roots.set(key, root)
  }
  if (asker) root.askers.add(asker)
  root.used = ++clock
  clearTimeout(root.idle)
  try {
    return await refresh(root, files)
  } finally {
    // Also after a read that failed: what was kept before still has to go when idle.
    release(key, root)
  }
}

/** The pages of `root` as `files` name them now. */
async function refresh(root: Root, files: readonly PageFile[]): Promise<KeptPages> {
  // Every file is looked at first: what is to be read says how much room to make.
  const pause = pacer()
  const started = Date.now()
  const stamps: (Stamp | null)[] = []
  const unchanged: CachedPage[] = []
  let incoming = 0
  for (const { page, file } of files) {
    await pause()
    const stamp = look(file)
    stamps.push(stamp)
    const held = root.pages.get(page)
    if (stamp && held && same(held.stamp, stamp)) unchanged.push(held.page)
    else if (stamp) incoming += stamp.size * CUT_GROWS + PAGE_EXTRA
  }
  // The same pages as last time, all kept and unchanged: there is nothing to do over.
  const asBefore = unchanged.length === files.length && files.length === root.pages.size
  if (asBefore && root.bytes <= limits.maxBytes) {
    return { pages: unchanged, version: root.version, memo: root.memo }
  }
  makeRoom(incoming, root)

  const next = new Map<string, Held>()
  const pages: CachedPage[] = []
  let bytes = 0
  let changed = false
  for (let i = 0; i < files.length; i++) {
    const stamp = stamps[i]
    if (!stamp) continue
    const { page, read } = files[i]
    const held = root.pages.get(page)
    if (held && same(held.stamp, stamp)) {
      pages.push(held.page)
      if (fits(bytes + held.bytes, root)) {
        next.set(page, held)
        bytes += held.bytes
      }
      continue
    }
    await pause()
    const content = await read()
    if (content === null) continue
    changed = true
    const { mtimeMs, size } = stamp
    const about = {
      page,
      entry: ownStrings(parsePage({ page, content, mtimeMs, size })),
      ...(page.startsWith('pages/') || content.includes('> entry:')
        ? { entries: ownStrings(entriesOf({ page, content })) }
        : {}),
      regular: stamp.regular
    }
    // Over the limit for sure: it is not cut, only to be thrown away.
    const kept = fits(bytes + PAGE_EXTRA, root) ? cutPage(content) : undefined
    const cost = kept ? keptBytes(kept) + PAGE_EXTRA : 0
    if (!kept || !fits(bytes + cost, root)) {
      pages.push({ ...about, content })
      continue
    }
    const cached = { ...about, kept }
    pages.push(cached)
    // A file just changed is not trusted to show the next change in its times.
    const trusted = stamp.ctimeMs < started - RACY_MS
    next.set(page, {
      page: cached,
      stamp: trusted ? stamp : { ...stamp, ctimeMs: NaN },
      bytes: cost
    })
    bytes += cost
    root.bytes = Math.max(root.bytes, bytes)
  }

  if (changed || next.size !== root.pages.size) root.version++
  root.pages = next
  root.bytes = bytes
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
