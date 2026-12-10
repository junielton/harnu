/**
 * BUG-3 diagnostic, OFF unless the app starts with `HARNU_DEBUG_FOCUS=1`. It writes `<userData>/focus-trace.log`:
 * every call that can bring Harnu's window in front (`webContents.focus()`, `BrowserWindow.focus()`/`show()`/
 * `moveTop()`), each with the JavaScript stack that made it, and the moments the app became or stopped being the
 * active one. An "APP BECAME ACTIVE" line with no call just before it was not caused by Harnu's JavaScript.
 * Temporary: remove it once BUG-3 is closed.
 */
import { app, BrowserWindow } from 'electron'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

type Patchable = Record<string, (...a: unknown[]) => unknown>

export interface FocusTrace {
  /** Write one line to the log (no stack). */
  note(what: string): void
}

/** Start the trace when `HARNU_DEBUG_FOCUS=1`; `null` (nothing patched, nothing written) otherwise. */
export function installFocusTrace(env: NodeJS.ProcessEnv = process.env): FocusTrace | null {
  if (env.HARNU_DEBUG_FOCUS !== '1') return null
  let file: string | null = null
  const write = (line: string): void => {
    try {
      file ??= join(app.getPath('userData'), 'focus-trace.log')
      appendFileSync(file, line)
    } catch {
      /* a diagnostic never breaks the app */
    }
  }
  const active = (): string =>
    BrowserWindow.getFocusedWindow() ? 'harnu-active' : 'harnu-inactive'
  const log = (what: string, withStack: boolean): void => {
    const stack = withStack
      ? `${(new Error().stack ?? '').split('\n').slice(3, 14).join('\n')}\n`
      : ''
    write(`${new Date().toISOString()} [${active()}] ${what}\n${stack}`)
  }

  log(`focus trace on, pid ${process.pid}, ${process.platform}`, false)
  // Launched from a terminal for this test: say where the log goes.
  console.error(`[focus-trace] on, writing ${file ?? 'nothing (userData unavailable)'}`)
  app.on('did-become-active', () => log('APP BECAME ACTIVE', false))
  app.on('did-resign-active', () => log('app resigned active', false))
  app.on('browser-window-focus', () => log('window focus event', false))
  app.on('browser-window-blur', () => log('window blur event', false))

  const proto = BrowserWindow.prototype as unknown as Patchable
  for (const name of ['focus', 'show', 'moveTop', 'restore', 'setAlwaysOnTop']) {
    const original = proto[name]
    if (typeof original !== 'function') continue
    proto[name] = function (this: unknown, ...a: unknown[]) {
      log(`BrowserWindow.${name}()`, true)
      return original.apply(this, a)
    }
  }
  const appObj = app as unknown as Patchable
  for (const name of ['focus', 'show']) {
    const original = appObj[name]
    if (typeof original !== 'function') continue
    appObj[name] = function (this: unknown, ...a: unknown[]) {
      log(`app.${name}(${JSON.stringify(a[0] ?? '')})`, true)
      return original.apply(this, a)
    }
  }
  app.on('web-contents-created', (_event, wc) => {
    const original = wc.focus.bind(wc)
    wc.focus = () => {
      log(
        `webContents.focus() id=${wc.id} type=${wc.getType()} url=${wc.getURL().slice(0, 80)}`,
        true
      )
      original()
    }
  })
  return { note: (what) => log(what, false) }
}
