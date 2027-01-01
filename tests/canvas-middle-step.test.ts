import { describe, expect, it, vi } from 'vitest'
import {
  nearestOnLine,
  pathPoints,
  type PathSegment
} from '../src/renderer/src/components/canvas/canvas-arrow'
import {
  arrowUnder,
  createLineMeasure,
  stepInMiddle,
  takesStep
} from '../src/renderer/src/components/canvas/canvas-middle-step'
import type { CanvasEdge } from '../src/main/canvas-core'

describe('arrowUnder', () => {
  const flat = {
    id: 'flat',
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 }
    ]
  }

  it('lights within 8 px on screen, not past it', () => {
    for (const zoom of [0.5, 1, 1.5]) {
      expect(arrowUnder([flat], { x: 50, y: 8 / zoom }, zoom), `8 at ${zoom}`).toBe('flat')
      expect(arrowUnder([flat], { x: 50, y: -7 / zoom }, zoom), `-7 at ${zoom}`).toBe('flat')
      expect(arrowUnder([flat], { x: 50, y: 9 / zoom }, zoom), `9 at ${zoom}`).toBeNull()
    }
  })

  it('measures to the line as drawn, not to a straight line between its ends', () => {
    const corner = {
      id: 'corner',
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 }
      ]
    }
    expect(arrowUnder([corner], { x: 100, y: 50 }, 1)).toBe('corner')
    expect(arrowUnder([corner], { x: 50, y: 50 }, 1)).toBeNull()
  })

  it('takes the nearest line, and the one drawn on top of two as near', () => {
    const near = {
      id: 'near',
      points: [
        { x: 0, y: 4 },
        { x: 100, y: 4 }
      ]
    }
    expect(arrowUnder([near, flat], { x: 50, y: 3 }, 1)).toBe('near')
    expect(arrowUnder([flat, near], { x: 50, y: 3 }, 1)).toBe('near')
    expect(arrowUnder([near, flat], { x: 50, y: 2 }, 1)).toBe('flat')
    expect(arrowUnder([flat, near], { x: 50, y: 2 }, 1)).toBe('near')
  })

  it('finds nothing on an empty board or a line with no points', () => {
    expect(arrowUnder([], { x: 0, y: 0 }, 1)).toBeNull()
    expect(arrowUnder([{ id: 'none', points: [] }], { x: 0, y: 0 }, 1)).toBeNull()
  })
})

describe('stepInMiddle', () => {
  const arrow: CanvasEdge = {
    id: 'e-1',
    source: 'a',
    target: 'b',
    label: 'sends',
    origin: 'agent',
    router: 'manhattan',
    props: {
      kept: 1,
      style: { tone: 'green', motion: 'flow', startHead: 'circle', endHead: 'diamond' },
      path: { labelAt: 0.25, bends: [{ x: 10, y: 20 }], runs: [{ axis: 'v', at: 5 }] }
    }
  }

  it('ends the arrow at the shape and starts a new one there', () => {
    const before = structuredClone(arrow)
    const [first, second] = stepInMiddle(arrow, 's', 'e-2')
    expect(first).toStrictEqual({
      id: 'e-1',
      source: 'a',
      target: 's',
      label: 'sends',
      origin: 'agent',
      props: { kept: 1, style: { tone: 'green', motion: 'flow', startHead: 'circle' } }
    })
    expect(second).toStrictEqual({
      id: 'e-2',
      source: 's',
      target: 'b',
      origin: 'operator',
      props: { style: { tone: 'green', motion: 'flow', endHead: 'diamond' } }
    })
    expect(arrow, 'the arrow that went in is not changed').toStrictEqual(before)
  })

  it('gives the second the default end head, or none, as the arrow had it', () => {
    const plain: CanvasEdge = { id: 'e-1', source: 'a', target: 'b', origin: 'agent' }
    expect(stepInMiddle(plain, 's', 'e-2')).toStrictEqual([
      { id: 'e-1', source: 'a', target: 's', origin: 'agent' },
      { id: 'e-2', source: 's', target: 'b', origin: 'operator' }
    ])
    const bare: CanvasEdge = { ...plain, props: { style: { endHead: 'none' } } }
    const [first, second] = stepInMiddle(bare, 's', 'e-2')
    expect(first.props).toBeUndefined()
    expect(second.props).toStrictEqual({ style: { endHead: 'none' } })
  })

  it('leaves no empty style or props behind', () => {
    const shaped: CanvasEdge = {
      id: 'e-1',
      source: 'a',
      target: 'b',
      origin: 'operator',
      props: { style: { startHead: 'bar' }, path: { labelAt: 0.5 } }
    }
    const [first, second] = stepInMiddle(shaped, 's', 'e-2')
    expect(first.props).toStrictEqual({ style: { startHead: 'bar' } })
    expect(second).toStrictEqual({ id: 'e-2', source: 's', target: 'b', origin: 'operator' })
  })

  it('splits a loop into a way out and a way back', () => {
    const loop: CanvasEdge = { id: 'e-1', source: 'a', target: 'a', origin: 'agent' }
    const [first, second] = stepInMiddle(loop, 's', 'e-2')
    expect([first.source, first.target, second.source, second.target]).toEqual(['a', 's', 's', 'a'])
  })
})

