/**
 * How much work a board is to draw, counted from its file (design.md §6 "A board too big to draw at once").
 * Nothing here draws: the counts were set against the built app, and these pin which boards they let through.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import * as path from 'node:path'
import type { CanvasDocument, CanvasEdge, CanvasNode } from '../src/main/canvas-core'
import { emptyCanvasDocument } from '../src/main/canvas-core'
import { applyCanvasOps } from '../src/main/mcp/canvas-ops'
import { CANVAS_WORK_LIMIT, canvasWork } from '../src/renderer/src/lib/canvas-work'

const REFERENCES = path.resolve(import.meta.dirname, '../resources/skills/skills/canvas/references')

type Fields<T> = Partial<T> | ((i: number) => Partial<T>)
const of = <T>(fields: Fields<T>, i: number): Partial<T> =>
  typeof fields === 'function' ? fields(i) : fields

/** `count` boxes in rows of `columns`, 220 x 200 apart. */
const grid = (count: number, columns: number, fields: Fields<CanvasNode> = {}): CanvasNode[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `n${i}`,
    shape: 'box',
    x: (i % columns) * 220,
    y: Math.floor(i / columns) * 200,
    width: 160,
    height: 60,
    label: `Step ${i}`,
    origin: 'agent',
    ...of(fields, i)
  }))
const arrows = (count: number, fields: Fields<CanvasEdge>): CanvasEdge[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `e${i}`,
    source: `n${i}`,
    target: `n${i + 1}`,
    origin: 'agent',
    ...of(fields, i)
  }))
const board = (nodes: CanvasNode[], edges: CanvasEdge[] = []): CanvasDocument => ({
  capycanvas: 1,
  meta: {},
  nodes,
  edges
})
/** A board as `draw_canvas` lays it out: a chain of steps with a branch at every fourth. */
function laidOut(steps: number): CanvasDocument {
  let minted = 0
  const res = applyCanvasOps({
    doc: emptyCanvasDocument('2026-12-31T00:00:00.000Z'),
    ops: Array.from({ length: steps }, (_, i) => [
      { op: 'add_node', shape: 'box', key: `k${i}`, label: `Step ${i}` },
      ...(i > 0 ? [{ op: 'add_edge', source: `k${i - 1}`, target: `k${i}` }] : []),
      ...(i > 3 && i % 4 === 0 ? [{ op: 'add_edge', source: `k${i - 4}`, target: `k${i}` }] : [])
    ]).flat(),
    mintId: (prefix) => `${prefix}-${minted++}`
  })
  if (!res.ok) throw new Error(res.message)
  return res.doc
}
const unlike = (i: number, chars: number, space: string): string =>
  Array.from({ length: chars / 5 }, (_, k) => ((i * 7919 + k * 104729) % 46656).toString(36))
    .join(space)
    .slice(0, chars)

describe('a board under the limit', () => {
  it.each(readdirSync(REFERENCES))('%s of the canvas skill, for the pane and a picture', (page) => {
    const text = readFileSync(path.join(REFERENCES, page), 'utf8')
    for (const [, block] of text.matchAll(/```json\n([\s\S]*?)```/g)) {
      let minted = 0
      const res = applyCanvasOps({
        doc: emptyCanvasDocument('2026-12-31T00:00:00.000Z'),
        ops: JSON.parse(block),
        mintId: (prefix) => `${prefix}-${minted++}`
      })
      if (!res.ok) throw new Error(res.message)
      expect(canvasWork(res.doc, 'picture')).toBeLessThan(CANVAS_WORK_LIMIT / 2)
    }
  })

  it.each([
    ['a flow of 60 steps', laidOut(60)],
    ['400 boxes with no arrow', board(grid(400, 20))],
    ['a hundred steps placed by hand, each to the next', board(grid(100, 10), arrows(99, {}))]
  ])('%s', (_name, doc) => {
    expect(canvasWork(doc, 'pane')).toBeLessThan(CANVAS_WORK_LIMIT)
  })

  it('an empty one is no work', () => {
    expect(canvasWork(board([]), 'picture')).toBe(0)
  })
})

/** A ring of four walls round `at`, so no arrow gets in. */
const walls = (x: number, y: number): CanvasNode[] =>
  [
    [x - 100, y - 100, 300, 10],
    [x - 100, y + 160, 300, 10],
    [x - 100, y - 100, 10, 270],
    [x + 190, y - 100, 10, 270]
  ].map(([x, y, width, height], i) => ({
    ...grid(1, 1)[0],
    id: `wall${i}`,
    ...{ x, y, width, height }
  }))

