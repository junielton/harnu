// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import TabStripMenu from '../src/renderer/src/components/TabStripMenu.vue'

/**
 * Tabs shell S-10: a strip menu is placed from its laid-out size, not from its on-screen box. It opens with
 * `.anim-fade-in-scale`, which starts at `scale(0.97)`: the box read then is 3% short, and the dots menu at the
 * window's right edge would sit closer than its 8px margin.
 */

let wrapper: VueWrapper | null = null
beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null)) }
  )
  const isMenu = (el: Element): boolean => el.getAttribute('role') === 'menu'
  const box = (x: number, y: number, w: number, h: number): DOMRect =>
    ({
      left: x,
      top: y,
      right: x + w,
      bottom: y + h,
      width: w,
      height: h,
      x,
      y,
      toJSON: () => ({})
    }) as DOMRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (isMenu(this)) return box(0, 0, 200 * 0.97, 120 * 0.97)
    if (this.hasAttribute('data-strip-menu-trigger')) return box(window.innerWidth - 26, 4, 22, 22)
    return box(0, 0, 0, 0)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return isMenu(this) ? 200 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return isMenu(this) ? 120 : 0
  })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('a strip menu at the window right edge', () => {
  it('keeps its 8px margin while it is still scaling in', async () => {
    wrapper = mount(TabStripMenu, {
      props: { kind: 'views', label: 'Views', icon: 'span', icons: {} },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await wrapper.get('[data-strip-menu-trigger]').trigger('click')
    await flushPromises()
    const menu = document.querySelector<HTMLElement>('[data-strip-menu]')!
    expect(parseFloat(menu.style.left)).toBe(window.innerWidth - 8 - 200)
  })
})
