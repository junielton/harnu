import { app, dialog, shell, BrowserWindow, ipcMain } from 'electron'
import { join, dirname, resolve, relative, isAbsolute } from 'path'
import { mkdir, readFile, rename, writeFile } from 'fs/promises'
import { readFileSync, writeFileSync } from 'fs'
import chokidar, { type FSWatcher } from 'chokidar'
import { effectiveEditorSetting, sanitizeEditorSetting, type EditorSetting } from './editor-launch'

/**
 * Settings persistence + file-watch (terminal-font-settings spec §4).
 *
 * Owns the on-disk `settings.json` and the single chokidar watcher that
 * reloads it when an external editor saves a change. The renderer holds the
 * *location pointer* (`localStorage['om2tab.settingsPath']`), but every path it
 * hands us is confined to the allowed roots — `app.getPath('userData')` plus a
 * directory the user explicitly picked through the native relocation dialog
 * (persisted in `settings-location.json`). A renderer string can never point the
 * settings file at an arbitrary location on disk.
 *
 * Mirrors the handler-module shape of `src/main/dialog.ts` /
 * `src/main/pty.ts`: a single exported `registerSettingsHandlers(getWindow)`
 * that wires every `ipcMain.handle(...)` channel.
 */

/**
 * The on-disk schema. Read-modify-write preserves any unknown keys a user
 * hand-added, so this interface is intentionally open to extension without
 * clobbering forward-compatible files.
 *
 * - `terminalFontSize` — xterm font size (px).
 * - `uiZoom` — whole-UI zoom factor applied via `webFrame.setZoomFactor`
 *   (T54): scales typography *and* icons across the app. Distinct from
 *   `terminalFontSize`, which only tunes the terminal relative to that zoom.
 * - `editor` — which editor the folder menu's "Open in {editor}" launches
 *   (T581). Absent means the default (VS Code); main reads it at launch time
 *   via {@link readEditorSetting}, so the renderer never names the command.
 * - `floatingPanels` — the opt-in floating-islands layout (T626). Absent = off.
 * - `expandHides` — what expanding a helper pane to the window hides (T628). Absent = `everything`.
 *
 * `splitLayout` (T627, the split orientation) was removed with the tab groups (tabs shell S-5). An older file may
 * still hold it: it is read and written back untouched like any unknown key, and a patch can no longer set it.
 */
export interface SettingsData {
  terminalFontSize: number
  uiZoom: number
  editor?: EditorSetting
  /** T626: the opt-in "Floating panels" layout. Absent means off. */
  floatingPanels?: boolean
  /** T628: what expanding a helper pane to the window hides. Absent means `everything`. */
  expandHides?: 'everything' | 'session-only'
  /** T807: the guided walk pane's text size step. Absent means 1. */
  walkTextScale?: number
}

const DEFAULT_SETTINGS: SettingsData = {
  terminalFontSize: 13,
  uiZoom: 1
}

/**
 * Bounds, mirrored from the renderer store (`stores/settings.ts`). The renderer
 * already clamps before calling `settings:save`; this is defense-in-depth so a
 * malformed or out-of-range value can never reach disk through this module
 * regardless of caller. `uiZoom` bounds are wider than the discrete stepper
 * exposes (80–150%) so a hand-edited settings.json stays within a sane range.
 */
const MIN_FONT_SIZE = 8
const MAX_FONT_SIZE = 32
const MIN_UI_ZOOM = 0.5
const MAX_UI_ZOOM = 2
/** The walk text size: the renderer snaps to its four steps (0.9–1.3); main only keeps it in a sane range. */
const MIN_WALK_TEXT_SCALE = 0.75
const MAX_WALK_TEXT_SCALE = 1.5
/** Mirrors `EXPAND_HIDES` in `renderer/src/stores/settings.ts`. */
const EXPAND_HIDES: readonly string[] = ['everything', 'session-only']

/**
 * Build a clean, known-shape patch from arbitrary renderer input: clamp/round the
 * known numeric keys, drop non-numeric garbage, and DROP any unknown keys entirely
 * (allowlist, not pass-through). Pure — exported for unit tests.
 */
