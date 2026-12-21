// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import * as bootWave from '../src/renderer/src/lib/boot-wave'
import BootWave from '../src/renderer/src/components/BootWave.vue'

/**
 * The boot wave (design.md §6 "Boot wave"): its drawing, its component and its tokens. jsdom has
 * no 2D context, no canvas size and no frames, so all three are faked.
 */

interface Dot {
  x: number
  y: number
  r: number
  color: string
  alpha: number
}

/** A 2D context that records one dot per `arc`, with the paint of the `fill` that follows it. */
function fakeContext() {
  let pending: { x: number; y: number; r: number } | null = null
  const ctx = {
    fillStyle: '',
    globalAlpha: 1,
    dots: [] as Dot[],
    frames: 0,
    clearRect(): void {
      ctx.frames++
      ctx.dots = []
    },
    beginPath: (): void => undefined,
    arc(x: number, y: number, r: number): void {
      pending = { x, y, r }
    },
    fill(): void {
      if (pending) ctx.dots.push({ ...pending, color: ctx.fillStyle, alpha: ctx.globalAlpha })
      pending = null
    }
  }
  return ctx
}

describe('drawBootWave', () => {
  const draw = (width: number, height: number, dpr: number, t: number): Dot[] => {
    const ctx = fakeContext()
    bootWave.drawBootWave(
      ctx as unknown as CanvasRenderingContext2D,
      width,
      height,
      dpr,
      t,
      '#8090b4'
    )
    expect(ctx.frames).toBe(1)
    return ctx.dots
  }

  it('draws the ripple in one colour', () => {
    const one = draw(240, 120, 1, 0)
    expect(one).toHaveLength(50)
    expect(new Set(one.map((d) => d.x)).size).toBe(10)
    expect(new Set(one.map((d) => d.y)).size).toBe(5)
    // One dot in the middle of each 24px cell.
    expect(one[0]).toMatchObject({ x: 12, y: 12 })

    const two = draw(480, 240, 2, 0)
    expect(two).toHaveLength(50)
    two.forEach((d, i) => expect(d.r).toBeCloseTo(one[i].r * 2, 10))

    for (const t of [0, 400, 1234]) {
      for (const d of draw(240, 120, 1, t)) {
        expect(d.r).toBeGreaterThanOrEqual(1.1)
        expect(d.r).toBeLessThanOrEqual(2.7)
        expect(d.alpha).toBeGreaterThanOrEqual(0.12)
        expect(d.alpha).toBeLessThanOrEqual(0.42)
        expect(d.color).toBe('#8090b4')
      }
    }
    expect(draw(240, 120, 1, 400).map((d) => d.r)).not.toEqual(one.map((d) => d.r))

    // The numbers of the mockup: an ellipse, 1.6 times wider than tall.
    const d = Math.hypot(12 - 120, (12 - 60) * 1.6)
    const w = Math.sin(d / 38) * 0.5 + 0.5
    expect(one[0].r).toBeCloseTo(1.1 + 1.6 * w, 10)
    expect(one[0].alpha).toBeCloseTo(0.12 + 0.3 * w, 10)

    expect(draw(0, 0, 1, 0)).toHaveLength(0)
  })
})

/** A ResizeObserver jsdom does not have, fired by hand. */
class FakeResizeObserver {
  static all = new Set<FakeResizeObserver>()
  targets = new Set<Element>()
  constructor(private cb: () => void) {
    FakeResizeObserver.all.add(this)
  }
  observe(el: Element): void {
    this.targets.add(el)
  }
  disconnect(): void {
    this.targets.clear()
    FakeResizeObserver.all.delete(this)
  }
  static fire(el: Element): void {
    for (const ro of [...FakeResizeObserver.all]) if (ro.targets.has(el)) ro.cb()
  }
}

