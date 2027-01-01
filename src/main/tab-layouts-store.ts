/**
 * `<userData>/tab-layouts.json`: the tab layout of every folder (tabs shell S-1, ADR 0027).
 *
 * The renderer owns the layout and is its only writer: it sends every new layout of a folder at once, and this store
 * keeps them in memory and writes the whole file after a short delay, so changes to several folders within the delay
 * all land in one write. `flush()` writes at once; main calls it at quit. Main reads the layouts itself only at boot,
 * for the browser tabs it restores before the window exists ({@link TabLayoutsStore.browserStacks}).
 *
 * Main treats a layout as an opaque object: the renderer repairs it on load (`lib/tab-layout.ts`, `repairLayout`). At
 * the IPC boundary only the envelope is checked (an absolute folder path, a plain object of bounded size). A file that
 * a newer build wrote (a higher `version`) is read but never written, so going back to this build does not erase it.
 * A file that is there but cannot be read is never written this run; one that cannot be parsed is copied to
 * `tab-layouts.json.unreadable` before the first write replaces it.
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { terminalRegistry, withCurrentOwner } from './terminal-registry'

export const TAB_LAYOUTS_FILE = 'tab-layouts.json'
export const TAB_LAYOUTS_VERSION = 1
/** How long a change waits before the file is written; every change within it rides the same write. */
export const TAB_LAYOUTS_SAVE_DELAY_MS = 300
/** The largest layout one folder may store, serialized. */
export const MAX_LAYOUT_BYTES = 512 * 1024
const MAX_FOLDER_CHARS = 4096
const MAX_FOLDERS = 1000

/** How long a quit waits for the windows to say they have sent every change (see {@link quitTabLayouts}). */
export const TAB_LAYOUTS_DRAIN_MS = 300

export interface TabLayoutsIo {
  /** The file's text, or `null` when there is none. */
  read(): string | null
  write(text: string): void
  /** The same write without holding main's thread; the quit uses it. Optional: tests may leave it out. */
  writeAsync?(text: string): Promise<void>
  /** Keep a copy of a file that cannot be parsed before it is written over. Optional: tests may leave it out. */
  keepUnreadable?(text: string): void
}

export interface TabLayoutsStoreOptions {
  io: TabLayoutsIo
  delayMs?: number
  /** The id a tab's owner goes by now (artifacts S-1): a session changes id on `/clear`. */
  currentOwner?: (sessionId: string) => string
}

/** One folder's browser tabs, as the boot restore reads them (`browser/restore-run.ts`). */
export interface LayoutBrowserStack {
  worktreePath: string
  /** The folder's side panes were imported from `helpers.json`: its browsers come from this file from now on. */
  imported: boolean
  panes: Array<{ id: unknown; type: unknown; payload?: unknown }>
}

export interface TabLayoutsStore {
  get(folder: string): Record<string, unknown> | null
  /** Store a folder's layout and schedule the write; `false` (nothing stored) for a bad folder or layout. */
  set(folder: unknown, layout: unknown): boolean
  remove(folders: readonly string[]): void
  /** The layouts that name an owner or hold a session tab: what a window needs from folders it has not read. */
  ownedLayouts(): Array<{ folder: string; layout: Record<string, unknown> }>
  /** A session changed id: every saved tab is brought to its owner's current id, loaded or not. */
  rekeyOwners(): void
  /** Write now if anything changed since the last write. Never throws. */
  flush(): void
  /** The quit's last write: from here on no change is taken, and the file is written without holding main. */
  freezeAndWrite(): Promise<void>
  browserStacks(): LayoutBrowserStack[]
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function isLayoutFolder(folder: unknown): folder is string {
  return (
    typeof folder === 'string' &&
    folder.length > 0 &&
    folder.length <= MAX_FOLDER_CHARS &&
    !folder.includes('\0') &&
    path.isAbsolute(folder)
  )
}

function parseFile(text: string | null): {
  byFolder: Map<string, Record<string, unknown>>
  readOnly: boolean
  /** The bytes of a file that could not be parsed: copied aside before the first write replaces them. */
  unreadable?: string
} {
  const byFolder = new Map<string, Record<string, unknown>>()
  if (text === null) return { byFolder, readOnly: false }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    console.warn('[tab-layouts] unreadable file; starting empty, a copy is kept:', err)
    return { byFolder, readOnly: false, unreadable: text }
  }
  if (!isRecord(parsed)) return { byFolder, readOnly: false, unreadable: text }
  const version = parsed.version
  const readOnly = typeof version === 'number' && version > TAB_LAYOUTS_VERSION
  if (readOnly) {
    console.warn(
      `[tab-layouts] file version ${version} is newer than this build; it will not be written`
    )
  }
  if (isRecord(parsed.byFolder)) {
    for (const [folder, layout] of Object.entries(parsed.byFolder)) {
      if (isLayoutFolder(folder) && isRecord(layout)) byFolder.set(folder, layout)
    }
  }
  return { byFolder, readOnly }
}

