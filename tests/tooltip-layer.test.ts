// @vitest-environment jsdom
/**
 * TooltipLayer (design.md §6 "Tooltip"): hover shows the anchor's text after the open delay, the native
 * `title` is moved aside meanwhile and put back on leave, and an icon-only button shows its aria-label.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import TooltipLayer from '../src/renderer/src/components/TooltipLayer.vue'
import { OPEN_DELAY_MS, STASH_ATTR } from '../src/renderer/src/lib/tooltip'
import { createPinia, setActivePinia } from 'pinia'
import { cancelTabDrag, startTabPress, tabDrag } from '../src/renderer/src/composables/useTabDrag'

let wrapper: VueWrapper | null = null

beforeEach(() => {
  vi.useFakeTimers()
  // jsdom has no layout; give every element a box so the layer does not treat it as hidden.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 100,
    width: 24,
    height: 24,
    right: 124,
    bottom: 124,
    x: 100,
    y: 100,
    toJSON: () => ({})
  } as DOMRect)
  document.body.innerHTML = '<div id="host"></div>'
  // The layer reads the browser store (which page holds the keyboard, S-11 delta 4).
  setActivePinia(createPinia())
  wrapper = mount(TooltipLayer, { attachTo: '#host' })
})
afterEach(() => {
  cancelTabDrag()
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function over(el: Element): void {
  el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
}
function out(el: Element): void {
  el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))
}
const tip = (): Element | null => document.querySelector('[data-testid="app-tooltip"]')

async function settle(ms: number): Promise<void> {
  vi.advanceTimersByTime(ms)
  await nextTick()
  await nextTick()
}

describe('TooltipLayer', () => {
  it('shows the title after the open delay and restores it on leave', async () => {
    const btn = document.createElement('button')
    btn.title = 'Rescan folders'
    document.body.appendChild(btn)

    over(btn)
    expect(btn.hasAttribute('title')).toBe(false)
    expect(btn.getAttribute(STASH_ATTR)).toBe('Rescan folders')
    await settle(OPEN_DELAY_MS - 1)
    expect(tip()).toBeNull()
    await settle(1)
    expect(tip()?.textContent?.trim()).toBe('Rescan folders')

    out(btn)
    await nextTick()
    expect(tip()).toBeNull()
    expect(btn.getAttribute('title')).toBe('Rescan folders')
    expect(btn.hasAttribute(STASH_ATTR)).toBe(false)
  })

  it('opens the next tooltip at once while warm', async () => {
    const a = document.createElement('button')
    a.title = 'A'
    const b = document.createElement('button')
    b.title = 'B'
    document.body.append(a, b)

    over(a)
    await settle(OPEN_DELAY_MS)
    out(a)
    over(b)
    await settle(0)
    expect(tip()?.textContent?.trim()).toBe('B')
  })

  it('shows the aria-label of an icon-only button', async () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<button id="x" aria-label="Close"><svg></svg></button>'
    )
    over(document.getElementById('x')!)
    await settle(OPEN_DELAY_MS)
    expect(tip()?.textContent?.trim()).toBe('Close')
  })

  it('hides on pointer down', async () => {
    const btn = document.createElement('button')
    btn.title = 'Go'
    document.body.appendChild(btn)
    over(btn)
    await settle(OPEN_DELAY_MS)
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await nextTick()
    expect(tip()).toBeNull()
    expect(btn.getAttribute('title')).toBe('Go')
  })

  it('opens none while a button is held: a press that may become a drag', async () => {
    const tab = document.createElement('button')
    tab.title = 'Tab'
    const label = document.createElement('span')
    label.textContent = 'x'
    const other = document.createElement('button')
    other.title = 'Other'
    document.body.append(tab, other)
    tab.appendChild(label)
    tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, buttons: 1 }))
    for (const el of [label, other]) {
      el.dispatchEvent(
        new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 1 })
      )
      await settle(OPEN_DELAY_MS)
      expect(tip()).toBeNull()
    }
    expect(other.getAttribute('title')).toBe('Other')
  })

  it('closes when a tab drag starts and opens none while it runs', async () => {
    const tab = document.createElement('button')
    tab.title = 'Tab'
    const other = document.createElement('button')
    other.title = 'Other'
    document.body.append(tab, other)
    // Open on a tab the press never reached the document from (a handler stopped it): only the drag can close it.
    over(tab)
    await settle(OPEN_DELAY_MS)
    expect(tip()?.textContent?.trim()).toBe('Tab')
    startTabPress(
      new MouseEvent('mousedown', { button: 0, clientX: 10, clientY: 10 }),
      '/f',
      'g-1',
      't-1'
    )
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 40, clientY: 10 }))
    expect(tabDrag.value).not.toBeNull()
    await nextTick()
    expect(tip()).toBeNull()
    // Hovering another anchor mid-drag, even with no button reported (a captured pointer), opens nothing.
    over(other)
    await settle(OPEN_DELAY_MS * 4)
    expect(tip()).toBeNull()
    cancelTabDrag()
    expect(tabDrag.value).toBeNull()
  })
})
