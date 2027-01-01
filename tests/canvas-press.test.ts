import { describe, it, expect } from 'vitest'
import { pressTakes, type PressScene } from '../src/renderer/src/components/canvas/canvas-press'

/** What a press on the board takes, in the order of the arrows spec (S-2). */

const nothing: PressScene = {
  dots: [],
  label: null,
  handle: false,
  port: null,
  shape: null,
  lines: [],
  frame: null
}

/** Every candidate at once; each row of the order test removes the winner before it. */
const everything: PressScene = {
  dots: [{ edge: 'picked', end: 'target', distance: 4 }],
  label: 'labelled',
  handle: true,
  port: 'ported',
  shape: 'under',
  lines: [{ edge: 'near', distance: 3, selected: false }],
  frame: 'phase'
}

describe('pressTakes', () => {
  it('takes the candidates in the order of the spec', () => {
    const scene = { ...everything }
    const took = (): string => pressTakes(scene).kind

    expect(took()).toBe('end')
    scene.dots = []
    expect(took()).toBe('label')
    scene.label = null
    expect(took()).toBe('handle')
    scene.handle = false
    expect(took()).toBe('port')
    scene.port = null
    expect(took()).toBe('shape')
    scene.shape = null
    expect(took()).toBe('line')
    scene.lines = []
    expect(took()).toBe('frame')
    scene.frame = null
    expect(took()).toBe('blank')
  })

  it('names what it took', () => {
    expect(pressTakes(everything)).toEqual({ kind: 'end', edge: 'picked', end: 'target' })
    expect(pressTakes({ ...nothing, label: 'e-1' })).toEqual({ kind: 'label', edge: 'e-1' })
    expect(pressTakes({ ...nothing, port: 'n-a' })).toEqual({ kind: 'port', node: 'n-a' })
    expect(pressTakes({ ...nothing, shape: 'n-a' })).toEqual({ kind: 'shape', node: 'n-a' })
    expect(pressTakes({ ...nothing, frame: 'n-f' })).toEqual({ kind: 'frame', node: 'n-f' })
    expect(pressTakes(nothing)).toEqual({ kind: 'blank' })
  })

  it('takes a dot within 10px and not past it, the nearer of two', () => {
    const dot = (distance: number): PressScene => ({
      ...nothing,
      dots: [{ edge: 'e-1', end: 'source', distance }]
    })
    expect(pressTakes(dot(10)).kind).toBe('end')
    expect(pressTakes(dot(10.5)).kind).toBe('blank')
    expect(
      pressTakes({
        ...nothing,
        dots: [
          { edge: 'e-1', end: 'source', distance: 8 },
          { edge: 'e-1', end: 'target', distance: 6 }
        ]
      })
    ).toEqual({ kind: 'end', edge: 'e-1', end: 'target' })
  })

  it('takes a line within 8px on each side and not past it', () => {
    const line = (distance: number): PressScene => ({
      ...nothing,
      lines: [{ edge: 'e-1', distance, selected: false }]
    })
    expect(pressTakes(line(8))).toEqual({ kind: 'line', edge: 'e-1' })
    expect(pressTakes(line(8.5))).toEqual({ kind: 'blank' })
  })

  it('takes the nearest of two lines, and the selected one on a tie', () => {
    const two = (a: number, b: number): PressScene => ({
      ...nothing,
      lines: [
        { edge: 'picked', distance: a, selected: true },
        { edge: 'other', distance: b, selected: false }
      ]
    })
    expect(pressTakes(two(5, 2))).toEqual({ kind: 'line', edge: 'other' })
    expect(pressTakes(two(3, 3))).toEqual({ kind: 'line', edge: 'picked' })
    // Two arrows that share a stretch are never exactly as far apart as the pointer says.
    expect(pressTakes(two(3.2, 3))).toEqual({ kind: 'line', edge: 'picked' })
    const reversed = two(3, 3)
    reversed.lines.reverse()
    expect(pressTakes(reversed)).toEqual({ kind: 'line', edge: 'picked' })
  })
})

describe('a text that lies under a shape', () => {
  const under = (textDepth: number): PressScene => ({
    ...nothing,
    label: 'e-1',
    textDepth,
    shape: 'n-a'
  })

  it('takes the press up to 12px inside the outline, and the shape does further in', () => {
    expect(pressTakes(under(0)).kind).toBe('label')
    expect(pressTakes(under(12)).kind).toBe('label')
    expect(pressTakes(under(12.5))).toEqual({ kind: 'shape', node: 'n-a' })
  })

  it('leaves what comes before the shape to it, further in', () => {
    expect(pressTakes({ ...under(20), handle: true }).kind).toBe('handle')
    expect(pressTakes({ ...under(20), port: 'n-a' }).kind).toBe('port')
  })

  it('takes another dot of the picked arrow after its end dots and before its text', () => {
    const along = [
      { edge: 'picked', index: 0, distance: 9 },
      { edge: 'picked', index: 1, distance: 2 }
    ]
    expect(pressTakes({ ...everything, pathDots: along }).kind).toBe('end')
    expect(pressTakes({ ...everything, dots: [], pathDots: along })).toEqual({
      kind: 'dot',
      edge: 'picked',
      index: 1
    })
    const far = [{ edge: 'picked', index: 0, distance: 11 }]
    expect(pressTakes({ ...everything, dots: [], pathDots: far }).kind).toBe('label')
  })
})
