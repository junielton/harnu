// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import {
  BOOT_EXIT_FALLBACK_MS,
  BOOT_LINE_WIDTHS,
  BOOT_LINES_DELAY_MS,
  BOOT_LINES_WRITE_MS,
  BOOT_WORD_WIDTHS,
  bootLightPath,
  bootLineCount,
  bootLines,
  bootWords,
  drawnRowHeight,
  estimateRowHeight,
  type BootShape
} from '../src/renderer/src/lib/boot-light'
import BootLight from '../src/renderer/src/components/BootLight.vue'

/** `--dur`, the exit of a boot that never showed the lines. */
const FADE_MS = 140

/** `--dur-boot-exit`, the exit of one that did. */
const SLOW_FADE_MS = 600

/** The row of the fake terminal, and the bar's place in it: 8px high, in the middle. */
const ROW = 17
const barTop = (row: number, height = ROW): number => row * height + (height - 8) / 2

/**
 * The boot light (design.md §6 "Boot light"): its outline, its lines and words, its component and its values. jsdom lays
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
})

describe('the boot lines', () => {
  it('counts the rows from the height and writes any number of them in 480 ms', () => {
    // The terminal's 14px of inset on top, then as many of its rows as fit.
    expect(bootLineCount(368, 17)).toBe(20)
    expect(bootLineCount(353, 17)).toBe(19)
    expect(bootLineCount(354, 17)).toBe(20)
    expect(bootLineCount(1200, 17)).toBe(69)
    // A fractional row (a scaled screen) still counts a row that fits exactly.
    expect(bootLineCount(14 + 20 * 16.8, 16.8)).toBe(20)
    // A small pane has them too, and a pane under its inset has none.
    expect(bootLineCount(100, 17)).toBe(5)
    expect(bootLineCount(10, 17)).toBe(0)
    expect(bootLineCount(368, 0)).toBe(0)

    // Almost every row has a line, from 35% to 97% of the width.
    const widths = BOOT_LINE_WIDTHS.filter((w) => w > 0)
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(35)
    expect(Math.max(...widths)).toBe(97)
    expect(BOOT_LINE_WIDTHS.length - widths.length).toBe(3)

    expect(BOOT_LINES_WRITE_MS).toBe(480)
    for (const rows of [5, 20, 69]) {
      const lines = bootLines(rows)
      // One line on each row of the pattern that has one, from the top.
      expect(lines.map((l) => l.row)).toEqual(
        [...Array(rows).keys()].filter((i) => BOOT_LINE_WIDTHS[i % BOOT_LINE_WIDTHS.length] > 0)
      )
      // One after the other: each starts when the one before it ends, and the last ends at 480 ms.
      let at = 0
      for (const line of lines) {
        expect(line.delay).toBeCloseTo(at)
        at = line.delay + line.duration
      }
      expect(at).toBeCloseTo(480)
    }
    expect(bootLines(0)).toEqual([])
  })

  it('breaks each row into words', () => {
    expect([Math.min(...BOOT_WORD_WIDTHS), Math.max(...BOOT_WORD_WIDTHS)]).toEqual([36, 144])

    const lines = bootLines(48)
    const words = bootWords(lines, 1000)
    // Taken from the list in order, down the pane.
    expect(words.slice(0, 5).map((w) => w.width)).toEqual(BOOT_WORD_WIDTHS.slice(0, 5))
    for (const line of lines) {
      const row = words.filter((w) => w.row === line.row)
      const width = Math.round((1000 * line.width) / 100)
      expect(row[0].x).toBe(0)
      // 8px apart, and none past the end of its row.
      for (let i = 1; i < row.length; i++)
        expect(row[i].x).toBe(row[i - 1].x + row[i - 1].width + 8)
      const last = row[row.length - 1]
      expect(last.x + last.width).toBeLessThanOrEqual(width)
      // What is left of a row after its last word is too short for another.
      expect(width - (last.x + last.width)).toBeLessThanOrEqual(16 + 8)
      for (const word of row) expect(word.width).toBeGreaterThan(16)
    }
    // Empty rows have no word, and a pane with no width has none at all.
    expect(words.some((w) => BOOT_LINE_WIDTHS[w.row % BOOT_LINE_WIDTHS.length] === 0)).toBe(false)
    expect(bootWords(lines, 0)).toEqual([])
    expect(bootWords(lines, -30)).toEqual([])
    // The rows a taller pane adds leave the words above them as they were.
    expect(bootWords(bootLines(60), 1000).slice(0, words.length)).toEqual(words)
  })

  it('reads the height of a row from the screen the terminal draws', () => {
    const element = document.createElement('div')
    element.innerHTML = '<div class="xterm-screen"></div>'
    const screen = element.querySelector<HTMLElement>('.xterm-screen')!
    screen.style.height = '408px'
    expect(drawnRowHeight({ element, rows: 24 })).toBe(17)
    // Rows of a scaled screen are not whole.
    screen.style.height = '403px'
    expect(drawnRowHeight({ element, rows: 24 })).toBeCloseTo(16.79167)
    // Nothing to read yet: not on the page, no screen, or a screen with no height.
    expect(drawnRowHeight({ rows: 24 })).toBeNull()
    expect(drawnRowHeight({ element: document.createElement('div'), rows: 24 })).toBeNull()
    screen.style.height = '0px'
    expect(drawnRowHeight({ element, rows: 24 })).toBeNull()

    // Before that, an estimate from the font size, in whole device pixels.
    expect(estimateRowHeight(13, 1)).toBe(17)
    expect(estimateRowHeight(13, 2)).toBe(17)
    expect(estimateRowHeight(16, 1)).toBe(21)
    expect(estimateRowHeight(13, 1.25)).toBeCloseTo(17.6)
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
  const bodyBox = { left: 101, top: 81, width: 598, height: 368 }
  boxed(q('[data-tab-body]'), bodyBox)
  return { island, q, tabBox, islandBox, bodyBox }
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

  const booting = (done: boolean, rowHeight = ROW) => ({ id: 1, done, rowHeight })
  const show = (island: HTMLElement, done = false) =>
    mount(BootLight, { props: { boot: booting(done), island }, attachTo: document.body })
  const part = (name: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-boot-${name}]`)
  /** The outline the light is seen through, read back from its mask. */
  const outline = (): Point[] => {
    const mask = part('beam')!.style.maskImage
    return corners(decodeURIComponent(/url\("data:image\/svg\+xml,(.*)"\)/.exec(mask)![1]))
  }
  /** What the browser says when a transition ends; jsdom runs none. */
  async function faded(property = 'opacity', on: Element = part('light')!): Promise<void> {
    on.dispatchEvent(
      Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: property })
    )
    await nextTick()
  }
  const covers = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-boot-cover]')
  ]
  /** The words the grey and the glow are seen through, read back from the mask. */
  const bars = (): { x: number; y: number; width: number; height: number }[] => {
    const mask = decodeURIComponent(part('shape')!.style.maskImage)
    return [
      ...mask.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)
    ].map((m) => ({ x: +m[1], y: +m[2], width: +m[3], height: +m[4] }))
  }
  /** What the mask holds when `rows` rows of `height` are drawn in a pane `width` wide inside its inset. */
  const expected = (rows: number, width = 550, height = ROW) =>
    bootWords(bootLines(rows), width).map((w) => ({
      x: w.x,
      y: barTop(w.row, height),
      width: w.width,
      height: 8
    }))
  /** Change the body's height, as a pane that is resized would. */
  async function resizeTo(
    { island, bodyBox }: { island: HTMLElement; bodyBox: { height: number } },
    height: number
  ): Promise<void> {
    bodyBox.height = height
    FakeResizeObserver.fire(island)
    await nextTick()
  }
  /** Where the outline's tab goes up and comes down. */
  const tabSides = (): [number, number] => [outline()[0][0], outline()[1][0]]

  it('shows the light at once and the lines after 150 ms', async () => {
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
    expect(part('lines')).toBeNull()

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.classList).toContain('pointer-events-none')
    expect(root.textContent?.trim()).toBe('')
    expect(
      root.querySelector('button, a, input, textarea, select, [tabindex], [contenteditable]')
    ).toBeNull()

    expect(BOOT_LINES_DELAY_MS).toBe(150)
    await vi.advanceTimersByTimeAsync(149)
    expect(part('lines')).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(part('lines')).not.toBeNull()
  })

  it('writes a line on every row 150 ms into the boot', async () => {
    const { island } = fakeIsland()
    show(island)
    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS)

    // Inside the terminal's inset, where its first row is: 20 rows of 17px in a body 368px tall.
    const box = part('lines')!
    expect([box.style.top, box.style.left, box.style.right, box.style.height]).toEqual([
      '14px',
      '24px',
      '24px',
      '340px'
    ])
    const written = bootLines(20)
    expect(bars()).toEqual(expected(20))
    // Each bar is in the middle of its row.
    for (const bar of bars()) expect((bar.y + bar.height / 2) % ROW).toBe(ROW / 2)
    // One cover on each row, not on each word, which shrinks away in the row's turn.
    expect(covers()).toHaveLength(written.length)
    expect(
      covers().map((c) => [c.style.top, c.style.animationDelay, c.style.animationDuration])
    ).toEqual(written.map((l) => [`${barTop(l.row) - 1}px`, `${l.delay}ms`, `${l.duration}ms`]))
    expect(covers()[0].style.width).toBe(`calc(${written[0].width}% + 2px)`)
    expect(part('glow')).not.toBeNull()

    // Written: the covers go.
    await vi.advanceTimersByTimeAsync(600)
    expect(covers()).toHaveLength(0)
    expect(bars()).toEqual(expected(20))
    expect(part('glow')).not.toBeNull()
  })

  it('shows lines in a small pane', async () => {
    const fake = fakeIsland()
    fake.bodyBox.width = 200
    fake.bodyBox.height = 100
    show(fake.island)
    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS)
    expect(covers()).toHaveLength(bootLines(5).length)
    expect(bars()).toEqual(expected(5, 152))
  })

  it('redraws at a new size without writing again', async () => {
    const fake = fakeIsland()
    show(fake.island)
    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS + 100)
    const before = covers()
    const timing = (): string[] => covers().map((c) => c.style.animationDelay)
    const delays = timing()

    // Taller: the new rows are written already, and the ones being written keep their turn.
    await resizeTo(fake, 800)
    expect(bars()).toEqual(expected(46))
    expect(covers()).toEqual(before)
    expect(timing()).toEqual(delays)

    // Narrower: the words are broken again, at the new width.
    fake.bodyBox.width = 400
    await resizeTo(fake, 800)
    expect(bars()).toEqual(expected(46, 352))
    expect(covers()).toEqual(before)

    // Shorter, then taller again: a row that left does not come back to be written.
    await resizeTo(fake, 200)
    const kept = bootLines(10).length
    expect(covers()).toEqual(before.slice(0, kept))
    await resizeTo(fake, 800)
    expect(covers()).toEqual(before.slice(0, kept))
    expect(bars()).toEqual(expected(46, 352))
  })

  it('moves the lines to a corrected row height without writing again', async () => {
    const { island } = fakeIsland()
    const wrapper = show(island)
    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS + 100)
    const before = covers()
    const delays = before.map((c) => c.style.animationDelay)

    // What the terminal draws is not what was estimated.
    await wrapper.setProps({ boot: booting(false, 18) })
    expect(part('lines')!.style.height).toBe(`${19 * 18}px`)
    expect(bars()).toEqual(expected(19, 550, 18))
    const kept = bootLines(19).length
    expect(covers()).toEqual(before.slice(0, kept))
    expect(covers().map((c) => c.style.animationDelay)).toEqual(delays.slice(0, kept))
    expect(covers()[1].style.top).toBe(`${barTop(bootLines(19)[1].row, 18) - 1}px`)
  })

  it('fades the whole layer and then removes it', async () => {
    const { island, q } = fakeIsland()
    const wrapper = show(island)
    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS + 100)
    const there = ['backdrop', 'beam', 'lines']
    for (const name of there) expect(part(name), name).not.toBeNull()

    await wrapper.setProps({ boot: booting(true) })
    expect(part('light')!.hasAttribute('data-leaving')).toBe(true)
    // Everything is still there to fade together.
    await vi.advanceTimersByTimeAsync(SLOW_FADE_MS - 1)
    for (const name of there) expect(part(name), name).not.toBeNull()
    // The end of the fade takes it away, not a clock: the frame the fade starts on can come late.
    await faded()
    expect(part('light')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(FakeResizeObserver.all.size).toBe(0)
    expect(FakeResizeObserver.watching(q('[data-tab-list]'))).toBe(false)
    wrapper.unmount()

    // Mounted already done: the steady state of a session that booted long ago.
    const later = show(island, true)
    expect(part('light')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    expect(FakeResizeObserver.all.size).toBe(0)
    later.unmount()

    // Taken off the page in the middle of a boot, or of its fade: nothing is left running.
    for (const done of [false, true]) {
      const cut = show(island)
      await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS)
      await cut.setProps({ boot: booting(done) })
      cut.unmount()
      expect(vi.getTimerCount()).toBe(0)
      expect(FakeResizeObserver.all.size).toBe(0)
      expect(part('light')).toBeNull()
    }
  })

  it('leaves slowly only when the lines were shown', async () => {
    const { island } = fakeIsland()

    // Ended while the lines are being written: the slow exit, and the writing goes on under it.
    const writing = show(island)
    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS + 100)
    const before = covers()
    expect(before.length).toBeGreaterThan(0)
    await writing.setProps({ boot: booting(true) })
    expect(part('light')!.hasAttribute('data-written')).toBe(true)
    // No bar shows up at once, and no cover goes before the layer does.
    await vi.advanceTimersByTimeAsync(SLOW_FADE_MS - 1)
    expect(covers()).toEqual(before)
    await faded()
    expect(part('light')).toBeNull()
    writing.unmount()

    // Shorter than 150 ms: no lines ever, and the rest keeps the quick exit.
    const quick = show(island)
    await vi.advanceTimersByTimeAsync(110)
    await quick.setProps({ boot: booting(true) })
    expect(part('light')!.hasAttribute('data-written')).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    expect(part('lines')).toBeNull()
    expect(part('backdrop')).not.toBeNull()
    await faded()
    expect(part('light')).toBeNull()
    quick.unmount()

    // A pane with no room for a single row showed no lines either.
    const tiny = fakeIsland()
    tiny.bodyBox.height = 20
    const none = show(tiny.island)
    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS)
    expect(part('light')!.hasAttribute('data-written')).toBe(false)
    none.unmount()
  })

  it('keeps the layer for a fade that started late, and removes it anyway if none runs', async () => {
    const { island } = fakeIsland()
    const wrapper = show(island)
    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS + 100)
    await wrapper.setProps({ boot: booting(true) })
    // The first output is still being painted: the 600 ms are gone and the fade has not been seen.
    await vi.advanceTimersByTimeAsync(SLOW_FADE_MS + 100)
    expect(part('light')).not.toBeNull()
    // Another transition is not the end of the fade.
    await faded('transform')
    await faded('opacity', part('backdrop')!)
    expect(part('light')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(BOOT_EXIT_FALLBACK_MS - SLOW_FADE_MS - 100)
    expect(part('light')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows still lines under reduced motion', async () => {
    reducedMotion = true
    const { island } = fakeIsland()
    const wrapper = show(island)
    await nextTick()
    expect(part('light')).not.toBeNull()
    expect(part('beam')).toBeNull()
    expect(part('lines')).toBeNull()

    await vi.advanceTimersByTimeAsync(BOOT_LINES_DELAY_MS)
    expect(bars()).toEqual(expected(20))
    expect(covers()).toHaveLength(0)
    expect(part('glow')).toBeNull()

    // No fade: everything goes at once.
    await wrapper.setProps({ boot: booting(true) })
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
      expect(Number(/--dur-boot-exit:\s*(\d+)ms/.exec(read(path))?.[1]), path).toBe(SLOW_FADE_MS)
    }
    expect(BOOT_EXIT_FALLBACK_MS).toBeGreaterThan(SLOW_FADE_MS)
    for (const path of ['src/renderer/src/styles/themes.css', 'design.md']) {
      expect(Number(/--dur:\s*(\d+)ms/.exec(read(path))?.[1]), path).toBe(FADE_MS)
    }
    const main = collapsed(read('src/renderer/src/styles/main.css'))
    // The loop moves `transform` only, and one turn takes 900ms.
    expect(main).toContain('animation: spin 900ms linear infinite;')
    // The exit is one fade of the whole layer, and nothing inside fades a second time.
    expect(main).toContain('.boot-light { transition: opacity var(--dur) var(--ease); }')
    expect(main).toContain(
      '.boot-light[data-written] { transition-duration: var(--dur-boot-exit); transition-timing-function: ease-out; }'
    )
    expect(main).toContain('.boot-light[data-leaving] { opacity: 0; }')
    expect(main).not.toContain('[data-leaving] > .boot-light-beam')
  })

  it('draws the lines with the design values', () => {
    const main = collapsed(read('src/renderer/src/styles/main.css'))
    // Writing and glow move `transform` only.
    expect(main).toContain('@keyframes boot-lines-write { to { transform: scaleX(0); } }')
    const glow = /@keyframes boot-lines-glow \{ to \{ transform: translateY\(([\d.]+)%\); \} \}/
    expect(main).toMatch(glow)
    expect(main).toContain('animation: boot-lines-glow 1300ms linear infinite;')
    // The glow goes down the lines as fast as they are written: one height every 480 ms.
    expect(Number(glow.exec(main)![1])).toBeCloseTo((1300 / BOOT_LINES_WRITE_MS) * 100, 3)
    // One accent colour, never the folder's.
    expect(main).toContain('color-mix(in srgb, var(--color-accent) 50%, var(--color-bg))')
    const component = read('src/renderer/src/components/BootLight.vue')
    expect(component).toContain('bg-border')
    expect(component).not.toContain('--fh')
    // Nothing is left of the mark in the middle.
    const lib = read('src/renderer/src/lib/boot-light.ts')
    for (const source of [main, component, lib]) {
      expect(source).not.toMatch(/boot-mark|CHEVRON|radial-gradient\(circle, transparent 90px/)
    }
  })
})
