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
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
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

/**
 * A session's tab menu stays short (design.md §6 "Tab menu"): it leaves out Open in new tab (the session is in a tab
 * already) and Roadmap board (the dots menu has it), and the two long explanations are the tooltips of their rows. The
 * session's menu in the sidebar keeps all of it. The menu always fits the window and scrolls inside itself.
 */
describe('the tab menu of a session', () => {
  function seedSession(): void {
    useSessionsStore().folders.push({
      path: FOLDER,
      alias: 'example-web',
      expanded: true,
      sessions: [
        {
          sessionId: 's1',
          projectPath: FOLDER,
          summary: 'one',
          firstPrompt: '',
          modified: '2026-10-01T00:00:00Z',
          resumable: true
        }
      ]
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
  }
  const row = (id: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[role="menu"] [data-menu-id="${id}"]`)

  it('leaves out Open in new tab; the sidebar menu keeps it; neither has Roadmap board or No flicker (T4)', async () => {
    seedSession()
    await openOn('f-1', 's1')
    expect(items()).toContain('fork')
    expect(items()).not.toContain('open-in-new-tab')
    expect(items()).not.toContain('roadmap')
    expect(items()).not.toContain('no-flicker')
    useUiStore().closeMenu()
    await nextTick()
    useUiStore().openMenu({ sessionId: 's1', x: 10, y: 10 })
    await nextTick()
    await nextTick()
    expect(items()).toContain('open-in-new-tab')
    expect(items()).not.toContain('roadmap')
    expect(items()).not.toContain('no-flicker')
  })

  it('Remote control shows no explanation; Promote shows a one-line hint and its full text as the tooltip (T4)', async () => {
    seedSession()
    expect(en.remoteControl).not.toHaveProperty('disclosure')
    const short = en.orchestrator.disclosureShort
    expect(short.length).toBeLessThanOrEqual(60)
    for (const open of [
      (): Promise<void> => openOn('f-1', 's1'),
      async (): Promise<void> => {
        useUiStore().openMenu({ sessionId: 's1', x: 10, y: 10 })
        await nextTick()
        await nextTick()
      }
    ]) {
      await open()
      const remote = row('remote-control')!
      expect(remote.hasAttribute('title')).toBe(false)
      expect(remote.textContent!.trim()).toBe(en.remoteControl.toggle)
      const promote = row('orchestrator')!
      expect(promote.getAttribute('title')).toBe(en.orchestrator.disclosure)
      expect(promote.textContent).toContain(short)
      expect(promote.textContent).not.toContain(en.orchestrator.disclosure)
      useUiStore().closeMenu()
      await nextTick()
    }
  })

  /** The rows of the open menu in order, a separator as `|`. */
  const rows = (): string[] =>
    [...document.querySelectorAll<HTMLElement>('[role="menu"] > *')].map((el) =>
      el.getAttribute('aria-hidden') === 'true' ? '|' : (el.dataset.menuId ?? '?')
    )
  const separatorsWellPlaced = (r: string[]): boolean =>
    r[0] !== '|' && r.at(-1) !== '|' && !r.some((v, i) => v === '|' && r[i + 1] === '|')

  it('a tab whose session is gone offers only the tab entries, with no stray separator', async () => {
    await openOn('f-1', 'gone-session')
    const r = rows()
    for (const id of ['rename', 'remote-control', 'orchestrator', 'archive', 'delete']) {
      expect(r).not.toContain(id)
    }
    expect(r).toContain('tab-close')
    expect(separatorsWellPlaced(r), r.join(' ')).toBe(true)
  })

  it('a session tab never shows two separators in a row or one at an end', async () => {
    seedSession()
    await openOn('f-1', 's1')
    const r = rows()
    expect(separatorsWellPlaced(r), r.join(' ')).toBe(true)
  })

  it('fits a short window: capped to it, scrolling inside, its first row on screen', async () => {
    seedSession()
    const h = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
    // The menu measures 700px tall: more than the window has.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.getAttribute('role') === 'menu' ? 700 : 0
    })
    try {
      await openOn('f-1', 's1')
      const menu = document.querySelector<HTMLElement>('[role="menu"]')!
      expect(menu.style.maxHeight).toBe('584px')
      expect(menu.style.overflowY).toBe('auto')
      expect(menu.style.top).toBe('8px')
      // A wheel inside the menu scrolls it; it does not close it.
      menu.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }))
      await nextTick()
      expect(useUiStore().menu.open).toBe(true)
      document.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }))
      await nextTick()
      expect(useUiStore().menu.open).toBe(false)
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: h })
      vi.restoreAllMocks()
    }
  })

  it('measures its own size, not the size the opening animation scales it to', async () => {
    seedSession()
    const h = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 })
    const real = Element.prototype.getBoundingClientRect
    // Mid-animation the menu is drawn at 0.96 of its 484px: the box would say it still fits under y = 15.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element
    ) {
      if (this.getAttribute('role') === 'menu')
        return { left: 10, top: 15, right: 240, bottom: 480, width: 230, height: 465 } as DOMRect
      return real.call(this)
    })
    const size = (prop: 'offsetHeight' | 'offsetWidth', v: number) =>
      vi.spyOn(HTMLElement.prototype, prop, 'get').mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('role') === 'menu' ? v : 0
      })
    size('offsetHeight', 484)
    size('offsetWidth', 240)
    try {
      useUiStore().openTabMenu({
        folder: FOLDER,
        groupId: 'g-1',
        tabId: 'f-1',
        sessionId: 's1',
        x: 10,
        y: 15
      })
      await nextTick()
      await nextTick()
      await nextTick()
      const menu = document.querySelector<HTMLElement>('[role="menu"]')!
      // 484px from the top margin ends 8px above the window's bottom.
      expect(menu.style.top).toBe('8px')
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: h })
      vi.restoreAllMocks()
    }
  })
})
