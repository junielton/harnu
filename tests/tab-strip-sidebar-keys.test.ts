// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import { resetScopesForTests, useShortcuts } from '../src/renderer/src/composables/useShortcuts'
import { notInTextEntry } from '../src/renderer/src/lib/text-entry'
import type { Tab, TabGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-5 (delta 2): a key a focused control of the tab strip uses for itself never reaches the sidebar's
 * shortcuts. The real window listener (`useMagicKeys` through `useShortcuts`) runs with the sidebar's keyboard-cursor
 * bindings as App.vue registers them, beside the real strip; the key presses are real DOM events. With the focus on
 * nothing, the same keys still drive the sidebar.
 */

const tabs: Record<string, Tab> = {
  't-1': { id: 't-1', kind: 'session', target: 's1' },
  't-2': { id: 't-2', kind: 'session', target: 's2' }
}
const group: TabGroup = {
  id: 'g-1',
  tabOrder: ['t-1', 't-2'],
  activeTabId: 't-1',
  recentTabIds: ['t-1']
}

/** The sidebar keys and their bindings, as App.vue registers them (default chords). */
const SIDEBAR = {
  'sidebar.cursor.down': 'ArrowDown',
  'sidebar.cursor.up': 'ArrowUp',
  'sidebar.cursor.right': 'ArrowRight',
  'sidebar.cursor.left': 'ArrowLeft',
  'sidebar.cursor.activate': 'Enter'
} as const

let wrapper: VueWrapper | null = null
let fired: string[] = []

// One window listener for the whole file, as in the app (a remount would leave useShortcuts' module state behind).
beforeAll(() => {
  resetScopesForTests()
  setActivePinia(createPinia())
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  const Harness = defineComponent({
    setup() {
      useShortcuts(
        Object.entries(SIDEBAR).map(([id, keys]) => ({
          id,
          scope: 'global' as const,
          keys,
          keysGuard: notInTextEntry,
          handler: () => void fired.push(id)
        }))
      )
      return () => h(TabStrip, { group, tabs, active: true })
    }
  })
  wrapper = mount(Harness, { attachTo: document.body, global: { plugins: [i18n] } })
})
afterAll(() => wrapper?.unmount())
beforeEach(() => {
  fired = []
})

/** One physical press: keydown on `target` (bubbling to the window), then keyup. */
async function press(target: EventTarget, key: string): Promise<void> {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true })
  )
  await nextTick()
  await nextTick()
  window.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true }))
  await nextTick()
}

const KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'] as const

describe('a focused control of the strip keeps its keys from the sidebar', () => {
  it.each([
    ['a tab', '[data-tab-id="t-1"]'],
    ['its close button', '[data-tab-id="t-1"] [data-tab-close]'],
    ['the split button', '[data-tab-split]']
  ])('%s: arrows and Enter never drive the sidebar cursor', async (_name, selector) => {
    const el = wrapper!.get(selector).element as HTMLElement
    for (const key of KEYS) {
      el.focus()
      await press(el, key)
    }
    expect(fired).toEqual([])
  })

  it('with the focus on nothing, the same keys still drive the sidebar', async () => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    for (const key of KEYS) await press(document.body, key)
    expect(fired).toEqual([
      'sidebar.cursor.left',
      'sidebar.cursor.right',
      'sidebar.cursor.up',
      'sidebar.cursor.down',
      'sidebar.cursor.activate'
    ])
  })

  it('Enter on the close button closes the tab, not opens it', async () => {
    const strip = wrapper!.findComponent(TabStrip)
    const close = wrapper!.get('[data-tab-id="t-1"] [data-tab-close]').element as HTMLElement
    close.focus()
    const before = strip.emitted('focus')?.length ?? 0
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    close.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false) // the button's own click runs
    expect(strip.emitted('focus')?.length ?? 0).toBe(before)
  })
})

vi.mock('../src/renderer/src/lib/platform', () => ({ isMac: false, macWindowControlsInset: 0 }))
