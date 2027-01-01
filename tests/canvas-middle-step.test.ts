import { describe, expect, it } from 'vitest'
import { arrowUnder, stepInMiddle } from '../src/renderer/src/components/canvas/canvas-middle-step'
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
