// @vitest-environment jsdom
/**
 * One gesture answers one approval row (design.md §6 "Needs you rows"). An answered row leaves at once
 * and the next one takes its place under the pointer, where the second click of a double click lands.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { i18n } from '@renderer/i18n'
import SidebarNeedsYou from '../src/renderer/src/components/SidebarNeedsYou.vue'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

const hookRespond = vi.fn(async () => ({ ok: true }))
let w: VueWrapper

beforeEach(async () => {
  hookRespond.mockClear()
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    {
      get: (_t, key: string) => {
        if (key === 'hookRespond') return hookRespond
        return key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
      }
    }
  )
  useLayoutStore().needsYouOpen = true
  w = mount(SidebarNeedsYou, { global: { plugins: [i18n] } })
  for (const [i, id] of ['A', 'B', 'C'].entries()) {
    useSessionsStore().addPendingApproval({
      requestId: id,
      sessionId: 'codex:t',
      provider: 'codex',
      cwd: '/w',
      sessionCwd: '/w',
      toolName: 'shell',
      toolInput: { command: `touch ${id}`, cwd: '/w' },
      summary: '',
      view: 'whole',
      createdAtMs: i + 1,
      deadlineMs: null,
      answers: ['allow', 'deny']
    })
  }
  await nextTick()
})

/** A click on the first row's button, as the browser counts it: 0 for a key, 2 for a second click. */
const click = async (which: 'Allow' | 'Deny', detail: number): Promise<void> => {
  const row = w.findAll('[data-needs-you-row]')[0]
  const button = row.findAll('[data-approval-actions] button').find((b) => b.text() === which)
  await button!.trigger('click', { detail })
}

describe.each([
  ['Allow', 'allow'],
  ['Deny', 'deny']
] as const)('%s', (label, decision) => {
  it('a double click answers the row it began on, and not the next', async () => {
    await click(label, 1)
    await click(label, 2)
    await click(label, 3)
    expect(hookRespond.mock.calls).toEqual([['A', decision]])
  })

  it('a double click that began elsewhere answers nothing', async () => {
    await click(label, 2)
    expect(hookRespond).not.toHaveBeenCalled()
  })

  it('answers each row of its own click, and from the keyboard', async () => {
    await click(label, 1)
    await click(label, 1)
    await click(label, 0)
    expect(hookRespond.mock.calls).toEqual([
      ['A', decision],
      ['B', decision],
      ['C', decision]
    ])
  })
})
