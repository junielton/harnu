// @vitest-environment jsdom
/**
 * T545 D4 (design.md §6 "Client icon"): a session on another client draws a `bot` icon in the
 * trailing slot, titled "{client} · Experimental"; a Claude Code row is unchanged.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import SidebarFolder from '../src/renderer/src/components/SidebarFolder.vue'
import type { Folder, Session } from '../src/renderer/src/stores/sessions'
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
})
