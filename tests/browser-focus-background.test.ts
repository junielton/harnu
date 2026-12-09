/**
 * BUG-3: an agent's browser pane never takes the OS focus. On macOS and Linux Electron's `webContents.focus()` also
 * activates the window it belongs to, so every keyboard hand-off the host makes (a page that held the keyboard goes
 * away, a page shown or thawed takes it, the renderer asks for it) pulled Harnu in front of the app the operator was
 * typing in. While Harnu's window is not the active one the host moves no keyboard at all; the move it held back
 * (to the app, or to a page) is paid when the operator returns to the window. The real `BrowserViewHost` runs over a
 * fake Electron.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('./helpers/fake-browser-electron')).electronMock)

import { createBrowserAccess } from '../src/main/browser/access'
import { createBrowserRegistry } from '../src/main/browser/registry'
import { BrowserViewHost } from '../src/main/browser/view-host'
import {
  emitWin,
  sent,
  views,
  win,
  winListeners,
  winState,
  type FakeWebContents
} from './helpers/fake-browser-electron'

const FOLDER = '/work/example-web'
const PAGE = { x: 0, y: 40, width: 800, height: 600 }

let clock = 5_000_000
let registry: ReturnType<typeof createBrowserRegistry>

type Page = FakeWebContents & { focus: ReturnType<typeof vi.fn>; isFocused: () => boolean }

function rig(): { host: BrowserViewHost; page: () => Page; appFocus: ReturnType<typeof vi.spyOn> } {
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
    openedBy: 'agent',
    partition: 'agent',
    ownerSessionId: null,
    createdAt: clock,
    lastActiveAt: clock,
    seenHosts: new Set<string>(),
    flagged: null
  } as never)
  host.create({ paneId: 'bp-1', folder: FOLDER, partition: 'agent', url: 'http://localhost:5173/' })
  host.applyBounds('bp-1', PAGE, true)
  const appFocus = vi.spyOn(win.webContents, 'focus')
  return { host, page: () => views.at(-1)!.webContents as unknown as Page, appFocus }
}

beforeEach(() => {
  views.length = 0
  sent.length = 0
  winListeners.clear()
  winState.focused = true
  vi.useFakeTimers()
})

afterEach(() => {
  vi.restoreAllMocks()
  winState.focused = true
})

describe('while Harnu is not the active window (BUG-3)', () => {
  it('a page that held the keyboard and is hidden focuses nothing', () => {
    const r = rig()
    r.page().isFocused = () => true
    winState.focused = false
    r.host.applyBounds('bp-1', PAGE, false)
    expect(r.appFocus).not.toHaveBeenCalled()
  })

  it('a page that held the keyboard and is closed focuses nothing', () => {
    const r = rig()
    r.page().isFocused = () => true
    winState.focused = false
    r.host.destroy('bp-1')
    expect(r.appFocus).not.toHaveBeenCalled()
  })

  it('an agent bringing another tab forward focuses nothing', () => {
    const r = rig()
    const first = registry.get('bp-1')!.activeTabId!
    expect(r.host.newTab('bp-1', { background: true }).ok).toBe(true)
    const second = registry.get('bp-1')!.tabs.find((t) => t.tabId !== first)!.tabId
    r.page().isFocused = () => false
    ;(views[0]!.webContents as unknown as Page).isFocused = () => true
    winState.focused = false
    expect(r.host.activateTab('bp-1', second)).toBe(true)
    expect(r.appFocus).not.toHaveBeenCalled()
    for (const v of views) expect((v.webContents as unknown as Page).focus).not.toHaveBeenCalled()
  })

  it('the renderer asking for the app or a page moves nothing', () => {
    const r = rig()
    winState.focused = false
    r.host.focusApp()
    expect(r.host.focusPage('bp-1')).toBe(false)
    expect(r.appFocus).not.toHaveBeenCalled()
    expect(r.page().focus).not.toHaveBeenCalled()
  })

  it('a page asked for before it was shown takes nothing when shown while Harnu is in the background', () => {
    const r = rig()
    r.host.applyBounds('bp-1', PAGE, false)
    expect(r.host.focusPage('bp-1')).toBe(false)
    winState.focused = false
    r.host.applyBounds('bp-1', PAGE, true)
    expect(r.page().focus).not.toHaveBeenCalled()
  })

  it('a page that held the keyboard at a freeze takes nothing at its thaw', async () => {
    const r = rig()
    let held = true
    r.page().isFocused = () => held
    r.host.setOverlays([{ x: 0, y: 0, width: 900, height: 900 }] as never)
    await vi.advanceTimersByTimeAsync(200)
    held = false
    winState.focused = false
    r.host.setOverlays([])
    expect(r.page().focus).not.toHaveBeenCalled()
  })

  it('the keyboard a hidden page gave back goes to the app when the operator returns to the window', () => {
    const r = rig()
    r.page().isFocused = () => true
    winState.focused = false
    r.host.applyBounds('bp-1', PAGE, false)
    expect(r.appFocus).not.toHaveBeenCalled()
    winState.focused = true
    emitWin('focus')
    expect(r.appFocus).toHaveBeenCalledTimes(1)
    // Only once: a later return finds nothing owed.
    emitWin('blur')
    emitWin('focus')
    expect(r.appFocus).toHaveBeenCalledTimes(1)
  })
})

describe('what is owed is paid when the operator returns to the window (BUG-3)', () => {
  const appWc = win.webContents as unknown as { isFocused?: () => boolean }
  afterEach(() => {
    delete appWc.isFocused
  })

  it('nothing is handed back when the app already holds the keyboard', () => {
    const r = rig()
    r.page().isFocused = () => true
    winState.focused = false
    r.host.applyBounds('bp-1', PAGE, false)
    r.page().isFocused = () => false
    appWc.isFocused = () => true
    winState.focused = true
    emitWin('focus')
    expect(r.appFocus).not.toHaveBeenCalled()
  })

  it('nothing is handed back when a page on screen already holds the keyboard', () => {
    const r = rig()
    const first = registry.get('bp-1')!.activeTabId!
    expect(r.host.newTab('bp-1', { background: true }).ok).toBe(true)
    const second = registry.get('bp-1')!.tabs.find((t) => t.tabId !== first)!.tabId
    const firstPage = views[0]!.webContents as unknown as Page
    firstPage.isFocused = () => true
    winState.focused = false
    expect(r.host.activateTab('bp-1', second)).toBe(true)
    r.host.applyBounds('bp-1', PAGE, true)
    firstPage.isFocused = () => false
    r.page().isFocused = () => true
    winState.focused = true
    emitWin('focus')
    expect(r.appFocus).not.toHaveBeenCalled()
    expect(r.page().focus).not.toHaveBeenCalled()
  })

  it('the app asking for the keyboard in the background gets it on return', () => {
    const r = rig()
    winState.focused = false
    expect(r.host.focusApp()).toBe(false)
    winState.focused = true
    emitWin('focus')
    expect(r.appFocus).toHaveBeenCalledTimes(1)
  })

  it('a foreground focusApp settles what was owed: the return focuses nothing more', () => {
    const r = rig()
    r.page().isFocused = () => true
    winState.focused = false
    r.host.applyBounds('bp-1', PAGE, false)
    r.page().isFocused = () => false
    winState.focused = true
    expect(r.host.focusApp()).toBe(true)
    expect(r.appFocus).toHaveBeenCalledTimes(1)
    emitWin('blur')
    emitWin('focus')
    expect(r.appFocus).toHaveBeenCalledTimes(1)
  })

  it('a page asked for in the background takes the keyboard on return, as it would have in front', () => {
    const r = rig()
    winState.focused = false
    expect(r.host.focusPage('bp-1')).toBe(false)
    expect(r.page().focus).not.toHaveBeenCalled()
    winState.focused = true
    emitWin('focus')
    expect(r.page().focus).toHaveBeenCalledTimes(1)
    expect(r.appFocus).not.toHaveBeenCalled()
  })

  it('a tab an agent brought forward in the background gets the keyboard on return, not the app', () => {
    const r = rig()
    const first = registry.get('bp-1')!.activeTabId!
    expect(r.host.newTab('bp-1', { background: true }).ok).toBe(true)
    const second = registry.get('bp-1')!.tabs.find((t) => t.tabId !== first)!.tabId
    ;(views[0]!.webContents as unknown as Page).isFocused = () => true
    winState.focused = false
    expect(r.host.activateTab('bp-1', second)).toBe(true)
    r.host.applyBounds('bp-1', PAGE, true)
    ;(views[0]!.webContents as unknown as Page).isFocused = () => false
    // The renderer asks for the page now in front (focusPageWhenShown).
    expect(r.host.focusPage('bp-1')).toBe(false)
    winState.focused = true
    emitWin('focus')
    expect(r.page().focus).toHaveBeenCalledTimes(1)
    expect(r.appFocus).not.toHaveBeenCalled()
  })

  it('a click on a frozen picture that lands before the window turns active gives that page the keyboard on return', async () => {
    const appListeners = new Map<string, Array<(...a: unknown[]) => void>>()
    const appWcOn = win.webContents as unknown as {
      on?: (ev: string, fn: (...a: unknown[]) => void) => void
    }
    appWcOn.on = (ev, fn) => void appListeners.set(ev, [...(appListeners.get(ev) ?? []), fn])
    try {
      const r = rig()
      r.page().isFocused = () => false
      // A tooltip over the page freezes it (it does not hold the keyboard).
      r.host.setOverlays([{ x: 300, y: 200, width: 160, height: 24, passive: true }] as never)
      await vi.advanceTimersByTimeAsync(300)
      // Linux: the click reaches main before the window reports itself active.
      winState.focused = false
      for (const fn of appListeners.get('before-mouse-event') ?? [])
        fn({}, { type: 'mouseDown', button: 'left', x: 400, y: 300 })
      expect(r.page().focus).not.toHaveBeenCalled()
      winState.focused = true
      emitWin('focus')
      expect(r.page().focus).toHaveBeenCalledTimes(1)
    } finally {
      delete appWcOn.on
    }
  })
})

describe('how a held-back page ask is paid on return (BUG-3)', () => {
  /** A second agent pane, shown beside the first. */
  function secondPane(): Page {
    registry.add({
      paneId: 'bp-2',
      folder: FOLDER,
      name: 'browser',
      openedBy: 'agent',
      partition: 'agent',
      ownerSessionId: null,
      createdAt: clock,
      lastActiveAt: clock,
      seenHosts: new Set<string>(),
      flagged: null
    } as never)
    host!.create({
      paneId: 'bp-2',
      folder: FOLDER,
      partition: 'agent',
      url: 'http://localhost:5174/'
    })
    host!.applyBounds('bp-2', { ...PAGE, x: 800 }, true)
    return views.at(-1)!.webContents as unknown as Page
  }
  let host: BrowserViewHost | null = null

  it('the operator clicking another page on the way back wins: the owed page takes nothing', () => {
    const r = rig()
    host = r.host
    const first = r.page()
    const other = secondPane()
    winState.focused = false
    expect(r.host.focusPage('bp-1')).toBe(false)
    other.isFocused = () => true
    winState.focused = true
    emitWin('focus')
    expect(first.focus).not.toHaveBeenCalled()
    expect(r.appFocus).not.toHaveBeenCalled()
  })

  it('an owed page that is frozen at return takes the keyboard at its thaw, not before', async () => {
    const r = rig()
    r.page().isFocused = () => false
    winState.focused = false
    expect(r.host.focusPage('bp-1')).toBe(false)
    r.host.setOverlays([{ x: 0, y: 0, width: 900, height: 900 }] as never)
    await vi.advanceTimersByTimeAsync(200)
    winState.focused = true
    emitWin('focus')
    expect(r.page().focus).not.toHaveBeenCalled()
    r.host.setOverlays([])
    expect(r.page().focus).toHaveBeenCalledTimes(1)
    expect(r.appFocus).not.toHaveBeenCalled()
  })

  it('an owed page hidden by return leaves the keyboard to the app', () => {
    const r = rig()
    winState.focused = false
    expect(r.host.focusPage('bp-1')).toBe(false)
    r.host.applyBounds('bp-1', PAGE, false)
    winState.focused = true
    emitWin('focus')
    expect(r.page().focus).not.toHaveBeenCalled()
    expect(r.appFocus).toHaveBeenCalledTimes(1)
  })

  it('an owed page closed by return leaves the keyboard to the app', () => {
    const r = rig()
    const page = r.page()
    winState.focused = false
    expect(r.host.focusPage('bp-1')).toBe(false)
    r.host.destroy('bp-1')
    winState.focused = true
    emitWin('focus')
    expect(page.focus).not.toHaveBeenCalled()
    expect(r.appFocus).toHaveBeenCalledTimes(1)
  })

  it('a page whose file was removed does not keep the owed keyboard from the app, even if it says it is focused', () => {
    const r = rig()
    winState.focused = false
    expect(r.host.focusApp()).toBe(false)
    r.host.setFileRemoved('bp-1', true)
    r.page().isFocused = () => true
    winState.focused = true
    emitWin('focus')
    expect(r.appFocus).toHaveBeenCalledTimes(1)
  })
})

describe('while Harnu is the active window, the hand-offs work as before', () => {
  it('a hidden page that held the keyboard gives it to the app', () => {
    const r = rig()
    r.page().isFocused = () => true
    r.host.applyBounds('bp-1', PAGE, false)
    expect(r.appFocus).toHaveBeenCalledTimes(1)
  })

  it('a shown page takes the keyboard when asked', () => {
    const r = rig()
    expect(r.host.focusPage('bp-1')).toBe(true)
    expect(r.page().focus).toHaveBeenCalledTimes(1)
  })
})
