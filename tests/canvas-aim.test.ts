import { describe, it, expect } from 'vitest'
import {
  aimAt,
  aimSide,
  outlineDepth,
  outlineDistance,
  refusesEnd,
  type AimShape
} from '../src/renderer/src/components/canvas/canvas-aim'

/** Which shape takes the end of an arrow (arrows spec, S-2). */

const box = (id: string, x: number, y: number, z = 1): AimShape => ({
  id,
  outline: 'rect',
  x,
  y,
  width: 100,
  height: 60,
  z
})
const diamond: AimShape = { id: 'd', outline: 'diamond', x: 0, y: 0, width: 100, height: 100, z: 1 }
const ellipse: AimShape = { id: 'o', outline: 'ellipse', x: 0, y: 0, width: 100, height: 60, z: 1 }
const none = (): boolean => false

describe('outlineDistance', () => {
  it('is 0 inside a box and the straight distance outside it', () => {
    expect(outlineDistance(box('a', 0, 0), { x: 50, y: 30 })).toBe(0)
    expect(outlineDistance(box('a', 0, 0), { x: 120, y: 30 })).toBe(20)
    expect(outlineDistance(box('a', 0, 0), { x: 130, y: 100 })).toBeCloseTo(50)
  })

  it('leaves the empty corner of a diamond outside it', () => {
    expect(outlineDistance(diamond, { x: 50, y: 50 })).toBe(0)
    // The corner of its box is half a diagonal from the side.
    expect(outlineDistance(diamond, { x: 100, y: 0 })).toBeCloseTo(Math.hypot(25, 25))
    expect(outlineDistance(diamond, { x: 120, y: 50 })).toBeCloseTo(20)
  })

  it('leaves the empty corner of an ellipse outside it', () => {
    expect(outlineDistance(ellipse, { x: 50, y: 30 })).toBe(0)
    expect(outlineDistance(ellipse, { x: 120, y: 30 })).toBeCloseTo(20, 0)
    expect(outlineDistance(ellipse, { x: 0, y: 0 })).toBeGreaterThan(12)
  })
})

describe('aimAt', () => {
  const two = [box('a', 0, 0), box('b', 140, 0)]

  it('reaches 24 outside the outline and no further', () => {
    expect(aimAt({ x: -24, y: 30 }, two, none, 24)).toBe('a')
    expect(aimAt({ x: -25, y: 30 }, two, none, 24)).toBeNull()
  })

  it('takes the nearest shape in reach', () => {
    expect(aimAt({ x: 115, y: 30 }, two, none, 24)).toBe('a')
    expect(aimAt({ x: 125, y: 30 }, two, none, 24)).toBe('b')
  })

  it('lets the shape under the pointer decide alone, even when it refuses', () => {
    const near = [box('a', 0, 0), box('b', 110, 0)]
    expect(aimAt({ x: 95, y: 30 }, near, (id) => id === 'a', 24)).toBeNull()
  })

  it('passes over a refusing shape that is only near', () => {
    expect(aimAt({ x: 118, y: 30 }, two, (id) => id === 'a', 24)).toBe('b')
  })

  it('takes the topmost where two overlap, the later one on a tie', () => {
    const over = [box('low', 0, 0, 1), box('high', 20, 0, 5), box('later', 20, 0, 5)]
    expect(aimAt({ x: 50, y: 30 }, over, none, 24)).toBe('later')
    expect(aimAt({ x: 50, y: 30 }, [over[1], over[0]], none, 24)).toBe('high')
  })
})

describe('aimSide', () => {
  const at = { x: 0, y: 0, width: 100, height: 60 }

  it('gives the middle of a side within 14 and nothing further', () => {
    expect(aimSide({ x: 112, y: 33 }, at, 14)).toEqual({ x: 100, y: 30 })
    expect(aimSide({ x: 50, y: -14 }, at, 14)).toEqual({ x: 50, y: 0 })
    expect(aimSide({ x: 50, y: -15 }, at, 14)).toBeNull()
    expect(aimSide({ x: 100, y: 0 }, at, 14)).toBeNull()
  })
})

describe('refusesEnd', () => {
  const others = [
    { source: 'a', target: 'c' },
    { source: 'd', target: 'b' }
  ]
  const arrow = { source: 'a', target: 'b' }

  it('refuses the shape at the other end', () => {
    expect(refusesEnd('a', 'target', arrow, others)).toBe(true)
    expect(refusesEnd('b', 'source', arrow, others)).toBe(true)
  })

  it('refuses a shape that would repeat an arrow going the same way', () => {
    expect(refusesEnd('c', 'target', arrow, others)).toBe(true)
    expect(refusesEnd('d', 'source', arrow, others)).toBe(true)
    // The other direction is another arrow.
    expect(refusesEnd('c', 'source', arrow, others)).toBe(false)
    expect(refusesEnd('d', 'target', arrow, others)).toBe(false)
  })

  it('takes the shape the end is already on', () => {
    expect(refusesEnd('b', 'target', arrow, others)).toBe(false)
  })
})

describe('outlineDepth', () => {
  it('is how far inside the drawn outline a point is, and 0 outside', () => {
    expect(outlineDepth(box('a', 0, 0), { x: 90, y: 30 })).toBe(10)
    expect(outlineDepth(box('a', 0, 0), { x: 50, y: 30 })).toBe(30)
    expect(outlineDepth(box('a', 0, 0), { x: 120, y: 30 })).toBe(0)
  })

  it('follows the side of a diamond and the curve of an ellipse', () => {
    // The middle of a diamond is half a diagonal from each side; its empty corner is outside.
    expect(outlineDepth(diamond, { x: 50, y: 50 })).toBeCloseTo(Math.hypot(25, 25))
    expect(outlineDepth(diamond, { x: 100, y: 0 })).toBe(0)
    expect(outlineDepth(ellipse, { x: 95, y: 30 })).toBeCloseTo(5, 0)
    expect(outlineDepth(ellipse, { x: 50, y: 30 })).toBeCloseTo(30, 0)
  })
})
