// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import type { Tab, TabGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-5 (delta 1): a tab shows the same state as its session's sidebar row. A parked session shows the
 * moon, not the working dot it had before it was parked; a session with no local transcript shows the cloud.
 */

const FOLDER = '/work/acme'
const base = (id: string, extra: Record<string, unknown>) => ({
  sessionId: id,
  projectPath: FOLDER,
  summary: id,
  firstPrompt: id,
  fullPath: `/home/u/.claude/projects/-work-acme/${id}.jsonl`,
  resumable: true,
  modified: new Date().toISOString(),
  ...extra
})

const tabs: Record<string, Tab> = {
  't-1': { id: 't-1', kind: 'session', target: 'parked' },
  't-2': { id: 't-2', kind: 'session', target: 'cloud' },
  't-3': { id: 't-3', kind: 'session', target: 'failing' }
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
    sessions: [
      // Working when it was parked: the hook state outlives the process.
      base('parked', { hibernated: true, taskState: 'working', status: 'active' }),
      base('cloud', { resumable: false, taskState: 'working', status: 'active' }),
      base('failing', { taskState: 'failed' })
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  wrapper = mount(TabStrip, {
    props: { group, tabs, active: true },
    global: { plugins: [pinia, i18n] }
  })
})
afterEach(() => wrapper?.unmount())

const stateOf = (tabId: string): string | undefined =>
  wrapper!.get(`[data-tab-id="${tabId}"] [data-tab-glyph]`).attributes('data-state')

describe('a tab shows what its sidebar row shows', () => {
  it('a parked session shows the moon, not its last working dot', () => {
    expect(stateOf('t-1')).toBe('parked')
  })

  it('a session with no local transcript shows the cloud', () => {
    expect(stateOf('t-2')).toBe('cloud')
  })

  it('every other state is the row dot', () => {
    expect(stateOf('t-3')).toBe('failed')
  })
})
