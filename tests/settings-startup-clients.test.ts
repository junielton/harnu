// @vitest-environment jsdom
/**
 * T545 D5 (plan Task 7, D-6): the Startup tab and the folder's Startup dialog pick whose launch
 * options they edit. One client: Claude's form exactly as before, no chips. Two: a chip per client,
 * and another client's form loads and saves its own defaults.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { h } from 'vue'
import ClientLaunchScope from '../src/renderer/src/components/ClientLaunchScope.vue'
import en from '../src/renderer/src/i18n/en.json'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import type { ClientInfo } from '../src/shared/agent-adapter'
import { claudeClientInfoForTests, copilotClientInfoForTests } from './helpers/client-infos'

const FOLDER = '/work/example-web'
const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

let api: Record<string, ReturnType<typeof vi.fn>>
function stubApi(infos: ClientInfo[]): void {
  api = {
    clientsList: vi.fn().mockResolvedValue(infos),
    onClientsChanged: vi.fn().mockReturnValue(() => {}),
    claudeConfigGetGlobal: vi.fn().mockResolvedValue({}),
    claudeConfigListEndpoints: vi.fn().mockResolvedValue([]),
    clientBootGet: vi.fn().mockResolvedValue({ addDirs: ['/saved'] }),
    clientBootGetResolved: vi.fn().mockResolvedValue({ model: 'gpt-5' }),
    clientBootSet: vi.fn().mockImplementation(async (_p, _f, cfg) => cfg)
  }
  ;(globalThis as unknown as { window: Window }).window.api = api as unknown as Window['api']
}

let wrappers: VueWrapper[] = []
async function mountScope(
  infos: ClientInfo[],
  props: { scope: 'global' | 'folder'; folderPath?: string }
): Promise<VueWrapper> {
  stubApi(infos)
  await useClientsStore().load()
  const w = mount(ClientLaunchScope, {
    props,
    global: { plugins: [i18n] },
    slots: { default: () => h('div', { 'data-test': 'claude-form' }, 'CLAUDE FORM') }
  })
  wrappers.push(w)
  await flushPromises()
  return w
}

const chips = (w: VueWrapper) => w.findAll('[data-test="client-chips"] [role="radio"]')

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => {
  for (const w of wrappers) w.unmount()
  wrappers = []
})

describe('ClientLaunchScope', () => {
  it("with one client, renders only Claude's form", async () => {
    const off = { ...copilotClientInfoForTests(), enabled: false, enabledAfterRestart: false }
    const w = await mountScope([claudeClientInfoForTests(), off], { scope: 'global' })
    expect(w.find('[data-test="client-chips"]').exists()).toBe(false)
    expect(w.html()).toBe('<div data-test="claude-form">CLAUDE FORM</div>')
  })

  it('with two, shows a labelled chip per client with Claude selected', async () => {
    const w = await mountScope([claudeClientInfoForTests(), copilotClientInfoForTests()], {
      scope: 'global'
    })
    expect(chips(w).map((c) => c.text())).toEqual(['Claude Code', 'Copilot CLI Experimental'])
    expect(chips(w)[0].attributes('aria-checked')).toBe('true')
    expect(w.find('[data-test="claude-form"]').exists()).toBe(true)
  })

  it('choosing Copilot shows its options and no Claude-only row, loaded from its own store', async () => {
    const w = await mountScope([claudeClientInfoForTests(), copilotClientInfoForTests()], {
      scope: 'folder',
      folderPath: FOLDER
    })
    await chips(w)[1].trigger('click')
    await flushPromises()
    expect(w.find('[data-test="claude-form"]').exists()).toBe(false)
    expect(w.text()).toContain('Copilot CLI options')
    expect(w.text()).not.toContain(en.claudeBoot.fields.chrome.label)
    expect(w.text()).not.toContain(en.claudeBoot.provider.label)
    expect(api.clientBootGet).toHaveBeenCalledWith('copilot', FOLDER)
    // A folder inherits the client's global defaults.
    expect(api.clientBootGetResolved).toHaveBeenCalledWith('copilot', undefined)
  })

  it("saves another client's edits to its own store, in the right scope", async () => {
    vi.useFakeTimers()
    try {
      const w = await mountScope([claudeClientInfoForTests(), copilotClientInfoForTests()], {
        scope: 'global'
      })
      await chips(w)[1].trigger('click')
      await flushPromises()
      const agent = w
        .findAll('input')
        .find((i) => i.attributes('placeholder') !== undefined && i.element.value === '')
      await agent!.setValue('reviewer')
      vi.advanceTimersByTime(1000)
      await flushPromises()
      expect(api.clientBootSet).toHaveBeenCalledWith(
        'copilot',
        undefined,
        expect.objectContaining({ addDirs: ['/saved'] })
      )
    } finally {
      vi.useRealTimers()
    }
  })
})