describe('BootWave', () => {
  const ACCENT = '#123456'
  let ctx: ReturnType<typeof fakeContext>
  let frames: Map<number, FrameRequestCallback>
  let frameId = 0
  let reducedMotion = false
  let size = { width: 240, height: 120 }

  beforeEach(() => {
    ctx = fakeContext()
    frames = new Map()
    reducedMotion = false
    size = { width: 240, height: 120 }
    FakeResizeObserver.all.clear()
    document.body.innerHTML = ''
    document.documentElement.style.setProperty('--color-accent', ACCENT)
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.set(++frameId, cb)
      return frameId
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: reducedMotion && query === '(prefers-reduced-motion: reduce)'
    }))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ctx as unknown as CanvasRenderingContext2D
    )
    Object.defineProperty(HTMLCanvasElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => size.width
    })
    Object.defineProperty(HTMLCanvasElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => size.height
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    Reflect.deleteProperty(HTMLCanvasElement.prototype, 'clientWidth')
    Reflect.deleteProperty(HTMLCanvasElement.prototype, 'clientHeight')
    document.documentElement.style.removeProperty('--color-accent')
  })

  const show = (done = false) =>
    mount(BootWave, { props: { boot: { id: 1, done } }, attachTo: document.body })
  const wave = (): HTMLElement | null => document.querySelector('[data-boot-wave]')

  /** One turn of the frame loop. */
  function runFrame(): void {
    const due = [...frames.values()]
    frames.clear()
    for (const cb of due) cb(performance.now())
  }

  it('shows at once, silent and out of the way', () => {
    show()
    // Nothing awaited: it is on the page, drawn, in the tick that mounted it.
    const root = wave()!
    expect(root).not.toBeNull()
    expect(ctx.frames).toBe(1)
    expect(ctx.dots).toHaveLength(50)
    expect(new Set(ctx.dots.map((d) => d.color))).toEqual(new Set([ACCENT]))
    expect(root.querySelector('canvas')!.width).toBe(240)
    expect(root.querySelector('canvas')!.height).toBe(120)

    const [backdrop, dots] = [...root.children]
    expect(backdrop.classList).toContain('boot-wave-backdrop')
    expect(backdrop.classList).toContain('bg-bg')
    expect(dots.classList).toContain('boot-wave-dots')
    // Only the canvas enters.
    const animated = [root, ...root.querySelectorAll('*')].filter((el) =>
      /\banim-/.test(el.getAttribute('class') ?? '')
    )
    expect(animated).toEqual([dots.querySelector('canvas')])
    expect(animated[0].classList).toContain('anim-overlay-fade')

    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.classList).toContain('pointer-events-none')
    expect(root.textContent?.trim()).toBe('')
    expect(root.querySelector('img, svg, picture')).toBeNull()
    expect(
      root.querySelector('button, a, input, textarea, select, [tabindex], [contenteditable]')
    ).toBeNull()
    expect(root.hasAttribute('data-leaving')).toBe(false)
  })

  it('fades out, then stops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const wrapper = show()
    runFrame()
    expect(ctx.frames).toBe(2)

    await wrapper.setProps({ boot: { id: 1, done: true } })
    expect(wave()!.hasAttribute('data-leaving')).toBe(true)
    // It keeps moving while it leaves.
    runFrame()
    expect(ctx.frames).toBe(3)

    await vi.advanceTimersByTimeAsync(699)
    expect(wave()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(wave()).toBeNull()
    expect(frames.size).toBe(0)
    wrapper.unmount()

    // Mounted already done: the steady state of a session that booted long ago.
    const later = show(true)
    expect(wave()).toBeNull()
    expect(frames.size).toBe(0)
    expect(ctx.frames).toBe(3)
    later.unmount()

    // Taken off the page in the middle of a boot, or of the exit: nothing is left running.
    show().unmount()
    expect(frames.size).toBe(0)
    const leaving = show()
    await leaving.setProps({ boot: { id: 1, done: true } })
    leaving.unmount()
    expect(frames.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stays still under reduced motion', async () => {
    reducedMotion = true
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const wrapper = show()
    expect(ctx.frames).toBe(1)
    expect(frames.size).toBe(0)
    const radius = ctx.dots[0].r

    const canvas = wave()!.querySelector('canvas')!
    size = { width: 480, height: 120 }
    FakeResizeObserver.fire(canvas)
    expect(ctx.frames).toBe(2)
    expect(canvas.width).toBe(480)
    expect(ctx.dots).toHaveLength(100)
    // Still the frame at t = 0.
    const d = Math.hypot(12 - 240, (12 - 60) * 1.6)
    expect(ctx.dots[0].r).toBeCloseTo(1.1 + 1.6 * (Math.sin(d / 38) * 0.5 + 0.5), 10)
    expect(ctx.dots[0].r).not.toBe(radius)
    expect(frames.size).toBe(0)

    const attributes = new MutationObserver(() => {})
    attributes.observe(wave()!, { attributes: true, attributeFilter: ['data-leaving'] })
    await wrapper.setProps({ boot: { id: 1, done: true } })
    await nextTick()
    expect(wave()).toBeNull()
    expect(attributes.takeRecords()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
    expect(frames.size).toBe(0)
    expect(FakeResizeObserver.all.size).toBe(0)
  })

  it('follows the canvas size, and still leaves where it cannot draw', async () => {
    const wrapper = show()
    size = { width: 120, height: 60 }
    runFrame()
    expect(wave()!.querySelector('canvas')!.width).toBe(120)
    expect(ctx.dots).toHaveLength(15)
    wrapper.unmount()

    // jsdom as it is: no matchMedia, no 2D context.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('matchMedia', undefined)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
    const bare = show()
    expect(wave()).not.toBeNull()
    await bare.setProps({ boot: { id: 1, done: true } })
    expect(wave()!.hasAttribute('data-leaving')).toBe(true)
    await vi.advanceTimersByTimeAsync(700)
    expect(wave()).toBeNull()
    bare.unmount()
  })
})

describe('the boot wave tokens', () => {
  const read = (path: string): string => readFileSync(join(__dirname, '..', path), 'utf8')
  const collapsed = (css: string): string => css.replace(/\s+/g, ' ')

  it('the exit uses the design tokens', () => {
    for (const path of ['src/renderer/src/styles/themes.css', 'design.md']) {
      const declared = read(path).match(/--dur-boot-fade:\s*(\d+)ms/)
      expect(Number(declared?.[1]), path).toBe(bootWave.BOOT_WAVE_FADE_MS)
    }
    const main = collapsed(read('src/renderer/src/styles/main.css'))
    for (const rule of [
      `.boot-wave-backdrop {
        transition: opacity var(--dur-boot-fade) var(--ease-soft);
      }`,
      `.boot-wave-dots {
        transition: opacity calc(var(--dur-boot-fade) * 0.7) var(--ease-soft);
      }`,
      `[data-leaving] > .boot-wave-backdrop,
      [data-leaving] > .boot-wave-dots {
        opacity: 0;
      }`
    ]) {
      expect(main).toContain(collapsed(rule))
    }
  })
})