export function sanitizePatch(patch: Record<string, unknown>): Partial<SettingsData> {
  const out: Partial<SettingsData> = {}
  if (patch && typeof patch === 'object' && 'terminalFontSize' in patch) {
    const v = patch.terminalFontSize
    if (typeof v === 'number' && Number.isFinite(v)) {
      out.terminalFontSize = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(v)))
    }
  }
  if (patch && typeof patch === 'object' && 'uiZoom' in patch) {
    const v = patch.uiZoom
    if (typeof v === 'number' && Number.isFinite(v)) {
      // Clamp, then snap to 2 decimals so the stepper's 0.8/1.25/… land exact
      // and never accumulate float drift on disk.
      const clamped = Math.min(MAX_UI_ZOOM, Math.max(MIN_UI_ZOOM, v))
      out.uiZoom = Math.round(clamped * 100) / 100
    }
  }
  if (patch && typeof patch === 'object' && 'walkTextScale' in patch) {
    const v = patch.walkTextScale
    if (typeof v === 'number' && Number.isFinite(v)) {
      const clamped = Math.min(MAX_WALK_TEXT_SCALE, Math.max(MIN_WALK_TEXT_SCALE, v))
      out.walkTextScale = Math.round(clamped * 100) / 100
    }
  }
  if (patch && typeof patch === 'object' && 'editor' in patch) {
    // An invalid editor (unknown preset, over-long command) is dropped, so the
    // previously stored value — or the default — keeps applying.
    const editor = sanitizeEditorSetting(patch.editor)
    if (editor) out.editor = editor
  }
  if (patch && typeof patch === 'object' && 'floatingPanels' in patch) {
    // Only a real boolean is stored; anything else is dropped, so the stored value (or off) applies.
    const v = patch.floatingPanels
    if (typeof v === 'boolean') out.floatingPanels = v
  }
  if (patch && typeof patch === 'object' && 'expandHides' in patch) {
    // An unknown value is dropped, so the stored one (or `everything`) keeps applying.
    const v = patch.expandHides
    if (typeof v === 'string' && EXPAND_HIDES.includes(v)) {
      out.expandHides = v as NonNullable<SettingsData['expandHides']>
    }
  }
  return out
}

/**
 * True when `target`, once resolved, lives inside `root` (or *is* `root`). Pure;
 * exported for unit tests. Uses `path.relative` so `..` traversal and absolute
 * re-roots are both rejected.
 */
