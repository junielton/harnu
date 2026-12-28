import { describe, it, expect } from 'vitest'
import {
  cellsShownFor,
  exportFrame,
  pictureFrame,
  type BoardGeometry
} from '../src/renderer/src/components/canvas/canvas-problems'

/**
 * Canvas export S-1: the size of an export and what `ids` keeps in it (spec
 * `docs/specs/2026-12-28-canvas-export/spec.md`, AC-4 and AC-5). The picture itself is drawn by the
 * app's own window: `tests/e2e/ci/canvas-export.spec.ts`.
 */

const area = (width: number, height: number) => ({ x: 100, y: 50, width, height })

describe('sizes an export', () => {
  it('has 2 pixels per board unit, with 24 units around the board', () => {
    expect(exportFrame(area(200, 100))).toEqual({
      x: 76,
      y: 26,
      width: 248,
      height: 148,
      scale: 2,
      pixels: { width: 496, height: 296 }
    })
    // Far past what a session is given, and still at 2.
    expect(exportFrame(area(3000, 2000)).pixels).toEqual({ width: 6096, height: 4096 })
  })

  it('keeps 2 while the longest side fits in 8192 px', () => {
    expect(exportFrame(area(4048, 100))).toMatchObject({ scale: 2, pixels: { width: 8192 } })
  })

  it('has less only when a side would pass 8192 px', () => {
    const wide = exportFrame(area(5000, 1000))
    expect(wide.pixels).toEqual({ width: 8192, height: Math.round(1048 * (8192 / 5048)) })
    expect(wide.scale).toBe(1.62)

    const tall = exportFrame(area(100, 20_000))
    expect(tall.pixels.height).toBe(8192)
    expect(tall.scale).toBe(0.41)
  })

  it('leaves the picture a session gets at its size', () => {
    expect(pictureFrame(area(200, 100))).toMatchObject({
      scale: 2,
      pixels: { width: 496, height: 296 }
    })
    expect(pictureFrame(area(3000, 2000))).toMatchObject({
      scale: 0.51,
      pixels: { width: 1568, height: 1054 }
    })
  })
})

describe('an export of some nodes', () => {
  const node = (id: string, around?: string[]): BoardGeometry['nodes'][number] => ({
    id,
    box: { x: 0, y: 0, width: 10, height: 10 },
    ...(around ? { around } : {})
  })
  const arrow = (id: string, source: string, target: string): BoardGeometry['arrows'][number] => ({
    id,
    source,
    target,
    points: []
  })
  const geometry: BoardGeometry = {
    layout: 'rows',
    nodes: [node('a'), node('b'), node('c'), node('phase', ['a', 'b'])],
    arrows: [arrow('ab', 'a', 'b'), arrow('bc', 'b', 'c')],
    texts: []
  }
  const shown = (ids: string[]): string[] => [...cellsShownFor(geometry, ids)].sort()

  it('shows those nodes and the arrows between them, and nothing else', () => {
    expect(shown(['a', 'b'])).toEqual(['a', 'ab', 'b'])
    expect(shown(['a', 'c'])).toEqual(['a', 'c'])
  })

  it('reads an arrow id as its two ends', () => {
    expect(shown(['bc'])).toEqual(['b', 'bc', 'c'])
  })

  it('reads a frame id as the frame and the nodes it is around', () => {
    expect(shown(['phase'])).toEqual(['a', 'ab', 'b', 'phase'])
  })
})
