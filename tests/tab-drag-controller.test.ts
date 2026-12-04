// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import {
  createLayout,
  openTab,
  splitGroup,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import { startTabPress, tabDrag } from '../src/renderer/src/composables/useTabDrag'
import { holdPageFreeze } from '../src/renderer/src/lib/page-freeze'
import TabDropOverlay from '../src/renderer/src/components/TabDropOverlay.vue'

/**
 * Tabs shell S-11 (AC-39, AC-40): the drag controller over a measured page. A press that travels less than the
 * activation distance is the click it always was; a drag draws its landing place before the drop and nothing after;
 * every way a drag ends — a drop, Esc, the window losing the focus, a release outside the window, the layout going
 * away — thaws the browser pages exactly once and leaves the layout as it was unless it dropped.
 *
 * The page is built by hand: two groups side by side, each with a strip, a tab list, its tabs and a body, with the
 * rectangles a 1200x600 window would give them.
 */

const FOLDER = '/work/example-web'

type Box = { left: number; top: number; width: number; height: number }

function el(tag: string, attrs: Record<string, string>, box: Box, parent: Element): HTMLElement {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  e.getBoundingClientRect = () =>
    ({
      ...box,
      x: box.left,
      y: box.top,
      right: box.left + box.width,
      bottom: box.top + box.height,
      toJSON: () => ({})
    }) as DOMRect
  parent.appendChild(e)
  return e
}

/** g-1 (x 0..600) holds a, b, c; g-2 (x 600..1200) holds d. */
function layout(): TabLayout {
  let l = createLayout()
  for (const id of ['a', 'b', 'c', 'd']) l = openTab(l, { id, kind: 'file', target: `/f/${id}` })
  return splitGroup(l, 'g-1', 'row', { tabId: 'd' })
}

function page(): void {
  document.body.innerHTML = ''
  const root = el(
    'div',
    { 'data-tab-layout': '', 'data-folder': FOLDER },
    { left: 0, top: 0, width: 1200, height: 600 },
    document.body
  )
  const group = (id: string, x: number, tabIds: string[]): void => {
    const g = el(
      'section',
      { 'data-group-id': id },
      { left: x, top: 0, width: 600, height: 600 },
      root
    )
    const strip = el(
      'div',
      { 'data-dsqa-part': 'tab-strip' },
      { left: x, top: 0, width: 600, height: 30 },
      g
    )
    const list = el(
      'div',
      { 'data-tab-list': '' },
      { left: x, top: 0, width: 400, height: 30 },
      strip
    )
    tabIds.forEach((tabId, i) =>
      el(
        'div',
        { 'data-tab': '', 'data-tab-id': tabId },
        { left: x + i * 100, top: 0, width: 100, height: 30 },
        list
      )
    )
    el('div', { 'data-tab-body': '' }, { left: x, top: 30, width: 600, height: 570 }, g)
  }
  group('g-1', 0, ['a', 'b', 'c'])
  group('g-2', 600, ['d'])
}

const api = {
  tabLayoutsSet: vi.fn(),
  browserDrag: vi.fn()
}

let overlay: VueWrapper | null = null

beforeEach(async () => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = api
  api.tabLayoutsSet.mockClear()
  api.browserDrag.mockClear()
  Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
  const tabs = useTabsStore()
  tabs.layouts[FOLDER] = layout()
  page()
  overlay = mount(TabDropOverlay, { props: { folder: FOLDER }, attachTo: document.body })
  await nextTick()
})

afterEach(() => {
  overlay?.unmount()
  overlay = null
})

const mouse = (type: string, x: number, y: number, buttons = 1): void => {
  window.dispatchEvent(
    new MouseEvent(type, { clientX: x, clientY: y, buttons, button: 0, bubbles: true })
  )
}

/** Press on tab `tabId` of `groupId` at (x, y). */
function pressAt(tabId: string, groupId: string, x: number, y: number): void {
  const ev = new MouseEvent('mousedown', { clientX: x, clientY: y, buttons: 1, button: 0 })
  startTabPress(ev, FOLDER, groupId, tabId)
}

