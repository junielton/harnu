// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import * as bootWave from '../src/renderer/src/lib/boot-wave'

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
    beginPath(): void {},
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
