// @vitest-environment jsdom
/**
 * T545 stp-10: the hover of a session whose requests a model answers says so in plain words, until the
 * operator answers them again. No other hover does.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import SessionPreview from '../src/renderer/src/components/SessionPreview.vue'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { ANTIGRAVITY_MANIFEST_DEFAULTS } from '../src/main/providers/antigravity/adapter'

const FOLDER = '/work/acme'
const row = (id: string) => ({
  sessionId: id,
  provider: 'antigravity',
  projectPath: FOLDER,
  summary: id,
  firstPrompt: id,
  fullPath: '',
  resumable: true,
  status: 'idle',
  modified: new Date().toISOString()
})

let wrapper: VueWrapper | null = null
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => wrapper?.unmount())

function seed(): ReturnType<typeof useSessionsStore> {
  useClientsStore().infos = [
    {
      provider: 'antigravity',
      displayName: 'Antigravity CLI',
      experimental: true,
      cliVersion: '1.5.30',
      manifest: { ...structuredClone(ANTIGRAVITY_MANIFEST_DEFAULTS), cliVersion: '1.5.30' }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any
  ]
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: FOLDER,
    alias: 'acme',
    expanded: false,
    sessions: [row('reviewed'), row('plain')]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  sessions.applySessionSignal({
    harnuSessionId: 'synthetic-u',
    nativeId: 'reviewed',
    noSignal: false,
    unknown: false,
    modelAnswers: true
  })
  return sessions
}

function hover(id: string): VueWrapper {
  useUiStore().preview = {
    open: true,
    sessionId: id,
    folderPath: null,
    rect: new DOMRect(0, 0, 10, 10)
  }
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  wrapper = mount(SessionPreview, { global: { plugins: [i18n], stubs: { teleport: true } } })
  return wrapper
}

describe('a session whose requests a model answers', () => {
  it('says so in its hover, and no other does', async () => {
    const sessions = seed()
    const card = hover('reviewed')
    const line = card.get('[data-test="session-warning"]')
    expect(line.text()).toBe(en.sessionLimits.modelAnswers)
    expect(line.classes()).toContain('text-warning')
    sessions.applySessionSignal({
      nativeId: 'reviewed',
      noSignal: false,
      unknown: false,
      modelAnswers: true,
      canWrite: true
    })
    await card.vm.$nextTick()
    expect(card.findAll('[data-test="session-warning"]').map((l) => l.text())).toEqual([
      en.sessionLimits.modelAnswers,
      en.sessionLimits.readOnlyCanWrite
    ])
    sessions.applySessionSignal({ nativeId: 'reviewed', noSignal: false, unknown: false })
    await card.vm.$nextTick()
    expect(card.find('[data-test="session-warning"]').exists()).toBe(false)
    wrapper!.unmount()
    expect(hover('plain').find('[data-test="session-warning"]').exists()).toBe(false)
  })
})
