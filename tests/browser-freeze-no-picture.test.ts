/**
 * Tabs shell S-11 delta 3, item 5: a page was drawn over an open layer. A page shown while a layer covers it stayed on
 * screen 66 to 130 ms while its picture was taken and painted, and a page still loading covered the layer in white for
 * its whole load (its picture never came). A page with no picture to show yet is hidden at once, the pane's own
 * background in its place, and its picture shows when it is ready; the page comes back when the layer closes. A live
 * page a layer opens over keeps its place until its picture is painted, as before, so it never blinks.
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

const painted = {
  isEmpty: () => false,
  getSize: () => ({ width: 800, height: 600 }),
  toJPEG: () => Buffer.from('jpeg')
}

let clock = 5_000_000

function rig(shown: boolean): {
  host: BrowserViewHost
  view: FakeView
  capture: ReturnType<typeof vi.fn>
} {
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
  host.applyBounds('bp-1', PAGE, shown)
  const view = views.at(-1)!
  const capture = vi.fn(async () => painted)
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

describe('a page with no picture yet stays hidden under a layer (S-11 delta 3, item 5)', () => {
  it('a page shown while a layer covers it is hidden at once, then shows its picture', async () => {
    const { host, view } = rig(false)
    host.setOverlays([POPOVER])
    host.applyBounds('bp-1', PAGE, true)
    // Not one frame over the layer: hidden in the same turn, the pane's background in its place.
    expect(view.visible).toBe(false)
    expect(pictures()).toEqual([null])
    await vi.advanceTimersByTimeAsync(300)
    expect(pictures().at(-1)).toMatch(/^data:image\/jpeg;base64,/)
    expect(view.visible).toBe(false)
    // The layer closes: the live page is back.
    host.setOverlays([])
    expect(view.visible).toBe(true)
  })

  it('a page still loading is hidden at once when a layer opens over it', async () => {
    const { host, view, capture } = rig(true)
    ;(view.webContents as unknown as { isLoading: () => boolean }).isLoading = () => true
    // Its capture does not come while it loads.
    capture.mockImplementation(() => new Promise(() => undefined))
    host.setOverlays([POPOVER])
    expect(view.visible).toBe(false)
    expect(pictures()).toEqual([null])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(view.visible).toBe(false)
  })

  it('a live page keeps its place until its picture is painted: no blink', async () => {
    const { host, view } = rig(true)
    host.setOverlays([POPOVER])
    expect(view.visible).toBe(true)
    await vi.advanceTimersByTimeAsync(300)
    expect(pictures()).toHaveLength(1)
    expect(pictures()[0]).toMatch(/^data:image\/jpeg;base64,/)
    expect(view.visible).toBe(false)
  })
})
