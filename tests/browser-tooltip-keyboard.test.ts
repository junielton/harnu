/**
 * Tabs shell S-11 delta 3, item 4: a tooltip over a browser page took every key while it showed. A tooltip is a layer
 * teleported to the body, so main froze the page under it, and a frozen page cannot keep the keyboard. A tooltip never
 * takes the keyboard: it is a passive layer, and a page that holds the keyboard is not frozen for one (the tooltip draws
 * under the page there). Any other layer still freezes it, and a passive layer still freezes a page nobody types in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('./helpers/fake-browser-electron')).electronMock)

import { createBrowserAccess } from '../src/main/browser/access'
import { createBrowserRegistry } from '../src/main/browser/registry'
import { BrowserViewHost } from '../src/main/browser/view-host'
import { collectOverlays } from '../src/renderer/src/lib/native-overlay'
import { views, win, type FakeWebContents } from './helpers/fake-browser-electron'

const FOLDER = '/work/acme-store'
const PAGE = { x: 0, y: 40, width: 800, height: 600 }

type Listener = (...a: unknown[]) => void
const appListeners = new Map<string, Listener[]>()
const app = win.webContents as unknown as Record<string, unknown>
app.on = (ev: string, fn: Listener) => {
  appListeners.set(ev, [...(appListeners.get(ev) ?? []), fn])
  return app
}
app.isFocused = () => false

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

const TIP = { x: 100, y: 30, width: 120, height: 24 }

describe('a tooltip never takes the keyboard from a page (S-11 delta 3, item 4)', () => {
  it('the overlay list marks a tooltip as a passive layer', () => {
    const viewport = { width: 1200, height: 800 }
    expect(
      collectOverlays(
        [
          { box: TIP, children: [], passive: true },
          { box: { x: 500, y: 300, width: 200, height: 100 }, children: [] }
        ],
        viewport
      )
    ).toEqual([
      { ...TIP, passive: true },
      { x: 500, y: 300, width: 200, height: 100 }
    ])
  })

  it('a page that holds the keyboard is not frozen under a tooltip', async () => {
    const r = rig()
    r.page.focus()
    r.host.setOverlays([{ ...TIP, passive: true }] as never)
    await vi.advanceTimersByTimeAsync(300)
    expect(r.view.getVisible()).toBe(true)
  })

  it('a page nobody types in is frozen under a tooltip, so the tooltip shows whole', async () => {
    const r = rig()
    r.host.setOverlays([{ ...TIP, passive: true }] as never)
    await vi.advanceTimersByTimeAsync(300)
    expect(r.view.getVisible()).toBe(false)
  })

  it('any other layer still freezes a page that holds the keyboard', async () => {
    const r = rig()
    r.page.focus()
    r.host.setOverlays([TIP] as never)
    await vi.advanceTimersByTimeAsync(300)
    expect(r.view.getVisible()).toBe(false)
  })

  it('a click on the picture of a page under a tooltip gives it the keyboard at once', async () => {
    const r = rig()
    r.host.setOverlays([{ ...TIP, passive: true }] as never)
    await vi.advanceTimersByTimeAsync(300)
    expect(r.view.getVisible()).toBe(false)
    // A tooltip that never closes (the pointer rests on the page now, so the app sees no leave) must not hold the
    // page frozen, the app dropping every key while the page waits for a thaw.
    for (const fn of appListeners.get('before-mouse-event') ?? [])
      fn({}, { type: 'mouseDown', button: 'left', x: 400, y: 300 })
    expect(r.view.getVisible()).toBe(true)
    expect(r.page.focus).toHaveBeenCalled()
  })

  it('a click inside the box of a tooltip over the page reaches the page (the click goes through)', async () => {
    // The verifier's H10: a tooltip that lies over the page's picture takes no click either.
    const r = rig()
    const over = { x: 300, y: 200, width: 160, height: 24, passive: true }
    r.host.setOverlays([over] as never)
    await vi.advanceTimersByTimeAsync(300)
    for (const fn of appListeners.get('before-mouse-event') ?? [])
      fn({}, { type: 'mouseDown', button: 'left', x: over.x + 20, y: over.y + 10 })
    expect(r.view.getVisible()).toBe(true)
    expect(r.page.focus).toHaveBeenCalled()
  })

  it('a page asked to take the keyboard under a tooltip takes it at once', async () => {
    const r = rig()
    r.host.setOverlays([{ ...TIP, passive: true }] as never)
    await vi.advanceTimersByTimeAsync(300)
    expect(r.view.getVisible()).toBe(false)
    r.host.focusPage('bp-1')
    expect(r.view.getVisible()).toBe(true)
    expect(r.page.focus).toHaveBeenCalled()
  })

  it('a click on the picture under a dialog still waits for the dialog to close', async () => {
    const r = rig()
    r.host.setOverlays([TIP] as never)
    await vi.advanceTimersByTimeAsync(300)
    for (const fn of appListeners.get('before-mouse-event') ?? [])
      fn({}, { type: 'mouseDown', button: 'left', x: 400, y: 300 })
    expect(r.view.getVisible()).toBe(false)
    r.host.setOverlays([])
    expect(r.view.getVisible()).toBe(true)
    expect(r.page.focus).toHaveBeenCalled()
  })
})
