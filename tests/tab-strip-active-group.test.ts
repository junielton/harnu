// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import type { Tab, TabGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-5, design.md §6 "Tab groups": with two groups on screen, only the active group's active tab carries
 * the accent bar. The other group's active tab keeps its `--bg` fill and its place, so the eye finds the active group
 * and nothing moves when the focus crosses from one group to the other.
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

const wrappers: VueWrapper[] = []
function strip(active: boolean): VueWrapper {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  const w = mount(TabStrip, { props: { group, tabs, active }, global: { plugins: [i18n] } })
  wrappers.push(w)
  return w
}

/** The classes the strip's own style gives a `::before` (the accent bar). */
function barClasses(): string[] {
  const src = readFileSync(
    resolve(process.cwd(), 'src/renderer/src/components/TabStrip.vue'),
    'utf8'
  )
  const style = src.slice(src.indexOf('<style'))
  return [...style.matchAll(/^\.([\w-]+)::before\s*\{/gm)].map((m) => m[1]!)
}

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
})

describe('the accent bar marks the active group', () => {
  it('the active group: its active tab has the fill and the bar', () => {
    const on = strip(true).get('[data-tab-id="t-1"]')
    expect(on.classes()).toContain('bg-bg')
    expect(on.classes()).toContain('tab-bar')
  })

  it('another group: its active tab keeps the fill, without the bar', () => {
    const on = strip(false).get('[data-tab-id="t-1"]')
    expect(on.classes()).toContain('bg-bg')
    expect(on.classes()).not.toContain('tab-bar')
    // No class left on it may draw a bar either: the strip's only `::before` rules are the bar.
    const drawn = barClasses()
    expect(drawn).toEqual(['tab-bar'])
    expect(on.classes().filter((c) => drawn.includes(c))).toEqual([])
  })

  it('only the active tab ever carries the bar', () => {
    expect(strip(true).get('[data-tab-id="t-2"]').classes()).not.toContain('tab-bar')
  })

  it('the bar is drawn out of the flow, so turning it on or off moves no pixel', () => {
    const a = strip(true).get('[data-tab-id="t-1"]').classes()
    const b = strip(false).get('[data-tab-id="t-1"]').classes()
    // Every class that sets a size or a place is the same on both; only the bar differs.
    expect(a.filter((c) => c !== 'tab-bar')).toEqual(b)
  })
})
