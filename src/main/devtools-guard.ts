import type { WebContents } from 'electron'

/**
 * The DevTools window of the MAIN window is a route to a window reload that the app menu never sees:
 * F5, Ctrl/Cmd+R and Ctrl/Cmd+Shift+R pressed inside it reload the inspected page, which is the whole
 * Harnu window, and every PTY and agent session dies with it. `tests/no-window-reload-devtools.test.ts`
 * keeps this guard in place.
 *
 * Why a script and not `before-input-event`: Electron never emits `before-input-event` for
 * `devToolsWebContents` (verified live: the key reloads the window and the handler never runs), so the
 * keys are swallowed inside the DevTools frontend instead, by a capturing listener installed on its
 * `window` that runs before the frontend's own shortcut handling.
 *
 * Browser panes are deliberately NOT guarded (`browser.devtools` in `browser/view-host.ts`): their DevTools
 * inspect the pane's own page, so a reload there reloads only that page.
 */

/** The slice of a DOM `KeyboardEvent` the predicate reads. */
export interface ReloadKeyEvent {
  key?: string
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
}

/**
 * True for a key that reloads a page in DevTools: F5 (any modifiers), and Ctrl/Cmd+R with or without
 * Shift. Judged by the logical key and by the physical one, so another layout cannot dodge it.
 *
 * Self-contained on purpose: `DEVTOOLS_RELOAD_GUARD_SCRIPT` ships this function's source into the DevTools
 * frontend, so it may not reference anything outside its own body.
 */
export function isWindowReloadKey(e: ReloadKeyEvent): boolean {
  if (e.key === 'F5' || e.code === 'F5') return true
  const isR = e.code === 'KeyR' || String(e.key).toLowerCase() === 'r'
  return isR && (e.ctrlKey === true || e.metaKey === true)
}

/**
 * Runs inside the DevTools frontend. Idempotent (a flag on `window`), so running it again on a document
 * that already has it changes nothing. Key presses, repeats and releases are all swallowed as a set.
 */
export const DEVTOOLS_RELOAD_GUARD_SCRIPT = `(() => {
  if (window.__harnuNoWindowReload) return
  window.__harnuNoWindowReload = true
  const isWindowReloadKey = ${isWindowReloadKey.toString()}
  for (const type of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(
      type,
      (e) => {
        if (!isWindowReloadKey(e)) return
        e.preventDefault()
        e.stopImmediatePropagation()
      },
      true
    )
  }
})()`

const guarded = new WeakSet<object>()

function guardDevTools(wc: WebContents): void {
  const dt = wc.devToolsWebContents
  if (!dt || dt.isDestroyed()) return
  const inject = (): void => {
    if (dt.isDestroyed()) return
    dt.executeJavaScript(DEVTOOLS_RELOAD_GUARD_SCRIPT).catch(() => {})
  }
  // A new DevTools webContents is created each time DevTools opens: listen once per one, inject every time.
  if (!guarded.has(dt)) {
    guarded.add(dt)
    // The frontend document can be replaced while the window stays (it loads in steps), so inject again.
    dt.on('dom-ready', inject)
  }
  inject()
}

/**
 * Swallow the reload keys in the DevTools window of `wc` (the main window's webContents), now if it is
 * already open and on every `devtools-opened` after. Every other DevTools key, F12 included, is untouched.
 */
export function guardDevToolsReload(wc: WebContents): void {
  wc.on('devtools-opened', () => guardDevTools(wc))
  if (wc.isDevToolsOpened()) guardDevTools(wc)
}
