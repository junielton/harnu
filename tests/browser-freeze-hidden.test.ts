/**
 * Tabs shell S-11 (AC-40): a page hidden while its still picture is on screen never keeps the picture. A tab drag
 * freezes every page (`setDragActive`), and the press that started the drag shows another tab of the group, which
 * hides the page; when the hide lands after the freeze was sent, the renderer must hear that the page is no longer
 * frozen, or the picture stays after the drag, over the live page, for good. The real `BrowserViewHost` runs over a
 * fake Electron.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('./helpers/fake-browser-electron')).electronMock)

import { createBrowserAccess } from '../src/main/browser/access'
import { createBrowserRegistry } from '../src/main/browser/registry'
import { BrowserViewHost } from '../src/main/browser/view-host'
import { sent, views, win } from './helpers/fake-browser-electron'

const FOLDER = '/work/example-web'
const PAGE = { x: 0, y: 40, width: 800, height: 600 }

let clock = 5_000_000
let registry: ReturnType<typeof createBrowserRegistry>

function rig(): BrowserViewHost {
  clock = 5_000_000
  registry = createBrowserRegistry(() => clock)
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
  return host
}

/** The last freeze or unfreeze the renderer heard for the pane: what it draws. */
const pictureShown = (): boolean => {
  const last = sent
    .filter((m) => m.channel === 'browser:freeze' || m.channel === 'browser:unfreeze')
    .filter((m) => (m.payload as { paneId: string }).paneId === 'bp-1')
    .at(-1)
  return last?.channel === 'browser:freeze'
}

beforeEach(() => {
  views.length = 0
  sent.length = 0
  vi.useFakeTimers()
})

describe('a page hidden during a freeze', () => {
  it('drops its still picture, and the end of the drag leaves none', async () => {
    const host = rig()
    host.setDragActive(true)
    await vi.advanceTimersByTimeAsync(10)
    expect(pictureShown()).toBe(true)
    // The press showed another tab: the page hides while its picture is up.
    host.applyBounds('bp-1', PAGE, false)
    expect(pictureShown()).toBe(false)
    host.setDragActive(false)
    await vi.advanceTimersByTimeAsync(500)
    // Shown again after the drag: the live page, never the picture.
    host.applyBounds('bp-1', PAGE, true)
    await vi.advanceTimersByTimeAsync(500)
    expect(pictureShown()).toBe(false)
  })
})

describe('the window losing the focus during a drag', () => {
  it('tells the renderer to end the drag, even with no page open', () => {
    const listeners = new Map<string, Array<() => void>>()
    const realOn = win.on
    win.on = ((ev: string, fn: () => void) => {
      listeners.set(ev, [...(listeners.get(ev) ?? []), fn])
      return win
    }) as never
    try {
      const host = new BrowserViewHost({
        getWindow: () => win as never,
        guestPreloadPath: '/x/browser-guest.js',
        registry: createBrowserRegistry(() => 0),
        access: createBrowserAccess(() => 0),
        now: () => 0,
        harnuPorts: () => [],
        trustedHosts: () => [],
        readOptIn: () => false,
        leaseActive: () => false,
        scrub: (t: string) => t,
        openPopupPane: vi.fn(),
        prefs: { zoomFor: () => 1, setZoom: vi.fn() }
      } as never)
      const blur = (): void => {
        for (const fn of listeners.get('blur') ?? []) fn()
      }
      const cancels = (): number => sent.filter((m) => m.channel === 'browser:dragCancel').length
      // No drag: a blur is nothing to the drag.
      blur()
      expect(cancels()).toBe(0)
      host.setDragActive(true)
      blur()
      expect(cancels()).toBe(1)
      host.setDragActive(false)
      blur()
      expect(cancels()).toBe(1)
    } finally {
      win.on = realOn
    }
  })
})

/*
 * Tabs shell S-11 (AC-42): F6 into a page's group hands the page the keyboard (`focusPage`), only while the page is
 * shown; and a real mouse-down in a page tells the renderer, so the page's group becomes the active one.
 */
describe('the keyboard and the pages', () => {
  it('focuses a shown page, never a hidden one', () => {
    const host = rig()
    const wc = views.at(-1)!.webContents as unknown as { focus: ReturnType<typeof vi.fn> }
    wc.focus.mockClear()
    expect(host.focusPage('bp-1')).toBe(true)
    expect(wc.focus).toHaveBeenCalledTimes(1)
    host.applyBounds('bp-1', PAGE, false)
    expect(host.focusPage('bp-1')).toBe(false)
    expect(host.focusPage('bp-gone')).toBe(false)
    expect(wc.focus).toHaveBeenCalledTimes(1)
  })

  it('reports a real mouse-down in a page, and nothing else', () => {
    rig()
    const wc = views.at(-1)!.webContents as unknown as {
      emit: (ev: string, ...a: unknown[]) => void
    }
    const downs = (): unknown[] =>
      sent.filter((m) => m.channel === 'browser:pagePointerDown').map((m) => m.payload)
    wc.emit('before-mouse-event', {}, { type: 'mouseMove', x: 1, y: 1 })
    wc.emit('before-mouse-event', {}, { type: 'mouseUp', x: 1, y: 1 })
    expect(downs()).toEqual([])
    wc.emit('before-mouse-event', {}, { type: 'mouseDown', x: 1, y: 1, button: 'left' })
    expect(downs()).toEqual([{ paneId: 'bp-1' }])
  })

  it("never reports an agent's click: the keyboard stays where the operator is typing", () => {
    rig()
    const wc = views.at(-1)!.webContents as unknown as {
      emit: (ev: string, ...a: unknown[]) => void
    }
    const downs = (): number => sent.filter((m) => m.channel === 'browser:pagePointerDown').length
    const down = (): void =>
      wc.emit('before-mouse-event', {}, { type: 'mouseDown', x: 1, y: 1, button: 'left' })
    // `browser_click` dispatches a mouse-down through CDP, and Electron reports it like a real one.
    registry.beginAgentInput('bp-1')
    down()
    clock += 40
    registry.endAgentInput('bp-1')
    // Its events can still arrive right after the run ends.
    clock += 50
    down()
    expect(downs()).toBe(0)
    // The operator clicks a while later: their click counts.
    clock += 2000
    down()
    expect(downs()).toBe(1)
  })
})

