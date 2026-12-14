// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import type { Tab, TabGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-10 (d): the active tab is scrolled into view when it becomes active, when its group gets narrower, after
 * a reload (the strip's first layout) and when it grows while still partly in view; a scroll the operator did by hand
 * stays until one of those happens.
 *
 * jsdom has no layout, so the strip's geometry is drawn here: every tab is 100px wide, side by side from 0, the list is
 * `width` px wide, and `scrollLeft` is clamped the way a browser clamps it. Before `laidOut` nothing has a size yet
 * (a window that is still restoring its layout).
 */

const IDS = Array.from({ length: 10 }, (_, i) => `t-${i}`)
const tabs: Record<string, Tab> = Object.fromEntries(
  IDS.map((id, i) => [id, { id, kind: 'session', target: `s${i}` } satisfies Tab])
)
const groupAt = (active: string, order = IDS): TabGroup => ({
  id: 'g-1',
  tabOrder: order,
  activeTabId: active,
  recentTabIds: [active]
})

let laidOut = true
let width = 300
let scroll = 0
/** How much wider the active tab is than the others (it keeps its whole title; the others shrink). */
let activeGrow = 0
const observers: Array<{ cb: () => void; target: Element }> = []

class FakeResizeObserver {
  private mine: Array<{ cb: () => void; target: Element }> = []
  constructor(private readonly cb: () => void) {}
  observe(target: Element): void {
    const entry = { cb: this.cb, target }
    this.mine.push(entry)
    observers.push(entry)
  }
  unobserve(): void {
    // Nothing is observed per element here.
  }
  disconnect(): void {
    for (const entry of this.mine) {
      const at = observers.indexOf(entry)
      if (at >= 0) observers.splice(at, 1)
    }
    this.mine = []
  }
}

/** The list's width changes and the browser tells the observers of the list (a tab keeps its own size here). */
async function resize(to: number): Promise<void> {
  width = to
  scroll = Math.min(scroll, Math.max(0, maxScroll()))
  for (const { cb, target } of [...observers]) {
    if (target.getAttribute('role') === 'tablist') cb()
  }
  await nextTick()
  await nextTick()
}

const tabCount = (): number => document.querySelectorAll('[data-tab-id]').length
const maxScroll = (): number => (laidOut ? tabCount() * 100 + activeGrow - width : 0)

function tabIndex(el: HTMLElement): number {
  return [...document.querySelectorAll<HTMLElement>('[data-tab-id]')].indexOf(el)
}

beforeEach(() => {
  setActivePinia(createPinia())
  laidOut = true
  width = 300
  scroll = 0
  activeGrow = 0
  observers.length = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  const isTab = (el: HTMLElement): boolean => el.hasAttribute('data-tab-id')
  const isActive = (el: HTMLElement): boolean => el.getAttribute('aria-selected') === 'true'
  const isList = (el: HTMLElement): boolean => el.getAttribute('role') === 'tablist'
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return laidOut && isTab(this) ? tabIndex(this) * 100 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return laidOut && isTab(this) ? 100 + (isActive(this) ? activeGrow : 0) : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return laidOut && isList(this) ? width : 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return laidOut && isList(this) ? tabCount() * 100 + activeGrow : 0
  })
  vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(function (this: Element) {
    return this.getAttribute('role') === 'tablist' ? scroll : 0
  })
  vi.spyOn(Element.prototype, 'scrollLeft', 'set').mockImplementation(function (
    this: Element,
    v: number
  ) {
    if (this.getAttribute('role') === 'tablist') scroll = Math.min(Math.max(0, v), maxScroll())
  })
})

const wrappers: VueWrapper[] = []
afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function strip(active: string): Promise<VueWrapper> {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  const w = mount(TabStrip, {
    props: { group: groupAt(active), tabs, active: true },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  wrappers.push(w)
  await nextTick()
  await nextTick()
  return w
}

describe('the active tab is scrolled into view', () => {
  it('when it becomes active', async () => {
    const w = await strip('t-0')
    expect(scroll).toBe(0)
    await w.setProps({ group: groupAt('t-8') })
    await nextTick()
    expect(scroll).toBe(900 - 300)
  })

  it('after a reload: the strip is laid out after it mounts', async () => {
    laidOut = false
    await strip('t-9')
    expect(scroll).toBe(0)
    laidOut = true
    await resize(300)
    expect(scroll).toBe(1000 - 300)
  })

  it('when its group gets narrower', async () => {
    width = 600
    await strip('t-5')
    expect(scroll).toBe(0)
    await resize(300)
    expect(scroll).toBe(600 - 300)
  })
})

describe('the active tab grows after it was revealed', () => {
  it('is brought into view again at its full width', async () => {
    const w = await strip('t-0')
    await w.setProps({ group: groupAt('t-9') })
    await nextTick()
    expect(scroll).toBe(1000 - 300)
    // The tab takes the width of its whole title a frame after it became active, and its own observer says so.
    activeGrow = 47
    for (const { cb, target } of [...observers]) {
      if (target.getAttribute('data-tab-id') === 't-9') cb()
    }
    expect(scroll).toBe(1047 - 300)
  })

  it('leaves a hand scroll alone when the tab grows wholly out of view (a new title, the agent chip)', async () => {
    await strip('t-0')
    // The operator scrolls the active tab out of sight.
    scroll = 500
    activeGrow = 30
    for (const { cb, target } of [...observers]) {
      if (target.getAttribute('data-tab-id') === 't-0') cb()
    }
    expect(scroll).toBe(500)
  })
})

describe('a scroll the operator did by hand stays', () => {
  it('through a tab added behind and a group that gets wider, until the group gets narrower', async () => {
    const w = await strip('t-0')
    // The operator scrolls the active tab out of sight.
    scroll = 500
    // A tab opened behind the active one.
    await w.setProps({ group: groupAt('t-0', [...IDS, 't-x']) })
    await nextTick()
    expect(scroll).toBe(500)
    // The group gets wider: nothing to reveal.
    await resize(400)
    expect(scroll).toBe(500)
    // Narrower: the active tab comes back.
    await resize(350)
    expect(scroll).toBe(0)
  })
})
