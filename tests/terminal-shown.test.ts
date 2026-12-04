// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { resizeWhenShown, trackShown } from '../src/renderer/src/lib/terminal-shown'

/** A stand-in ResizeObserver: `resize()` reports a size change of what it watches. */
class FakeResize {
  static last: FakeResize | null = null
  constructor(public cb: () => void) {
    FakeResize.last = this
  }
  observed = 0
  observe(): void {
    this.observed++
  }
  disconnect(): void {
    this.observed = 0
  }
  resize(): void {
    this.cb()
  }
}

/** A stand-in IntersectionObserver the test drives by hand. */
class FakeObserver {
  static last: FakeObserver | null = null
  observed: Element[] = []
  disconnected = false
  constructor(public cb: (entries: Array<Partial<IntersectionObserverEntry>>) => void) {
    FakeObserver.last = this
  }
  observe(el: Element): void {
    this.observed.push(el)
  }
  disconnect(): void {
    this.disconnected = true
  }
  report(isIntersecting: boolean): void {
    this.cb([{ isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 }])
  }
}

/** A terminal of `rows` rows whose screen is 20px a row. */
function fakeTerminal(rows = 30): Terminal {
  const element = document.createElement('div')
  const screen = document.createElement('div')
  screen.className = 'xterm-screen'
  Object.defineProperty(screen, 'offsetHeight', { get: () => rows * 20 })
  element.appendChild(screen)
  return { element, cols: 80, rows } as unknown as Terminal
}

const screenOf = (term: Terminal): HTMLElement => term.element!.querySelector('.xterm-screen')!
/** A measure that always answers `rows` rows. */
const to = (rows: number) => () => ({ cols: 80, rows })

describe('resizeWhenShown (S-12 delta 3)', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    vi.stubGlobal('ResizeObserver', FakeResize)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    FakeObserver.last = null
    FakeResize.last = null
  })

  it('fits a terminal not followed at once, only when the grid changes', () => {
    const apply = vi.fn()
    resizeWhenShown(fakeTerminal(), to(24), apply)
    expect(apply).toHaveBeenCalledWith({ cols: 80, rows: 24 })
    resizeWhenShown(fakeTerminal(), to(30), apply)
    resizeWhenShown(fakeTerminal(), () => null, apply)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('watches the screen element and fits at once while it is drawn', () => {
    const term = fakeTerminal()
    trackShown(term)
    expect(FakeObserver.last!.observed).toEqual([term.element!.querySelector('.xterm-screen')])
    const apply = vi.fn()
    resizeWhenShown(term, to(24), apply)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(screenOf(term).style.transform).toBe('')
  })

  it('holds the fit while the screen is off the page and runs the last one asked for once it is seen', () => {
    const term = fakeTerminal()
    trackShown(term)
    FakeObserver.last!.report(false)
    const first = vi.fn()
    const last = vi.fn()
    resizeWhenShown(term, to(20), first)
    resizeWhenShown(term, to(24), last)
    expect(first).not.toHaveBeenCalled()
    expect(last).not.toHaveBeenCalled()
    FakeObserver.last!.report(true)
    expect(first).not.toHaveBeenCalled()
    expect(last).toHaveBeenCalledWith({ cols: 80, rows: 24 })
    // Nothing left to run on the next report.
    FakeObserver.last!.report(false)
    FakeObserver.last!.report(true)
    expect(last).toHaveBeenCalledTimes(1)
  })

  it('stops following once disposed', () => {
    const term = fakeTerminal()
    const dispose = trackShown(term)
    FakeObserver.last!.report(false)
    resizeWhenShown(term, to(24), vi.fn())
    dispose()
    expect(FakeObserver.last!.disconnected).toBe(true)
    expect(screenOf(term).style.transform).toBe('')
    const apply = vi.fn()
    resizeWhenShown(term, to(24), apply)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('holds the last frame where the new grid will be until it resizes', () => {
    const term = fakeTerminal(30)
    trackShown(term)
    FakeObserver.last!.report(false)
    // 6 rows fewer: the old frame moves up 6 rows, so its bottom line sits where the new grid's will.
    resizeWhenShown(term, to(24), vi.fn())
    expect(screenOf(term).style.transform).toBe('translateY(-120px)')
    expect(screenOf(term).style.getPropertyValue('transition')).toBe('none')
    // 4 rows more: it moves down.
    resizeWhenShown(term, to(34), vi.fn())
    expect(screenOf(term).style.transform).toBe('translateY(80px)')
    FakeObserver.last!.report(true)
    expect(screenOf(term).style.transform).toBe('')
    expect(screenOf(term).style.getPropertyValue('transition')).toBe('')
  })

  it('fits a terminal shown again with the last fit asked for, when nothing asked meanwhile', () => {
    const term = fakeTerminal(30)
    trackShown(term)
    const apply = vi.fn()
    let rows = 30
    resizeWhenShown(term, () => ({ cols: 80, rows }), apply)
    expect(apply).not.toHaveBeenCalled()
    // Hidden, its group gets shorter; shown again: its box gets a size before xterm draws it.
    FakeObserver.last!.report(false)
    rows = 24
    FakeResize.last!.resize()
    expect(screenOf(term).style.transform).toBe('translateY(-120px)')
    FakeObserver.last!.report(true)
    expect(apply).toHaveBeenCalledWith({ cols: 80, rows: 24 })
    expect(screenOf(term).style.transform).toBe('')
  })

  it('leaves a drawn terminal to its pane on a size change', () => {
    const term = fakeTerminal(30)
    trackShown(term)
    const apply = vi.fn()
    resizeWhenShown(term, to(30), apply)
    FakeResize.last!.resize()
    expect(screenOf(term).style.transform).toBe('')
    expect(apply).not.toHaveBeenCalled()
  })
})
