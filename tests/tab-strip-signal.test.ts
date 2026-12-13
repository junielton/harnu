// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import SessionStatusDot from '../src/renderer/src/components/SessionStatusDot.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import type { Tab, TabGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * T545 C5: a tab whose session has no signal, or an unknown state, shows that glyph and says what it
 * means in the tooltip; it never shows the idle dot its activity alone would paint.
 */

const FOLDER = '/work/acme'
const base = (id: string) => ({
  sessionId: id,
  projectPath: FOLDER,
  summary: id,
  firstPrompt: id,
  fullPath: `/home/u/.claude/projects/-work-acme/${id}.jsonl`,
  resumable: true,
  status: 'idle',
  modified: new Date().toISOString()
})

const tabs: Record<string, Tab> = {
  't-1': { id: 't-1', kind: 'session', target: 'quiet' },
  't-2': { id: 't-2', kind: 'session', target: 'unsure' },
  't-3': { id: 't-3', kind: 'session', target: 'plain' }
}
const group: TabGroup = {
  id: 'g-1',
  tabOrder: ['t-1', 't-2', 't-3'],
  activeTabId: 't-3',
  recentTabIds: ['t-3']
}

let wrapper: VueWrapper | null = null
beforeEach(() => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: FOLDER,
    alias: 'acme',
    expanded: false,
    sessions: [base('quiet'), base('unsure'), base('plain')]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  // The launched row id and its native id both name the session.
  sessions.applySessionSignal({
    harnuSessionId: 'synthetic-q',
    nativeId: 'quiet',
    noSignal: true,
    unknown: false
  })
  sessions.applySessionSignal({ harnuSessionId: 'unsure', noSignal: false, unknown: true })
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  wrapper = mount(TabStrip, {
    props: { group, tabs, active: true },
    global: { plugins: [pinia, i18n] }
  })
})
afterEach(() => wrapper?.unmount())

const tab = (id: string) => wrapper!.get(`[data-tab-id="${id}"]`)
const stateOf = (id: string): string | undefined =>
  wrapper!.get(`[data-tab-id="${id}"] [data-tab-glyph]`).attributes('data-state')

describe('a tab with no signal or an unknown state', () => {
  it('shows no signal, not idle, and says so in the tooltip', () => {
    expect(stateOf('t-1')).toBe('no-signal')
    expect(tab('t-1').attributes('title')).toContain(en.session.statusNoSignalHint)
  })

  it('shows unknown as a dashed ring, never a confident dot', () => {
    expect(stateOf('t-2')).toBe('unknown')
    expect(tab('t-2').find('[data-tab-glyph] .border-dashed').exists()).toBe(true)
    expect(tab('t-2').attributes('title')).toContain(en.session.statusUnknownHint)
  })

  it('a session with no signal set keeps its idle dot and plain title', () => {
    expect(stateOf('t-3')).toBe('idle')
    expect(tab('t-3').attributes('title')).toBe('plain')
  })

  it('uses the shared glyph while the tab owns its tooltip', () => {
    const glyph = tab('t-1').getComponent(SessionStatusDot)
    expect(glyph.props('glyph')).toBe('no-signal')
    expect(glyph.get('[data-test="session-dot-no-signal"]').attributes('title')).toBeUndefined()
    expect(tab('t-1').attributes('title')).toContain(en.session.statusNoSignalHint)
  })

  it('clearing the signal returns the tab to its state', async () => {
    useSessionsStore().applySessionSignal({
      harnuSessionId: 'synthetic-q',
      nativeId: 'quiet',
      noSignal: false,
      unknown: false
    })
    await wrapper!.vm.$nextTick()
    expect(stateOf('t-1')).toBe('idle')
  })
})
