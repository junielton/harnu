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

  it('says what Harnu could not see of the requests', async () => {
    const sessions = seed()
    const signal = { nativeId: 'reviewed', noSignal: false, unknown: false }
    const card = hover('reviewed')
    const lines = async (flags: object): Promise<string[]> => {
      sessions.applySessionSignal({ ...signal, ...flags })
      await card.vm.$nextTick()
      return card.findAll('[data-test="session-warning"]').map((l) => l.text())
    }
    expect(await lines({ modelMayHaveAnswered: true })).toEqual([
      en.sessionLimits.modelMayHaveAnswered
    ])
    // While a model answers, that says it all.
    expect(await lines({ modelMayHaveAnswered: true, modelAnswers: true })).toEqual([
      en.sessionLimits.modelAnswers
    ])
    expect(await lines({ requestsUnseen: true })).toEqual([en.sessionLimits.requestsUnseen])
    expect(await lines({})).toEqual([])
  })
})

describe('a read-only session', () => {
  it('says that saved answers still apply: a fact, not a warning', async () => {
    const sessions = seed()
    const signal = { nativeId: 'plain', noSignal: false, unknown: false, readOnly: true }
    sessions.applySessionSignal(signal)
    const card = hover('plain')
    const line = card.get('[data-test="session-read-only"]')
    expect(line.text()).toBe(en.sessionLimits.readOnlyRules)
    expect(line.classes()).not.toContain('text-warning')
    expect(card.find('[data-test="session-warning"]').exists()).toBe(false)
    // In a conversation that can write, the warning says it instead.
    sessions.applySessionSignal({ ...signal, canWrite: true })
    await card.vm.$nextTick()
    expect(card.find('[data-test="session-read-only"]').exists()).toBe(false)
    expect(card.get('[data-test="session-warning"]').text()).toBe(en.sessionLimits.readOnlyCanWrite)
    wrapper!.unmount()
    expect(hover('reviewed').find('[data-test="session-read-only"]').exists()).toBe(false)
  })

  it('warns that it may have written, and does not say so twice while it can', async () => {
    const sessions = seed()
    const signal = { nativeId: 'plain', noSignal: false, unknown: false, readOnly: true }
    sessions.applySessionSignal({ ...signal, mayHaveWritten: true })
    const card = hover('plain')
    const lines = (): string[] => card.findAll('[data-test="session-warning"]').map((l) => l.text())
    expect(lines()).toEqual([en.sessionLimits.readOnlyMayHaveWritten])
    expect(card.find('[data-test="session-read-only"]').exists()).toBe(true)
    sessions.applySessionSignal({ ...signal, mayHaveWritten: true, canWrite: true })
    await card.vm.$nextTick()
    expect(lines()).toEqual([en.sessionLimits.readOnlyCanWrite])
  })

  it('no longer says it is read-only once Harnu gave up on the connection', async () => {
    const sessions = seed()
    const signal = { nativeId: 'plain', noSignal: false, unknown: true, readOnly: true }
    sessions.applySessionSignal({ ...signal, requestsUnseen: true, mayHaveWritten: true })
    const card = hover('plain')
    expect(card.findAll('[data-test="session-warning"]').map((l) => l.text())).toEqual([
      en.sessionLimits.requestsUnseen,
      en.sessionLimits.readOnlyNotLimited
    ])
    expect(card.find('[data-test="session-read-only"]').exists()).toBe(false)
  })
})

describe('a session an agent started (stp-11)', () => {
  it('says that a model answers: expected, so a fact and not a warning', async () => {
    const sessions = seed()
    const signal = { nativeId: 'plain', noSignal: false, unknown: false }
    sessions.applySessionSignal({ ...signal, autoMode: true })
    const card = hover('plain')
    const line = card.get('[data-test="session-auto-mode"]')
    expect(line.text()).toBe(en.sessionLimits.autoMode)
    expect(line.classes()).toContain('text-text-3')
    expect(card.find('[data-test="session-warning"]').exists()).toBe(false)
    // Harnu no longer sees who answers, so it does not say so.
    sessions.applySessionSignal({ ...signal, autoMode: true, requestsUnseen: true })
    await card.vm.$nextTick()
    expect(card.find('[data-test="session-auto-mode"]').exists()).toBe(false)
    sessions.applySessionSignal({ ...signal, autoModeFailed: true })
    await card.vm.$nextTick()
    expect(card.find('[data-test="session-auto-mode"]').exists()).toBe(false)
    expect(card.get('[data-test="session-warning"]').text()).toBe(en.sessionLimits.autoModeFailed)
    // None from the start: the operator answers the first request too, not only from a next turn on.
    sessions.applySessionSignal({ ...signal, noReviewer: true })
    await card.vm.$nextTick()
    expect(card.findAll('[data-test="session-warning"]').map((w) => w.text())).toEqual([
      "No model can answer this session's requests, so you answer them."
    ])
    sessions.applySessionSignal(signal)
    await card.vm.$nextTick()
    expect(card.find('[data-test="session-warning"]').exists()).toBe(false)
  })
})
