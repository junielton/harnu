// @vitest-environment jsdom
/**
 * One gesture answers one parked agent confirm (design.md §6 "MCP control-server confirm"). An answered
 * row leaves at once and the next one takes its place under the pointer, where the second click of a
 * double click lands.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { i18n } from '@renderer/i18n'
import SidebarNeedsYou from '../src/renderer/src/components/SidebarNeedsYou.vue'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

const mcpConfirmRespond = vi.fn(async () => undefined)
let w: VueWrapper

const buttons = (which: 'Allow' | 'Deny') => w.findAll('button').filter((b) => b.text() === which)

beforeEach(async () => {
  mcpConfirmRespond.mockClear()
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    {
      get: (_t, key: string) => {
        if (key === 'mcpConfirmRespond') return mcpConfirmRespond
        return key.startsWith('on') ? () => () => {} : vi.fn(async () => null)
      }
    }
  )
  useLayoutStore().needsYouOpen = true
  w = mount(SidebarNeedsYou, { global: { plugins: [i18n] } })
  useSessionsStore().parkedConfirms = new Map(
    ['A', 'B', 'C'].map((id, i) => [
      id,
      {
        id,
        prompt: `do ${id}`,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: [],
        deadline: Date.now() + 60_000 * (i + 1),
        mode: 'parked' as const
      }
    ])
  )
  await nextTick()
  for (const head of w.findAll('button[aria-expanded="false"]')) await head.trigger('click')
  expect(buttons('Allow')).toHaveLength(3)
})

/** A click on the first confirm's button, as the browser counts it: 0 for a key, 2 for a second click. */
const click = (which: 'Allow' | 'Deny', detail: number): Promise<void> =>
  buttons(which)[0].trigger('click', { detail })
const answered = (): unknown[] => mcpConfirmRespond.mock.calls.map((c: unknown[]) => c.slice(0, 2))

describe.each([
  ['Allow', 'allow'],
  ['Deny', 'deny']
] as const)('%s', (label, verdict) => {
  it('a double click answers the row it began on, and not the next', async () => {
    await click(label, 1)
    await click(label, 2)
    await click(label, 3)
    expect(answered()).toEqual([['A', verdict]])
  })

  it('a double click that began elsewhere answers nothing', async () => {
    await click(label, 2)
    expect(answered()).toEqual([])
  })

  it('answers each row of its own click, and from the keyboard', async () => {
    await click(label, 1)
    await click(label, 1)
    await click(label, 0)
    expect(answered()).toEqual([
      ['A', verdict],
      ['B', verdict],
      ['C', verdict]
    ])
  })
})
