/**
 * Tabs shell S-11 delta 3, item 3 (AC-41): a key closes a page and the next tab is a page. The renderer asks that page
 * to take the keyboard a frame before it reports the page's place, so main used to refuse, and the renderer asked again
 * 32 ms later: letters typed at once went nowhere. Main now keeps the ask and focuses the page the moment it is shown.
 * The answer stays `false` until the page has it. The ask is short-lived and is withdrawn when the app is asked
 * for the keyboard, so a page behind another tab never takes the keyboard later. The real `BrowserViewHost` runs over a fake Electron.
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
  // Shown once, then hidden behind another tab.
  host.applyBounds('bp-1', PAGE, true)
  host.applyBounds('bp-1', PAGE, false)
  const page = host.webContentsOf('bp-1') as unknown as FakeWebContents & {
    focus: ReturnType<typeof vi.fn>
    isFocused: () => boolean
  }
  let pageFocused = false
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

describe('a page asked for the keyboard just before it is shown takes it when shown (AC-41)', () => {
  it('takes the keyboard the moment main is told it is shown, with no second ask', () => {
    const r = rig()
    expect(r.host.focusPage('bp-1')).toBe(false)
    expect(r.page.focus).not.toHaveBeenCalled()
    r.host.applyBounds('bp-1', PAGE, true)
    expect(r.page.focus).toHaveBeenCalledTimes(1)
    // Shown again later: no second focus from the old ask.
    r.host.applyBounds('bp-1', PAGE, false)
    r.host.applyBounds('bp-1', PAGE, true)
    expect(r.page.focus).toHaveBeenCalledTimes(1)
  })

  it('a page shown long after the ask takes nothing: the ask was for that moment only', async () => {
    const r = rig()
    expect(r.host.focusPage('bp-1')).toBe(false)
    await r.advance(2_000)
    r.host.applyBounds('bp-1', PAGE, true)
    expect(r.page.focus).not.toHaveBeenCalled()
  })

  it('the app taking the keyboard withdraws the ask', () => {
    const r = rig()
    expect(r.host.focusPage('bp-1')).toBe(false)
    r.host.focusApp()
    r.host.applyBounds('bp-1', PAGE, true)
    expect(r.page.focus).not.toHaveBeenCalled()
  })

  it('a page shown while a layer covers it takes the keyboard at its thaw', async () => {
    const r = rig()
    r.host.setOverlays([{ x: 0, y: 0, width: 900, height: 900 }] as never)
    expect(r.host.focusPage('bp-1')).toBe(false)
    r.host.applyBounds('bp-1', PAGE, true)
    await vi.advanceTimersByTimeAsync(200)
    expect(r.page.focus).not.toHaveBeenCalled()
    r.host.setOverlays([])
    expect(r.page.focus).toHaveBeenCalledTimes(1)
  })

  it('refuses an unknown page', () => {
    const r = rig()
    expect(r.host.focusPage('bp-9')).toBe(false)
    expect(r.page.focus).not.toHaveBeenCalled()
  })

  it('a shown page takes the keyboard at once', () => {
    const r = rig()
    expect(r.host.focusPage('bp-1')).toBe(false)
    r.host.applyBounds('bp-1', PAGE, true)
    r.page.focus.mockClear()
    expect(r.host.focusPage('bp-1')).toBe(true)
    expect(r.page.focus).toHaveBeenCalledTimes(1)
  })
})
