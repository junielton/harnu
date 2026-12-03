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

function rig(): BrowserViewHost {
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
