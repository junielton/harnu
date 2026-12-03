/**
 * Tabs shell S-4, AC-17: a click on the still picture of a page the Fleet panel covers closes the panel, and
 * the page gets the keyboard back when it thaws, however long another layer (a toast) keeps it frozen, unless
 * the operator clicks somewhere else meanwhile. Until then no key reaches the app. The real `BrowserViewHost`
 * runs over a fake Electron; the test drives the app window's mouse and key events the way Chromium does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('./helpers/fake-browser-electron')).electronMock)

import { createBrowserAccess } from '../src/main/browser/access'
import { createBrowserRegistry } from '../src/main/browser/registry'
import { BrowserViewHost } from '../src/main/browser/view-host'
import { views, win, type FakeWebContents } from './helpers/fake-browser-electron'

const FOLDER = '/work/acme-store'
const PAGE = { x: 0, y: 40, width: 800, height: 600 }
const PANEL = { x: 492, y: 300, width: 300, height: 300 }
const TOAST = { x: 440, y: 560, width: 352, height: 72 }

type Listener = (...a: unknown[]) => void
const appListeners = new Map<string, Listener[]>()
const app = win.webContents as unknown as Record<string, unknown>
app.on = (ev: string, fn: Listener) => {
  appListeners.set(ev, [...(appListeners.get(ev) ?? []), fn])
  return app
}
app.isFocused = () => false

function appEmit(ev: string, ...a: unknown[]): void {
  for (const fn of appListeners.get(ev) ?? []) fn(...a)
}

/** A real left click in the app window at (x, y). */
function click(x: number, y: number): void {
  appEmit(
    'before-mouse-event',
    { preventDefault: () => undefined },
    { type: 'mouseDown', button: 'left', x, y }
  )
}

/** A key typed while the app window holds the keyboard; true when the host dropped it. */
function key(k: string): boolean {
  let dropped = false
  appEmit(
    'before-input-event',
    { preventDefault: () => void (dropped = true) },
    { type: 'keyDown', key: k }
  )
  return dropped
}

function rig() {
  let clock = 5_000_000
  const registry = createBrowserRegistry(() => clock)
  const access = createBrowserAccess(() => clock)
  const host = new BrowserViewHost({
    getWindow: () => win as never,
    guestPreloadPath: '/x/browser-guest.js',
    registry,
    access,
    now: () => clock,
    harnuPorts: () => [],
    trustedHosts: () => [],
    readOptIn: () => false,
    leaseActive: () => false,
    scrub: (t) => t,
    openPopupPane: vi.fn(),
    prefs: { zoomFor: () => 1, setZoom: vi.fn() }
  } as never)
  registry.add({
    paneId: 'bp-1',
    folder: FOLDER,
    name: 'browser',
    openedBy: 'operator',
    partition: 'operator',
    ownerSessionId: null,
    createdAt: clock,
    lastActiveAt: clock,
    seenHosts: new Set<string>(),
    flagged: null
  } as never)
  host.create({ paneId: 'bp-1', folder: FOLDER, partition: 'operator', url: 'https://a.test/' })
  host.applyBounds('bp-1', PAGE, true)
  const page = host.webContentsOf('bp-1') as unknown as FakeWebContents & {
    focus: ReturnType<typeof vi.fn>
    isFocused: () => boolean
  }
  let pageFocused = true
  page.isFocused = () => pageFocused
  page.focus = vi.fn(() => void (pageFocused = true))
  const view = views.find((v) => v.webContents === (page as unknown))!
  return {
    host,
    page,
    view,
    advance: async (ms: number) => {
      clock += ms
      await vi.advanceTimersByTimeAsync(ms)
    }
  }
}

beforeEach(() => {
  views.length = 0
  vi.useFakeTimers()
})

