/**
 * Tabs shell S-11 delta 2, item 4: a layer that comes over a page before the page's first paint takes an empty
 * picture (about 1 time in 3 at boot, with the Fleet panel or a toast, or the Activity popover over a page an agent just
 * opened). The page is hidden under the layer and the pane drew its own background, blank, until the layer closed. The
 * picture is taken again once the page has painted, and an empty one never replaces it. The page itself never comes
 * back over the layer. The real `BrowserViewHost` runs over a fake Electron.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => (await import('./helpers/fake-browser-electron')).electronMock)

import { createBrowserAccess } from '../src/main/browser/access'
import { createBrowserRegistry } from '../src/main/browser/registry'
import { BrowserViewHost } from '../src/main/browser/view-host'
import { sent, views, type FakeView } from './helpers/fake-browser-electron'
import { win } from './helpers/fake-browser-electron'

const FOLDER = '/work/example-web'
const PAGE = { x: 0, y: 40, width: 800, height: 600 }
/** The Activity popover over the lower right corner of the page. */
const POPOVER = { x: 600, y: 400, width: 200, height: 240 }

const empty = {
  isEmpty: () => true,
  getSize: () => ({ width: 0, height: 0 }),
  toJPEG: () => Buffer.from('')
}
const painted = {
  isEmpty: () => false,
  getSize: () => ({ width: 800, height: 600 }),
  toJPEG: () => Buffer.from('jpeg')
}

let clock = 5_000_000

function rig(): { host: BrowserViewHost; view: FakeView; capture: ReturnType<typeof vi.fn> } {
  clock = 5_000_000
  const registry = createBrowserRegistry(() => clock)
  const host = new BrowserViewHost({
    getWindow: () => win as never,
    guestPreloadPath: '/x/browser-guest.js',
    registry,
    access: createBrowserAccess(() => clock),
    now: () => clock,
    harnuPorts: () => [],
    trustedHosts: () => [],
    readOptIn: () => false,
    leaseActive: () => false,
    scrub: (t: string) => t,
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
  host.create({ paneId: 'bp-1', folder: FOLDER, partition: 'agent', url: 'https://a.test/' })
  host.applyBounds('bp-1', PAGE, true)
  const view = views.at(-1)!
  const capture = vi.fn(async () => empty)
  ;(view.webContents as unknown as { capturePage: unknown }).capturePage = capture
  return { host, view, capture }
}

/** Every picture the renderer was sent for the pane, in order (`null`: no picture, the pane's background). */
const pictures = (): Array<string | null> =>
  sent
    .filter((m) => m.channel === 'browser:freeze')
    .map((m) => m.payload as { paneId: string; dataUrl: string | null })
    .filter((p) => p.paneId === 'bp-1')
    .map((p) => p.dataUrl)

beforeEach(() => {
  views.length = 0
  sent.length = 0
  vi.useFakeTimers()
})

describe('a layer over a page that has not painted yet', () => {
  it('takes the picture again once the page has painted, the page staying hidden', async () => {
    const { host, view, capture } = rig()
    host.setOverlays([POPOVER])
    await vi.advanceTimersByTimeAsync(300)
    expect(pictures()).toEqual([null])
    expect(view.visible).toBe(false)
    // The page paints.
    capture.mockImplementation(async () => painted)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(pictures().at(-1)).toMatch(/^data:image\/jpeg;base64,/)
    // Never over the layer.
    expect(view.visible).toBe(false)
  })

  it('never sends an empty picture again while it waits', async () => {
    const { host, capture } = rig()
    host.setOverlays([POPOVER])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(capture.mock.calls.length).toBeGreaterThan(1)
    expect(pictures()).toEqual([null])
  })

  it('gives up after a while: a page that never painted shown cannot be captured hidden', async () => {
    const { host, capture } = rig()
    host.setOverlays([POPOVER])
    await vi.advanceTimersByTimeAsync(60_000)
    const calls = capture.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(capture.mock.calls.length).toBe(calls)
    expect(pictures()).toEqual([null])
  })

  it('stops trying once the layer is gone, and the live page is back', async () => {
    const { host, view, capture } = rig()
    host.setOverlays([POPOVER])
    await vi.advanceTimersByTimeAsync(300)
    host.setOverlays([])
    await vi.advanceTimersByTimeAsync(50)
    expect(view.visible).toBe(true)
    const calls = capture.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(capture.mock.calls.length).toBe(calls)
    expect(view.visible).toBe(true)
  })
})