describe('a board over the limit', () => {
  it.each<[string, CanvasDocument]>([
    ['2,000 boxes', board(grid(2000, 50))],
    [
      '400 boxes and 800 arrows between them',
      board(
        grid(400, 20),
        arrows(800, (i) => ({ source: `n${(i * 7) % 400}`, target: `n${(i * 13 + 5) % 400}` }))
      )
    ],
    [
      'arrows to a box with walls all round it',
      board(
        [...grid(20, 5), ...walls(4000, 400), { ...grid(1, 1)[0], id: 'in', x: 4000, y: 400 }],
        arrows(6, { target: 'in' })
      )
    ],
    [
      'long words in tall boxes',
      board(grid(450, 25, (i) => ({ height: 2000, y: i * 2100, label: unlike(i, 2000, '') })))
    ],
    [
      'long texts in very wide boxes',
      board(grid(200, 1, (i) => ({ width: 7000, label: unlike(i, 2000, ' ') })))
    ],
    [
      'long subtitles',
      board(
        grid(40, 8, (i) => ({
          width: 7000,
          height: 80,
          y: i * 100,
          props: { subtitle: unlike(i, 40_000, '') }
        }))
      )
    ],
    [
      'arrows with a router of their own',
      board(
        grid(200, 20),
        arrows(199, (i) => ({ target: `n${(i * 13 + 5) % 200}`, router: 'manhattan' }))
      )
    ],
    [
      'a box as big as a country, in the way of every search',
      board(
        [...grid(40, 8), { ...grid(1, 1)[0], id: 'big', width: 900_000, height: 900_000 }],
        arrows(20, { router: 'manhattan' })
      )
    ],
    ['a box out where numbers have no steps left', board(grid(2, 1, (i) => ({ x: i * 1e18 })))]
  ])('%s', (_name, doc) => {
    expect(canvasWork(doc, 'pane')).toBeGreaterThan(CANVAS_WORK_LIMIT)
  })

  it.each<[string, CanvasDocument]>([
    [
      'one arrow a mile long past sixty boxes',
      board(
        [...grid(60, 10), { ...grid(1, 1)[0], id: 'far', x: 700_000 }],
        [{ id: 'e', source: 'n0', target: 'far', origin: 'agent' }]
      )
    ],
    [
      'tall boxes one over the other, which every line goes round',
      board(
        grid(80, 1, { height: 4000 }),
        arrows(50, (i) => ({ source: `n${i}`, target: `n${i + 2}` }))
      )
    ],
    [
      'arrows past a few of very long rows, which can go round them all',
      board(
        grid(600, 120, (i) => ({ x: (i % 120) * 2000 })),
        arrows(5, (i) => ({ source: `n${i}`, target: `n${i + 480}` }))
      )
    ],
    [
      'a thousand line breaks each',
      board(grid(40, 1, { height: 90_000, label: 'a\n'.repeat(999) }))
    ],
    [
      'a hundred pictures',
      board(grid(100, 10, { shape: 'image', props: { src: 'assets/a.png' } }))
    ],
    [
      'dots round a box of a million',
      board(grid(100, 10, { width: 9e5, height: 9e5, props: { style: { stroke: 'dotted' } } }))
    ]
  ])('for a picture, which measures what the pane does not: %s', (_name, doc) => {
    expect(canvasWork(doc, 'pane')).toBeLessThan(CANVAS_WORK_LIMIT)
    expect(canvasWork(doc, 'picture')).toBeGreaterThan(CANVAS_WORK_LIMIT)
  })
})

it('counts, so the same file is always judged the same', () => {
  const doc = laidOut(40)
  expect(canvasWork(structuredClone(doc), 'picture')).toBe(canvasWork(doc, 'picture'))
})

it('stops counting at the limit: the largest file is judged at once', () => {
  const nodes = grid(2000, 50, { label: '' })
  const doc = board(
    nodes,
    arrows(2000, (i) => ({ source: `n${(i * 7) % 2000}`, target: `n${(i * 13 + 5) % 2000}` }))
  )
  const from = performance.now()
  canvasWork(doc, 'picture')
  // Tens of milliseconds here; a slow computer gets twenty times that.
  expect(performance.now() - from).toBeLessThan(2000)
})