const drawn = (): HTMLElement | null => document.querySelector('[data-tab-drop]')
const thaws = (): unknown[] => api.browserDrag.mock.calls.map((c) => c[0])

describe('the tab drag controller', () => {
  it('a short press is a click', async () => {
    const before = useTabsStore().layoutOf(FOLDER)
    pressAt('a', 'g-1', 50, 15)
    mouse('mousemove', 53, 17)
    await nextTick()
    expect(tabDrag.value).toBeNull()
    expect(drawn()).toBeNull()
    mouse('mouseup', 53, 17, 0)
    await nextTick()
    expect(useTabsStore().layoutOf(FOLDER)).toBe(before)
    expect(thaws()).toEqual([])
  })

  it('the landing place is drawn before the drop and gone after', async () => {
    pressAt('b', 'g-1', 150, 15)
    mouse('mousemove', 300, 300)
    mouse('mousemove', 1190, 300)
    await nextTick()
    expect(tabDrag.value?.tabId).toBe('b')
    const d = drawn()
    expect(d?.dataset.kind).toBe('edge')
    expect(d?.dataset.edge).toBe('right')
    mouse('mouseup', 1190, 300, 0)
    await nextTick()
    expect(drawn()).toBeNull()
    const l = useTabsStore().layoutOf(FOLDER)
    expect(l.groups['g-1']!.tabOrder).toEqual(['a', 'c'])
    expect(Object.values(l.groups).some((g) => g.tabOrder.join() === 'b')).toBe(true)
    expect(thaws()).toEqual([true, false])
  })

  it('every end thaws the pages once', async () => {
    const ends: Array<[string, () => void]> = [
      [
        'Esc',
        () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      ],
      ['window blur', () => window.dispatchEvent(new Event('blur'))],
      [
        'release outside the window',
        () => {
          mouse('mousemove', 1300, 300)
          mouse('mouseup', 1300, 300, 0)
        }
      ],
      ['the layout goes away', () => overlay?.unmount()]
    ]
    for (const [label, end] of ends) {
      if (!overlay || !document.body.contains(overlay.element)) {
        overlay = mount(TabDropOverlay, { props: { folder: FOLDER }, attachTo: document.body })
      }
      api.browserDrag.mockClear()
      const before = useTabsStore().layoutOf(FOLDER)
      pressAt('b', 'g-1', 150, 15)
      mouse('mousemove', 1190, 300)
      await nextTick()
      expect(drawn(), label).not.toBeNull()
      end()
      // Whatever comes after the end is not a drop.
      mouse('mouseup', 1190, 300, 0)
      await nextTick()
      expect(tabDrag.value, label).toBeNull()
      expect(drawn(), label).toBeNull()
      expect(thaws(), label).toEqual([true, false])
      expect(useTabsStore().layoutOf(FOLDER), label).toBe(before)
    }
  })

  it('a drag cut by a folder change leaves the new folder on screen', async () => {
    const sessions = useSessionsStore()
    sessions.selectFolder(FOLDER)
    pressAt('b', 'g-1', 150, 15)
    mouse('mousemove', 1190, 300)
    await nextTick()
    sessions.selectFolder('/work/api-gateway')
    overlay?.unmount()
    overlay = null
    await nextTick()
    expect(tabDrag.value).toBeNull()
    expect(sessions.selectedFolderPath).toBe('/work/api-gateway')
  })

  it('a cover over the layout ends the drag, draws nothing and thaws the pages', async () => {
    overlay?.unmount()
    overlay = mount(TabDropOverlay, {
      props: { folder: FOLDER, covered: false },
      attachTo: document.body
    })
    api.browserDrag.mockClear()
    pressAt('b', 'g-1', 150, 15)
    mouse('mousemove', 1190, 300)
    await nextTick()
    expect(drawn()).not.toBeNull()
    await overlay.setProps({ covered: true })
    await nextTick()
    expect(tabDrag.value).toBeNull()
    expect(drawn()).toBeNull()
    expect(thaws()).toEqual([true, false])
    mouse('mouseup', 1190, 300, 0)
    await nextTick()
    expect(useTabsStore().layoutOf(FOLDER).groups['g-1']!.tabOrder).toEqual(['a', 'b', 'c'])
  })

  it('the dragged tab going away ends the drag', async () => {
    pressAt('b', 'g-1', 150, 15)
    mouse('mousemove', 1190, 300)
    await nextTick()
    expect(tabDrag.value?.tabId).toBe('b')
    api.browserDrag.mockClear()
    const tabs = useTabsStore()
    tabs.update(FOLDER, (l) => {
      const { b: _gone, ...rest } = l.tabs
      void _gone
      const g1 = l.groups['g-1']!
      return {
        ...l,
        tabs: rest,
        groups: { ...l.groups, 'g-1': { ...g1, tabOrder: ['a', 'c'], activeTabId: 'a' } }
      }
    })
    await nextTick()
    expect(tabDrag.value).toBeNull()
    expect(drawn()).toBeNull()
    expect(thaws()).toEqual([false])
  })

  it('a group drawn over the others offers no edge: its real slot is smaller', async () => {
    // g-2 is maximized: drawn over the whole 1200x600 area, though its slot is 600 wide.
    const g2 = document.querySelector('[data-group-id="g-2"]') as HTMLElement
    g2.setAttribute('data-maximized', '')
    const full = { left: 0, top: 0, width: 1200, height: 600 }
    const rectOf = (b: typeof full): DOMRect =>
      ({
        ...b,
        x: b.left,
        y: b.top,
        right: b.left + b.width,
        bottom: b.top + b.height,
        toJSON: () => ({})
      }) as DOMRect
    g2.getBoundingClientRect = () => rectOf(full)
    ;(g2.querySelector('[data-tab-body]') as HTMLElement).getBoundingClientRect = () =>
      rectOf({ left: 0, top: 30, width: 1200, height: 570 })
    ;(g2.querySelector('[data-dsqa-part="tab-strip"]') as HTMLElement).getBoundingClientRect = () =>
      rectOf({ left: 0, top: 0, width: 1200, height: 30 })
    ;(g2.querySelector('[data-tab-list]') as HTMLElement).getBoundingClientRect = () =>
      rectOf({ left: 0, top: 0, width: 400, height: 30 })
    ;(g2.querySelector('[data-tab-id="d"]') as HTMLElement).getBoundingClientRect = () =>
      rectOf({ left: 0, top: 0, width: 100, height: 30 })
    el(
      'div',
      { 'data-tab': '', 'data-tab-id': 'e' },
      { left: 100, top: 0, width: 100, height: 30 },
      g2.querySelector('[data-tab-list]')!
    )
    const tabs = useTabsStore()
    tabs.toggleMaximize(FOLDER, 'g-2')
    tabs.update(FOLDER, (l) => ({
      ...l,
      tabs: { ...l.tabs, e: { id: 'e', kind: 'file', target: '/f/e' } },
      groups: { ...l.groups, 'g-2': { ...l.groups['g-2']!, tabOrder: ['d', 'e'] } }
    }))
    pressAt('e', 'g-2', 150, 15)
    mouse('mousemove', 1190, 300)
    await nextTick()
    expect(tabDrag.value?.tabId).toBe('e')
    expect(tabDrag.value?.target).toBeNull()
    mouse('mousemove', 20, 15)
    await nextTick()
    expect(tabDrag.value?.target).toMatchObject({ kind: 'strip', groupId: 'g-2', index: 0 })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })

  it('a layout motion still running keeps the pages frozen when the drag ends', async () => {
    const motion = holdPageFreeze('motion')
    api.browserDrag.mockClear()
    pressAt('b', 'g-1', 150, 15)
    mouse('mousemove', 1190, 300)
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(tabDrag.value).toBeNull()
    expect(api.browserDrag.mock.calls.some((c) => c[0] === false)).toBe(false)
    motion()
    expect(api.browserDrag.mock.calls.at(-1)).toEqual([false])
  })

  it('a drop asks the pages to wait for their new place before they come back live', async () => {
    pressAt('b', 'g-1', 150, 15)
    mouse('mousemove', 1190, 300)
    await nextTick()
    mouse('mouseup', 1190, 300, 0)
    await nextTick()
    expect(api.browserDrag.mock.calls.at(-1)).toEqual([false, true])
  })
})