describe('a page thawed after a tab drop', () => {
  const MOVED = { x: 400, y: 40, width: 400, height: 600 }
  const view = (): { visible: boolean; bounds: { x: number } } =>
    views.at(-1) as unknown as { visible: boolean; bounds: { x: number } }

  it('keeps its picture until its new place is reported, then shows the live page there', async () => {
    const host = rig()
    host.setDragActive(true)
    // The picture is up and the live view hidden under it.
    await vi.advanceTimersByTimeAsync(200)
    expect(pictureShown()).toBe(true)
    // The drop moved the page's tab: the end asks to wait for the new place.
    host.setDragActive(false, true)
    expect(pictureShown()).toBe(true)
    expect(view().visible).toBe(false)
    host.applyBounds('bp-1', MOVED, true)
    expect(pictureShown()).toBe(false)
    expect(view().visible).toBe(true)
    expect(view().bounds.x).toBe(MOVED.x)
  })

  it('shows the live page after a short wait when no new place comes', async () => {
    const host = rig()
    host.setDragActive(true)
    await vi.advanceTimersByTimeAsync(10)
    host.setDragActive(false, true)
    expect(pictureShown()).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(pictureShown()).toBe(false)
    expect(view().visible).toBe(true)
  })

  it('an end with nothing moved thaws at once, as before', async () => {
    const host = rig()
    host.setDragActive(true)
    await vi.advanceTimersByTimeAsync(10)
    host.setDragActive(false)
    expect(pictureShown()).toBe(false)
    expect(view().visible).toBe(true)
  })
})

/*
 * S-11 delta 1 (AC-41): a page that holds the keyboard and goes away (closed, hidden, its tab switched) leaves the
 * window with no focused web contents, so the next keys go nowhere. The app's window takes the keyboard back and
 * the renderer is told, so it hands it to what the layout shows. A page that did not hold the keyboard moves
 * nothing (an agent closing its own page, AC-27).
 */
describe('the keyboard when its page goes', () => {
  const focusPage = (on: boolean): void => {
    const wc = views.at(-1)!.webContents as unknown as { isFocused: () => boolean }
    wc.isFocused = () => on
  }
  const backs = (): unknown[] =>
    sent.filter((m) => m.channel === 'browser:keyboardBack').map((m) => m.payload)

  it('a closed page that held it gives it to the app', () => {
    const host = rig()
    const focusApp = vi.spyOn(win.webContents, 'focus')
    focusPage(true)
    host.destroy('bp-1')
    expect(focusApp).toHaveBeenCalledTimes(1)
    expect(backs()).toEqual([{ paneId: 'bp-1' }])
    focusApp.mockRestore()
  })

  it('a page hidden while it held it gives it to the app', () => {
    const host = rig()
    const focusApp = vi.spyOn(win.webContents, 'focus')
    focusPage(true)
    host.applyBounds('bp-1', PAGE, false)
    expect(focusApp).toHaveBeenCalledTimes(1)
    expect(backs()).toEqual([{ paneId: 'bp-1' }])
    focusApp.mockRestore()
  })

  it('a page closed inside the browser (Ctrl+W) gives it back, so the next page can take it', () => {
    const host = rig()
    const first = registry.get('bp-1')!.activeTabId!
    expect(host.newTab('bp-1').ok).toBe(true)
    host.activateTab('bp-1', first)
    const focusApp = vi.spyOn(win.webContents, 'focus')
    // The first tab's page holds the keyboard.
    const wcOfFirst = views[0]!.webContents as unknown as { isFocused: () => boolean }
    wcOfFirst.isFocused = () => true
    expect(host.closeTab('bp-1', first).ok).toBe(true)
    expect(focusApp).toHaveBeenCalledTimes(1)
    expect(backs()).toEqual([{ paneId: 'bp-1' }])
    focusApp.mockRestore()
  })

  it('a page that did not hold it moves nothing when it goes', () => {
    const host = rig()
    const focusApp = vi.spyOn(win.webContents, 'focus')
    focusPage(false)
    host.applyBounds('bp-1', PAGE, false)
    host.destroy('bp-1')
    expect(focusApp).not.toHaveBeenCalled()
    expect(backs()).toEqual([])
    focusApp.mockRestore()
  })
})
