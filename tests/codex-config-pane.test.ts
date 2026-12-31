// @vitest-environment jsdom
/** T545 F8: Codex's page of the Config tab: the values, the reason nothing is editable, no raw block. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import ClientConfigPane from '../src/renderer/src/components/ClientConfigPane.vue'
import ClientLaunchForm from '../src/renderer/src/components/ClientLaunchForm.vue'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import { claudeClientInfoForTests, codexClientInfoForTests } from './helpers/client-infos'
import type { ClientInfo } from '../src/shared/agent-adapter'

const missing: string[] = []
const i18n = createI18n({
  legacy: false,
  locale: 'en',
  messages: { en },
  missing: (_l, key) => void missing.push(key)
})
let wrapper: VueWrapper
const read = {
  path: '/scratch/codex/config.toml',
  settings: {
    model: 'gpt-6-sol',
    approval_policy: 'granular',
    sandbox_mode: 'danger-full-access',
    sandbox_workspace_write: { writable_roots: '/a, /b' }
  },
  exists: true,
  corrupt: false,
  readOnly: true
}

async function pane(over: object = {}, info: ClientInfo = codexClientInfoForTests()) {
  ;(globalThis as unknown as { window: { api: unknown } }).window.api = {
    clientsList: vi.fn().mockResolvedValue([claudeClientInfoForTests(), info]),
    onClientsChanged: () => () => {},
    clientSettingsRead: vi.fn().mockResolvedValue({ ...read, ...over })
  }
  await useClientsStore().load()
  wrapper = mount(ClientConfigPane, {
    props: { provider: 'codex' },
    global: { plugins: [i18n] }
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  setActivePinia(createPinia())
  missing.length = 0
})
afterEach(() => wrapper.unmount())

describe('Codex in the Config tab', () => {
  it('says that Harnu does not write the file, and why, and claims no editing', async () => {
    const w = await pane()
    expect(w.find('[data-test="never-writes"]').text()).toBe(
      en.clientConfig.codex.readOnly.replace('{client}', 'Codex CLI')
    )
    expect(w.text()).not.toContain('Edits Codex')
    expect(w.text()).toContain('/scratch/codex/config.toml')
    expect(missing).toEqual([])
  })

  it('the reason stands whatever the version is', async () => {
    const info = codexClientInfoForTests('0.999.0')
    info.manifest!.withinTestedRange = false
    const w = await pane({}, info)
    expect(w.find('[data-test="never-writes"]').exists()).toBe(true)
    expect(w.find('[data-test="out-of-range"]').exists()).toBe(false)
  })

  it('shows the values, and every control is off', async () => {
    const w = await pane()
    const values = w.findAll('input').map((i) => (i.element as HTMLInputElement).value)
    expect(values).toContain('gpt-6-sol')
    expect(values).toContain('/a, /b')
    expect(w.text()).toContain('danger-full-access')
    expect(w.text()).toContain('granular')
    const controls = w.findAll('input, button')
    expect(controls.length).toBeGreaterThan(10)
    for (const c of controls) expect(c.attributes('disabled'), c.html()).toBeDefined()
  })

  it('a file Codex cannot load is named as Codex’s, not as settings.json', async () => {
    const w = await pane({ corrupt: true, settings: {} })
    expect(w.text()).not.toContain('settings.json')
    expect(w.text()).toContain('Codex CLI cannot load this file')
  })

  it('every key has its words in both languages', () => {
    const fields = codexClientInfoForTests().settings!.config!.known.map((k) => k.labelKey)
    for (const messages of [en, ptBR])
      for (const key of fields) {
        const text = key.split('.').reduce<unknown>((o, k) => (o as never)?.[k], messages)
        expect(text, key).toEqual(expect.any(String))
      }
  })
})

describe('Codex in the startup form', () => {
  it('has its own options, and no field that takes free arguments', async () => {
    await pane()
    wrapper.unmount()
    wrapper = mount(ClientLaunchForm, {
      props: { provider: 'codex', modelValue: {}, scope: 'global' },
      global: { plugins: [i18n] }
    })
    await flushPromises()
    const words = wrapper.text()
    for (const label of ['Model', 'Effort', 'Posture', 'Normal screen'])
      expect(words).toContain(label)
    expect(words).not.toContain('Extra arguments')
    expect(missing).toEqual([])
  })
})