export function createTabLayoutsStore(options: TabLayoutsStoreOptions): TabLayoutsStore {
  const { io } = options
  const delayMs = options.delayMs ?? TAB_LAYOUTS_SAVE_DELAY_MS
  const currentOwner = options.currentOwner ?? ((sessionId: string): string => sessionId)
  /** The layout with each tab's owner under its current id; the same object when none changes. */
  const owned = (layout: Record<string, unknown>): Record<string, unknown> => {
    if (!isRecord(layout.tabs)) return layout
    let changed = false
    const tabs = Object.entries(layout.tabs).map(([id, tab]) => {
      const next = withCurrentOwner(tab, currentOwner)
      changed ||= next !== tab
      return [id, next] as const
    })
    return changed ? { ...layout, tabs: Object.fromEntries(tabs) } : layout
  }
  let loaded: ReturnType<typeof parseFile> | null = null
  let dirty = false
  /** The quit froze the store: what it holds is what is written, and nothing changes after. */
  let frozen = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const state = (): ReturnType<typeof parseFile> => {
    if (!loaded) {
      try {
        loaded = parseFile(io.read())
      } catch (err) {
        // A file that is there but cannot be read is never written over: this run keeps its layouts in memory only.
        console.warn('[tab-layouts] read failed; layouts will not be saved this run:', err)
        loaded = { byFolder: new Map(), readOnly: true }
      }
    }
    return loaded
  }

  const flush = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const s = state()
    if (!dirty || s.readOnly) return
    const file = { version: TAB_LAYOUTS_VERSION, byFolder: Object.fromEntries(s.byFolder) }
    try {
      if (s.unreadable !== undefined) {
        io.keepUnreadable?.(s.unreadable)
        s.unreadable = undefined
      }
      io.write(JSON.stringify(file, null, 2) + '\n')
      dirty = false
    } catch (err) {
      // Kept dirty: the next change or the quit flush tries again.
      console.warn('[tab-layouts] write failed:', err)
    }
  }

  const freezeAndWrite = async (): Promise<void> => {
    frozen = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const s = state()
    if (!dirty || s.readOnly) return
    const file = { version: TAB_LAYOUTS_VERSION, byFolder: Object.fromEntries(s.byFolder) }
    try {
      if (s.unreadable !== undefined) {
        io.keepUnreadable?.(s.unreadable)
        s.unreadable = undefined
      }
      const text = JSON.stringify(file, null, 2) + '\n'
      if (io.writeAsync) await io.writeAsync(text)
      else io.write(text)
      dirty = false
    } catch (err) {
      console.warn('[tab-layouts] write failed:', err)
    }
  }

  const schedule = (): void => {
    dirty = true
    if (state().readOnly || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      flush()
    }, delayMs)
  }

  return {
    get: (folder) => state().byFolder.get(folder) ?? null,
    set: (folder, layout) => {
      if (frozen || !isLayoutFolder(folder) || !isRecord(layout)) return false
      let size: number
      try {
        size = Buffer.byteLength(JSON.stringify(layout), 'utf8')
      } catch {
        return false
      }
      if (size > MAX_LAYOUT_BYTES) return false
      const s = state()
      if (!s.byFolder.has(folder) && s.byFolder.size >= MAX_FOLDERS) return false
      // A save sent before the window heard of an id change still names the old one.
      s.byFolder.set(folder, owned(layout))
      schedule()
      return true
    },
    ownedLayouts: () =>
      [...state().byFolder]
        .filter(
          ([, layout]) =>
            isRecord(layout.tabs) &&
            Object.values(layout.tabs).some(
              (t) => isRecord(t) && (typeof t.ownerSessionId === 'string' || t.kind === 'session')
            )
        )
        .map(([folder, layout]) => ({ folder, layout })),
    rekeyOwners: () => {
      if (frozen) return
      const s = state()
      let changed = false
      for (const [folder, layout] of s.byFolder) {
        const next = owned(layout)
        if (next === layout) continue
        s.byFolder.set(folder, next)
        changed = true
      }
      if (changed) schedule()
    },
    remove: (folders) => {
      if (frozen) return
      const s = state()
      let changed = false
      for (const folder of folders) changed = s.byFolder.delete(folder) || changed
      if (changed) schedule()
    },
    flush,
    freezeAndWrite,
    browserStacks: () => {
      const out: LayoutBrowserStack[] = []
      for (const [folder, layout] of state().byFolder) {
        const tabs = isRecord(layout.tabs) ? Object.values(layout.tabs) : []
        out.push({
          worktreePath: folder,
          imported: layout.importedHelpers === true,
          panes: tabs
            .filter((t): t is Record<string, unknown> => isRecord(t) && t.kind === 'browser')
            .map((t) => ({ id: t.id, type: 'browser', payload: t.payload }))
        })
      }
      return out
    }
  }
}

