// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import {
  BOOT_LIGHT_FADE_MS,
  BOOT_MARK_DELAY_MS,
  CHEVRON_PATH,
  bootLightPath,
  type BootShape
} from '../src/renderer/src/lib/boot-light'
import BootLight from '../src/renderer/src/components/BootLight.vue'

/**
 * The boot light (design.md §6 "Boot light"): its outline, its component and its values. jsdom lays
 * nothing out, so every box the component measures is given here.
 */

type Point = [number, number]

/** The corners of an outline: the control point of each rounded one, in drawing order. */
const corners = (d: string): Point[] =>
  [...d.matchAll(/Q([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])])

/** An island 600 by 400 with a 30px strip: the rule's centre line is 30.5px down. */
const shape = (
  tab: BootShape['tab'],
  view: BootShape['view'] = { left: 1, right: 500 }
): BootShape => ({ width: 600, height: 400, rule: 30.5, tab, view })

/** The outline around the terminal alone, closed along the strip's rule. */
const TERMINAL_ONLY: Point[] = [
  [1, 30.5],
  [599, 30.5],
  [599, 399],
  [1, 399]
]

describe('the boot light outline', () => {
  it('goes around the active tab and the terminal as one shape', () => {
    // First: the tab's left side is the island's, and there is no rule to its left.
    expect(corners(bootLightPath(shape({ left: 1, right: 159 })))).toEqual([
      [1, 1],
      [158.5, 1],
      [158.5, 30.5],
      [599, 30.5],
      [599, 399],
      [1, 399]
    ])
    // In the middle: up from the rule, over the tab and down again.
    expect(corners(bootLightPath(shape({ left: 159, right: 317 })))).toEqual([
      [158.5, 1],
      [316.5, 1],
      [316.5, 30.5],
      [599, 30.5],
      [599, 399],
      [1, 399],
      [1, 30.5],
      [158.5, 30.5]
    ])
    // Last, against the end of the list.
    expect(corners(bootLightPath(shape({ left: 342, right: 500 })))).toEqual([
      [341.5, 1],
      [499.5, 1],
      [499.5, 30.5],
      [599, 30.5],
      [599, 399],
      [1, 399],
      [1, 30.5],
      [341.5, 30.5]
    ])

    // One closed path, its corners rounded with a 3px radius.
    const d = bootLightPath(shape({ left: 159, right: 317 }))
    expect(d.match(/M/g)).toHaveLength(1)
    expect(d.endsWith('Z')).toBe(true)
    expect(d).toContain('M158.50 4.00 Q158.5 1 161.50 1.00')
  })

  it('follows only the part of the tab the strip shows', () => {
    // Cut off on the left, at the island's edge.
    expect(corners(bootLightPath(shape({ left: -60, right: 98 })))).toEqual(
      corners(bootLightPath(shape({ left: 1, right: 98 })))
    )
    // Cut off on the left by a list that starts further in (the show-sidebar button).
    expect(
      corners(bootLightPath(shape({ left: 2, right: 98 }, { left: 40, right: 500 })))[0]
    ).toEqual([39.5, 1])
    // Cut off on the right, where the list ends.
    expect(corners(bootLightPath(shape({ left: 420, right: 578 })))[1]).toEqual([499.5, 1])
    // Fully out on either side, a sliver that rounds to nothing, or no tab: the terminal alone.
    for (const tab of [{ left: -200, right: -40 }, { left: 520, right: 678 }, null]) {
      expect(corners(bootLightPath(shape(tab)))).toEqual(TERMINAL_ONLY)
    }
    expect(corners(bootLightPath(shape({ left: 499.5, right: 657 })))).toEqual(TERMINAL_ONLY)
    // Nothing is laid out yet: nothing to draw.
    expect(bootLightPath({ ...shape(null), width: 0, height: 0 })).toBe('')
  })

  it('rounds every corner of the chevron, the inner one included', () => {
    // An outline of four straight sides joined by four arcs of the same radius, one of them concave.
    const arcs = [...CHEVRON_PATH.matchAll(/A([\d.]+) ([\d.]+) 0 0 ([01])/g)]
    expect(arcs.map((a) => a[1])).toEqual(['1.2', '1.2', '1.2', '1.2'])
    expect(arcs.map((a) => a[3])).toEqual(['1', '1', '0', '1'])
    expect(CHEVRON_PATH.match(/L/g)).toHaveLength(4)
  })
})

