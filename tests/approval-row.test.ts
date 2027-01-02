// @vitest-environment jsdom
/**
 * T545 F2: an Approval row shows only the answers its client takes (design.md §6 "Needs you rows").
 * A hook row names none and keeps both buttons; the body always opens the session.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import ApprovalRow from '../src/renderer/src/components/ApprovalRow.vue'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

const ALLOW = '[aria-label="Allow shell(ls) in example-web"]'
const DENY = '[aria-label="Deny shell(ls) in example-web"]'
const OPEN = '[aria-label="Open the session for shell(ls)"]'

function mountRow(answers?: Array<'allow' | 'deny'>): VueWrapper {
  return mount(ApprovalRow, {
    global: { plugins: [i18n] },
    props: {
      approval: {
        requestId: 'r1',
        sessionId: 'fake-server:t-1',
        provider: 'fake-server',
        cwd: '/w',
        toolName: 'shell',
        toolInput: { command: 'ls' },
        summary: 'shell(ls)',
        view: 'whole',
        createdAtMs: 1,
        deadlineMs: null,
        folderAlias: 'example-web',
        sessionSummary: 'do the thing',
        ...(answers ? { answers } : {})
      }
    }
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null)) }
  )
})

describe('ApprovalRow answers', () => {
  it('shows only Deny when the client takes no allow-once', () => {
    const w = mountRow(['deny'])
    expect(w.find(ALLOW).exists()).toBe(false)
    expect(w.find(DENY).exists()).toBe(true)
  })

  it('shows only Allow when the client takes no deny', () => {
    const w = mountRow(['allow'])
    expect(w.find(ALLOW).exists()).toBe(true)
    expect(w.find(DENY).exists()).toBe(false)
  })

  it('shows neither when the client takes none, and the body still opens the session', async () => {
    const w = mountRow([])
    expect(w.find('[data-approval-actions]').exists()).toBe(false)
    const select = vi
      .spyOn(useSessionsStore(), 'select')
      .mockImplementation(() => undefined as never)
    await w.get(OPEN).trigger('click')
    expect(select).toHaveBeenCalledWith('fake-server:t-1')
  })

  it('shows both on a row that names no answers', () => {
    const w = mountRow()
    expect(w.find(ALLOW).exists()).toBe(true)
    expect(w.find(DENY).exists()).toBe(true)
  })
})