/* ---- The app's store ------------------------------------------------------------------------------ */

function fileIo(): TabLayoutsIo {
  const file = (): string => path.join(app.getPath('userData'), TAB_LAYOUTS_FILE)
  return {
    read: () => {
      try {
        return readFileSync(file(), 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    },
    // Write beside and rename over: a crash mid-write never leaves half a file.
    write: (text) => {
      const target = file()
      mkdirSync(path.dirname(target), { recursive: true })
      const tmp = `${target}.${process.pid}.tmp`
      writeFileSync(tmp, text, 'utf8')
      renameSync(tmp, target)
    },
    writeAsync: async (text) => {
      const target = file()
      await mkdir(path.dirname(target), { recursive: true })
      const tmp = `${target}.${process.pid}.tmp`
      await writeFile(tmp, text, 'utf8')
      await rename(tmp, target)
    },
    // A damaged file's bytes, beside it, before the first write replaces them: one copy, the latest damaged one.
    keepUnreadable: (text) => {
      writeFileSync(`${file()}.unreadable`, text, 'utf8')
    }
  }
}

let singleton: TabLayoutsStore | null = null

export function tabLayoutsStore(): TabLayoutsStore {
  if (!singleton) {
    singleton = createTabLayoutsStore({
      io: fileIo(),
      currentOwner: (id) => terminalRegistry.currentOwnerId(id)
    })
  }
  return singleton
}

// Artifacts S-1: a tab's owner follows its terminal when the session changes id, in every saved folder.
terminalRegistry.onOwnerRekey(() => tabLayoutsStore().rekeyOwners())

/** Write any pending change now (quit). */
export function flushTabLayouts(): void {
  singleton?.flush()
}

/**
 * The quit's tab-layout step (spec S-3b-2, AC-8). A change the renderer sent just before the quit can still
 * be on its way, so the store keeps taking changes until every window has answered the drain (the preload answers
 * at once, after everything it had already sent), at most {@link TAB_LAYOUTS_DRAIN_MS}. Then it freezes and writes
 * without holding main's thread. With no window it freezes at once. Never rejects.
 */
export async function quitTabLayouts(
  store: Pick<TabLayoutsStore, 'freezeAndWrite'>,
  options: { answers: readonly Promise<unknown>[] }
): Promise<void> {
  if (options.answers.length > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, TAB_LAYOUTS_DRAIN_MS)
    })
    await Promise.race([Promise.all(options.answers).then(() => undefined), limit])
    clearTimeout(timer)
  }
  try {
    await store.freezeAndWrite()
  } catch (err) {
    console.warn('[tab-layouts] the quit write failed:', err)
  }
}

/** Asks every window to drain its tab-layout changes, and returns what answers. */
export function drainTabLayoutWindows(): Promise<void>[] {
  return BrowserWindow.getAllWindows()
    .filter((win) => !win.isDestroyed() && !win.webContents.isDestroyed())
    .map(
      (win) =>
        new Promise<void>((resolve) => {
          const onAnswer = (event: { sender: unknown }): void => {
            if (event.sender !== win.webContents) return
            ipcMain.removeListener('tabLayouts:drained', onAnswer)
            resolve()
          }
          ipcMain.on('tabLayouts:drained', onAnswer)
          win.webContents.once('destroyed', () => {
            ipcMain.removeListener('tabLayouts:drained', onAnswer)
            resolve()
          })
          win.webContents.send('tabLayouts:drain')
        })
    )
}

/**
 * A folder left Harnu: its layout goes, at once. The renderer keeps the layouts it read in memory, so the windows are
 * told which folders went (`tabLayouts:removed`); otherwise their next change would write a layout back.
 */
export function removeTabLayouts(folders: readonly string[]): void {
  const store = tabLayoutsStore()
  store.remove(folders)
  store.flush()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('tabLayouts:removed', [...folders])
  }
}

/** Tests only: write what is pending (so no timer outlives the test), then forget the app's store. */
export function resetTabLayoutsStoreForTest(): void {
  singleton?.flush()
  singleton = null
}

/**
 * `tabLayouts:get` answers a folder's saved layout (or `null`); `tabLayouts:set` stores one, fire and forget, so the
 * renderer can send every change without waiting and the order of changes is the order they were made in.
 */
export function registerTabLayoutsHandlers(): void {
  ipcMain.handle('tabLayouts:get', (_e, folder: unknown) =>
    isLayoutFolder(folder) ? tabLayoutsStore().get(folder) : null
  )
  ipcMain.handle('tabLayouts:owned', () => tabLayoutsStore().ownedLayouts())
  ipcMain.on('tabLayouts:set', (_e, args: unknown) => {
    if (!isRecord(args)) return
    tabLayoutsStore().set(args.folder, args.layout)
  })
}
