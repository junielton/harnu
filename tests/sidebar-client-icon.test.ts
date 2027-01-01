// @vitest-environment jsdom
/**
 * T545 D4 (design.md §6 "Client icon"): a session on another client draws a `bot` icon in the
 * trailing slot, titled "{client} · Experimental"; a Claude Code row is unchanged.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import SidebarFolder from '../src/renderer/src/components/SidebarFolder.vue'
import en from '../src/renderer/src/i18n/en.json'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import type { ClientInfo } from '../src/shared/agent-adapter'
import { COPILOT_MANIFEST_DEFAULTS } from '../src/main/providers/copilot/adapter'

const COPILOT: ClientInfo = {
  provider: 'copilot',
  displayName: 'Copilot CLI',
  installCommand: null,
  resumeCommand: null,
  experimental: true,
  enabled: true,
  enabledAfterRestart: true,
  installed: true,
  cliVersion: '1.0.124',
  manifest: { ...structuredClone(COPILOT_MANIFEST_DEFAULTS), cliVersion: '1.0.124' }
}

function session(sessionId: string, provider?: string): Session {
  const now = new Date().toISOString()
  return {
    sessionId,
    summary: sessionId,
    firstPrompt: '',
    created: now,
    modified: now,
    status: 'idle',
    isSidechain: false,
    resumable: true,
    bridged: false,
    synthetic: false,
    isShellTerminal: false,
    ...(provider ? { provider } : {})
  } as Session
}

describe('sidebar client icon', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useClientsStore().infos = [COPILOT]
  })

  it('a Copilot row carries the icon with its tooltip; a Claude row has none', () => {
    const claude = session('aaaa0000-0000-4000-8000-000000000001')
    const copilot = session('bbbb0000-0000-4000-8000-000000000002', 'copilot')
    const folder = {
      path: '/work/Demo',
      alias: 'Demo',
      gitBranch: '',
      sessions: [claude, copilot],
      expanded: true
    } as Folder
    const w = mount(SidebarFolder, { props: { folder }, global: { plugins: [i18n] } })
    const row = (id: string) => w.get(`[data-session-row][data-session-id="${id}"]`)
    expect(row(claude.sessionId).find('[data-client-icon]').exists()).toBe(false)
    const icon = row(copilot.sessionId).get('[data-client-icon]')
    expect(icon.attributes('title')).toBe('Copilot CLI · Experimental')
    expect(icon.attributes('aria-label')).toBe('Copilot CLI · Experimental')
    w.unmount()
  })

  it('a promoted row shows the crown in its place, which names the client too (T545 F6)', async () => {
    const one = session('cccc0000-0000-4000-8000-000000000003', 'copilot')
    const folder = {
      path: '/work/Demo',
      alias: 'Demo',
      gitBranch: '',
      sessions: [one],
      expanded: true
    } as Folder
    const store = useSessionsStore()
    store.folders.push(folder)
    store.orchestratorSessionIds = new Set([one.sessionId])
    const w = mount(SidebarFolder, { props: { folder }, global: { plugins: [i18n] } })
    const row = w.get(`[data-session-row][data-session-id="${one.sessionId}"]`)
    const crown = `[title="${i18n.global.t('sidebar.orchestratorBadge')} · Copilot CLI · Experimental"]`
    // Armed, but nothing holds the session to it: no crown.
    expect(row.find('[data-client-icon]').exists()).toBe(true)
    expect(row.find(crown).exists()).toBe(false)
    store.applySessionSignal({
      harnuSessionId: 'synthetic-1',
      nativeId: one.sessionId,
      noSignal: false,
      unknown: false,
      toolGate: true
    })
    await nextTick()
    expect(row.find('[data-client-icon]').exists()).toBe(false)
    expect(row.get(crown).attributes('aria-label')).toContain('Copilot CLI')
    w.unmount()
  })

  it('a session a model answers for warns in that slot, and goes back (stp-10)', async () => {
    const copilot = session('bbbb0000-0000-4000-8000-000000000002', 'copilot')
    const folder = {
      path: '/work/Demo',
      alias: 'Demo',
      gitBranch: '',
      sessions: [copilot],
      expanded: true
    } as Folder
    const signal = { harnuSessionId: copilot.sessionId, noSignal: false, unknown: false }
    useSessionsStore().applySessionSignal({ ...signal, modelAnswers: true })
    const w = mount(SidebarFolder, { props: { folder }, global: { plugins: [i18n] } })
    const icon = w.get('[data-session-warning]')
    const said = `Copilot CLI · Experimental · ${en.sessionLimits.modelAnswers}`
    expect(icon.attributes('title')).toBe(said)
    expect(icon.attributes('aria-label')).toBe(said)
    expect(w.find('[data-client-icon]').exists()).toBe(false)
    useSessionsStore().applySessionSignal(signal)
    await w.vm.$nextTick()
    expect(w.find('[data-session-warning]').exists()).toBe(false)
    expect(w.find('[data-client-icon]').exists()).toBe(true)
    // Read-only, and a model that is meant to answer, are facts for the hover card: the row warns of nothing.
    useSessionsStore().applySessionSignal({ ...signal, readOnly: true, autoMode: true })
    await w.vm.$nextTick()
    expect(w.find('[data-session-warning]').exists()).toBe(false)
    w.unmount()
  })

  it('a promoted row that warns shows the warning, which names the role and the client (stp-10)', async () => {
    const one = session('dddd0000-0000-4000-8000-000000000004', 'copilot')
    const folder = {
      path: '/work/Demo',
      alias: 'Demo',
      gitBranch: '',
      sessions: [one],
      expanded: true
    } as Folder
    const store = useSessionsStore()
    store.folders.push(folder)
    store.orchestratorSessionIds = new Set([one.sessionId])
    const signal = {
      harnuSessionId: one.sessionId,
      noSignal: false,
      unknown: false,
      toolGate: true
    }
    store.applySessionSignal({ ...signal, modelAnswers: true })
    const w = mount(SidebarFolder, { props: { folder }, global: { plugins: [i18n] } })
    const crown = `${en.sidebar.orchestratorBadge} · Copilot CLI · Experimental`
    expect(w.get('[data-session-warning]').attributes('title')).toBe(
      `${crown} · ${en.sessionLimits.modelAnswers}`
    )
    expect(w.find(`[title="${crown}"]`).exists()).toBe(false)
    store.applySessionSignal(signal)
    await nextTick()
    expect(w.find('[data-session-warning]').exists()).toBe(false)
    expect(w.find(`[title="${crown}"]`).exists()).toBe(true)
    w.unmount()
  })
})
