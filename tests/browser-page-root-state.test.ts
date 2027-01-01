/**
 * Artifacts S-3, AC-88 — main tells the window a page pane's root, live or paused. The tab saves what it is told,
 * so a restart can load the page from there again.
 */
import { describe, it, expect, vi } from 'vitest'

const h = vi.hoisted(() => {
  /** A guest page that accepts every call and answers nothing. */
  const webContents = (): unknown => {
    let url = ''
    const real: Record<string, unknown> = {
      id: 900,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      debugger: { isAttached: () => false, attach: () => {}, on: () => {} },
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => url,
      getTitle: () => '',
      getZoomFactor: () => 1,
      getUserAgent: () => 'FakeUA/1.0',
      loadURL: async (to: string) => void (url = to)
    }
    return new Proxy(real, { get: (t, k: string) => (k in t ? t[k] : () => {}) })
  }
  class FakeView {
    webContents = webContents()
    getBounds = (): unknown => ({ x: 0, y: 0, width: 0, height: 0 })
    getVisible = (): boolean => true
    setBounds = (): void => {}
    setVisible = (): void => {}
    setBackgroundColor = (): void => {}
  }
  const win = {
    contentView: { addChildView: () => {}, removeChildView: () => {} },
    getContentSize: () => [1200, 800],
    isDestroyed: () => false,
    on: () => {},
    webContents: { getZoomFactor: () => 1, focus: () => {}, send: () => {} }
  }
  return { FakeView, win }
})

vi.mock('electron', () => ({
  app: { commandLine: { getSwitchValue: () => '' } },
  BrowserWindow: class {},
  WebContentsView: h.FakeView,
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: () => {},
      setPermissionCheckHandler: () => {},
      on: () => {},
      webRequest: { onBeforeRequest: () => {}, onHeadersReceived: () => {} }
    })
  }
}))

import { createBrowserAccess } from '../src/main/browser/access'
import { createBrowserRegistry } from '../src/main/browser/registry'
import { BrowserViewHost } from '../src/main/browser/view-host'
import { payloadPatchFromState } from '../src/renderer/src/lib/browser-persist'

const FOLDER = '/work/example-web'
const ROOT = '/work/feature-tree'
const URL_OF_PAGE = 'harnu-page://0123456789abcdef/.harnu/out/status.html'

function rig() {
  const registry = createBrowserRegistry(() => 1)
  const host = new BrowserViewHost({
    getWindow: () => h.win as never,
    guestPreloadPath: '/x/browser-guest.js',
    registry,
    access: createBrowserAccess(() => 1),
    now: () => 1,
    harnuPorts: () => [],
    trustedHosts: () => [],
    readOptIn: () => false,
    leaseActive: () => false,
    scrub: (t) => t,
    openPopupPane: () => {},
    prefs: { zoomFor: () => 1, setZoom: () => {} }
  } as never)
  registry.add({
    paneId: 'bp-1',
    folder: FOLDER,
    name: 'status.html',
    openedBy: 'operator',
    partition: 'operator',
    ownerSessionId: null,
    createdAt: 1,
    lastActiveAt: 1,
    seenHosts: new Set<string>(),
    flagged: null,
    pagePath: '.harnu/out/status.html',
    pageRoot: ROOT,
    allowNetwork: false
  })
  return { registry, host }
}

/** What the window's tab keeps of a state push. */
const saved = (state: unknown): unknown =>
  payloadPatchFromState({} as never, state as never)?.pageRoot

describe('a page pane’s root reaches the window', () => {
  it('while its page is loaded', () => {
    const { host } = rig()
    host.create({ paneId: 'bp-1', folder: FOLDER, partition: 'operator', url: URL_OF_PAGE })
    const state = host.state('bp-1')!
    expect(state.pageRoot).toBe(ROOT)
    expect(saved(state)).toBe(ROOT)
  })

  it('while it is paused', () => {
    const { registry, host } = rig()
    registry.get('bp-1')!.tabs[0]!.discarded = {
      reason: 'restored',
      url: URL_OF_PAGE,
      title: '',
      scroll: null,
      zoom: 1,
      discardedAt: 1,
      hiddenMs: 0
    }
    host.restoreDiscarded('bp-1')
    const state = host.state('bp-1')!
    expect(state.discarded).not.toBeNull()
    expect(state.pageRoot).toBe(ROOT)
    expect(saved(state)).toBe(ROOT)
    host.disposeAll?.()
  })
})
