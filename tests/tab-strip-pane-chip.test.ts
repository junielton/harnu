// @vitest-environment jsdom
/**
 * Tabs shell S-6: a terminal tab carries the agent connection chip the pane header had (Disconnect included). The tab
 * keys (Enter picks, arrows walk) belong to the tab itself, never to a control inside it, and the chip's tip is not
 * cut off by the strip it now sits in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import type { Tab, TabGroup } from '../src/renderer/src/lib/tab-layout'

vi.mock('../src/renderer/src/lib/platform', () => ({ isMac: false, macWindowControlsInset: 0 }))

const FOLDER = '/work/example-web'
const tabs: Record<string, Tab> = {
  'h-agent': { id: 'h-agent', kind: 'terminal', target: FOLDER } as Tab,
  't-2': { id: 't-2', kind: 'session', target: 's2' }
}
const group: TabGroup = {
  id: 'g-1',
  tabOrder: ['h-agent', 't-2'],
  activeTabId: 'h-agent',
  recentTabIds: ['h-agent']
}

let wrapper: VueWrapper | null = null
const disconnect = vi.fn(async () => true)

beforeEach(async () => {
  disconnect.mockClear()
  ;(window as unknown as { api: unknown }).api = new Proxy(
    { agentTerminalDisconnect: disconnect },
    {
      get: (t: Record<string, unknown>, p: string) =>
        p in t ? t[p] : p.startsWith('on') ? () => () => undefined : async () => null
    }
  )
  setActivePinia(createPinia())
  const helpers = useHelpersStore()
  helpers.byWorktree = new Map([
    [
      FOLDER,
      {
        splitVisible: true,
        splitRatio: 0.5,
        panes: [
          {
            id: 'h-agent',
            type: 'shell',
            cwd: FOLDER,
            ratio: 1,
            origin: 'agent',
            terminalId: 'h-agent',
            ptyId: 'pty-1',
            ownerSessionId: 'synthetic-aaa',
            spawnedAt: 0
          } as never
        ]
      }
    ]
  ])
  wrapper = mount(TabStrip, {
    props: { group, tabs, active: true, folder: FOLDER },
    attachTo: document.body,
    global: { plugins: [i18n] }
  })
  await flushPromises()
})
afterEach(() => wrapper?.unmount())

describe('the agent chip on a terminal tab', () => {
  it('Enter on Disconnect is the button press, never a pick of the tab', async () => {
    const button = wrapper!.get('[data-tab-id="h-agent"] [data-testid="agent-disconnect"]')
      .element as HTMLElement
    button.focus()
    const before = wrapper!.emitted('focus')?.length ?? 0
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    button.dispatchEvent(ev)
    expect(ev.defaultPrevented, 'the button keeps its own Enter').toBe(false)
    expect(wrapper!.emitted('focus')?.length ?? 0, 'the tab is not picked').toBe(before)
  })

  it('arrows on a control inside the tab do not walk the strip', async () => {
    const button = wrapper!.get('[data-tab-id="h-agent"] [data-testid="agent-disconnect"]')
      .element as HTMLElement
    const before = wrapper!.emitted('focus')?.length ?? 0
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    )
    expect(wrapper!.emitted('focus')?.length ?? 0).toBe(before)
  })

  it('the tip is drawn out of the strip, so the strip does not cut it off', async () => {
    const icon = wrapper!.get('[data-tab-id="h-agent"] [data-testid="agent-icon"]')
    await icon.trigger('mouseenter')
    await nextTick()
    await nextTick()
    const tip = document.querySelector('[data-testid="agent-icon-tip"]') as HTMLElement | null
    expect(tip, 'the tip shows').not.toBeNull()
    const inStrip = !!tip!.closest('[data-tab-list]')
    const fixed = tip!.classList.contains('fixed')
    expect(inStrip && !fixed, 'the tip escapes the strip that clips its overflow').toBe(false)
  })
})

/** S-5 delta 2 holds for pane tabs: the keys a focused pane tab or a control in it uses never reach the window. */
describe('a pane tab keeps its keys from the sidebar', () => {
  it.each([
    ['the terminal tab', '[data-tab-id="h-agent"]'],
    ['its Disconnect', '[data-tab-id="h-agent"] [data-testid="agent-disconnect"]'],
    ['its close button', '[data-tab-id="h-agent"] [data-tab-close]']
  ])('%s: arrows, Home, End, Enter and Space stop in the strip', (_name, selector) => {
    const reached: string[] = []
    const onWindow = (e: KeyboardEvent): void => void reached.push(e.key)
    window.addEventListener('keydown', onWindow)
    const el = wrapper!.get(selector).element as HTMLElement
    for (const key of [
      'ArrowLeft',
      'ArrowRight',
      'ArrowUp',
      'ArrowDown',
      'Home',
      'End',
      'Enter',
      ' '
    ]) {
      el.focus()
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }
    window.removeEventListener('keydown', onWindow)
    expect(reached).toEqual([])
  })
})
