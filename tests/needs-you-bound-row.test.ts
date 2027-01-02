// @vitest-environment jsdom
/**
 * T545 F5: a client's request names the row it came to and the client's own session, while the row still
 * has the id Harnu started it under. Needs you shows one row for it, named and openable as any other.
 * What main sends across the change of id: `approval-row-rekey.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import SidebarNeedsYou from '../src/renderer/src/components/SidebarNeedsYou.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import type { PendingApprovalWire } from '../src/preload'

const FOLDER = '/work/example-web'
const ROW = 'synthetic-0f8fad5b-d9cb-469f-a165-70867728950e'
const THREAD = '0f8fad5b-d9cb-469f-a165-000000000001'

const wire: PendingApprovalWire = {
  requestId: 'r1',
  sessionId: ROW,
  address: `codex:${THREAD}`,
  provider: 'codex',
  cwd: FOLDER,
  sessionCwd: FOLDER,
  toolName: 'shell',
  toolInput: { command: 'ls', cwd: FOLDER },
  summary: 'shell(ls)',
  view: 'whole',
  createdAtMs: 1,
  deadlineMs: null
}

let store: ReturnType<typeof useSessionsStore>
let w: VueWrapper

beforeEach(async () => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null)) }
  )
  store = useSessionsStore()
  store.folders.push({
    path: FOLDER,
    alias: 'example-web',
    expanded: true,
    sessions: [
      {
        sessionId: ROW,
        synthetic: true,
        provider: 'codex',
        projectPath: FOLDER,
        summary: '',
        firstPrompt: '',
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        status: 'idle',
        resumable: true,
        taskState: 'needs-input',
        boundNativeId: THREAD,
        idFromClient: true
      } as unknown as Session
    ]
  } as never)
  useLayoutStore().needsYouOpen = true
  w = mount(SidebarNeedsYou, { global: { plugins: [i18n] } })
  await flushPromises()
})

describe('an approval of a row its client has not listed yet', () => {
  it('replaces the row’s question: one session is never two rows', async () => {
    expect(w.findAll('[data-needs-you-question]')).toHaveLength(1)
    store.addPendingApproval(wire)
    await flushPromises()
    expect(w.findAll('[data-needs-you-question]')).toHaveLength(0)
    expect(w.findAll('[data-approval-command]')).toHaveLength(1)
    expect(store.inboxCount).toBe(1)
  })

  it('names the folder and the session, and opens it', async () => {
    store.addPendingApproval(wire)
    await flushPromises()
    const context = w.get('[data-approval-context]').text()
    expect(context).toContain('example-web')
    expect(context).toContain('New session')
    expect(w.get('[data-needs-you-row]').attributes('data-needs-you-row')).toBe(ROW)
    await w.get('[data-needs-you-row] button').trigger('click')
    expect(store.selectedId).toBe(ROW)
  })

  it('names the row still when it is known under another id by now', async () => {
    store.addPendingApproval({ ...wire, sessionId: 'synthetic-gone' })
    await flushPromises()
    expect(w.get('[data-needs-you-row]').attributes('data-needs-you-row')).toBe(ROW)
    expect(w.findAll('[data-needs-you-question]')).toHaveLength(0)
  })

  it('names the row when the page has not heard yet which session it runs', async () => {
    store.addPendingApproval({ ...wire, address: 'codex:not-heard-of' })
    await flushPromises()
    expect(w.get('[data-needs-you-row]').attributes('data-needs-you-row')).toBe(ROW)
  })

  it('of a session with no row here still shows', async () => {
    store.addPendingApproval({ ...wire, sessionId: 'other', address: 'codex:other' })
    await flushPromises()
    expect(w.findAll('[data-approval-command]')).toHaveLength(1)
    expect(w.findAll('[data-needs-you-question]')).toHaveLength(1)
  })
})