describe('the keyboard goes back to a page the Fleet panel covered (AC-17)', () => {
  it('a click on the picture gives the page the keyboard at the thaw, however late', async () => {
    const r = rig()
    r.host.setOverlays([PANEL, TOAST] as never)
    await vi.advanceTimersByTimeAsync(200)
    expect(r.view.getVisible()).toBe(false)

    // The operator clicks the covered page: the panel closes, the toast raised by the same stop stays 4 s.
    click(100, 200)
    r.host.setOverlays([TOAST] as never)
    await r.advance(4_000)
    expect(r.view.getVisible()).toBe(false)
    // Meanwhile nothing else gets the keys typed.
    expect(key('q')).toBe(true)
    expect(key('r')).toBe(true)

    r.host.setOverlays([])
    expect(r.view.getVisible()).toBe(true)
    expect(r.page.focus).toHaveBeenCalledTimes(1)
    // The page has it now: the app lets keys through again.
    expect(key('s')).toBe(false)
  })

  it('a click elsewhere withdraws the ask: the operator put the focus somewhere else', async () => {
    const r = rig()
    r.host.setOverlays([PANEL, TOAST] as never)
    await vi.advanceTimersByTimeAsync(200)
    click(100, 200)
    r.host.setOverlays([TOAST] as never)
    await r.advance(500)
    // A click outside the page (the sidebar, a terminal): that is where the operator wants the keyboard.
    click(900, 700)
    expect(key('x')).toBe(false)
    r.host.setOverlays([])
    expect(r.page.focus).not.toHaveBeenCalled()
  })
})

/**
 * Tabs shell S-10 delta 1: a strip menu opened with the mouse while a page held the keyboard gives it back to that
 * page when Esc or its own button closes it. A page is no element of the app's document, so main says which page had
 * the keyboard at the click, and focuses it again on the menu's word.
 */
describe('the keyboard goes back to the page that had it at the click (S-10 strip menus)', () => {
  /*
   * S-11 delta 1, item 7: in the real app Chromium has already moved the keyboard to the app when the click event
   * runs, so `isFocused()` is false there. The page's own focus and blur say which page had it.
   */
  const pageLosesKeyboard = (r: ReturnType<typeof rig>): void => {
    r.page.isFocused = () => false
    r.page.emit('blur')
  }

  it('names the page that held the keyboard until the click took it, though the page is no longer focused then', () => {
    const r = rig()
    r.page.emit('focus')
    pageLosesKeyboard(r)
    click(600, 10)
    expect(r.host.keyboardAtLastClick()).toEqual({ paneId: 'bp-1', tabId: expect.any(String) })
  })

  it('names none when the app held the keyboard, or the page lost it long before the click', async () => {
    const r = rig()
    // Never focused: the app has the keyboard.
    r.page.isFocused = () => false
    click(600, 10)
    expect(r.host.keyboardAtLastClick()).toBeNull()
    // Focused, then the operator went to a terminal; a click much later names nothing.
    r.page.emit('focus')
    pageLosesKeyboard(r)
    await r.advance(5_000)
    click(600, 10)
    expect(r.host.keyboardAtLastClick()).toBeNull()
  })

  it('forgets the click after a moment: a layer opened later by a key gives nothing back to that page', async () => {
    const r = rig()
    r.page.emit('focus')
    pageLosesKeyboard(r)
    click(600, 10)
    await r.advance(2_000)
    expect(r.host.keyboardAtLastClick()).toBeNull()
  })

  it('names none once the page that had it is closed', () => {
    const r = rig()
    r.page.emit('focus')
    pageLosesKeyboard(r)
    r.host.destroy('bp-1')
    click(600, 10)
    expect(r.host.keyboardAtLastClick()).toBeNull()
  })

  it('focuses the page again, or at its thaw when the menu still covers it', async () => {
    const r = rig()
    r.page.emit('focus')
    pageLosesKeyboard(r)
    click(600, 10)
    const held = r.host.keyboardAtLastClick()!
    expect(r.host.focusPage(held.paneId, held.tabId)).toBe(true)
    expect(r.page.focus).toHaveBeenCalledTimes(1)

    r.host.setOverlays([PANEL] as never)
    await vi.advanceTimersByTimeAsync(200)
    expect(r.view.getVisible()).toBe(false)
    expect(r.host.focusPage(held.paneId, held.tabId)).toBe(true)
    expect(r.page.focus).toHaveBeenCalledTimes(1)
    r.host.setOverlays([])
    expect(r.page.focus).toHaveBeenCalledTimes(2)
  })

  it('refuses an unknown page', () => {
    const r = rig()
    expect(r.host.focusPage('bp-9', 'tab-00000000')).toBe(false)
    expect(r.page.focus).not.toHaveBeenCalled()
  })
})
