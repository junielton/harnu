/**
 * One recursive OS watch over the transcript tree.
 *
 * chokidar 5 has no FSEvents backend: on macOS it opens a kqueue descriptor for EVERY watched
 * file. A machine with more than ~10 000 transcripts pushes the main process past descriptor
 * 10240 (`OPEN_MAX`), and from there `posix_spawn` refuses the stdio pipes of every child with
 * `EBADF` — no git, no PTY, no helper process. `fs.watch(root, { recursive: true })` is a single
 * FSEvents stream and a single descriptor however large the tree is.
 *
 * The raw watch only says "something happened at this path", so this module keeps the set of
 * paths it knows and stats the path to turn each raw event into the chokidar vocabulary the
 * transcript watcher already consumes: `add` / `change` / `unlink` / `addDir` / `unlinkDir`,
 * plus `ready` and `error`.
 */

import { watch, promises as fs, type FSWatcher } from 'node:fs'
import * as path from 'node:path'

export type TreeWatchPathEvent = 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir'

/** The slice of chokidar's `FSWatcher` the transcript watcher uses. */
export interface TreeWatchSource {
  on(event: TreeWatchPathEvent, listener: (absPath: string) => void): this
  on(event: 'ready', listener: () => void): this
  on(event: 'error', listener: (err: unknown) => void): this
  close(): Promise<void>
}

export interface TreeWatchOptions {
  rootDir: string
  /** Deepest path reported, in segments below the root (`<slug>/<uuid>.jsonl` is 2). */
  maxSegments: number
  /** Which files are reported. Directories are always followed. */
  acceptFile: (absPath: string) => boolean
}

/**
 * How long a vanished file is given to come back before it is reported as `unlink`. A writer
 * that replaces a file by deleting and re-creating it is a `change`, not a removal followed by
 * a brand-new file (chokidar's `atomic` option does the same).
 */
const ATOMIC_GRACE_MS = 100

type Kind = 'file' | 'dir'
type Listener = (arg?: unknown) => void

export function createTreeWatchSource(opts: TreeWatchOptions): TreeWatchSource {
  const { rootDir, maxSegments, acceptFile } = opts
  const known = new Map<string, Kind>()
  const listeners = new Map<string, Listener[]>()
  // Per-path serialization: a path being examined is not examined again concurrently. A raw
  // event that arrives meanwhile marks it dirty and it is examined once more afterwards, so a
  // burst of appends costs at most one extra stat instead of one per event.
  const inFlight = new Set<string>()
  const dirty = new Set<string>()
  // Raw events that arrive before the initial listing is done wait here, so they are judged
  // against the complete set of known paths.
  let backlog: Set<string> | null = new Set()
  let closed = false
  let watcher: FSWatcher | null = null

  const emit = (event: string, arg?: unknown): void => {
    if (closed) return
    for (const l of listeners.get(event) ?? []) {
      try {
        l(arg)
      } catch (err) {
        console.error(`[tree-watch] ${event} listener threw`, err)
      }
    }
  }

  /** Dotfiles and `tool-results` are out of scope at any depth, as is anything too deep. */
  const inScope = (segs: string[]): boolean =>
    segs.length > 0 &&
    segs.length <= maxSegments &&
    !segs.some((s) => s.startsWith('.') || s === 'tool-results')

  const segsOf = (absPath: string): string[] => path.relative(rootDir, absPath).split(path.sep)

  /** List a directory's subtree, recording every in-scope entry not yet known. */
  async function scan(dir: string, report: boolean): Promise<void> {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return // vanished or unreadable; its own event (or the next one) settles it
    }
    for (const entry of entries) {
      if (closed) return
      const abs = path.join(dir, entry.name)
      if (!inScope(segsOf(abs))) continue
      if (entry.isDirectory()) {
        if (!known.has(abs)) {
          known.set(abs, 'dir')
          if (report) emit('addDir', abs)
        }
        await scan(abs, report)
      } else if (entry.isFile() && acceptFile(abs) && !known.has(abs)) {
        known.set(abs, 'file')
        if (report) emit('add', abs)
      }
    }
  }

  async function kindOnDisk(absPath: string): Promise<Kind | null> {
    try {
      // lstat: a symlink is neither followed nor reported.
      const st = await fs.lstat(absPath)
      if (st.isDirectory()) return 'dir'
      if (st.isFile()) return 'file'
      return null
    } catch {
      return null
    }
  }

  function forget(absPath: string): void {
    const was = known.get(absPath)
    if (!was) return
    known.delete(absPath)
    if (was === 'file') {
      emit('unlink', absPath)
      return
    }
    // A directory goes after everything inside it, files before their own directory.
    const prefix = absPath + path.sep
    const inside = [...known.keys()].filter((p) => p.startsWith(prefix))
    inside.sort((a, b) => b.length - a.length)
    for (const p of inside) {
      const kind = known.get(p)
      known.delete(p)
      emit(kind === 'dir' ? 'unlinkDir' : 'unlink', p)
    }
    emit('unlinkDir', absPath)
  }

  async function examine(absPath: string): Promise<void> {
    let now = await kindOnDisk(absPath)
    const was = known.get(absPath)
    if (now === null && was === 'file') {
      await new Promise((r) => setTimeout(r, ATOMIC_GRACE_MS))
      if (closed) return
      now = await kindOnDisk(absPath)
    }
    if (closed) return

    if (now === null || (was && was !== now)) forget(absPath)
    if (now === 'dir') {
      if (!known.has(absPath)) {
        known.set(absPath, 'dir')
        emit('addDir', absPath)
      }
      // A directory that is moved in whole raises one event for itself and none for its
      // contents, so list it. Entries already known are skipped.
      await scan(absPath, true)
    } else if (now === 'file' && acceptFile(absPath)) {
      if (known.has(absPath)) {
        emit('change', absPath)
      } else {
        known.set(absPath, 'file')
        emit('add', absPath)
      }
    }
  }

  function enqueue(absPath: string): void {
    if (closed) return
    if (backlog) {
      backlog.add(absPath)
      return
    }
    if (inFlight.has(absPath)) {
      dirty.add(absPath)
      return
    }
    inFlight.add(absPath)
    void examine(absPath)
      .catch((err) => emit('error', err))
      .finally(() => {
        inFlight.delete(absPath)
        if (dirty.delete(absPath)) enqueue(absPath)
      })
  }

  function onRaw(filename: string | Buffer | null): void {
    if (filename === null) return
    const rel = filename.toString()
    if (!inScope(rel.split(path.sep))) return
    enqueue(path.join(rootDir, rel))
  }

  async function start(): Promise<void> {
    try {
      watcher = watch(rootDir, { recursive: true, persistent: true }, (_event, filename) =>
        onRaw(filename)
      )
      watcher.on('error', (err) => emit('error', err))
    } catch (err) {
      emit('error', err)
    }
    await scan(rootDir, false)
    if (closed) return
    const waiting = backlog ?? new Set<string>()
    backlog = null
    for (const p of waiting) enqueue(p)
    emit('ready')
  }

  const source: TreeWatchSource = {
    on(event: string, listener: (arg: never) => void) {
      const list = listeners.get(event) ?? []
      list.push(listener as Listener)
      listeners.set(event, list)
      return source
    },
    async close() {
      closed = true
      watcher?.close()
      watcher = null
      known.clear()
      listeners.clear()
      dirty.clear()
    }
  }

  // Deferred a tick so the caller can attach its listeners before anything is reported.
  setImmediate(() => void start())

  return source
}
