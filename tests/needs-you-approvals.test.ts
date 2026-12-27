// @vitest-environment jsdom
/**
 * T545 stp-18: the Approval row in Needs you (design.md §6 "Needs you rows"). A Copilot or
 * Antigravity gate shows the whole call, the client · folder · session line, and Allow / Deny under
 * it. The row leaves on Allow, Deny, the timeout and the session's end alike; a click on a request
 * that already settled answers nothing and says so.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { i18n } from '@renderer/i18n'
import SidebarNeedsYou from '../src/renderer/src/components/SidebarNeedsYou.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useClientsStore } from '../src/renderer/src/stores/clients'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { ClientInfo } from '../src/shared/agent-adapter'
import type { PendingApprovalWire } from '../src/preload'

let hookRespond: ReturnType<typeof vi.fn>

function stubApi(): void {
  const none = (): (() => void) => () => {}
  ;(window as unknown as { api: unknown }).api = new Proxy(
    { hookRespond } as Record<string, unknown>,
    {
      get: (target, key: string) =>
        key in target ? target[key] : key.startsWith('on') ? none : vi.fn(async () => null)
    }
  )
}

const SCRIPT = 'npm run migrate -- --step 3 --database example_web_staging --force --yes'

const wire = (over: Partial<PendingApprovalWire> = {}): PendingApprovalWire => ({
  requestId: 'r1',
  sessionId: 'copilot:0f8fad5b-d9cb-469f-a165-70867728950e',
  provider: 'copilot',
  cwd: '/w/example-web',
  toolName: 'bash',
  toolInput: { command: SCRIPT },
  summary: `bash(${SCRIPT.slice(0, 47)}…)`,
  view: 'whole',
  createdAtMs: Date.now() - 1000,
  deadlineMs: Date.now() + 2500,
  ...over
})

async function mountDock(): Promise<VueWrapper> {
  const w = mount(SidebarNeedsYou, { global: { plugins: [i18n] } })
  useLayoutStore().needsYouOpen = true
  await flushPromises()
  return w
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  hookRespond = vi.fn(async () => ({ ok: true }))
  stubApi()
  useClientsStore().infos = [{ provider: 'copilot', displayName: 'Copilot CLI' } as ClientInfo]
})

describe('the Approval row', () => {
  it('shows the whole call, the client line, and Allow and Deny under it', async () => {
    const w = await mountDock()
    useSessionsStore().addPendingApproval(wire())
    await nextTick()
    const command = w.get('[data-approval-command]')
    expect(command.text()).toBe(`bash(${SCRIPT})`)
    expect(command.classes().join(' ')).not.toMatch(/line-clamp|truncate|ellipsis/)
    expect(w.get('[data-approval-context]').text()).toContain('Copilot CLI')
    const actions = w.get('[data-approval-actions]')
    expect(actions.findAll('button').map((b) => b.text())).toEqual(['Allow', 'Deny'])
    for (const b of actions.findAll('button')) expect(b.attributes('aria-label')).toContain(SCRIPT)
    expect(useSessionsStore().inboxCount).toBe(1)
  })

  it('Allow answers allow and the row leaves; Deny answers deny', async () => {
    const w = await mountDock()
    const store = useSessionsStore()
    store.addPendingApproval(wire())
    await nextTick()
    await w.get('[data-approval-actions]').findAll('button')[0].trigger('click')
    expect(hookRespond).toHaveBeenCalledWith('r1', 'allow')
    await nextTick()
    expect(w.find('[data-approval-command]').exists()).toBe(false)

    store.addPendingApproval(wire({ requestId: 'r2' }))
    await nextTick()
    await w.get('[data-approval-actions]').findAll('button')[1].trigger('click')
    expect(hookRespond).toHaveBeenLastCalledWith('r2', 'deny')
    await nextTick()
    expect(store.pendingApprovalCount).toBe(0)
  })

  it('a timed-out or cancelled request leaves Needs you', async () => {
    const w = await mountDock()
    const store = useSessionsStore()
    store.addPendingApproval(wire())
    store.addPendingApproval(wire({ requestId: 'r2' }))
    await nextTick()
    store.removePendingApproval('r1') // `hook:approval:resolved { by: 'timeout' }`
    store.removePendingApproval('r2') // `hook:approval:resolved { by: 'cancelled' }`
    await nextTick()
    expect(w.find('[data-approval-command]').exists()).toBe(false)
    expect(store.inboxCount).toBe(0)
  })

  it('a late click answers nothing and says the request already timed out', async () => {
    hookRespond = vi.fn(async () => ({ ok: false }))
    stubApi()
    const w = await mountDock()
    useSessionsStore().addPendingApproval(wire())
    await nextTick()
    await w.get('[data-approval-actions]').findAll('button')[0].trigger('click')
    await flushPromises()
    expect(useUiStore().toasts.map((t) => t.title)).toContain(
      'That request already timed out. The client asked in its own prompt.'
    )
  })
})