describe('stepInMiddle and what S-6 does not name', () => {
  it('keeps the keys of the path that a hand-made path does not end', () => {
    const arrow: CanvasEdge = {
      id: 'e-1',
      source: 'a',
      target: 'b',
      origin: 'agent',
      props: { path: { labelAt: 0.5, bends: [{ x: 1, y: 2 }], later: { kept: true } } }
    }
    const [first, second] = stepInMiddle(arrow, 's', 'e-2')
    expect(first.props).toStrictEqual({ path: { later: { kept: true } } })
    expect(second.props).toBeUndefined()
  })
})

describe('takesStep', () => {
  const free = { tool: 'select', frame: false, arrows: 0, selected: false, selection: 0 } as const

  it('takes one shape with no arrows, dragged alone in Select', () => {
    expect(takesStep(free)).toBe(true)
    // Another shape is selected: only the pressed one moves.
    expect(takesStep({ ...free, selection: 2 })).toBe(true)
    expect(takesStep({ ...free, selected: true, selection: 1 })).toBe(true)
  })

  it('takes nothing when more than one thing is selected and the pressed shape is among them', () => {
    expect(takesStep({ ...free, selected: true, selection: 2 })).toBe(false)
  })

  it('takes no frame, no shape with an arrow and nothing outside Select', () => {
    expect(takesStep({ ...free, frame: true })).toBe(false)
    expect(takesStep({ ...free, arrows: 1 })).toBe(false)
    for (const tool of ['hand', 'arrow', 'box', 'eraser'] as const) {
      expect(takesStep({ ...free, tool }), tool).toBe(false)
    }
  })
})

/** Where a cubic is at `t`. */
const cubic = (t: number, p: readonly { x: number; y: number }[]): { x: number; y: number } => {
  const u = 1 - t
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return {
    x: w.reduce((sum, k, i) => sum + k * p[i].x, 0),
    y: w.reduce((sum, k, i) => sum + k * p[i].y, 0)
  }
}

/** A move, as X6 holds it: reading its start throws. */
const moveTo = (end: { x: number; y: number }): PathSegment => ({
  type: 'M',
  end,
  get start(): never {
    throw new Error('Moveto segments have no start')
  }
})

/** The path `M a C b c d`, as X6 holds it. */
const curve = (p: readonly { x: number; y: number }[]): PathSegment[] => [
  moveTo(p[0]),
  { type: 'C', start: p[0], controlPoint1: p[1], controlPoint2: p[2], end: p[3] }
]