export function isPathWithinRoot(target: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** True when `target` is contained by at least one of the allowed roots. */
export function isPathAllowed(target: string, roots: string[]): boolean {
  return roots.some((root) => isPathWithinRoot(target, root))
}

/**
 * Single module-scoped watcher. Closed + recreated whenever the active path
 * changes (`settings:load` / `settings:changeLocation`). Held here rather than
 * per-call so we never leak inotify registrations across relocations.
 */
let watcher: FSWatcher | null = null
let watchedPath: string | null = null

/** Debounce for the `change` event — chokidar can emit several per save. */
const CHANGE_DEBOUNCE_MS = 100
let changeTimer: NodeJS.Timeout | null = null

function defaultSettingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

/**
 * User-chosen relocation directory, or `null` when the settings file lives in the
 * default `userData` location. Set only via `settings:changeLocation` (native
 * dialog) and persisted to a pointer file so the relocated path stays an allowed
 * root across restarts — the renderer can never make an arbitrary directory
 * "allowed" by passing a string; only a real dialog pick does.
 */
let relocationDir: string | null = null
let relocationLoaded = false

function relocationPointerPath(): string {
  return join(app.getPath('userData'), 'settings-location.json')
}

/** Lazily load the persisted relocation directory (sync, once). */
function loadRelocationDir(): void {
  if (relocationLoaded) return
  relocationLoaded = true
  try {
    const parsed = JSON.parse(readFileSync(relocationPointerPath(), 'utf8')) as { dir?: unknown }
    if (typeof parsed.dir === 'string' && parsed.dir.length > 0) {
      relocationDir = resolve(parsed.dir)
    }
  } catch {
    /* no relocation pointer — stay on the default location */
  }
}

/** Record + persist the user's dialog-picked relocation directory. */
function setRelocationDir(dir: string): void {
  relocationDir = resolve(dir)
  relocationLoaded = true
  try {
    writeFileSync(
      relocationPointerPath(),
      JSON.stringify({ dir: relocationDir }, null, 2) + '\n',
      'utf8'
    )
  } catch {
    /* best effort — relocation still works for this session */
  }
}

/**
 * The directories the settings file is allowed to live in: always `userData`,
 * plus the persisted dialog-picked relocation dir (if any).
 */
function allowedRoots(): string[] {
  loadRelocationDir()
  const roots = [resolve(app.getPath('userData'))]
  if (relocationDir) roots.push(relocationDir)
  return roots
}

/** The app's own current settings.json path (default or relocated). */
function currentSettingsPath(): string {
  loadRelocationDir()
  return relocationDir ? join(relocationDir, 'settings.json') : defaultSettingsPath()
}

/**
 * The directory the active settings.json lives in. `keybindings.json` sits
 * beside it and follows its relocation (T1, Q3) — `src/main/keybindings.ts`
 * derives its path from here, recomputed per call so a mid-session relocation
 * is picked up on the next `keybindings:load`.
 */
export function settingsDir(): string {
  return dirname(currentSettingsPath())
}

/**
 * Resolve a renderer-supplied path and confine it to the allowed roots. Throws
 * (rejecting the IPC) when the path escapes — legitimate paths handed back by
 * `settings:defaultPath` / `settings:changeLocation` always pass.
 */
function resolveAllowedPath(path: string): string {
  if (typeof path !== 'string' || path.length === 0) {
    throw new Error('settings: invalid path')
  }
  const resolved = resolve(path)
  if (!isPathAllowed(resolved, allowedRoots())) {
    throw new Error('settings: path escapes the allowed settings location')
  }
  return resolved
}

/**
 * The editor "Open in {editor}" should launch, read from the app's current
 * settings.json on every call (a hand edit or a Settings change applies on the
 * next click, no restart). Never rejects: a missing, unreadable or invalid file
 * yields the default (VS Code).
 */
export async function readEditorSetting(): Promise<EditorSetting> {
  try {
    const parsed = JSON.parse(await readFile(currentSettingsPath(), 'utf8')) as {
      editor?: unknown
    }
    return effectiveEditorSetting(parsed.editor)
  } catch {
    return effectiveEditorSetting(undefined)
  }
}

/**
 * The raw `experimentalClients` value of the app's settings.json (T545 D1), validated by
 * `experimental-clients.ts`. Written only by `writeExperimentalClientsSetting` (Settings → Clients)
 * or by hand: `writeSettings` keeps it on every save because it merges into the existing file. Undefined for a missing or
 * invalid file.
 */
export async function readExperimentalClientsSetting(): Promise<unknown> {
  try {
    const parsed = JSON.parse(await readFile(currentSettingsPath(), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    return (parsed as { experimentalClients?: unknown }).experimentalClients
  } catch {
    return undefined
  }
}

/**
 * Save the `experimentalClients` list (T545 D4, Settings → Clients). Every other key of the file is
 * kept as it is, and the file is replaced in one rename. An empty list removes the key. An unreadable
 * file is left alone (throws), so a hand edit with a typo is never overwritten.
 */
export async function writeExperimentalClientsSetting(list: readonly string[]): Promise<void> {
  const path = currentSettingsPath()
  await mkdir(dirname(path), { recursive: true })
  let existing: Record<string, unknown> = {}
  let raw: string | null = null
  try {
    raw = await readFile(path, 'utf8')
  } catch (err) {
    // Only a missing file starts empty: any other read error (EACCES, EIO, …) would drop every key.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    raw = null
  }
  if (raw !== null) {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('settings: settings.json is not an object')
    }
    existing = parsed as Record<string, unknown>
  }
  const next: Record<string, unknown> = { ...existing }
  if (list.length > 0) next.experimentalClients = [...list]
  else delete next.experimentalClients
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
  await rename(tmp, path)
}

/** Serialize with 2-space indent + trailing newline, VSCode-style. */
function serialize(data: SettingsData): string {
  return JSON.stringify(data, null, 2) + '\n'
}

/**
 * Read + parse the file at `path`, creating it with defaults if absent. On a
 * parse error returns `{ data: defaults, invalid: true }` rather than throwing
 * — the renderer keeps its last-good value and surfaces a toast.
 */
async function readSettings(path: string): Promise<{ data: SettingsData; invalid: boolean }> {
  await mkdir(dirname(path), { recursive: true })
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    // Missing file: create it with defaults so first run never blocks the user.
    await writeFile(path, serialize(DEFAULT_SETTINGS), 'utf8')
    return { data: { ...DEFAULT_SETTINGS }, invalid: false }
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SettingsData>
    return { data: { ...DEFAULT_SETTINGS, ...parsed }, invalid: false }
  } catch {
    return { data: { ...DEFAULT_SETTINGS }, invalid: true }
  }
}

/**
 * Read-modify-write merge: parse the existing file, overlay the changed keys,
 * and write back so any unknown/future keys a user hand-added are preserved.
 */
async function writeSettings(path: string, patch: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  let existing: Record<string, unknown> = {}
  try {
    existing = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    if (typeof existing !== 'object' || existing === null) existing = {}
  } catch {
    // Missing or invalid — fall back to defaults as the merge base so we don't
    // drop the changed key on the floor.
    existing = { ...DEFAULT_SETTINGS }
  }
  const merged = { ...existing, ...sanitizePatch(patch) }
  await writeFile(path, JSON.stringify(merged, null, 2) + '\n', 'utf8')
}

/**
 * (Re)start the chokidar watch on `path`. Closes the prior watcher first so we
 * never stack two watchers across a relocation. `ignoreInitial` so the watch
 * doesn't fire on the file we just created/read.
 */
function watchPath(path: string, getWindow: () => BrowserWindow | null): void {
  if (watchedPath === path && watcher) return
  if (watcher) {
    void watcher.close()
    watcher = null
  }
  watchedPath = path
  watcher = chokidar.watch(path, {
    ignoreInitial: true,
    persistent: true,
    awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 20 }
  })
  watcher.on('change', () => {
    if (changeTimer) clearTimeout(changeTimer)
    changeTimer = setTimeout(async () => {
      changeTimer = null
      const win = getWindow()
      if (!win) return
      const { data, invalid } = await readSettings(path)
      if (invalid) {
        win.webContents.send('settings:changed', { error: true })
      } else {
        win.webContents.send('settings:changed', { data })
      }
    }, CHANGE_DEBOUNCE_MS)
  })
}

