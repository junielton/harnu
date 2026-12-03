// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import type { Tab, TabGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-5: the strip is a `tablist` with one tab in the Tab order (the active one), so the arrow keys must
 * walk the others (the WAI-ARIA tabs pattern, automatic activation). Left and Right move to the previous and next tab
 * and wrap; Home and End go to the first and last. The tab reached is shown and takes the focus.
 */

const tabs: Record<string, Tab> = {
  't-1': { id: 't-1', kind: 'session', target: 's1' },
  't-2': { id: 't-2', kind: 'session', target: 's2' },
  't-3': { id: 't-3', kind: 'session', target: 's3' }
}
const groupAt = (active: string): TabGroup => ({
  id: 'g-1',
  tabOrder: ['t-1', 't-2', 't-3'],
  activeTabId: active,
  recentTabIds: [active]
})

const wrappers: VueWrapper[] = []
function strip(active: string): VueWrapper {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  const w = mount(TabStrip, {
    props: { group: groupAt(active), tabs, active: true },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  wrappers.push(w)
  return w
}

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
})

const focused = (w: VueWrapper): string[] =>
  (w.emitted('focus') ?? []).map((args) => (args as [string])[0])

describe('the arrow keys walk the tabs of a strip', () => {
  it('Right and Left move to the next and previous tab, and wrap', async () => {
    const w = strip('t-1')
    await w.get('[data-tab-id="t-1"]').trigger('keydown', { key: 'ArrowRight' })
    await w.get('[data-tab-id="t-1"]').trigger('keydown', { key: 'ArrowLeft' })
    expect(focused(w)).toEqual(['t-2', 't-3'])
  })

  it('Home and End go to the first and the last tab', async () => {
    const w = strip('t-2')
    await w.get('[data-tab-id="t-2"]').trigger('keydown', { key: 'End' })
    await w.get('[data-tab-id="t-2"]').trigger('keydown', { key: 'Home' })
    expect(focused(w)).toEqual(['t-3', 't-1'])
  })

  it('the tab reached takes the keyboard focus once it is shown', async () => {
    const w = strip('t-1')
    ;(w.get('[data-tab-id="t-1"]').element as HTMLElement).focus()
    await w.get('[data-tab-id="t-1"]').trigger('keydown', { key: 'ArrowRight' })
    await w.setProps({ group: groupAt('t-2') })
    await nextTick()
    expect((document.activeElement as HTMLElement | null)?.dataset.tabId).toBe('t-2')
  })

  it('a key on the close button is left to the button', async () => {
    const w = strip('t-1')
    await w.get('[data-tab-id="t-1"] [data-tab-close]').trigger('keydown', { key: 'ArrowRight' })
    expect(focused(w)).toEqual([])
  })
})
