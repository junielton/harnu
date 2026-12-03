// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reactive } from 'vue'
import { setActivePinia, createPinia } from 'pinia'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import {
  payloadPatchFromPersist,
  payloadPatchFromState
} from '../src/renderer/src/lib/browser-persist'
import { ipcFn } from './helpers/ipc-clone'
import { installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'
import type { TabLayout } from '../src/renderer/src/lib/tab-layout'

/**
 * T574 (U7, AC-6) — the helpers store keeps a browser pane's restorable state on the pane and writes it to disk
 * through the same IPC boundary the app uses (tabs shell S-6: as the payload of the pane's tab, in
 * `tab-layouts.json`; it was `helpers.json`): a reactive proxy of the live store inside the payload
 * (the emulation record, the pins) made `helpers:set` throw "An object could not be cloned" in the live app and
 * the file silently stopped updating. `ipcFn` clones its arguments exactly as `ipcRenderer.invoke` does.
 */

const WT = '/repo/alpha'
const PANE = 'bp-aaaa1111'

let helpersSet: ReturnType<typeof ipcFn>
let tabLayoutsSet: ReturnType<typeof ipcFn>

/** The browser tabs of the last layout written, by id. */
function written(): Record<string, { payload?: Record<string, unknown> }> {
  const layout = tabLayoutsSet.mock.calls.at(-1)![1] as TabLayout
  return Object.fromEntries(Object.entries(layout.tabs).filter(([, t]) => t.kind === 'browser'))
}

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  helpersSet = ipcFn(async () => undefined)
  tabLayoutsSet = ipcFn(() => undefined)
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      helpersGet: vi.fn(async () => ({ splitVisible: false, splitRatio: 0.65, panes: [] })),
      helpersSet,
      tabLayoutsGet: vi.fn(async () => null),
      tabLayoutsSet,
      browserDestroy: vi.fn(async () => true)
    },
    { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {}) }
  )
  installPaneTabSync()
})
afterEach(() => vi.useRealTimers())

async function flushed(): Promise<void> {
  await vi.advanceTimersByTimeAsync(700)
}

function addPane(helpers: ReturnType<typeof useHelpersStore>): void {
  helpers.addBrowserHelper(WT, {
    paneId: PANE,
    name: 'cart',
    url: 'http://localhost:3000/cart',
    openedBy: 'agent',
    partition: 'agent',
    ownerSessionId: 'sess-1',
    pagePath: null
  })
}

describe('a browser pane in the saved tab layout', () => {
  it('is written (persistable) with its payload', async () => {
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)
    addPane(helpers)
    await flushed()
    expect(tabLayoutsSet).toHaveBeenCalled()
    const tabs = written()
    expect(Object.keys(tabs)).toEqual([PANE])
    expect(tabs[PANE]).toMatchObject({
      id: PANE,
      kind: 'browser',
      payload: { url: 'http://localhost:3000/cart', openedBy: 'agent', ownerSessionId: 'sess-1' }
    })
    expect(helpersSet).not.toHaveBeenCalled()
  })

  it('keeps the pushed zoom, emulation and pins, and the write survives the IPC clone', async () => {
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)
    addPane(helpers)
    await flushed()
    const emulation = reactive({
      device: { preset: 'phone-m', width: 390, height: 844, dpr: 3, mobile: true, rotated: false },
      colorScheme: 'dark'
    })
    helpers.patchBrowserPayload(PANE, (saved) =>
      payloadPatchFromState(saved, {
        url: 'http://localhost:3000/pay',
        pagePath: null,
        zoom: 1.25,
        emulation: emulation as never,
        allowNetwork: false,
        disconnected: false
      })
    )
    helpers.patchBrowserPayload(PANE, (saved) =>
      payloadPatchFromPersist(saved, {
        pins: [{ id: 'p1', n: 1, comment: 'x' }],
        scroll: { x: 0, y: 500 }
      })
    )
    // a second patch reads the payload back through the reactive state: its nested values must stay plain
    helpers.patchBrowserPayload(PANE, (saved) =>
      payloadPatchFromPersist(saved, { scroll: { x: 0, y: 600 } })
    )
    await flushed()
    expect(written()[PANE]!.payload).toMatchObject({
      url: 'http://localhost:3000/pay',
      zoom: 1.25,
      emulation: { device: { preset: 'phone-m' }, colorScheme: 'dark' },
      pins: [{ id: 'p1', n: 1, comment: 'x' }],
      scroll: { x: 0, y: 600 }
    })
  })

  it('survives a rebalance: a pane spread through the reactive state holds a proxy of its payload', async () => {
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)
    addPane(helpers)
    helpers.patchBrowserPayload(PANE, () => ({ zoom: 1.5, pins: [{ id: 'p1' }] }))
    // a second pane rebalances every ratio by spreading the first
    helpers.addBrowserHelper(WT, {
      paneId: 'bp-bbbb2222',
      name: 'second',
      url: 'http://localhost:3000/second',
      openedBy: 'operator',
      partition: 'operator',
      ownerSessionId: null
    })
    await flushed()
    const tabs = written()
    expect(Object.keys(tabs).sort()).toEqual(['bp-bbbb2222', PANE].sort())
    expect(tabs[PANE]!.payload).toMatchObject({ zoom: 1.5, pins: [{ id: 'p1' }] })
  })

  it('writes nothing for a patch that changes nothing', async () => {
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)
    addPane(helpers)
    await flushed()
    expect(tabLayoutsSet).toHaveBeenCalled()
    const before = tabLayoutsSet.mock.calls.length
    helpers.patchBrowserPayload(PANE, (saved) =>
      payloadPatchFromState(saved, {
        url: 'http://localhost:3000/cart',
        pagePath: null,
        zoom: 1,
        emulation: {},
        allowNetwork: false,
        disconnected: false
      })
    )
    await flushed()
    expect(tabLayoutsSet.mock.calls.length).toBe(before)
  })

  it('writes the address without its query string or fragment', async () => {
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)
    addPane(helpers)
    helpers.patchBrowserPayload(PANE, () => ({
      url: 'https://app.example.com/cart?token=s3cr3t&x=1#frag'
    }))
    await flushed()
    expect(written()[PANE]!.payload!.url).toBe('https://app.example.com/cart')
    expect(JSON.stringify(tabLayoutsSet.mock.calls)).not.toContain('s3cr3t')
  })

  it('ignores a pane the store does not hold', async () => {
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)
    const before = tabLayoutsSet.mock.calls.length
    helpers.patchBrowserPayload('bp-missing', () => ({ zoom: 2 }))
    await flushed()
    expect(tabLayoutsSet.mock.calls.length).toBe(before)
    expect(helpersSet).not.toHaveBeenCalled()
  })
})
