// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useMemoryStore } from '../src/renderer/src/stores/memory'
import {
  installPaneTabs,
  lastSavedLayout,
  paneTabRecordApi,
  settlePaneTabs
} from './helpers/pane-tab-record'

/**
 * Store contract for the T79 S3 memory pane: dedup by `folder`, and that memory
 * panes survive `toPersistShape` (persist + reopen on boot) like the T74 markdown
 * pane. The store touches `window.api` at flush time; a Proxy stub makes every
 * unused call a harmless no-op.
 */
const helpersSet = vi.fn(async () => {})

beforeEach(() => {
  helpersSet.mockClear()
  const api = {
    helpersGet: vi.fn(async () => null),
    helpersSet
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t: Record<string, unknown>, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  setActivePinia(createPinia())
})

const WT = '/home/user/repo'

describe('addMemoryHelper', () => {
  it('opens a memory pane and forces the split visible', () => {
    const helpers = useHelpersStore()
    const id = helpers.addMemoryHelper(WT, WT)
    const state = helpers.byWorktree.get(WT)
    expect(id).toMatch(/^h-/)
    expect(state?.splitVisible).toBe(true)
    expect(state?.panes).toHaveLength(1)
    expect(state?.panes[0]).toMatchObject({ type: 'memory', folder: WT })
  })

  it('dedups by folder — re-opening the same repo memory returns the existing pane', () => {
    const helpers = useHelpersStore()
    const first = helpers.addMemoryHelper(WT, WT)
    const again = helpers.addMemoryHelper(WT, WT)
    expect(again).toBe(first)
    expect(helpers.byWorktree.get(WT)?.panes).toHaveLength(1)
  })

  it('opens memory for a DIFFERENT folder as a separate pane in the same stack', () => {
    const helpers = useHelpersStore()
    helpers.addMemoryHelper(WT, WT)
    helpers.addMemoryHelper(WT, '/home/user/other-repo')
    const panes = helpers.byWorktree.get(WT)?.panes ?? []
    expect(panes).toHaveLength(2)
    expect(panes.map((p) => (p as { folder?: string }).folder)).toEqual([
      WT,
      '/home/user/other-repo'
    ])
  })

  it('coexists with a markdown pane (independent dedup keys)', () => {
    const helpers = useHelpersStore()
    helpers.addMarkdownHelper(WT, `${WT}/design.md`, WT)
    helpers.addMemoryHelper(WT, WT)
    expect(helpers.byWorktree.get(WT)?.panes).toHaveLength(2)
  })

  it('persists memory panes as tabs of the folder layout (reopen on boot)', async () => {
    // Tabs shell S-6: the pane is saved as a tab of the folder's layout (tab-layouts.json), not in helpers.json.
    const rec = paneTabRecordApi()
    ;(window as unknown as { api: unknown }).api = new Proxy(rec.api, {
      get(t: Record<string, unknown>, p: string) {
        return p in t ? t[p] : () => () => {}
      }
    })
    installPaneTabs()
    const helpers = useHelpersStore()
    helpers.addShellHelper(WT, WT)
    const id = helpers.addMemoryHelper(WT, WT, WT)
    await settlePaneTabs()

    const layout = lastSavedLayout(rec.tabLayoutsSet, WT)
    const tabs = Object.values(layout?.tabs ?? {}).filter((t) => t.kind === 'memory')
    expect(tabs).toHaveLength(1)
    expect(tabs[0]!.id).toBe(id)
    expect(tabs[0]!.target).toBe(WT)
    expect(rec.helpersSet).not.toHaveBeenCalled()
  })
})

describe('consolidation view (memory U3)', () => {
  const data = { enabled: true, lastReport: null, oldestPending: '2026-11-08', pending: 2 }
  const read = vi.fn(async () => ({ ok: true, data }))

  beforeEach(() => {
    read.mockClear()
    ;(window as unknown as { api: unknown }).api = { memoryConsolidationView: read }
  })

  it('keeps the view of each folder, and re-reads it on every ask', async () => {
    const memory = useMemoryStore()
    expect(memory.consolidation(WT)).toBeNull()

    await memory.loadConsolidation(WT)
    await memory.loadConsolidation(WT)

    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenLastCalledWith(WT)
    expect(memory.consolidation(WT)).toEqual(data)
    expect(memory.consolidation('/home/user/other-repo')).toBeNull()
  })

  it('drops a view it can no longer read, so the pane shows no tab for it', async () => {
    const memory = useMemoryStore()
    await memory.loadConsolidation(WT)
    read.mockResolvedValueOnce({ ok: false, code: 'outside-roots' } as never)

    await memory.loadConsolidation(WT)

    expect(memory.consolidation(WT)).toBeNull()
  })
})

describe('visibility of the Proposed tab', () => {
  const off = {
    enabled: false,
    approval: false,
    lastReport: null,
    oldestPending: null,
    pending: 0,
    waiting: 0,
    applied: 0
  }
  const view = vi.fn()

  beforeEach(() => {
    view.mockReset()
    ;(window as unknown as { api: unknown }).api = { memoryConsolidationView: view }
  })

  it.each([
    ['no tab: consolidation off, nothing waiting, nothing to revert', off, false],
    ['a tab: consolidation on', { ...off, enabled: true }, true],
    ['a tab: off, with a parked proposal', { ...off, waiting: 1 }, true],
    ['a tab: off, with a log that cannot be read', { ...off, unreadable: 'proposals' }, true],
    ['a tab: off, with only applied proposals', { ...off, applied: 3 }, true]
  ])('%s', async (_, data, shows) => {
    view.mockResolvedValue({ ok: true, data })
    const memory = useMemoryStore()
    expect(memory.showsProposed(WT)).toBe(false)

    await memory.loadConsolidation(WT)

    expect(memory.showsProposed(WT)).toBe(shows)
  })
})
