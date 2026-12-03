// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { ipcFn } from './helpers/ipc-clone'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'
import { groupsInOrder } from '../src/renderer/src/lib/tab-layout'

/**
 * Mission dropdown S-8 (AC-23): the Mission pane is gone, but a `helpers.json` written by an older build can still
 * hold one. Tabs shell S-6: the side panes of `helpers.json` are imported once as tabs, and the file is only read,
 * never written. A mission pane has no tab kind, so it is not imported (no error, no blank tab, no console warning);
 * the other panes keep their order. The main-side read stays untyped, and the file stays on disk as it was.
 */

const WT = '/repo/alpha'

type SavedPane = { id: string; type: string; cwd: string; ratio: number; [k: string]: unknown }
type Saved = { splitVisible: boolean; splitRatio: number; panes: SavedPane[] }

let helpersSet: ReturnType<typeof ipcFn>
let saved: Saved

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  helpersSet = ipcFn(async () => undefined)
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      helpersGet: vi.fn(async () => saved),
      helpersSet,
      tabLayoutsGet: vi.fn(async () => null),
      tabLayoutsSet: vi.fn()
    },
    { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {}) }
  )
  installPaneTabSync()
})

/** The tab ids of the folder's layout, group by group in strip order. */
function tabIds(): string[] {
  const l = useTabsStore().layoutOf(WT)
  return groupsInOrder(l).flatMap((g) => [...g.tabOrder])
}
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const pane = (id: string, type: string, ratio: number): SavedPane => ({
  id,
  type,
  cwd: WT,
  ratio,
  ...(type === 'markdown' ? { filePath: '/repo/alpha/README.md' } : {})
})

function watchConsole(): Array<ReturnType<typeof vi.spyOn>> {
  return [
    vi.spyOn(console, 'warn').mockImplementation(() => undefined),
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  ]
}

describe('a helpers.json that holds a retired Mission pane', () => {
  it('drops a saved mission pane', async () => {
    saved = {
      splitVisible: true,
      splitRatio: 0.6,
      panes: [pane('h-a', 'shell', 0.5), pane('h-m', 'mission', 0.3), pane('h-b', 'markdown', 0.2)]
    }
    const spies = watchConsole()
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)

    const loaded = helpers.byWorktree.get(WT)!
    expect(loaded.panes.map((p) => p.id)).toEqual(['h-a', 'h-b'])
    expect(tabIds()).toEqual(['h-a', 'h-b'])
    expect(useTabsStore().layoutOf(WT).tabs['h-m']).toBeUndefined()
    // The file is only read: an older build that still reads it finds it as it was.
    expect(helpersSet).not.toHaveBeenCalled()
    for (const s of spies) expect(s).not.toHaveBeenCalled()
  })

  it('leaves the layout empty, not split, when the mission pane was the only one', async () => {
    saved = { splitVisible: true, splitRatio: 0.6, panes: [pane('h-m', 'mission', 1)] }
    const spies = watchConsole()
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)

    expect(helpers.byWorktree.get(WT)?.panes ?? []).toEqual([])
    expect(tabIds()).toEqual([])
    expect(groupsInOrder(useTabsStore().layoutOf(WT))).toHaveLength(1)
    for (const s of spies) expect(s).not.toHaveBeenCalled()
  })

  it('imports a file with no mission pane whole, in its order', async () => {
    saved = {
      splitVisible: true,
      splitRatio: 0.6,
      panes: [pane('h-a', 'shell', 0.25), pane('h-b', 'markdown', 0.75)]
    }
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)

    expect(tabIds()).toEqual(['h-a', 'h-b'])
    expect(helpersSet).not.toHaveBeenCalled()
  })

  it('also drops it when a live pane was added while the saved state was being read', async () => {
    saved = {
      splitVisible: true,
      splitRatio: 0.6,
      panes: [pane('h-m', 'mission', 0.5), pane('h-a', 'shell', 0.5)]
    }
    const helpers = useHelpersStore()
    const live = helpers.addShellHelper(WT, WT)
    await helpers.ensureLoaded(WT)
    for (let i = 0; i < 10; i++) await Promise.resolve()

    expect(helpers.byWorktree.get(WT)!.panes.some((p) => p.type === 'mission')).toBe(false)
    expect([...tabIds()].sort()).toEqual(['h-a', live].sort())
  })

  it('keeps the main-side read untyped: an unknown type is not imported, and stays in the file', async () => {
    saved = {
      splitVisible: true,
      splitRatio: 0.6,
      panes: [pane('h-a', 'shell', 0.5), pane('h-f', 'from-a-newer-build', 0.5)]
    }
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)

    expect(tabIds()).toEqual(['h-a'])
    expect(helpersSet).not.toHaveBeenCalled()
  })
})
