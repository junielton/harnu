/**
 * Tabs shell S-7, AC-27 — a browser pane never takes the keyboard by itself. Electron focuses a webContents at every
 * main-frame navigation when it is a top-level `window` contents in the active window
 * (`WebContents::ReadyToCommitNavigation` → `SetInitialFocus()`, Electron 39); it skips a `browserView` one. So every
 * tab view is created as a `browserView` (what Electron's own `BrowserView` does), with the white page background a
 * `browserView` would otherwise drop. The operator's own navigations (the address bar, back, forward, reload) hand
 * the page the keyboard on purpose; nothing else does. The real `BrowserViewHost` runs over a fake Electron.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('./helpers/fake-browser-electron')).electronMock)

import { createBrowserAccess } from '../src/main/browser/access'
import { createBrowserRegistry } from '../src/main/browser/registry'
import { BrowserViewHost } from '../src/main/browser/view-host'
import { views, win, type FakeWebContents } from './helpers/fake-browser-electron'

const FOLDER = '/work/acme-store'
const RECT = { x: 0, y: 40, width: 800, height: 600 }

function rig(openedBy: 'operator' | 'agent' = 'agent') {
  const clock = 5_000_000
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
    openedBy,
    partition: openedBy,
    ownerSessionId: null,
    createdAt: clock,
    lastActiveAt: clock,
    seenHosts: new Set<string>(),
    flagged: null
  } as never)
  host.create({ paneId: 'bp-1', folder: FOLDER, partition: openedBy, url: 'https://a.test/' })
  host.applyBounds('bp-1', RECT, true)
  const page = (): FakeWebContents => host.webContentsOf('bp-1') as unknown as FakeWebContents
  return { host, page }
}

beforeEach(() => {
  views.length = 0
})

describe('a browser pane never takes the keyboard by itself (tabs shell S-7, AC-27)', () => {
  it('every tab view is a browserView, which Electron does not focus at a navigation', () => {
    const r = rig()
    const res = r.host.newTab('bp-1', { url: 'https://b.test/', background: false })
    expect(res.ok).toBe(true)
    expect(views).toHaveLength(2)
    for (const v of views) expect(v.opts?.webPreferences?.type).toBe('browserView')
  })

  it('keeps the white page background a browserView would otherwise make transparent', () => {
    rig()
    expect(views.length).toBeGreaterThan(0)
    for (const v of views) expect(v.background).toBe('#ffffff')
  })

  it('opening a pane or a tab, by an agent or the operator, focuses no page', () => {
    for (const who of ['agent', 'operator'] as const) {
      views.length = 0
      const r = rig(who)
      r.host.newTab('bp-1', { url: 'https://b.test/', background: false })
      for (const v of views) expect(v.webContents.focus).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['the address bar', { url: 'https://c.test/' }],
    ['back', { action: 'back' }],
    ['forward', { action: 'forward' }],
    ['reload', { action: 'reload' }]
  ] as const)('the operator navigating with %s hands the page the keyboard', (_label, target) => {
    const r = rig('operator')
    const page = r.page() as FakeWebContents & {
      navigationHistory: { goBack?: () => void; goForward?: () => void }
    }
    page.navigationHistory.goBack = vi.fn()
    page.navigationHistory.goForward = vi.fn()
    expect(r.host.operatorNavigate('bp-1', target)).toEqual({ ok: true })
    expect(page.focus).toHaveBeenCalledTimes(1)
  })

  it('the operator pressing stop leaves the keyboard where it is', () => {
    const r = rig('operator')
    const page = r.page() as FakeWebContents & { stop?: () => void }
    page.stop = vi.fn()
    r.host.operatorNavigate('bp-1', { action: 'stop' })
    expect(page.focus).not.toHaveBeenCalled()
  })
})