export function registerSettingsHandlers(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('settings:defaultPath', (): string => defaultSettingsPath())

  ipcMain.handle(
    'settings:load',
    async (_e, { path }: { path: string }): Promise<{ path: string; data: SettingsData }> => {
      const resolved = resolveAllowedPath(path)
      const { data } = await readSettings(resolved)
      watchPath(resolved, getWindow)
      return { path: resolved, data }
    }
  )

  ipcMain.handle(
    'settings:save',
    async (_e, { path, data }: { path: string; data: Record<string, unknown> }): Promise<void> => {
      const resolved = resolveAllowedPath(path)
      await writeSettings(resolved, data)
    }
  )

  ipcMain.handle(
    'settings:changeLocation',
    async (_e, { data }: { data: Record<string, unknown> }): Promise<{ path: string } | null> => {
      const win = getWindow()
      const result = win
        ? await dialog.showOpenDialog(win, {
            properties: ['openDirectory', 'createDirectory']
          })
        : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
      if (result.canceled || result.filePaths.length === 0) return null
      // The dialog pick is the *only* way to extend the allowed roots — record it
      // before validating so the new location is permitted.
      setRelocationDir(result.filePaths[0])
      const newPath = resolveAllowedPath(join(result.filePaths[0], 'settings.json'))
      await writeSettings(newPath, data)
      watchPath(newPath, getWindow)
      // NB: the previous settings.json is intentionally left on disk — it may
      // hold a backup or other keys the user wants, and the renderer's pointer
      // (`om2tab.settingsPath`) now points at `newPath`, so the old file is no
      // longer read. We don't delete user files on relocation.
      return { path: newPath }
    }
  )

  ipcMain.handle('settings:reveal', (): void => {
    // Reveal the app's own settings file — never a renderer-supplied path.
    shell.showItemInFolder(currentSettingsPath())
  })

  ipcMain.handle('settings:openExternal', async (): Promise<void> => {
    // Open the app's own resolved settings.json — never a renderer-supplied path.
    await shell.openPath(currentSettingsPath())
  })
}

/** Close the watcher on quit so chokidar's file descriptors are released. */
export async function closeSettingsWatcher(): Promise<void> {
  if (changeTimer) {
    clearTimeout(changeTimer)
    changeTimer = null
  }
  if (watcher) {
    const w = watcher
    watcher = null
    watchedPath = null
    try {
      await w.close()
    } catch {
      /* best effort */
    }
  }
}
