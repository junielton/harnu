import { describe, expect, it } from 'vitest'
import { stepInMiddle, stepOut } from '../src/renderer/src/components/canvas/canvas-middle-step'
import { ARROW_HEADS } from '../src/renderer/src/components/canvas/canvas-heads'
import { mergeCanvasStyle } from '../src/renderer/src/components/canvas/canvas-style'
import type { CanvasDocument, CanvasEdge } from '../src/main/canvas-core'
import { applyCanvasOps } from '../src/main/mcp/canvas-ops'

/**
 * Taking a step out of the middle (arrows spec, S-10): what a deletion by hand writes, and where
 * it deletes as any other.
 */

const edge = (id: string, source: string, target: string, more = {}): CanvasEdge => ({
  id,
  source,
  target,
  origin: 'agent',
  ...more
})

const board = (edges: CanvasEdge[], frames: string[] = []) => ({
  nodes: ['a', 's', 'b', 'c', ...frames].map((id) => ({
    id,
    shape: frames.includes(id) ? 'frame' : 'box'
  })),
  edges
})

describe('stepOut', () => {
  const into = edge('e-1', 'a', 's', {
    label: 'sends',
    router: 'manhattan',
    props: {
      kept: 1,
      style: { tone: 'green', motion: 'flow', startHead: 'circle' },
      path: { labelAt: 0.25, bends: [{ x: 10, y: 20 }], runs: [{ axis: 'v', at: 5 }] }
    }
  })
  const out = edge('e-2', 's', 'b', {
    label: 'gets',
    router: 'orth',
    props: { style: { tone: 'red', stroke: 'dashed', endHead: 'diamond' } }
  })

  it('joins the neighbours with the arrow in, which takes the end head of the arrow out', () => {
    const given = board([into, out])
    const before = structuredClone(given)
    expect(stepOut(given, 's')).toStrictEqual({
      id: 'e-1',
      source: 'a',
      target: 'b',
      label: 'sends',
      origin: 'agent',
      props: {
        kept: 1,
        style: { tone: 'green', motion: 'flow', startHead: 'circle', endHead: 'diamond' }
      }
    })
    expect(given, 'the board that went in is not changed').toStrictEqual(before)
  })

  it('gives the default end head back when the arrow out has none written', () => {
    const headed = edge('e-1', 'a', 's', { props: { style: { endHead: 'bar' } } })
    expect(stepOut(board([headed, edge('e-2', 's', 'b')]), 's')).toStrictEqual(
      edge('e-1', 'a', 'b')
    )
  })

  it('takes an end head this build does not know as it is written', () => {
    const later = edge('e-2', 's', 'b', { props: { style: { endHead: 'later' } } })
    expect(stepOut(board([edge('e-1', 'a', 's'), later]), 's')).toStrictEqual(
      edge('e-1', 'a', 'b', { props: { style: { endHead: 'later' } } })
    )
  })

  it('keeps the keys of the path that a hand-made path does not end', () => {
    const known = edge('e-1', 'a', 's', { props: { path: { labelAt: 0.5, later: true } } })
    expect(stepOut(board([known, edge('e-2', 's', 'b')]), 's')).toStrictEqual(
      edge('e-1', 'a', 'b', { props: { path: { later: true } } })
    )
  })

  it.each([
    ['two arrows in', [edge('1', 'a', 's'), edge('2', 'c', 's'), edge('3', 's', 'b')]],
    ['two arrows out', [edge('1', 'a', 's'), edge('2', 's', 'b'), edge('3', 's', 'c')]],
    ['no arrow out', [edge('1', 'a', 's')]],
    ['no arrow in', [edge('1', 's', 'b')]],
    ['no arrow at all', [edge('1', 'a', 'b')]],
    [
      'the neighbours already joined',
      [edge('1', 'a', 's'), edge('2', 's', 'b'), edge('3', 'a', 'b')]
    ],
    ['one neighbour on both sides', [edge('1', 'a', 's'), edge('2', 's', 'a')]],
    ['a loop alone', [edge('1', 's', 's')]],
    ['a loop and an arrow in', [edge('1', 'a', 's'), edge('2', 's', 's')]],
    ['a loop and an arrow out', [edge('1', 's', 's'), edge('2', 's', 'b')]]
  ])('deletes as today with %s', (_what, edges) => {
    expect(stepOut(board(edges), 's')).toBeNull()
  })

  it('joins although the neighbours are joined the other way', () => {
    const edges = [edge('1', 'a', 's'), edge('2', 's', 'b'), edge('3', 'b', 'a')]
    expect(stepOut(board(edges), 's')).toStrictEqual(edge('1', 'a', 'b'))
  })

  it('never joins around a frame, but joins arrows that end in one', () => {
    const through = [edge('1', 'a', 'f'), edge('2', 'f', 'b')]
    expect(stepOut(board(through, ['f']), 'f')).toBeNull()
    const ends = [edge('1', 'f', 's'), edge('2', 's', 'g')]
    expect(stepOut(board(ends, ['f', 'g']), 's')).toStrictEqual(edge('1', 'f', 'g'))
  })

  it('deletes as today a shape that is not on the board', () => {
    expect(stepOut(board([edge('1', 'a', 's'), edge('2', 's', 'b')]), 'gone')).toBeNull()
  })
})

describe('a step put in the middle and taken out again', () => {
  const values = [undefined, ...ARROW_HEADS]
  const pairs = values.flatMap((start) => values.map((end) => [start, end] as const))

  it.each(pairs)('gives the arrow back with start %s and end %s', (start, end) => {
    const props = mergeCanvasStyle(
      { style: { tone: 'amber', stroke: 'dotted', motion: 'flow' } },
      { startHead: start ?? null, endHead: end ?? null }
    )
    const arrow = edge('e-1', 'a', 'b', { label: 'sends', props })
    const [first, second] = stepInMiddle(arrow, 's', 'e-2')
    expect(stepOut(board([first, second]), 's')).toStrictEqual(arrow)
  })
})

describe('remove_node from a session', () => {
  it('never joins the neighbours', () => {
    const doc = {
      capycanvas: 1,
      meta: { title: 't' },
      nodes: ['a', 's', 'b'].map((id, i) => ({
        id,
        shape: 'box',
        x: i * 200,
        y: 0,
        width: 120,
        height: 60,
        origin: 'agent'
      })),
      edges: [edge('e-1', 'a', 's'), edge('e-2', 's', 'b')]
    } as unknown as CanvasDocument
    const result = applyCanvasOps({ doc, ops: [{ op: 'remove_node', id: 's' }], mintId: () => 'x' })
    expect(result.ok && result.doc.edges).toEqual([])
  })
})
