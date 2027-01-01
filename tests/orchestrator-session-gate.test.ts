// @vitest-environment jsdom
/**
 * T545 F6: "Promote to orchestrator" on a client whose gate is one session's own (Codex, whose operator
 * trusts Harnu's hook or not). The item and the badge show only while Harnu is asked before each tool
 * call of that session, and opening the menu asks the client again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import SessionMenu from '../src/renderer/src/components/SessionMenu.vue'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'

const FOLDER = '/work/example-web'
const row = (sessionId: string, provider: string) => ({
  sessionId,
  provider,
  projectPath: FOLDER,
  summary: sessionId,
  firstPrompt: '',
  fullPath: '',
  resumable: true,
  status: 'idle',
  modified: '2026-12-01T00:00:00Z'
})
const api = {
  orchestratorArm: vi.fn(async () => {}),
  orchestratorDisarm: vi.fn(async () => {}),
  orchestratorRefreshGate: vi.fn(async () => {})
}

let wrapper: VueWrapper | null = null
beforeEach(() => {
  setActivePinia(createPinia())
  for (const f of Object.values(api)) f.mockReset().mockResolvedValue(undefined)
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (own, key) => own[key as keyof typeof own] ?? vi.fn(() => Promise.resolve(undefined))
  })
  useClientsStore().infos = [
    { provider: 'claude', displayName: 'Claude Code', manifest: CLAUDE_MANIFEST_DEFAULTS },
    { provider: 'codex', displayName: 'Codex CLI', manifest: CODEX_MANIFEST_DEFAULTS }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ].map((c) => ({ ...c, experimental: true, enabled: true, cliVersion: '1' })) as any
  useSessionsStore().folders.push({
    path: FOLDER,
    alias: 'example-web',
    expanded: true,
    sessions: [row('cdx', 'codex'), row('cdx-2', 'codex'), row('cld', 'claude')]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  wrapper = mount(SessionMenu, { global: { plugins: [i18n] }, attachTo: document.body })
})
afterEach(() => wrapper?.unmount())

const gate = (on: boolean): void =>
  useSessionsStore().applySessionSignal({
    harnuSessionId: 'synthetic-1',
    nativeId: 'cdx',
    noSignal: false,
    unknown: false,
    ...(on ? { toolGate: true } : {})
  })
async function open(sessionId: string): Promise<void> {
  useUiStore().openMenu({ sessionId, x: 10, y: 10 })
  await flushPromises()
}
const promote = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="menu"] [data-menu-id="orchestrator"]')

describe('Promote to orchestrator', () => {
  it('is hidden on a Codex row until its hook is trusted, and on no other row after', async () => {
    await open('cdx')
    expect(promote()).toBeNull()
    gate(true)
    await flushPromises()
    expect(promote()).not.toBeNull()
    await open('cdx-2')
    expect(promote()).toBeNull()
    await open('cdx')
    gate(false)
    await flushPromises()
    expect(promote()).toBeNull()
  })

  it('opening the menu asks the client again; a Claude row shows the item at once', async () => {
    await open('cdx')
    expect(api.orchestratorRefreshGate).toHaveBeenCalledExactlyOnceWith('cdx')
    await open('cld')
    expect(promote()).not.toBeNull()
  })

  it('a refusal is told, and nothing says the session restarted', async () => {
    gate(true)
    api.orchestratorArm.mockRejectedValue(new Error('GUARD_NOT_ENFORCED: not trusted'))
    await open('cdx')
    promote()!.click()
    await flushPromises()
    const toasts = useUiStore().toasts
    expect(toasts.map((t) => [t.kind, t.title])).toEqual([['danger', en.orchestrator.refused]])
    expect(toasts[0].description).toBe(en.orchestrator.refusedBody)
    expect(useSessionsStore().isSessionOrchestratorOn('cdx')).toBe(false)
  })

  it('a list Harnu cannot read is told with the file, for any client (stp-13)', async () => {
    const why = '/data/armed.json: not valid JSON'
    api.orchestratorArm.mockRejectedValue(
      // As Electron hands the window an error of main.
      new Error(
        `Error invoking remote method 'orchestratorGuard:arm': Error: ARMED_LIST_UNREADABLE: ${why}`
      )
    )
    await open('cld')
    promote()!.click()
    await flushPromises()
    const [toast] = useUiStore().toasts
    expect([toast.kind, toast.title]).toEqual(['danger', en.orchestrator.unreadable])
    expect(toast.description).toBe(en.orchestrator.unreadableBody.replace('{why}', why))
    expect(useSessionsStore().isSessionOrchestratorOn('cld')).toBe(false)
  })
})

describe('the Orchestrator badge', () => {
  it('shows on a Codex session only while the guard holds it', async () => {
    const sessions = useSessionsStore()
    gate(true)
    await sessions.toggleOrchestrator('cdx', true)
    await sessions.toggleOrchestrator('cld', true)
    expect(sessions.isSessionOrchestratorOn('cdx')).toBe(true)
    gate(false)
    expect(sessions.isSessionOrchestratorOn('cdx')).toBe(false)
    expect(sessions.isSessionOrchestratorOn('cld')).toBe(true)
    gate(true)
    expect(sessions.isSessionOrchestratorOn('cdx')).toBe(true)
  })
})
