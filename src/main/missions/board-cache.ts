/**
 * BUG-326 — the roadmap board's cards, read once and kept while they do not change.
 *
 * Every mission read (the view, `mission_get`, each record of `mission_list`, the observer) gathers its
 * step cards from the board. It used to read every card file with an unbounded `Promise.all` and hand
 * back a new array each time, so the step index (memoized by array identity) parsed every card again:
 * on a 1,136-card board, about 22% of the main thread.
 *
 * A card is now kept by directory and name with its stamp (mtime in ns, size, inode). A read lists the
 * directory and stats each card (no read); only a card whose stamp moved is read again. When no card
 * changed, the read returns the SAME array as the previous one, so every per-array memo (the step index)
 * hits, and the cards keep their object identity, so the per-card parse memo (`parseCardFile`) hits
 * for every card that did not change.
 *
 * Why it cannot serve a stale card: every writer replaces a card by writing a temp file and renaming it
 * over (a new inode, a new mtime), and an in-place edit moves the mtime. The stamp is taken BEFORE the
 * read, so a write that lands during the read leaves the entry stamped older than the file and the next
 * read reads it again. Concurrent reads of one directory share one read under way; a writer reports
 * its write ({@link noteBoardWrite}) so that a read starting after it never joins a read that began
 * before it.
 *
 * File work is bounded ({@link BOARD_READ_CONCURRENCY} stats or reads at a time). The cards and the
 * array are frozen and shared: callers treat them as read-only. Electron-free.
 */
import { promises as fs, stat } from 'node:fs'
import * as path from 'node:path'
import type { CardFile } from './cards'

/** How many card files a board read stats or reads at a time. */
export const BOARD_READ_CONCURRENCY = 16

interface Stamp {
  mtimeNs: bigint
  size: bigint
  ino: bigint
}

interface Entry {
  stamp: Stamp
  file: CardFile
}

interface DirCache {
  entries: Map<string, Entry>
  /** The array the last read returned: handed back again while nothing changed. */
  last: readonly CardFile[]
}

const byDir = new Map<string, DirCache>()
/** Writes reported per directory: a read under way that started before a write is not joined. */
const generations = new Map<string, number>()
const running = new Map<string, { generation: number; promise: Promise<readonly CardFile[]> }>()

const sameStamp = (a: Stamp, b: Stamp): boolean =>
  a.mtimeNs === b.mtimeNs && a.size === b.size && a.ino === b.ino

// The callback form of `stat` is about twice as fast as `fs.promises.stat` over a few hundred files.
function stampOf(file: string): Promise<Stamp> {
  return new Promise((resolve, reject) => {
    stat(file, { bigint: true }, (err, st) =>
      err ? reject(err) : resolve({ mtimeNs: st.mtimeNs, size: st.size, ino: st.ino })
    )
  })
}

/** Run `work` over `items` with at most `limit` running at once. */
async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<void>
): Promise<void> {
  let next = 0
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      await work(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
}

async function readBoard(dir: string): Promise<readonly CardFile[]> {
  // A directory that cannot be listed rejects: the caller reads that as "no board".
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.md'))
  const cache = byDir.get(dir)
  const entries = new Map<string, Entry>()
  const files: Array<CardFile | undefined> = new Array(names.length)
  await eachLimited(names, BOARD_READ_CONCURRENCY, async (name, i) => {
    const file = path.join(dir, name)
    let stamp: Stamp
    try {
      stamp = await stampOf(file)
    } catch {
      return // gone since the listing
    }
    const hit = cache?.entries.get(name)
    if (hit && sameStamp(hit.stamp, stamp)) {
      entries.set(name, hit)
      files[i] = hit.file
      return
    }
    let content: string
    try {
      content = await fs.readFile(file, 'utf8')
    } catch {
      return // gone since the stat
    }
    const card = Object.freeze({ slug: name.slice(0, -3), content })
    entries.set(name, { stamp, file: card })
    files[i] = card
  })
  const list = files.filter((f): f is CardFile => f !== undefined)
  const last = cache?.last
  if (last && last.length === list.length && list.every((f, i) => f === last[i])) {
    byDir.set(dir, { entries, last })
    return last
  }
  const frozen = Object.freeze(list)
  byDir.set(dir, { entries, last: frozen })
  return frozen
}

/**
 * The cards of the board in `roadmapDir`, as `{ slug, content }` in directory order. Only a card whose
 * stamp moved since the last read is read; with no change the previous array itself comes back. Reads
 * of one directory under way at once share one read. Rejects when the directory cannot be listed.
 */
export function readBoardCached(roadmapDir: string): Promise<readonly CardFile[]> {
  const dir = path.resolve(roadmapDir)
  const generation = generations.get(dir) ?? 0
  const hit = running.get(dir)
  if (hit && hit.generation === generation) return hit.promise
  const entry = {
    generation,
    promise: readBoard(dir).finally(() => {
      if (running.get(dir) === entry) running.delete(dir)
    })
  }
  running.set(dir, entry)
  return entry.promise
}

/**
 * A writer created, replaced, moved or deleted `file`: a board read that starts after this call never
 * joins a read of its directory that started before it. (The stamp check alone already catches the
 * change on any read that starts afresh.)
 */
export function noteBoardWrite(file: string): void {
  const dir = path.dirname(path.resolve(file))
  generations.set(dir, (generations.get(dir) ?? 0) + 1)
}

/** Test seam: forget every board. */
export function clearBoardCache(): void {
  byDir.clear()
  generations.clear()
  running.clear()
}