/** A ResizeObserver jsdom does not have, fired by hand. */
class FakeResizeObserver {
  static all = new Set<FakeResizeObserver>()
  targets = new Set<Element>()
  constructor(private cb: () => void) {}
  observe(el: Element): void {
    FakeResizeObserver.all.add(this)
    this.targets.add(el)
  }
  disconnect(): void {
    this.targets.clear()
    FakeResizeObserver.all.delete(this)
  }
  static fire(el: Element): void {
    for (const ro of [...FakeResizeObserver.all]) if (ro.targets.has(el)) ro.cb()
  }
  static watching(el: Element): boolean {
    return [...FakeResizeObserver.all].some((ro) => ro.targets.has(el))
  }
}

/** Give `el` a box, in the window's coordinates. It can be changed later through the same object. */
function boxed<T extends HTMLElement>(
  el: T,
  box: { left: number; top: number; width: number; height: number }
): T {
  el.getBoundingClientRect = () =>
    ({ ...box, right: box.left + box.width, bottom: box.top + box.height }) as DOMRect
  return el
}

/** A tab group's island at (100, 50), as `TabGroup` draws it: a strip with its list and tabs, and a body. */
function fakeIsland() {
  const island = document.createElement('section')
  island.innerHTML = `
    <div data-dsqa-part="tab-strip">
      <div data-tab-list>
        <div data-tab aria-selected="false"></div>
        <div data-tab aria-selected="true"></div>
      </div>
    </div>
    <div data-tab-body></div>`
  document.body.appendChild(island)
  const q = (selector: string): HTMLElement => island.querySelector<HTMLElement>(selector)!
  const tabBox = { left: 259, top: 51, width: 158, height: 30 }
  const islandBox = { left: 100, top: 50, width: 600, height: 400 }
  boxed(island, islandBox)
  boxed(q('[data-dsqa-part="tab-strip"]'), { left: 101, top: 51, width: 598, height: 30 })
  boxed(q('[data-tab-list]'), { left: 101, top: 51, width: 499, height: 30 })
  boxed(q('[aria-selected="true"]'), tabBox)
  boxed(q('[data-tab-body]'), { left: 101, top: 81, width: 598, height: 368 })
  return { island, q, tabBox, islandBox }
}