describe('pathPoints', () => {
  /** Symmetric, so its middle is on the straight line between its ends: X6 takes it for one. */
  const s = [
    { x: 0, y: 0 },
    { x: 400, y: 0 },
    { x: 0, y: 300 },
    { x: 400, y: 300 }
  ]

  it('follows an S curve where it is drawn, with few points', () => {
    const points = pathPoints(curve(s))
    for (let i = 0; i <= 200; i++) {
      const on = nearestOnLine(points, cubic(i / 200, s))!
      const at = cubic(i / 200, s)
      expect(Math.hypot(on.x - at.x, on.y - at.y), `at ${i / 200}`).toBeLessThanOrEqual(0.3)
    }
    expect(points.length).toBeLessThan(200)
    expect(points[0]).toEqual(s[0])
    expect(points[points.length - 1]).toEqual(s[3])
  })

  it('gives the share of the length a point of the line is at', () => {
    const points = pathPoints(curve(s))
    const dense = Array.from({ length: 2001 }, (_, i) => cubic(i / 2000, s))
    const lengths = dense.map((p, i) =>
      i === 0 ? 0 : Math.hypot(p.x - dense[i - 1].x, p.y - dense[i - 1].y)
    )
    const total = lengths.reduce((a, b) => a + b, 0)
    for (const i of [240, 400, 1500]) {
      const share = lengths.slice(0, i + 1).reduce((a, b) => a + b, 0) / total
      expect(nearestOnLine(points, dense[i])!.share, `${i}`).toBeCloseTo(share, 3)
    }
  })

  it('keeps straight pieces as their ends', () => {
    expect(
      pathPoints([
        moveTo({ x: 0, y: 0 }),
        { type: 'L', end: { x: 100, y: 0 } },
        { type: 'L', end: { x: 100, y: 50 } }
      ])
    ).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 }
    ])
  })
})

describe('createLineMeasure', () => {
  const line = (i: number, y = i * 50): { id: string; d: string; segments: PathSegment[] } => ({
    id: `e-${i}`,
    d: `M 0 ${y} L 1000 ${y}`,
    segments: [moveTo({ x: 0, y }), { type: 'L', end: { x: 1000, y } }]
  })
  const board = Array.from({ length: 400 }, (_, i) => line(i))

  it('measures only the lines that can be in reach, and each once while it holds still', () => {
    const points = vi.fn(pathPoints)
    const measure = createLineMeasure(points)
    expect(measure.near(board, { x: 500, y: 154 }, 8).map((l) => l.id)).toEqual(['e-3'])
    expect(points).toHaveBeenCalledTimes(1)
    // The pointer stays, moves on to another line and comes back, and a new drag asks again.
    measure.near(board, { x: 600, y: 153 }, 8)
    measure.near(board, { x: 600, y: 252 }, 8)
    measure.near(board, { x: 500, y: 154 }, 8)
    expect(points).toHaveBeenCalledTimes(2)
    expect(measure.near(board, { x: 500, y: 180 }, 8)).toEqual([])
    expect(points).toHaveBeenCalledTimes(2)
  })

  it('measures a line again when it changes', () => {
    const points = vi.fn(pathPoints)
    const measure = createLineMeasure(points)
    measure.near(board, { x: 500, y: 150 }, 8)
    const changed = board.map((l, i) => (i === 3 ? line(3, 151) : l))
    const [found] = measure.near(changed, { x: 500, y: 150 }, 8)
    expect(points).toHaveBeenCalledTimes(2)
    expect(found.points[0]).toEqual({ x: 0, y: 151 })
  })

  it('takes in a curve that bulges far from its ends', () => {
    const measure = createLineMeasure()
    const bulge = [
      { x: 0, y: 0 },
      { x: 0, y: 400 },
      { x: 400, y: 400 },
      { x: 400, y: 0 }
    ]
    const found = measure.near(
      [{ id: 'e-1', d: 'bulge', segments: curve(bulge) }],
      cubic(0.5, bulge),
      8
    )
    expect(found.map((l) => l.id)).toEqual(['e-1'])
  })

  it('forgets the lines that are gone', () => {
    const measure = createLineMeasure()
    measure.near(board, { x: 500, y: 150 }, 8)
    measure.near(board.slice(0, 2), { x: 500, y: 0 }, 8)
    expect(measure.size).toBe(2)
  })
})
