// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { nextTick } from 'vue'
import en from '../src/renderer/src/i18n/en.json'
import SessionMenu from '../src/renderer/src/components/SessionMenu.vue'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { createLayout, openTab, type TabLayout } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-11 (design.md §6 "Tab menu"): a right click on a tab opens the menu of that tab. Close and Close others
 * act on the tab and its group, Split right and Split down put the tab in a new group beside or below, and Expand to
 * window, beside them, is the old helper-pane entry with the same words and the same setting. A session's tab adds the
 * session's own actions under these; any other tab has none of them.
 */

const FOLDER = '/work/example-web'

function layout(): TabLayout {
  let l = createLayout()
  l = openTab(l, { id: 'f-1', kind: 'file', target: '/work/example-web/a.md' })
  l = openTab(l, { id: 'f-2', kind: 'file', target: '/work/example-web/b.md' })
  l = openTab(l, { id: 'f-3', kind: 'file', target: '/work/example-web/c.md' })
  return l
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: () => vi.fn(() => Promise.resolve(undefined)) }
  )
  document.body.innerHTML = ''
  // A group 1200 by 600 on screen: room to split both ways.
  const group = document.createElement('section')
  group.dataset.groupId = 'g-1'
  group.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 1200, bottom: 600, width: 1200, height: 600, x: 0, y: 0 }) as DOMRect
  const root = document.createElement('div')
  root.setAttribute('data-tab-layout', '')
  root.dataset.folder = FOLDER
  root.appendChild(group)
  document.body.appendChild(root)
  useTabsStore().layouts[FOLDER] = layout()
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  wrapper = mount(SessionMenu, { global: { plugins: [i18n] }, attachTo: document.body })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

async function openOn(tabId: string, sessionId: string | null = null): Promise<void> {
  useUiStore().openTabMenu({ folder: FOLDER, groupId: 'g-1', tabId, sessionId, x: 10, y: 10 })
  await nextTick()
  await nextTick()
}

const items = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')].map(
    (el) => el.dataset.menuId ?? ''
  )

async function pick(id: string): Promise<void> {
  document.querySelector<HTMLElement>(`[role="menu"] [data-menu-id="${id}"]`)!.click()
  await nextTick()
}

describe('the tab menu', () => {
  it('lists the tab entries, and no session entry on a file tab', async () => {
    await openOn('f-2')
    expect(items()).toEqual([
      'tab-close',
      'tab-close-others',
      'tab-split-right',
      'tab-split-down',
      'tab-expand'
    ])
    const label = document.querySelector('[data-menu-id="tab-expand"]')!.textContent
    expect(label).toContain(en.helperPane.expand)
  })

  it('Close others keeps only the tab in its group', async () => {
    await openOn('f-2')
    await pick('tab-close-others')
    expect(useTabsStore().layoutOf(FOLDER).groups['g-1']!.tabOrder).toEqual(['f-2'])
    expect(useUiStore().menu.open).toBe(false)
  })

  it('Close closes that tab, not the one shown', async () => {
    await openOn('f-1')
    await pick('tab-close')
    const g = useTabsStore().layoutOf(FOLDER).groups['g-1']!
    expect(g.tabOrder).toEqual(['f-2', 'f-3'])
    expect(g.activeTabId).toBe('f-3')
  })

  it('Split right puts that tab in a new group on the right', async () => {
    await openOn('f-1')
    await pick('tab-split-right')
    const l = useTabsStore().layoutOf(FOLDER)
    expect(l.root).toMatchObject({ type: 'split', direction: 'row' })
    expect(l.groups[l.activeGroupId]!.tabOrder).toEqual(['f-1'])
  })

  it('Expand to window expands the tab group and reads Exit expanded view after', async () => {
    await openOn('f-3')
    await pick('tab-expand')
    expect(useTabsStore().expandedGroupOf(FOLDER)).toBe('g-1')
    await openOn('f-3')
    expect(document.querySelector('[data-menu-id="tab-expand"]')!.textContent).toContain(
      en.helperPane.exitExpand
    )
  })

  it('hides Close others when the tab is alone in its group', async () => {
    useTabsStore().layouts[FOLDER] = openTab(createLayout(), {
      id: 'f-1',
      kind: 'file',
      target: '/x'
    })
    await openOn('f-1')
    expect(items()).not.toContain('tab-close-others')
  })
})