describe('BootLight', () => {
  let reducedMotion = false

  beforeEach(() => {
    reducedMotion = false
    FakeResizeObserver.all.clear()
    document.body.innerHTML = ''
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: reducedMotion && query === '(prefers-reduced-motion: reduce)'
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const show = (island: HTMLElement, done = false) =>
    mount(BootLight, { props: { boot: { id: 1, done }, island }, attachTo: document.body })
  const part = (name: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-boot-${name}]`)
  /** The outline the light is seen through, read back from its mask. */
  const outline = (): Point[] => {
    const mask = part('beam')!.style.maskImage
    return corners(decodeURIComponent(/url\("data:image\/svg\+xml,(.*)"\)/.exec(mask)![1]))
  }
  /** Where the outline's tab goes up and comes down. */
  const tabSides = (): [number, number] => [outline()[0][0], outline()[1][0]]

  it('shows the light at once and the chevron after 150 ms', async () => {
    const { island } = fakeIsland()
    show(island)
    await nextTick()

    const root = part('light')!
    expect(part('beam')).not.toBeNull()
    expect(tabSides()).toEqual([158.5, 316.5])
    // The backdrop covers the body, under the strip.
    expect(part('backdrop')!.style.top).toBe('31px')
    expect(part('backdrop')!.style.left).toBe('1px')
    expect(part('backdrop')!.style.width).toBe('598px')
    expect(part('backdrop')!.style.height).toBe('368px')
    expect(part('mark')).toBeNull()

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.classList).toContain('pointer-events-none')
    expect(root.textContent?.trim()).toBe('')
    expect(
      root.querySelector('button, a, input, textarea, select, [tabindex], [contenteditable]')
    ).toBeNull()

    expect(BOOT_MARK_DELAY_MS).toBe(150)
    await vi.advanceTimersByTimeAsync(149)
    expect(part('mark')).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    const mark = part('mark')!
    expect(mark.querySelector('svg path')!.getAttribute('d')).toBe(CHEVRON_PATH)
    expect(mark.querySelector('svg path')!.getAttribute('fill-opacity')).toBe('0.28')
    expect(mark.querySelector('.boot-mark-shine')).not.toBeNull()
  })

  it('takes the chevron at once and fades the light over 140 ms', async () => {
    const { island, q } = fakeIsland()
    const wrapper = show(island)
    await vi.advanceTimersByTimeAsync(BOOT_MARK_DELAY_MS)
    expect(part('mark')).not.toBeNull()

    await wrapper.setProps({ boot: { id: 1, done: true } })
    expect(part('mark')).toBeNull()
    expect(part('backdrop')).toBeNull()
    expect(part('light')!.hasAttribute('data-leaving')).toBe(true)
    expect(part('beam')).not.toBeNull()

    expect(BOOT_LIGHT_FADE_MS).toBe(140)
    await vi.advanceTimersByTimeAsync(139)
    expect(part('light')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(part('light')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(FakeResizeObserver.all.size).toBe(0)
    expect(FakeResizeObserver.watching(q('[data-tab-list]'))).toBe(false)
    wrapper.unmount()

    // A boot shorter than 150 ms: the chevron never shows.
    const quick = show(island)
    await vi.advanceTimersByTimeAsync(110)
    await quick.setProps({ boot: { id: 1, done: true } })
    await vi.advanceTimersByTimeAsync(40)
    expect(part('mark')).toBeNull()
    await vi.advanceTimersByTimeAsync(100)
    expect(part('light')).toBeNull()
    quick.unmount()

    // Mounted already done: the steady state of a session that booted long ago.
    const later = show(island, true)
    expect(part('light')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(FakeResizeObserver.all.size).toBe(0)
    later.unmount()

    // Taken off the page in the middle of a boot: nothing is left running.
    show(island).unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(FakeResizeObserver.all.size).toBe(0)
  })

  it('shows only a still chevron under reduced motion', async () => {
    reducedMotion = true
    const { island } = fakeIsland()
    const wrapper = show(island)
    await nextTick()
    expect(part('light')).not.toBeNull()
    expect(part('beam')).toBeNull()
    expect(part('mark')).toBeNull()

    await vi.advanceTimersByTimeAsync(BOOT_MARK_DELAY_MS)
    expect(part('mark')!.querySelector('svg path')).not.toBeNull()
    expect(part('mark')!.querySelector('.boot-mark-shine')).toBeNull()

    await wrapper.setProps({ boot: { id: 1, done: true } })
    expect(part('light')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('measures again when the strip or a size changes', async () => {
    const { island, q, tabBox, islandBox } = fakeIsland()
    show(island)
    await nextTick()
    const list = q('[data-tab-list]')

    // The strip scrolls.
    tabBox.left = 199
    list.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(tabSides()).toEqual([98.5, 256.5])

    // The active tab changes size.
    tabBox.width = 200
    FakeResizeObserver.fire(q('[aria-selected="true"]'))
    await nextTick()
    expect(tabSides()).toEqual([98.5, 298.5])

    // Another tab changes size, and so moves the active one.
    tabBox.left = 219
    FakeResizeObserver.fire(q('[aria-selected="false"]'))
    await nextTick()
    expect(tabSides()).toEqual([118.5, 318.5])

    // The pane changes size.
    islandBox.width = 800
    FakeResizeObserver.fire(island)
    await nextTick()
    expect(outline()[3][0]).toBe(799)

    // A tab is closed to its left: the strip changes, nothing changes size.
    tabBox.left = 101
    q('[aria-selected="false"]').remove()
    await vi.waitFor(() => expect(tabSides()).toEqual([1, 200.5]))

    // A tab that appears is watched from then on.
    const added = document.createElement('div')
    added.setAttribute('data-tab', '')
    list.appendChild(added)
    await vi.waitFor(() => expect(FakeResizeObserver.watching(added)).toBe(true))
  })
})

describe('the boot light values', () => {
  const read = (path: string): string => readFileSync(join(__dirname, '..', path), 'utf8')
  const collapsed = (css: string): string => css.replace(/\s+/g, ' ')

  it('uses the design values', () => {
    for (const path of ['src/renderer/src/styles/themes.css', 'design.md']) {
      expect(Number(/--dur:\s*(\d+)ms/.exec(read(path))?.[1]), path).toBe(BOOT_LIGHT_FADE_MS)
    }
    const main = collapsed(read('src/renderer/src/styles/main.css'))
    // The loops move `transform` only, and one turn takes 900ms.
    expect(main).toContain('animation: spin 900ms linear infinite;')
    expect(main).toContain('animation: boot-mark-sweep 900ms linear -150ms infinite;')
    expect(main).toContain(
      collapsed(`@keyframes boot-mark-sweep {
        from {
          transform: translateX(-66.6667%);
        }
        to {
          transform: translateX(0);
        }
      }`)
    )
    expect(main).toContain('transition: opacity var(--dur) var(--ease);')
  })
})
