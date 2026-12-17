import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

/**
 * Regression gate, sibling of `no-window-reload.test.ts`: the DevTools window of the MAIN window is another
 * route to a window reload. F5 / Ctrl+R / Ctrl+Shift+R pressed inside it reload the inspected page, which is
 * the whole Harnu window and every PTY and agent session with it. `src/main/devtools-guard.ts` swallows those
 * keys on `devToolsWebContents` while leaving every other DevTools key alone.
 */

type Input = {
  type?: string
  key?: string
  code?: string
  control?: boolean
  meta?: boolean
  shift?: boolean
  alt?: boolean
}

const keyDown = (o: Omit<Input, 'type'>): Input => ({ type: 'keyDown', ...o })

describe('isWindowReloadInput', () => {
  it('matches F5, with or without modifiers', async () => {
    const { isWindowReloadInput } = await import('../src/main/devtools-guard')
    expect(isWindowReloadInput(keyDown({ key: 'F5', code: 'F5' }))).toBe(true)
    expect(isWindowReloadInput(keyDown({ key: 'F5', code: 'F5', control: true }))).toBe(true)
    expect(isWindowReloadInput(keyDown({ key: 'F5', code: 'F5', shift: true }))).toBe(true)
  })

  it('matches Ctrl/Cmd+R and Ctrl/Cmd+Shift+R', async () => {
    const { isWindowReloadInput } = await import('../src/main/devtools-guard')
    expect(isWindowReloadInput(keyDown({ key: 'r', code: 'KeyR', control: true }))).toBe(true)
    expect(
      isWindowReloadInput(keyDown({ key: 'R', code: 'KeyR', control: true, shift: true }))
    ).toBe(true)
    expect(isWindowReloadInput(keyDown({ key: 'r', code: 'KeyR', meta: true }))).toBe(true)
    expect(isWindowReloadInput(keyDown({ key: 'R', code: 'KeyR', meta: true, shift: true }))).toBe(
      true
    )
  })

  it('also matches by physical key, so another layout cannot dodge it', async () => {
    const { isWindowReloadInput } = await import('../src/main/devtools-guard')
    expect(isWindowReloadInput(keyDown({ key: 'к', code: 'KeyR', control: true }))).toBe(true)
  })

  it('leaves every other key alone (F12, Ctrl+Shift+I, plain R, Ctrl+F, Alt+R, F4, F6)', async () => {
    const { isWindowReloadInput } = await import('../src/main/devtools-guard')
    expect(isWindowReloadInput(keyDown({ key: 'F12', code: 'F12' }))).toBe(false)
    expect(
      isWindowReloadInput(keyDown({ key: 'I', code: 'KeyI', control: true, shift: true }))
    ).toBe(false)
    expect(isWindowReloadInput(keyDown({ key: 'r', code: 'KeyR' }))).toBe(false)
    expect(isWindowReloadInput(keyDown({ key: 'f', code: 'KeyF', control: true }))).toBe(false)
    expect(isWindowReloadInput(keyDown({ key: 'r', code: 'KeyR', alt: true }))).toBe(false)
    expect(isWindowReloadInput(keyDown({ key: 'F4', code: 'F4' }))).toBe(false)
    expect(isWindowReloadInput(keyDown({ key: 'F6', code: 'F6' }))).toBe(false)
  })

  it('judges a key release too, so the pair is swallowed together', async () => {
    const { isWindowReloadInput } = await import('../src/main/devtools-guard')
    expect(isWindowReloadInput({ type: 'keyUp', key: 'F5', code: 'F5' })).toBe(true)
  })
})

/** A stand-in for the main window's webContents and the DevTools webContents it opens. */
function fakeWindow() {
  const makeDevTools = () => {
    const dt = new EventEmitter() as EventEmitter & { isDestroyed: () => boolean }
    dt.isDestroyed = () => false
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

/** What `before-input-event` does for one key: true when the handler swallowed it. */
function press(dt: EventEmitter, input: Input): boolean {
  const event = { preventDefault: vi.fn() }
  dt.emit('before-input-event', event, input)
  return event.preventDefault.mock.calls.length > 0
}

describe('guardDevToolsReload', () => {
  it('swallows F5, Ctrl+R and Ctrl+Shift+R inside the DevTools window of the main window', async () => {
    const { guardDevToolsReload } = await import('../src/main/devtools-guard')
    const { wc, open } = fakeWindow()
    guardDevToolsReload(wc as never)
    const dt = open()
    expect(press(dt, keyDown({ key: 'F5', code: 'F5' }))).toBe(true)
    expect(press(dt, keyDown({ key: 'r', code: 'KeyR', control: true }))).toBe(true)
    expect(press(dt, keyDown({ key: 'R', code: 'KeyR', control: true, shift: true }))).toBe(true)
  })

  it('keeps every other DevTools key working', async () => {
    const { guardDevToolsReload } = await import('../src/main/devtools-guard')
    const { wc, open } = fakeWindow()
    guardDevToolsReload(wc as never)
    const dt = open()
    expect(press(dt, keyDown({ key: 'F12', code: 'F12' }))).toBe(false)
    expect(press(dt, keyDown({ key: 'f', code: 'KeyF', control: true }))).toBe(false)
    expect(press(dt, keyDown({ key: 'ArrowDown', code: 'ArrowDown' }))).toBe(false)
  })

  it('guards a DevTools window that is closed and opened again, without attaching twice', async () => {
    const { guardDevToolsReload } = await import('../src/main/devtools-guard')
    const { wc, open } = fakeWindow()
    guardDevToolsReload(wc as never)
    const first = open()
    wc.emit('devtools-opened') // a repeated event for the same DevTools window
    expect(first.listenerCount('before-input-event')).toBe(1)
    const second = open() // closed and reopened: a new DevTools webContents
    expect(second).not.toBe(first)
    expect(second.listenerCount('before-input-event')).toBe(1)
    expect(press(second, keyDown({ key: 'F5', code: 'F5' }))).toBe(true)
  })

  it('guards a DevTools window that was already open when the guard was installed', async () => {
    const { guardDevToolsReload } = await import('../src/main/devtools-guard')
    const { wc, open } = fakeWindow()
    const dt = open()
    guardDevToolsReload(wc as never)
    expect(press(dt, keyDown({ key: 'F5', code: 'F5' }))).toBe(true)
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
