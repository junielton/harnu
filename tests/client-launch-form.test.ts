// @vitest-environment jsdom
/**
 * T545 D5 (spec §5.13): the launch form is generic. It renders whatever catalog a client declares,
 * and a normalized field the client's manifest cannot honour is absent from the DOM, never disabled.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import ClientLaunchForm from '../src/renderer/src/components/ClientLaunchForm.vue'
import en from '../src/renderer/src/i18n/en.json'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import type { ClientInfo } from '../src/shared/agent-adapter'
import type { ClientSettings } from '../src/shared/client-settings'
import { copilotClientInfoForTests } from './helpers/client-infos'

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en }, missingWarn: false })

const FAKE: ClientSettings = {
  config: null,
  launch: {
    endpoints: false,
    reservedFlags: ['--resume'],
    sections: [
      {
        eyebrow: 'model',
        rows: [
          { key: 'model', type: 'text', normalized: 'model', labelKey: 'fake.model' },
          {
            key: 'effort',
            type: 'select',
            normalized: 'effort',
            labelKey: 'fake.effort',
            options: [{ value: 'low' }]
          },
          {
            key: 'mode',
            type: 'select',
            normalized: 'posture',
            labelKey: 'fake.mode',
            options: [
              { value: 'ask', posture: 'ask', labelKey: 'clients.posture.ask' },
              { value: 'accept-edits', posture: 'accept-edits' }
            ]
          }
        ]
      },
      {
        eyebrow: 'tools',
        rows: [{ key: 'allow', type: 'list', normalized: 'toolAllow', labelKey: 'fake.allow' }]
      },
      {
        eyebrow: 'advanced',
        rows: [{ key: 'extra', type: 'extra', normalized: 'extraArgs', labelKey: 'fake.extra' }]
      }
    ]
  }
}

function fakeInfo(patch: (info: ClientInfo) => void = () => {}): ClientInfo {
  const info = { ...copilotClientInfoForTests(), provider: 'fake', settings: FAKE }
  patch(info)
  return info
}

let wrappers: VueWrapper[] = []
async function render(
  info: ClientInfo,
  modelValue: Record<string, unknown> = {}
): Promise<VueWrapper> {
  ;(globalThis as unknown as { window: Window }).window.api = {
    clientsList: vi.fn().mockResolvedValue([info]),
    onClientsChanged: vi.fn().mockReturnValue(() => {}),
    claudeConfigGetGlobal: vi.fn().mockResolvedValue({}),
    claudeConfigListEndpoints: vi.fn().mockResolvedValue([])
  } as unknown as Window['api']
  await useClientsStore().load()
  const w = mount(ClientLaunchForm, {
    global: { plugins: [i18n] },
    props: { provider: 'fake', modelValue, scope: 'global' }
  })
  wrappers.push(w)
  await flushPromises()
  return w
}

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => {
  for (const w of wrappers) w.unmount()
  wrappers = []
})

describe('ClientLaunchForm', () => {
  it('says so when the client list failed, and not while it loads (review of #528)', async () => {
    let fail!: (e: Error) => void
    ;(globalThis as unknown as { window: Window }).window.api = {
      clientsList: vi.fn(() => new Promise((_ok, no) => (fail = no))),
      onClientsChanged: vi.fn().mockReturnValue(() => {}),
      claudeConfigGetGlobal: vi.fn().mockResolvedValue({}),
      claudeConfigListEndpoints: vi.fn().mockResolvedValue([])
    } as unknown as Window['api']
    const loading = useClientsStore().load()
    const w = mount(ClientLaunchForm, {
      global: { plugins: [i18n] },
      props: { provider: 'fake', modelValue: {}, scope: 'global' }
    })
    wrappers.push(w)
    await flushPromises()
    expect(w.text()).not.toContain(en.clientLaunch.unavailable)
    fail(new Error('gone'))
    await loading
    await flushPromises()
    expect(w.text()).toContain(en.clientLaunch.unavailable)
  })

  it("renders a client's declared rows, with no endpoint picker when it takes none", async () => {
    const w = await render(fakeInfo())
    const text = w.text()
    expect(text).toContain('fake.model')
    expect(text).toContain('fake.effort')
    expect(text).toContain('fake.allow')
    expect(text).toContain('fake.extra')
    expect(text).not.toContain(en.claudeBoot.provider.label)
  })

  it('names the client, not Claude, in the intro and the unset placeholder', async () => {
    const w = await render(fakeInfo())
    expect(w.text()).toContain('Default flags passed to Copilot CLI when a session starts.')
    expect(w.text()).not.toContain('passed to claude')
    expect(w.get('input').attributes('placeholder')).toBe('Copilot CLI default')
  })

  it('leaves out a field whose capability is off instead of disabling it', async () => {
    const w = await render(
      fakeInfo((i) => {
        i.manifest!.launch = { ...i.manifest!.launch, effort: false }
        i.manifest!.toolRestriction = 'none'
      })
    )
    expect(w.text()).not.toContain('fake.effort')
    expect(w.text()).not.toContain('fake.allow')
    expect(w.findAll('[disabled]')).toHaveLength(0)
  })

  it('offers only the postures the manifest lists, with their labels', async () => {
    const w = await render(fakeInfo())
    expect(w.text()).toContain(en.clients.posture.ask)
    // Copilot's manifest has no accept-edits posture: the option is not shown under another name.
    expect(w.text()).not.toContain('accept-edits')
  })

  it("warns about the client's own reserved flags in extra arguments", async () => {
    const w = await render(fakeInfo(), { extra: '--resume abc --debug' })
    expect(w.text()).toContain('--resume')
    expect(w.find('.text-warning').exists()).toBe(true)
  })

  it('renders nothing for a client whose settings have not loaded', async () => {
    const w = await render(fakeInfo((i) => (i.settings = null)))
    expect(w.findAll('section')).toHaveLength(0)
  })
})
