import { describe, it, expect } from 'vitest'
import {
  ghostPlaces,
  takesElbow,
  type Direction
} from '../src/renderer/src/components/canvas/canvas-next-step'
import type { DrawnRect } from '../src/renderer/src/components/canvas/canvas-edit'

/** Where the ghosts of the next step go (canvas arrows S-7): one pure function, no graph. */

const rect = (x: number, y: number, width = 140, height = 60): DrawnRect => ({
  x,
  y,
  width,
  height
})
const FROM = rect(0, 0)
const SIZE = { width: 140, height: 60 }

const places = (
  direction: Direction,
  count: number,
  shapes: readonly DrawnRect[] = []
): DrawnRect[] | null => ghostPlaces(FROM, SIZE, direction, count, shapes)

/** The shortest distance between two boxes; 0 when they touch or overlap. */
const apart = (a: DrawnRect, b: DrawnRect): number =>
  Math.hypot(
    Math.max(a.x - b.x - b.width, b.x - a.x - a.width, 0),
    Math.max(a.y - b.y - b.height, b.y - a.y - a.height, 0)
  )

describe('the place of the ghosts', () => {
  it('is 96 from the shape in each direction, centred on it', () => {
    expect(places('right', 1)).toEqual([rect(236, 0)])
    expect(places('left', 1)).toEqual([rect(-236, 0)])
    expect(places('down', 1)).toEqual([rect(0, 156)])
    expect(places('up', 1)).toEqual([rect(0, -156)])
  })

  it('is a row 40 apart, the first one topmost or leftmost', () => {
    expect(places('right', 2)).toEqual([rect(236, -50), rect(236, 50)])
    expect(places('left', 3)).toEqual([rect(-236, -100), rect(-236, 0), rect(-236, 100)])
    expect(places('down', 2)).toEqual([rect(-90, 156), rect(90, 156)])
    expect(places('up', 3)).toEqual([rect(-180, -156), rect(0, -156), rect(180, -156)])
  })

  it('takes the size of the new shape, not of the one it leaves', () => {
    expect(ghostPlaces(rect(0, 0, 132, 80), { width: 160, height: 56 }, 'right', 1, [])).toEqual([
      rect(228, 12, 160, 56)
    ])
  })
})

describe('keeps clear of shapes', () => {
  it('steps the row out, as one, by its size in the direction of travel plus 40', () => {
    // In the way of the lower ghost only.
    const wall = rect(236, 80, 20, 20)
    expect(places('right', 2, [wall])).toEqual([rect(416, -50), rect(416, 50)])
    expect(places('left', 1, [rect(-200, 0, 20, 20)])).toEqual([rect(-416, 0)])
    expect(places('down', 1, [rect(0, 180, 20, 20)])).toEqual([rect(0, 256)])
    expect(places('up', 1, [rect(0, -140, 20, 20)])).toEqual([rect(0, -256)])
  })

  it('counts a shape 8 px away, not one further', () => {
    // Under the ghost at 236..376 × 0..60.
    expect(places('right', 1, [rect(300, 68)])).toEqual([rect(596, 0)])
    expect(places('right', 1, [rect(300, 69)])).toEqual([rect(236, 0)])
    // Off a corner: 8 across and 8 down is more than 8 away.
    expect(places('right', 1, [rect(384, 68)])).toEqual([rect(236, 0)])
  })

  it('finds the twelfth step and shows none beyond it', () => {
    // Steps are 180 apart from 236: the twelfth puts the ghost at 2396.
    const wall = (to: number): DrawnRect => rect(200, -10, to - 200, 80)
    expect(places('right', 1, [wall(2387)])).toEqual([rect(2396, 0)])
    expect(places('right', 1, [wall(2388)])).toBeNull()
  })

  it('never puts a ghost within 8 px of a shape, whatever is on the board', () => {
    // A fixed scatter, the same on every run.
    let seed = 7
    const random = (to: number): number => (seed = (seed * 48271) % 2147483647) % to
    const directions: Direction[] = ['up', 'down', 'left', 'right']
    let shown = 0
    for (let board = 0; board < 300; board++) {
      const shapes = Array.from({ length: 1 + random(40) }, () =>
        rect(random(2400) - 1200, random(1600) - 800, 20 + random(200), 20 + random(120))
      )
      const count = 1 + random(6)
      const row = places(directions[random(4)], count, shapes)
      if (!row) continue
      shown++
      expect(row).toHaveLength(count)
      for (const ghost of row) {
        for (const shape of shapes) expect(apart(ghost, shape)).toBeGreaterThan(8)
        for (const other of row) {
          if (other !== ghost) expect(apart(ghost, other)).toBeGreaterThanOrEqual(40)
        }
      }
    }
    expect(shown, 'the scatter leaves room often enough to prove something').toBeGreaterThan(100)
  })
})

describe('the line of an arrow to the left', () => {
  const from = { ...FROM, outline: 'rect' as const }
  const to = (x: number, y: number) => ({ ...rect(x, y), outline: 'rect' as const })

  it('is an elbow while it goes out of the left side and into the right side', () => {
    expect(takesElbow(from, to(-236, 0), [])).toBe(true)
    expect(takesElbow(from, to(-236, -100), [])).toBe(true)
    expect(takesElbow(from, to(-2396, 0), [])).toBe(true)
    // Further off up or down than across, it would go out of the top.
    expect(takesElbow(from, to(-236, -250), [])).toBe(false)
  })

  it('stays automatic when the elbow would cross a shape', () => {
    // In the gap, on the level line.
    expect(takesElbow(from, to(-236, 0), [rect(-60, 20, 20, 20)])).toBe(false)
    // On the upright run, halfway.
    expect(takesElbow(from, to(-236, -100), [rect(-60, -40, 20, 20)])).toBe(false)
    // Beside the line, and against it without crossing.
    expect(takesElbow(from, to(-236, 0), [rect(-60, 60, 20, 20)])).toBe(true)
    expect(takesElbow(from, to(-236, 0), [rect(-60, 30, 20, 20)])).toBe(true)
  })
})
