// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { readFileSync } from 'node:fs'
import { i18n } from '../src/renderer/src/i18n'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import type { Tab, TabGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-10: a strip menu stays mounted under a takeover (the layout is kept, only hidden), so a menu left open
 * when its strip gets covered would float over the takeover and act on a strip nobody sees. It closes instead.
 */

const tabs: Record<string, Tab> = { 't-1': { id: 't-1', kind: 'session', target: 's1' } }
const group: TabGroup = { id: 'g-1', tabOrder: ['t-1'], activeTabId: 't-1', recentTabIds: ['t-1'] }

let wrapper: VueWrapper | null = null
beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null)) }
  )
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('a strip menu whose strip gets covered', () => {
  for (const kind of ['new', 'views']) {
    it(`closes (${kind})`, async () => {
      wrapper = mount(TabStrip, {
        props: { group, tabs, active: true, folder: '/work/example-web', covered: false },
        global: { plugins: [i18n] },
        attachTo: document.body
      })
      const trigger = wrapper.get(`[data-strip-menu-trigger="${kind}"]`)
      await trigger.trigger('mousedown')
      await trigger.trigger('click')
      await flushPromises()
      expect(document.querySelector(`[data-strip-menu="${kind}"]`)).not.toBeNull()
      await wrapper.setProps({ covered: true })
      await flushPromises()
      expect(document.querySelector(`[data-strip-menu="${kind}"]`)).toBeNull()
    })
  }

  it('is told by its group when it is covered', () => {
    const group = readFileSync('src/renderer/src/components/TabGroup.vue', 'utf8')
    expect(group).toMatch(/<TabStrip[^>]*:covered="covered"/s)
  })
})
