// @vitest-environment jsdom
/**
 * T545 E10 (delta 3): a session launched without Harnu's endpoint says its approvals are answered in
 * the client for as long as it lives, whatever its client claims by then. Other rows follow the client.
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

/** The client claims everything: the check passed, or the group is back on. */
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
    sessions: [row('unanswerable'), row('plain')]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  sessions.applySessionSignal({
    harnuSessionId: 'synthetic-u',
    nativeId: 'unanswerable',
    noSignal: false,
    unknown: false,
    approvalsInClient: true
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

describe('a session Harnu cannot answer for', () => {
  it('its gates read approvals in the client, though the client claims them', () => {
    const sessions = seed()
    expect(sessions.gatesOf({ provider: 'antigravity', sessionId: 'unanswerable' })).toMatchObject({
      approvalInbox: { on: false, whenOff: 'approvals-in-client' },
      orchestratorGuard: { on: false }
    })
    expect(sessions.gatesOf({ provider: 'antigravity', sessionId: 'plain' }).approvalInbox).toEqual(
      { on: true }
    )
  })

  it('its hover says approvals are answered in the client, and no other hover does', () => {
    seed()
    expect(hover('unanswerable').text()).toContain(en.sessionLimits.approvalsInClient)
    wrapper!.unmount()
    const other = hover('plain')
    expect(other.text()).toContain('plain')
    expect(other.text()).not.toContain(en.sessionLimits.approvalsInClient)
  })

  it('stops saying it once main drops the mark, when the process ends or is relaunched', async () => {
    const sessions = seed()
    const card = hover('unanswerable')
    sessions.applySessionSignal({
      harnuSessionId: 'synthetic-u',
      nativeId: 'unanswerable',
      noSignal: false,
      unknown: false
    })
    await card.vm.$nextTick()
    expect(card.text()).not.toContain(en.sessionLimits.approvalsInClient)
  })
})
