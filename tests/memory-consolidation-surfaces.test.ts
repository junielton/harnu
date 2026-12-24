// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import MemoryImportStrip from '../src/renderer/src/components/MemoryImportStrip.vue'
import FolderMenu from '../src/renderer/src/components/FolderMenu.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import type { AnyHelperPane } from '../src/renderer/src/stores/helpers'
import type { ConsolidationView } from '../src/preload'

/**
 * Memory U3 S-4 — what the operator sees of consolidation: the Proposed tab and its sweep line, and
 * the disclosure that stands between the menu entry and the switch.
 */

const REPO = '/work/example-web'
const view = vi.fn<() => Promise<{ ok: true; data: ConsolidationView } | null>>()
const set = vi.fn(async () => ({ ok: true }))

const consolidation = (over: Partial<ConsolidationView>): void => {
  view.mockResolvedValue({
    ok: true,
    data: { enabled: true, lastReport: null, oldestPending: null, pending: 0, ...over }
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  consolidation({})
  set.mockClear()
  ;(window as unknown as { api: unknown }).api = {
    memoryRead: vi.fn(async () => ({
      ok: true,
      data: { hot: '# Hot', decisions: null, timeline: [], index: null }
    })),
    memoryConsolidationView: view,
    memoryConsolidationSet: set,
    // The import strip under the Timeline asks for its state as the pane mounts.
    memoryImport: vi.fn(async () => ({ ok: true, checkout: REPO, state: { phase: 'idle' } })),
    onMemoryImportChanged: vi.fn(() => () => {}),
    memoryProposals: vi.fn(async () => ({ ok: true, data: { parked: [], applied: [] } })),
    foldersLoad: vi.fn(async () => []),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] }))
  }
})

afterEach(() => {
  document.body.innerHTML = ''
})

