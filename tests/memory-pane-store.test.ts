// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { pageProse, useMemoryStore } from '../src/renderer/src/stores/memory'
import { NOTES_BEGIN, NOTES_END } from '../src/main/mcp/handoff-core'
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

describe('the injection state of a folder', () => {
  const LAST = { at: '2026-12-23T12:00:00.000Z', sessionId: 's1', source: 'startup', chars: 900 }

  function withApi(api: Record<string, unknown>): void {
    ;(window as unknown as { api: unknown }).api = api
  }

  it('is read every time it is asked for, and says when per-session hooks are off', async () => {
    let enabled = true
    let perSession = true
    withApi({
      memoryHandoffInjectionGet: vi.fn(async () => ({ ok: true, enabled })),
      memoryLastInjection: vi.fn(async () => ({ ok: true, last: LAST })),
      hooksStatus: vi.fn(async () => ({ enabled: true, injectPerSession: perSession, port: 1 }))
    })
    const store = useMemoryStore()
    expect(store.peekInjection(WT)).toBeNull()

    expect(await store.loadInjection(WT)).toEqual({ enabled: true, hooksOff: false, last: LAST })
    enabled = false
    perSession = false
    expect(await store.loadInjection(WT)).toEqual({ enabled: false, hooksOff: true, last: LAST })
    expect(store.peekInjection(WT)?.enabled).toBe(false)
  })

  it('shows the switch as it was written', async () => {
    const set = vi.fn(async (_folder: string, enabled: boolean) => ({ ok: true, enabled }))
    withApi({
      memoryHandoffInjectionGet: vi.fn(async () => ({ ok: true, enabled: true })),
      memoryLastInjection: vi.fn(async () => ({ ok: true, last: null })),
      hooksStatus: vi.fn(async () => ({ enabled: true, injectPerSession: true, port: 1 })),
      memoryHandoffInjectionSet: set
    })
    const store = useMemoryStore()
    await store.loadInjection(WT)
    await store.setInjectionEnabled(WT, false)
    expect(set).toHaveBeenCalledWith(WT, false)
    expect(store.peekInjection(WT)?.enabled).toBe(false)
  })

  it('a refused or failing read gives nothing', async () => {
    withApi({
      memoryHandoffInjectionGet: vi.fn(async () => ({ ok: false, code: 'outside-roots' })),
      memoryLastInjection: vi.fn(async () => ({ ok: false, code: 'outside-roots' })),
      hooksStatus: vi.fn(async () => {
        throw new Error('gone')
      })
    })
    const store = useMemoryStore()
    expect(await store.loadInjection(WT)).toBeNull()
    expect(store.peekInjection(WT)).toBeNull()
  })
})

describe('the text the pane hands to the renderer', () => {
  const typed = [
    '---',
    'kind: handoff',
    'schema: 1',
    'generated: 2026-12-23T13:00:00Z',
    'session: 11111111-1111-4111-8111-111111111111',
    'branch: main',
    'locale: en',
    '---',
    '',
    '# Where we left off — main · 2026-12-23',
    '',
    '---',
    '',
    'A rule in the body stays.'
  ].join('\n')

  it('is a typed handoff without its frontmatter block', () => {
    for (const page of [typed, typed.replace(/\n/g, '\r\n')]) {
      const shown = pageProse(page)
      expect(shown.startsWith('# Where we left off')).toBe(true)
      expect(shown).not.toContain('schema:')
      expect(shown).toContain('A rule in the body stays.')
    }
  })

  it('is a typed handoff without the two Notes marker lines', () => {
    const provenance = '> provenance: author=harnu · at=2026-12-23'
    const front = ['---', 'kind: handoff', 'schema: 1', '---', '', '## Notes', '']
    for (const notes of [['Ship the search box first.', '', '- ask about paging'], []]) {
      const page = [...front, NOTES_BEGIN, ...notes, NOTES_END, '', provenance].join('\n')
      for (const written of [page, page.replace(/\n/g, '\r\n')]) {
        const shown = pageProse(written).replace(/\r\n/g, '\n')
        expect(shown).not.toContain(NOTES_BEGIN)
        expect(shown).not.toContain(NOTES_END)
        expect(shown).toBe(['## Notes', '', ...notes, '', provenance].join('\n'))
      }
    }
  })

  it('is any other page as it was written', () => {
    for (const page of [
      '# Notes by hand\n\nschema: 1\n',
      `## Notes\n\n${NOTES_BEGIN}\nby hand\n${NOTES_END}\n`,
      '---\ntitle: mine\n---\n\n# Mine\n',
      '---\n\nkind: handoff\n',
      ''
    ]) {
      expect(pageProse(page)).toBe(page)
    }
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
