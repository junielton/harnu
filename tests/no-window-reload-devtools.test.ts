import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

/**
 * Regression gate, sibling of `no-window-reload.test.ts`: the DevTools window of the MAIN window is another
 * route to a window reload. F5 / Ctrl+R / Ctrl+Shift+R pressed inside it reload the inspected page, which is
 * the whole Harnu window and every PTY and agent session with it. `src/main/devtools-guard.ts` swallows those
 * keys inside the DevTools frontend while leaving every other DevTools key alone.
 *
 * (An earlier version of this file asserted a `before-input-event` handler on `devToolsWebContents`. Running
 * it live showed Electron never emits that event for DevTools, so the test passed while the key still reloaded
 * the window; the guard is now a script injected into the frontend, and the test runs that script.)
 */

type Key = {
  key?: string
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

describe('isWindowReloadKey', () => {
  it('matches F5, with or without modifiers', async () => {
    const { isWindowReloadKey } = await import('../src/main/devtools-guard')
    expect(isWindowReloadKey({ key: 'F5', code: 'F5' })).toBe(true)
    expect(isWindowReloadKey({ key: 'F5', code: 'F5', ctrlKey: true })).toBe(true)
    expect(isWindowReloadKey({ key: 'F5', code: 'F5', shiftKey: true } as Key)).toBe(true)
  })

  it('matches Ctrl/Cmd+R and Ctrl/Cmd+Shift+R', async () => {
    const { isWindowReloadKey } = await import('../src/main/devtools-guard')
    expect(isWindowReloadKey({ key: 'r', code: 'KeyR', ctrlKey: true })).toBe(true)
    expect(
      isWindowReloadKey({ key: 'R', code: 'KeyR', ctrlKey: true, shiftKey: true } as Key)
    ).toBe(true)
    expect(isWindowReloadKey({ key: 'r', code: 'KeyR', metaKey: true })).toBe(true)
    expect(
      isWindowReloadKey({ key: 'R', code: 'KeyR', metaKey: true, shiftKey: true } as Key)
    ).toBe(true)
  })

  it('also matches by physical key, so another layout cannot dodge it', async () => {
    const { isWindowReloadKey } = await import('../src/main/devtools-guard')
    expect(isWindowReloadKey({ key: 'к', code: 'KeyR', ctrlKey: true })).toBe(true)
  })

  it('leaves every other key alone (F12, Ctrl+Shift+I, plain R, Ctrl+F, Alt+R, F4, F6)', async () => {
    const { isWindowReloadKey } = await import('../src/main/devtools-guard')
    expect(isWindowReloadKey({ key: 'F12', code: 'F12' })).toBe(false)
    expect(isWindowReloadKey({ key: 'I', code: 'KeyI', ctrlKey: true })).toBe(false)
    expect(isWindowReloadKey({ key: 'r', code: 'KeyR' })).toBe(false)
    expect(isWindowReloadKey({ key: 'f', code: 'KeyF', ctrlKey: true })).toBe(false)
    expect(isWindowReloadKey({ key: 'r', code: 'KeyR', altKey: true } as Key)).toBe(false)
    expect(isWindowReloadKey({ key: 'F4', code: 'F4' })).toBe(false)
    expect(isWindowReloadKey({ key: 'F6', code: 'F6' })).toBe(false)
  })
})

/** Runs the injected script against a fake `window` and returns the listeners it registered, per event type. */
async function installScript(win: Record<string, unknown> = {}) {
  const { DEVTOOLS_RELOAD_GUARD_SCRIPT } = await import('../src/main/devtools-guard')
  const listeners: Record<string, Array<{ fn: (e: unknown) => void; capture: boolean }>> = {}
  const window = {
    ...win,
    addEventListener: (type: string, fn: (e: unknown) => void, capture: boolean) => {
      ;(listeners[type] ??= []).push({ fn, capture })
    }
  }
  vm.runInNewContext(DEVTOOLS_RELOAD_GUARD_SCRIPT, { window })
  return { listeners, window }
}

/** What the page's capturing listeners do to one key event. */
function dispatch(
  listeners: Record<string, Array<{ fn: (e: unknown) => void }>>,
  type: string,
  key: Key
): { prevented: boolean; stopped: boolean } {
  const e = { ...key, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() }
  for (const l of listeners[type] ?? []) l.fn(e)
  return {
    prevented: e.preventDefault.mock.calls.length > 0,
    stopped: e.stopImmediatePropagation.mock.calls.length > 0
  }
}

describe('the script injected into the DevTools frontend', () => {
  it('swallows F5, Ctrl+R and Ctrl+Shift+R before the frontend sees them (capturing listeners)', async () => {
    const { listeners } = await installScript()
    for (const type of ['keydown', 'keypress', 'keyup']) {
      expect(listeners[type]).toHaveLength(1)
      expect(listeners[type][0].capture).toBe(true)
    }
    for (const key of [
      { key: 'F5', code: 'F5' },
      { key: 'r', code: 'KeyR', ctrlKey: true },
      { key: 'R', code: 'KeyR', ctrlKey: true, shiftKey: true },
      { key: 'r', code: 'KeyR', metaKey: true }
    ]) {
      expect(dispatch(listeners, 'keydown', key)).toEqual({ prevented: true, stopped: true })
      expect(dispatch(listeners, 'keyup', key)).toEqual({ prevented: true, stopped: true })
    }
  })

  it('keeps every other DevTools key working', async () => {
    const { listeners } = await installScript()
    for (const key of [
      { key: 'F12', code: 'F12' },
      { key: 'f', code: 'KeyF', ctrlKey: true },
      { key: 'a', code: 'KeyA' },
      { key: 'ArrowDown', code: 'ArrowDown' }
    ]) {
      expect(dispatch(listeners, 'keydown', key)).toEqual({ prevented: false, stopped: false })
    }
  })

  it('installs once: running it again on the same document adds no second listener', async () => {
    const { DEVTOOLS_RELOAD_GUARD_SCRIPT } = await import('../src/main/devtools-guard')
    const { listeners, window } = await installScript()
    vm.runInNewContext(DEVTOOLS_RELOAD_GUARD_SCRIPT, { window })
    expect(listeners.keydown).toHaveLength(1)
  })
})

/** A stand-in for the main window's webContents and the DevTools webContents it opens. */
function fakeWindow() {
  const makeDevTools = () => {
    const dt = new EventEmitter() as EventEmitter & {
      isDestroyed: () => boolean
      executeJavaScript: ReturnType<typeof vi.fn>
    }
    dt.isDestroyed = () => false
    dt.executeJavaScript = vi.fn().mockResolvedValue(undefined)
    return dt
  }
  const wc = new EventEmitter() as EventEmitter & {
    devToolsWebContents: ReturnType<typeof makeDevTools> | null
    isDevToolsOpened: () => boolean
  }
  wc.devToolsWebContents = null
  wc.isDevToolsOpened = () => wc.devToolsWebContents !== null
  const open = () => {
    wc.devToolsWebContents = makeDevTools()
    wc.emit('devtools-opened')
    return wc.devToolsWebContents
  }
  return { wc, open }
}

describe('guardDevToolsReload', () => {
  it('injects the guard into the DevTools window when it opens', async () => {
    const { guardDevToolsReload, DEVTOOLS_RELOAD_GUARD_SCRIPT } =
      await import('../src/main/devtools-guard')
    const { wc, open } = fakeWindow()
    guardDevToolsReload(wc as never)
    const dt = open()
    expect(dt.executeJavaScript).toHaveBeenCalledWith(DEVTOOLS_RELOAD_GUARD_SCRIPT)
  })

  it('injects again when the frontend document is replaced (dom-ready), without a second listener', async () => {
    const { guardDevToolsReload } = await import('../src/main/devtools-guard')
    const { wc, open } = fakeWindow()
    guardDevToolsReload(wc as never)
    const dt = open()
    wc.emit('devtools-opened') // repeated event for the same DevTools window
    expect(dt.listenerCount('dom-ready')).toBe(1)
    dt.executeJavaScript.mockClear()
    dt.emit('dom-ready')
    expect(dt.executeJavaScript).toHaveBeenCalledTimes(1)
  })

  it('guards a DevTools window that is closed and opened again (a new webContents)', async () => {
    const { guardDevToolsReload } = await import('../src/main/devtools-guard')
    const { wc, open } = fakeWindow()
    guardDevToolsReload(wc as never)
    const first = open()
    const second = open()
    expect(second).not.toBe(first)
    expect(second.executeJavaScript).toHaveBeenCalledTimes(1)
    expect(second.listenerCount('dom-ready')).toBe(1)
  })

  it('guards a DevTools window that was already open when the guard was installed', async () => {
    const { guardDevToolsReload } = await import('../src/main/devtools-guard')
    const { wc, open } = fakeWindow()
    const dt = open()
    dt.executeJavaScript.mockClear()
    guardDevToolsReload(wc as never)
    expect(dt.executeJavaScript).toHaveBeenCalledTimes(1)
  })

  it('does not throw when the injection is refused', async () => {
    const { guardDevToolsReload } = await import('../src/main/devtools-guard')
    const { wc } = fakeWindow()
    guardDevToolsReload(wc as never)
    const dt = new EventEmitter() as EventEmitter & Record<string, unknown>
    dt.isDestroyed = () => false
    dt.executeJavaScript = vi.fn().mockRejectedValue(new Error('gone'))
    wc.devToolsWebContents = dt as never
    expect(() => wc.emit('devtools-opened')).not.toThrow()
    await Promise.resolve()
  })
})

describe('the main window is wired to the guard', () => {
  it('createWindow installs guardDevToolsReload on the main window webContents', () => {
    const src = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
    expect(src).toMatch(/import \{[^}]*guardDevToolsReload[^}]*\} from '\.\/devtools-guard'/)
    expect(src).toMatch(/guardDevToolsReload\(mainWindow\.webContents\)/)
  })

  it('does not guard the browser panes: their DevTools inspect the pane page, not the Harnu window', () => {
    const src = readFileSync(join(__dirname, '../src/main/browser/view-host.ts'), 'utf8')
    expect(src).not.toContain('guardDevToolsReload')
  })
})