async function pane(): Promise<ReturnType<typeof mount>> {
  const wrapper = mount(MemoryPane, {
    props: {
      pane: { id: 'm1', type: 'memory', folder: REPO } as unknown as AnyHelperPane,
      worktreePath: REPO
    },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await flushPromises()
  return wrapper
}
const proposedTab = (wrapper: ReturnType<typeof mount>): ReturnType<typeof wrapper.findAll> =>
  wrapper.findAll('button').filter((b) => b.text() === en.memoryPane.tab.proposed)

describe('the Timeline tab of the memory pane', () => {
  it('holds the strip that imports older sessions', async () => {
    const wrapper = await pane()
    const [timeline] = wrapper
      .findAll('button')
      .filter((b) => b.text() === en.memoryPane.tab.timeline)
    await timeline.trigger('click')
    await flushPromises()

    expect(wrapper.findComponent(MemoryImportStrip).exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('the Proposed tab of the memory pane', () => {
  it('is not there where consolidation is off', async () => {
    consolidation({ enabled: false })
    const wrapper = await pane()
    expect(proposedTab(wrapper)).toHaveLength(0)
    wrapper.unmount()
  })

  it('says why the last tick did not run, and how long the oldest digest has waited', async () => {
    consolidation({
      lastReport: { kind: 'memory-sweep', at: new Date().toISOString(), skipped: 'other-provider' },
      oldestPending: '2020-01-01',
      pending: 1
    })
    const wrapper = await pane()
    await proposedTab(wrapper)[0].trigger('click')
    await flushPromises()

    const line = wrapper.find('[data-testid="memory-sweep-line"]')
    expect(line.text()).toContain(en.memoryPane.sweep.skipped['other-provider'])
    expect(wrapper.find('[data-testid="memory-sweep-waiting"]').text()).toMatch(/\d+ days/)
    wrapper.unmount()
  })
})

describe('the order of the Proposed tab', () => {
  it('has the sweep line above the lane', async () => {
    consolidation({ lastReport: null })
    const wrapper = await pane()
    await proposedTab(wrapper)[0].trigger('click')
    await flushPromises()

    const line = wrapper.find('[data-testid="memory-sweep-line"]').element
    const empty = wrapper.findAll('p').find((p) => p.text() === en.memoryPane.proposed.empty)!
    expect(line.compareDocumentPosition(empty.element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    wrapper.unmount()
  })
})

describe('a sweep held by a folder that is not the one of the switch', () => {
  it('says which folder', async () => {
    consolidation({
      lastReport: {
        kind: 'memory-sweep',
        at: new Date().toISOString(),
        skipped: 'other-provider',
        folder: 'feat/search'
      }
    })
    const wrapper = await pane()
    await proposedTab(wrapper)[0].trigger('click')
    await flushPromises()

    const line = wrapper.find('[data-testid="memory-sweep-line"]').text()
    expect(line).toContain('feat/search')
    expect(line).not.toContain(en.memoryPane.sweep.skipped['other-provider'])
    wrapper.unmount()
  })
})

describe('what else the sweep line says', () => {
  const at = new Date().toISOString()
  async function line(lastReport: object, locale: 'en' | 'pt-BR' = 'en'): Promise<string> {
    consolidation({ lastReport })
    const wrapper = await pane()
    const name = (locale === 'en' ? en : ptBR).memoryPane.tab.proposed
    const [tab] = wrapper.findAll('button').filter((b) => b.text() === name)
    await tab.trigger('click')
    await flushPromises()
    const text = wrapper.find('[data-testid="memory-sweep-line"]').text()
    wrapper.unmount()
    return text
  }

  // The pt-BR words are read from their locale file, which is where Portuguese lives.
  it.each([
    ['en', en],
    ['pt-BR', ptBR]
  ] as const)('says which folder Harnu cannot open, in %s', async (locale, messages) => {
    i18n.global.locale.value = locale
    try {
      const report = { kind: 'memory-sweep', at, skipped: 'transcripts-unreadable' }
      const text = await line({ ...report, folder: '~/transcripts/x' }, locale)
      const words = messages.memoryPane.sweep.transcriptsUnreadableIn
      expect(words).toContain('{folder}')
      expect(text).toContain(words.replace('{folder}', '~/transcripts/x'))
    } finally {
      i18n.global.locale.value = 'en'
    }
  })

  it.each([
    ['en', en],
    ['pt-BR', ptBR]
  ] as const)('names the folder whose digests are off, in %s', async (locale, messages) => {
    i18n.global.locale.value = locale
    try {
      const report = { kind: 'memory-sweep', at, skipped: 'digests-off' }
      const text = await line({ ...report, folder: 'feat/search' }, locale)
      const words = messages.memoryPane.sweep.digestsOffIn
      expect(words).toContain('{folder}')
      expect(text).toContain(words.replace('{folder}', 'feat/search'))
    } finally {
      i18n.global.locale.value = 'en'
    }
  })

  it('says in English that consolidation waits for the folder', () => {
    const words = en.memoryPane.sweep.transcriptsUnreadableIn
    expect(words).toMatch(/cannot open the folder.*waits until it can/)
    expect(ptBR.memoryPane.sweep.transcriptsUnreadableIn).not.toBe(words)
  })

  it.each([
    [1, '1 session left out'],
    [3, '3 sessions left out']
  ])('counts the sessions left out: %i', async (otherModel, words) => {
    const skipped = { kind: 'memory-sweep', at, skipped: 'nothing-new' }
    const text = await line({ ...skipped, otherModel })
    expect(text).toContain(en.memoryPane.sweep.skipped['nothing-new'])
    expect(text).toContain(words)
    expect(text).toMatch(/answered by Anthropic directly/)
    expect(text).toMatch(/could not be read/)
  })

  it('says both that the proposal log is in the way and how many were left out', async () => {
    const text = await line({
      kind: 'memory-sweep',
      at,
      skipped: 'log-unreadable',
      otherModel: 2
    })
    expect(text).toContain(en.memoryPane.sweep.skipped['log-unreadable'])
    expect(text).toContain('2 sessions left out')
  })

  it('says which folder has a settings file that cannot be read', async () => {
    const report = { kind: 'memory-sweep', at, skipped: 'settings-unreadable' }
    const text = await line({ ...report, folder: 'feat/search' })
    expect(text).toContain('feat/search')
    expect(text).toMatch(/cannot be read/)
    expect(text).not.toMatch(/another provider/)
  })

  it('names the digest switch file that cannot be read, as the injection line does', async () => {
    const report = { kind: 'memory-sweep', at, skipped: 'digests-unreadable' }
    const file = '/userData/session-digests.json'
    const text = await line({ ...report, folder: file })
    expect(text).toContain(en.memoryPane.injection.digestsUnreadable.replace('{file}', file))
  })
})

describe('the disclosure dialog of the folder menu', () => {
  const dialog = (): HTMLElement | null =>
    document.body.querySelector('[data-test="consolidation-disclosure"]')
  const press = async (test: string): Promise<void> => {
    document.body.querySelector<HTMLButtonElement>(`[data-test="${test}"]`)!.click()
    await flushPromises()
  }

  async function asked(): Promise<ReturnType<typeof mount>> {
    const wrapper = mount(FolderMenu, { global: { plugins: [i18n] }, attachTo: document.body })
    await useSessionsStore().toggleMemoryConsolidation(REPO)
    await flushPromises()
    return wrapper
  }

  it('shows what is sent before anything is switched on, and Cancel leaves it off', async () => {
    const wrapper = await asked()
    expect(dialog()?.textContent).toContain(en.folderMenu.memoryConsolidationDisclosure)
    expect(dialog()?.textContent).toContain(en.folderMenu.memoryConsolidationRollupDisclosure)
    expect(set).not.toHaveBeenCalled()

    await press('consolidation-cancel')
    expect(set).not.toHaveBeenCalled()
    expect(useSessionsStore().consolidationPrompt).toBeNull()
    wrapper.unmount()
  })

  it('switches it on only from the confirm button', async () => {
    const wrapper = await asked()
    await press('consolidation-confirm')
    expect(set).toHaveBeenCalledWith(REPO, true)
    wrapper.unmount()
  })
})

describe('old digests that could not be moved', () => {
  async function stuckLine(
    rollupStuck: string | null,
    locale: 'en' | 'pt-BR'
  ): Promise<string | null> {
    consolidation({ rollupStuck })
    i18n.global.locale.value = locale
    const wrapper = await pane()
    const name = (locale === 'en' ? en : ptBR).memoryPane.tab.proposed
    const [tab] = wrapper.findAll('button').filter((b) => b.text() === name)
    await tab.trigger('click')
    await flushPromises()
    const line = wrapper.find('[data-testid="memory-rollup-stuck"]')
    const text = line.exists() ? line.text() : null
    wrapper.unmount()
    i18n.global.locale.value = 'en'
    return text
  }

  it.each(['en', 'pt-BR'] as const)('names the file or folder, in %s', async (locale) => {
    const words = (locale === 'en' ? en : ptBR).memoryPane.sweep.rollupStuck

    expect(await stuckLine('.harnu/memory/archive', locale)).toBe(
      words.replace('{path}', '.harnu/memory/archive')
    )
  })

  it('has no line when every week moved', async () => {
    expect(await stuckLine(null, 'en')).toBeNull()
  })
})
