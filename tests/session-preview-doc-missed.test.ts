// @vitest-environment jsdom
/**
 * T545 E8, design.md "Missed environment doc line": a session that started without Harnu's
 * environment doc says so in its own hover card, and no other session's does.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import SessionPreview from '../src/renderer/src/components/SessionPreview.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'

const FOLDER = '/work/acme'
const row = (id: string) => ({
  sessionId: id,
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

function hover(id: string): VueWrapper {
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: FOLDER,
    alias: 'acme',
    expanded: false,
    sessions: [row('missed'), row('plain')]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  sessions.applySessionSignal({
    harnuSessionId: 'synthetic-m',
    nativeId: 'missed',
    noSignal: false,
    unknown: false,
    noDoc: true
  })
  useUiStore().preview = {
    open: true,
    sessionId: id,
    folderPath: null,
    rect: new DOMRect(0, 0, 10, 10)
  }
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  wrapper = mount(SessionPreview, {
    global: { plugins: [i18n], stubs: { teleport: true } }
  })
  return wrapper
}

describe('the hover of a session that started without the environment doc', () => {
  it('says so', () => {
    expect(hover('missed').get('[data-test="doc-missed"]').text()).toBe(en.sessionLimits.docMissed)
  })

  it('no other session says it', () => {
    const card = hover('plain')
    expect(card.text()).toContain('plain')
    expect(card.find('[data-test="doc-missed"]').exists()).toBe(false)
  })

  it('stops saying it once main clears the flag', async () => {
    const card = hover('missed')
    useSessionsStore().applySessionSignal({
      harnuSessionId: 'synthetic-m',
      nativeId: 'missed',
      noSignal: false,
      unknown: false
    })
    await card.vm.$nextTick()
    expect(card.find('[data-test="doc-missed"]').exists()).toBe(false)
  })
})
