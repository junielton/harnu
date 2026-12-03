// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'
import type { TabLayout } from '../src/renderer/src/lib/tab-layout'

/**
 * `initialMode: 'edit'` is a one-shot "open this pane ready to type" request (a new note, a
 * WORKTREE.md scaffold, a new file from the Explorer, the keybindings file). It must never reach
 * disk (tabs shell S-6: the pane's tab in `tab-layouts.json`; it was `helpers.json`): a restored pane would otherwise open in edit mode after every restart and steal
 * focus from the session terminal. Restored panes open in view mode.
 */
const WT = '/repo/alpha'
const helpersSet = vi.fn(async () => undefined)
const tabLayoutsSet = vi.fn()
let persisted: unknown = null

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  helpersSet.mockClear()
  tabLayoutsSet.mockClear()
  persisted = { splitVisible: false, splitRatio: 0.65, panes: [] }
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {
      helpersGet: vi.fn(async () => persisted),
      helpersSet,
      tabLayoutsGet: vi.fn(async () => null),
      tabLayoutsSet
    },
    { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {}) }
  )
  installPaneTabSync()
})
afterEach(() => vi.useRealTimers())

describe('initialMode is not persisted', () => {
  it('drops initialMode from the written pane, keeping the pane itself', async () => {
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)
    helpers.addMarkdownHelper(WT, '/repo/alpha/.harnu/notes/2026-11-24.md', WT, {
      initialMode: 'edit'
    })
    // The live pane still carries it, so the first mount opens in edit.
    expect(helpers.byWorktree.get(WT)!.panes[0]).toMatchObject({ initialMode: 'edit' })
    await vi.advanceTimersByTimeAsync(700)
    expect(tabLayoutsSet).toHaveBeenCalled()
    const written = tabLayoutsSet.mock.calls.at(-1)![1] as TabLayout
    const files = Object.values(written.tabs).filter((t) => t.kind === 'file')
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ target: '/repo/alpha/.harnu/notes/2026-11-24.md' })
    expect(JSON.stringify(tabLayoutsSet.mock.calls)).not.toContain('initialMode')
    expect(helpersSet).not.toHaveBeenCalled()
  })
})

describe('initialMode in an older helpers.json (imported once as tabs)', () => {
  it('is dropped on load, so the restored pane opens in view mode', async () => {
    persisted = {
      splitVisible: true,
      splitRatio: 0.65,
      panes: [
        {
          id: 'h-old',
          type: 'markdown',
          cwd: WT,
          ratio: 1,
          filePath: '/repo/alpha/.harnu/notes/2026-11-23.md',
          initialMode: 'edit'
        }
      ]
    }
    const helpers = useHelpersStore()
    await helpers.ensureLoaded(WT)
    const pane = helpers.byWorktree.get(WT)!.panes[0]
    expect(pane).toMatchObject({ id: 'h-old', filePath: '/repo/alpha/.harnu/notes/2026-11-23.md' })
    expect(pane).not.toHaveProperty('initialMode')
    expect(JSON.stringify(tabLayoutsSet.mock.calls)).not.toContain('initialMode')
  })
})
