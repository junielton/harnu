// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { Graph } from '@antv/x6'
import { setActivePinia, createPinia } from 'pinia'
import {
  MAX_CANVAS_LABEL_CHARS,
  serializeCanvasDocument,
  type CanvasDocument,
  type CanvasEdge
} from '../src/main/canvas-core'
import {
  MAX_ARROW_BENDS,
  MAX_ARROW_LABEL_CHARS,
  MAX_ARROW_RUNS,
  MAX_BOARD_COORDINATE,
  mergeCanvasPath,
  readCanvasPath
} from '../src/main/canvas-path'
import { nearestOnLine } from '../src/renderer/src/components/canvas/canvas-arrow'
import {
  arrowLine,
  drawsPath,
  type LinePath,
  type LinePoint,
  type LineShape,
  type LineShaping
} from '../src/renderer/src/components/canvas/canvas-line'
import { pinned } from '../src/renderer/src/components/canvas/canvas-routing'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  bodyOf,
  down,
  focusPane,
  key,
  mountPaneReady,
  move,
  nodeEl,
  saveAndRead,
  settle,
  settleUntil,
  svgOf,
  unmountPanes,
  up
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/**
 * `props.path` of an arrow (arrows spec, S-3): what this build reads of it, how a change is
 * merged, and that a board it did not touch leaves the file as it came.
 */

it('mirrors the label cap of the file format', () => {
  expect(MAX_ARROW_LABEL_CHARS).toBe(MAX_CANVAS_LABEL_CHARS)
})

describe('nearestOnLine', () => {
  // An L: 100 to the right, then 300 down.
  const line = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 300 }
  ]

  it('gives the nearest point and its share of the whole length', () => {
    expect(nearestOnLine(line, { x: 40, y: 9 })).toEqual({ x: 40, y: 0, share: 0.1 })
    expect(nearestOnLine(line, { x: 93, y: 200 })).toEqual({ x: 100, y: 200, share: 0.75 })
  })

  it('stops at the ends, and has nothing to say about no line', () => {
    expect(nearestOnLine(line, { x: -50, y: -50 })?.share).toBe(0)
    expect(nearestOnLine(line, { x: 100, y: 900 })?.share).toBe(1)
    expect(nearestOnLine([], { x: 0, y: 0 })).toBeNull()
    expect(nearestOnLine([{ x: 3, y: 4 }], { x: 0, y: 0 })).toEqual({ x: 3, y: 4, share: 0 })
  })
})

describe('readCanvasPath', () => {
  it('reads a place between 0 and 1, ends included', () => {
    expect(readCanvasPath({ path: { labelAt: 0 } })).toEqual({ labelAt: 0 })
    expect(readCanvasPath({ path: { labelAt: 1 } })).toEqual({ labelAt: 1 })
    expect(readCanvasPath({ path: { labelAt: 0.35, later: true } })).toEqual({ labelAt: 0.35 })
  })

  it.each([
    ['no props', undefined],
    ['no path', { style: {} }],
    ['a path of another kind', { path: 'x' }],
    ['a list', { path: [0.5] }],
    ['a string place', { path: { labelAt: '0.5' } }],
    ['over 1', { path: { labelAt: 2 } }],
    ['under 0', { path: { labelAt: -1 } }],
    ['not finite', { path: { labelAt: Number.NaN } }]
  ])('reads nothing from %s', (_what, props) => {
    expect(readCanvasPath(props)).toEqual({})
  })
})

describe('a path too large to draw', () => {
  const run = (at: number) => ({ axis: 'h' as const, at, moved: true })
  const many = <T>(length: number, of: (i: number) => T): T[] =>
    Array.from({ length }, (_, i) => of(i))
  const bend = (i: number) => ({ x: i, y: i })

  it('reads points and runs up to the limits, and nothing past them', () => {
    const inside = { bends: [{ x: MAX_BOARD_COORDINATE, y: -MAX_BOARD_COORDINATE }] }
    expect(readCanvasPath({ path: inside })).toEqual(inside)
    for (const far of [MAX_BOARD_COORDINATE + 1, -1e308, Infinity, NaN]) {
      expect(
        readCanvasPath({ path: { bends: [{ x: far, y: 0 }], labelAt: 0.5 } }),
        `${far}`
      ).toEqual({ labelAt: 0.5 })
      expect(readCanvasPath({ path: { bends: [{ x: 0, y: far }] } }), `${far}`).toEqual({})
      expect(readCanvasPath({ path: { runs: [run(far)] } }), `${far}`).toEqual({})
    }
    expect(readCanvasPath({ path: { bends: many(MAX_ARROW_BENDS, bend) } }).bends).toHaveLength(20)
    expect(readCanvasPath({ path: { bends: many(MAX_ARROW_BENDS + 1, bend) } })).toEqual({})
    expect(readCanvasPath({ path: { runs: many(MAX_ARROW_RUNS, run) } }).runs).toHaveLength(100)
    expect(readCanvasPath({ path: { runs: many(MAX_ARROW_RUNS + 1, run) } })).toEqual({})
  })
})

describe('mergeCanvasPath', () => {
  it('leaves the props it was given as they were', () => {
    const props = { path: { labelAt: 0.2 } }
    mergeCanvasPath(props, { labelAt: 0.8 })
    expect(props).toEqual({ path: { labelAt: 0.2 } })
  })

  it('removing what is not there changes nothing, an empty props included', () => {
    expect(mergeCanvasPath(undefined, { labelAt: null })).toBeUndefined()
    expect(mergeCanvasPath({}, { labelAt: null })).toEqual({})
    expect(mergeCanvasPath({ path: 'odd' }, { labelAt: null })).toEqual({ path: 'odd' })
  })
})

// ── A board in the pane ────────────────────────────────────────────────────

const ids = ['n-a', 'n-b', 'n-c', 'n-d', 'n-e', 'n-f']
const nodes: CanvasDocument['nodes'] = ids.map((id, i) => ({
  id,
  shape: 'box',
  x: 40 + (i % 3) * 320,
  y: 40 + Math.floor(i / 3) * 240,
  width: 132,
  height: 52,
  label: id,
  origin: 'agent'
}))

const arrow = (id: string, source: string, target: string, extra = {}): CanvasEdge => ({
  id,
  source,
  target,
  origin: 'agent',
  ...extra
})

const EDGES: CanvasEdge[] = [
  arrow('e-over', 'n-a', 'n-b', { label: 'over', props: { path: { labelAt: 5 } } }),
  arrow('e-text', 'n-b', 'n-c', { label: 'text', props: { path: { labelAt: '0.2' } } }),
  arrow('e-kind', 'n-d', 'n-e', { label: 'kind', props: { path: 'x' } }),
  arrow('e-more', 'n-e', 'n-f', { props: { path: { later: 1 }, weight: 2 } }),
  arrow('e-bare', 'n-a', 'n-d', { label: '', router: 'manhattan' }),
  arrow('e-empty', 'n-b', 'n-e', { props: {} }),
  arrow('e-plain', 'n-c', 'n-f')
]

const DOC: CanvasDocument = {
  capycanvas: 1,
  meta: { title: 'Old', createdAt: '2026-08-01T00:00:00.000Z' },
  nodes,
  edges: EDGES
}
const BOARD = [...ids, ...EDGES.map((e) => e.id)]

let onDisk: CanvasDocument = DOC
const canvasRead = vi.fn(async (p: string) => ({ ok: true as const, path: p, doc: onDisk }))
const canvasWrite = vi.fn(async (p: string) => ({ ok: true as const, path: p, bytes: 1 }))

beforeEach(() => {
  onDisk = DOC
  canvasRead.mockClear()
  canvasWrite.mockClear()
  const api = {
    canvasRead,
    canvasWrite,
    markdownRead: vi.fn(async () => ({ ok: false as const, code: 'not-found', error: 'x' })),
    canvasWatchStart: vi.fn(async () => undefined),
    canvasWatchStop: vi.fn(async () => undefined),
    onCanvasChanged: () => () => {},
    helpersGet: vi.fn(async () => null),
    helpersSet: vi.fn()
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t: Record<string, unknown>, k: string) {
      return k in t ? t[k] : () => () => {}
    }
  })
  setActivePinia(createPinia())
})

if (!('elementFromPoint' in document)) {
  ;(document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null
}

afterEach(() => {
  unmountPanes()
  document.body.innerHTML = ''
})

/** The lines of one arrow in the file a document serialises to. */
const inFile = (doc: CanvasDocument, id: string): string => {
  const file = JSON.parse(serializeCanvasDocument(doc)) as CanvasDocument
  return JSON.stringify(file.edges.find((e) => e.id === id))
}

/** Where each arrow's label is drawn, as X6 writes it. */
const labelPlaces = (w: VueWrapper): string[] =>
  ['e-over', 'e-text', 'e-kind'].map(
    (id) => nodeEl(w, id).querySelector('.x6-edge-label')!.getAttribute('transform') ?? ''
  )

const withPath = (path: unknown): CanvasDocument => ({
  ...DOC,
  edges: EDGES.map((e) => {
    if (!['e-over', 'e-text', 'e-kind'].includes(e.id)) return e
    return path === undefined ? { ...e, props: undefined } : { ...e, props: { path } }
  })
})

async function placesOf(doc: CanvasDocument): Promise<string[]> {
  onDisk = doc
  const w = await mountPaneReady(BOARD)
  await settle()
  const places = labelPlaces(w)
  unmountPanes()
  return places
}

describe('old and odd files', () => {
  it('a wrong value in props.path draws as if it were not there', async () => {
    const without = await placesOf(withPath(undefined))
    expect(await placesOf(DOC)).toEqual(without)
    // The comparison can tell a place apart: a good value moves the label.
    expect(await placesOf(withPath({ labelAt: 0.1 }))).not.toEqual(without)
  })

  it('a node moved and saved leaves every arrow in the file byte for byte', async () => {
    const w = await mountPaneReady(BOARD)
    const shape = nodeEl(w, 'n-e')
    down(shape, [400, 300])
    move([460, 360])
    up([460, 360])
    await settle()
    const saved = await saveAndRead(w)
    expect(saved.nodes.find((n) => n.id === 'n-e')).not.toEqual(nodes[4])
    for (const edge of EDGES) expect(inFile(saved, edge.id), edge.id).toBe(inFile(DOC, edge.id))
  })
})

// ── The line of an arrow (arrows spec, S-5) ────────────────────────────────

type Outline = 'box' | 'ellipse' | 'diamond'
type Line = 'straight' | 'curve' | 'elbow'

const shape = (id: string, x: number, y: number, outline: string = 'box') => ({
  id,
  shape: outline,
  x,
  y,
  width: 120,
  height: 60,
  label: id,
  origin: 'agent' as const
})

/** An arrow with no heads, so the drawn path ends exactly on the outlines. */
const bare = (id: string, style: Record<string, string>, extra = {}): CanvasEdge =>
  arrow(id, 'a', 'b', { props: { style: { endHead: 'none', ...style } }, ...extra })

const board = (nodes: CanvasDocument['nodes'], edges: CanvasEdge[]): CanvasDocument => ({
  ...DOC,
  nodes,
  edges
})

async function mountBoard(doc: CanvasDocument): Promise<VueWrapper> {
  onDisk = doc
  const w = await mountPaneReady([...doc.nodes, ...doc.edges].map((c) => c.id))
  await settle()
  return w
}

/** The path data of an arrow's drawn line. */
const drawn = (w: VueWrapper, id: string): string =>
  nodeEl(w, id).querySelectorAll('path')[2].getAttribute('d') ?? ''

/** Path data as commands and numbers, to a tenth of a unit. */
const commands = (d: string): (string | number)[][] =>
  [...d.matchAll(/([A-Z])([^A-Z]*)/g)].map(([, name, args]) => [
    name,
    ...args
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((n) => Math.round(Number(n) * 10) / 10 || 0)
  ])

/** Where an arrow's label is drawn. */
function labelAtOf(w: VueWrapper, id: string): [number, number] {
  const transform = nodeEl(w, id).querySelector('.x6-edge-label')!.getAttribute('transform')!
  const n = transform.match(/-?[\d.]+/g)!.map(Number)
  return [Math.round(n[n.length - 2]), Math.round(n[n.length - 1])]
}

/** X6 repaints a label a job after its line: wait for the place, then let the test assert it. */
async function labelSettles(w: VueWrapper, id: string, at: readonly number[]): Promise<void> {
  await settleUntil(() => String(labelAtOf(w, id)) === String(at))
}

/** The first shape is at (0, 0), so its centre is (60, 30); the second moves. */
const PLACES: Record<string, [number, number]> = {
  'side by side': [320, 0],
  'one above the other': [0, 240],
  diagonal: [320, 240],
  'diagonal, steeper': [200, 300],
  'up and to the left': [-320, -240],
  overlapping: [80, 10],
  'in one place': [0, 0]
}

/** Worked out by hand from the table of S-5. Facing sides have the same middle for every outline. */
const PATHS: Record<string, Record<'curve' | 'elbow', string>> = {
  'side by side': {
    curve: 'M 120 30 C 220 30 220 30 320 30',
    elbow: 'M 120 30 L 320 30'
  },
  'one above the other': {
    curve: 'M 60 60 C 60 150 60 150 60 240',
    elbow: 'M 60 60 L 60 240'
  },
  diagonal: {
    curve: 'M 120 30 C 220 30 220 270 320 270',
    elbow: 'M 120 30 L 208 30 C 216 30 220 34 220 42 L 220 258 C 220 266 224 270 232 270 L 320 270'
  },
  'diagonal, steeper': {
    curve: 'M 60 60 C 60 180 260 180 260 300',
    elbow: 'M 60 60 L 60 168 C 60 176 64 180 72 180 L 248 180 C 256 180 260 184 260 192 L 260 300'
  },
  'up and to the left': {
    curve: 'M 0 30 C -100 30 -100 -210 -200 -210',
    elbow:
      'M 0 30 L -88 30 C -96 30 -100 26 -100 18 L -100 -198 C -100 -206 -104 -210 -112 -210 L -200 -210'
  },
  // The upright run is 10: the corners round at half of it. The control points stand 24 out.
  overlapping: {
    curve: 'M 120 30 C 144 30 56 40 80 40',
    elbow: 'M 120 30 L 105 30 C 101.7 30 100 31.7 100 35 L 100 35 C 100 38.3 98.3 40 95 40 L 80 40'
  },
  'in one place': {
    curve: 'M 60 60 C 60 90 60 -30 60 0',
    elbow: 'M 60 60 L 60 0'
  }
}

/** `straight` runs from outline to outline, so each outline has its own two points. */
const STRAIGHT: Record<string, Record<Outline, string>> = {
  'side by side': same('M 120 30 L 320 30'),
  'one above the other': same('M 60 60 L 60 240'),
  diagonal: {
    box: 'M 100 60 L 340 240',
    ellipse: 'M 93.3 55 L 346.7 245',
    diamond: 'M 84 48 L 356 252'
  },
  'diagonal, steeper': {
    box: 'M 80 60 L 240 300',
    ellipse: 'M 79 58.5 L 241 301.5',
    diamond: 'M 75 52.5 L 245 307.5'
  },
  'up and to the left': {
    box: 'M 20 0 L -220 -180',
    ellipse: 'M 26.7 5 L -226.7 -185',
    diamond: 'M 36 12 L -236 -192'
  },
  overlapping: {
    box: 'M 120 37.5 L 80 32.5',
    ellipse: 'M 118.2 37.3 L 81.8 32.7',
    diamond: 'M 108 36 L 92 34'
  },
  'in one place': same('M 60 60 L 60 0')
}

function same(d: string): Record<Outline, string> {
  return { box: d, ellipse: d, diamond: d }
}

describe('line types', () => {
  const cases = Object.keys(PLACES).flatMap((place) =>
    (['box', 'ellipse', 'diamond'] as const).map((outline) => ({ place, outline }))
  )

  it.each(cases)('$place, from a $outline', async ({ place, outline }) => {
    const [x, y] = PLACES[place]
    const lines: Line[] = ['straight', 'curve', 'elbow']
    const w = await mountBoard(
      board(
        [shape('a', 0, 0, outline), shape('b', x, y, outline)],
        lines.map((line) => bare(line, { line }))
      )
    )

    expect(commands(drawn(w, 'straight'))).toEqual(commands(STRAIGHT[place][outline]))
    expect(commands(drawn(w, 'curve'))).toEqual(commands(PATHS[place].curve))
    expect(commands(drawn(w, 'elbow'))).toEqual(commands(PATHS[place].elbow))
  })

  it('stops each end short of the outline by the width of the line under its head', async () => {
    const w = await mountBoard(
      board(
        [shape('a', 0, 0), shape('b', 320, 240)],
        [bare('both', { line: 'elbow', startHead: 'arrow', endHead: 'arrow' })]
      )
    )

    const d = commands(drawn(w, 'both'))
    expect(d[0]).toEqual(['M', 121.5, 30])
    expect(d.at(-1)).toEqual(['L', 318.5, 270])
  })

  it('wins over `router`', async () => {
    const w = await mountBoard(
      board(
        [shape('a', 0, 0), shape('b', 320, 240)],
        [bare('both', { line: 'straight' }, { router: 'manhattan' })]
      )
    )

    expect(commands(drawn(w, 'both'))).toEqual(commands('M 100 60 L 340 240'))
  })

  it('takes the shapes as side by side when they are as far apart across as down', async () => {
    // 100 apart in x and 100 apart in y: the tie goes to left and right.
    const w = await mountBoard(
      board(
        [shape('a', 0, 0), shape('b', 220, 160)],
        [bare('curve', { line: 'curve' }), bare('elbow', { line: 'elbow' })]
      )
    )

    expect(commands(drawn(w, 'curve'))).toEqual(commands('M 120 30 C 170 30 170 190 220 190'))
    expect(commands(drawn(w, 'elbow'))[0]).toEqual(['M', 120, 30])
    expect(commands(drawn(w, 'elbow')).at(-1)).toEqual(['L', 220, 190])
  })

  it('ends a straight line on the round corner of a box, not on the corner it does not have', async () => {
    const square = (id: string, x: number, y: number): CanvasDocument['nodes'][number] => ({
      ...shape(id, x, y),
      width: 100,
      height: 100
    })
    const w = await mountBoard(
      board([square('a', 340, 200), square('b', 480, 340)], [bare('e', { line: 'straight' })])
    )

    // The corner is a quarter circle of 7 around (433, 293), and around (487, 347). The board
    // keeps two decimals of a point: (437.95, 297.95) and (482.05, 342.05).
    expect(commands(drawn(w, 'e'))).toEqual(commands('M 437.95 297.95 L 482.05 342.05'))
  })

  it('has square corners on a box that was given them', async () => {
    const sharp = (id: string, x: number, y: number): CanvasDocument['nodes'][number] => ({
      ...shape(id, x, y),
      width: 100,
      height: 100,
      props: { style: { corners: 'sharp' } }
    })
    const w = await mountBoard(
      board([sharp('a', 340, 200), sharp('b', 480, 340)], [bare('e', { line: 'straight' })])
    )

    expect(commands(drawn(w, 'e'))).toEqual(commands('M 440 300 L 480 340'))
  })

  it.each([
    { apart: 0, down: 0, lines: ['straight', 'elbow'] },
    { apart: 2, down: 0, lines: ['straight', 'elbow'] },
    // Its first and last runs are 1 long, less than the 1.5 under a head.
    { apart: 2, down: 40, lines: ['elbow'] }
  ])('keeps its direction $apart apart and $down down', async ({ apart, down: low, lines }) => {
    const w = await mountBoard(
      board(
        [shape('a', 0, 0), shape('b', 120 + apart, low)],
        lines.map((line) => bare(line, { line, startHead: 'arrow', endHead: 'arrow' }))
      )
    )

    for (const line of lines) {
      const d0 = drawn(w, line)
      const points = commands(d0).map((c) => c.slice(-2) as number[])
      const raw = [...d0.matchAll(/-?\d+(\.\d+)?(e-?\d+)?/g)].map((m) => Number(m[0]))
      // Never back on itself, and both ends still point the way the shapes lie.
      for (let i = 1; i < points.length; i++) {
        expect(points[i][0], `${line} ${d0}`).toBeGreaterThanOrEqual(points[i - 1][0])
      }
      expect(raw.at(-2)! - raw.at(-4)!, `${line} end ${d0}`).toBeGreaterThan(0)
      expect(raw[2] - raw[0], `${line} start ${d0}`).toBeGreaterThan(0)
    }
  })

  it('leaves an arrow from a shape to itself as it draws today', async () => {
    const loop = (style: Record<string, string>): CanvasDocument =>
      board([shape('a', 0, 0)], [arrow('loop', 'a', 'a', { props: { style } })])
    const plain = await mountBoard(loop({}))
    const today = drawn(plain, 'loop')
    unmountPanes()

    for (const line of ['straight', 'curve', 'elbow']) {
      const w = await mountBoard(loop({ line }))
      expect(drawn(w, 'loop'), line).toBe(today)
      unmountPanes()
    }
  })

  it('follows a shape while it is dragged', async () => {
    const w = await mountBoard(
      board([shape('a', 0, 0), shape('b', 320, 0)], [bare('e', { line: 'curve' })])
    )

    down(nodeEl(w, 'b'), [380, 30])
    move([380, 270])
    // The button is still down.
    await settle()
    expect(commands(drawn(w, 'e'))).toEqual(commands(PATHS.diagonal.curve))
    up([380, 270])
    await settle()
    expect(commands(drawn(w, 'e'))).toEqual(commands(PATHS.diagonal.curve))
  })

  it('draws an end being moved as it will be after the release', async () => {
    const places = [shape('a', 0, 0), shape('b', 320, 0), shape('c', 320, 240)]
    const w = await mountBoard(board(places, [bare('e', { line: 'curve' })]))
    // jsdom lays nothing out: an end is only taken by a shape when the pointer is in the pane.
    bodyOf(w).getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800)
    down(svgOf(w), [220, 30])
    up([220, 30])
    await settle()

    // The end dot on `b`, carried over blank board and then onto `c`.
    down(svgOf(w), [320, 30])
    // The library redraws on a timer of its own: wait for the line, not for ticks.
    const names = (): (string | number)[] => commands(drawn(w, 'e')).map(([name]) => name)
    const curve = JSON.stringify(commands(PATHS.diagonal.curve))
    move([520, 150])
    await settleUntil(() => names().join() === 'M,L')
    expect(names()).toEqual(['M', 'L'])
    move([380, 270])
    await settleUntil(() => JSON.stringify(commands(drawn(w, 'e'))) === curve)
    expect(commands(drawn(w, 'e'))).toEqual(commands(PATHS.diagonal.curve))
    up([380, 270])
    await settle()
    expect(commands(drawn(w, 'e'))).toEqual(commands(PATHS.diagonal.curve))
    expect((await saveAndRead(w)).edges[0]).toMatchObject({
      target: 'c',
      props: { style: { line: 'curve' } }
    })
  })

  it('puts a label at the middle of its line, or at its stored place', async () => {
    const w = await mountBoard(
      board(
        [shape('a', 0, 0), shape('b', 320, 240)],
        [
          bare('middle', { line: 'elbow' }, { label: 'middle' }),
          arrow('stored', 'a', 'b', {
            label: 'stored',
            props: { style: { line: 'straight' }, path: { labelAt: 0.25 } }
          })
        ]
      )
    )

    await labelSettles(w, 'stored', [160, 105])
    // Halfway down the elbow's upright run.
    expect(labelAtOf(w, 'middle')).toEqual([220, 150])
    // A quarter of the way from (100, 60) to the drawn end, just short of (340, 240).
    expect(labelAtOf(w, 'stored')).toEqual([160, 105])
  })

  it('keeps the other labels clear of its own', async () => {
    const places = [
      shape('a', 0, 0),
      shape('b', 320, 0),
      shape('c', 160, -240),
      shape('d', 160, 240)
    ]
    const level = arrow('level', 'a', 'b', { label: 'level' })
    const upright = arrow('upright', 'c', 'd', {
      label: 'upright',
      router: 'normal',
      props: { style: { line: 'straight' } }
    })
    // The middle of each line as drawn, the 1.5 under its head left out.
    const alone = await mountBoard(board(places, [level]))
    await labelSettles(alone, 'level', [219, 30])
    expect(labelAtOf(alone, 'level')).toEqual([219, 30])
    unmountPanes()

    const w = await mountBoard(board(places, [level, upright]))
    await labelSettles(w, 'upright', [220, 29])
    expect(labelAtOf(w, 'upright')).toEqual([220, 29])
    expect(labelAtOf(w, 'level')).not.toEqual([219, 30])
  })
})

describe('through bends and runs', () => {
  type Run = NonNullable<LineShaping['runs']>[number]

  const shapeAt = (
    x: number,
    y: number,
    width = 120,
    height = 60,
    outline: LineShape['outline'] = 'rect'
  ): LineShape => ({ x, y, width, height, outline, radius: 7 })
  const h = (at: number): Run => ({ axis: 'h', at, moved: true })
  const v = (at: number): Run => ({ axis: 'v', at, moved: true })

  const tenth = (p: LinePoint): [number, number] => [
    Math.round(p.x * 10) / 10 || 0,
    Math.round(p.y * 10) / 10 || 0
  ]
  /** The two ends of a path with its corners between them. */
  const corners = (path: LinePath): [number, number][] =>
    [path.start, ...path.via, path.end].map(tenth)
  /** Every piece of a path: its controls, if it is a curve, and where it ends. */
  const pieces = (path: LinePath): [number, number][][] =>
    path.segments.map((s) => (s.c1 && s.c2 ? [s.c1, s.c2, s.to] : [s.to]).map(tenth))

  const FIRST = shapeAt(0, 0) // centre (60, 30)
  const PLACES: Record<string, { b: LineShape; bend: LinePoint; ends: [number, number][] }> = {
    'side by side': {
      b: shapeAt(320, 0),
      bend: { x: 220, y: 130 },
      ends: [
        [108, 60],
        [332, 60]
      ]
    },
    'one above the other': {
      b: shapeAt(0, 240),
      bend: { x: 160, y: 150 },
      ends: [
        [85, 60],
        [85, 240]
      ]
    },
    diagonal: {
      b: shapeAt(320, 240),
      bend: { x: 380, y: 30 },
      ends: [
        [120, 30],
        [380, 240]
      ]
    }
  }

  it.each(Object.keys(PLACES))(
    'starts and ends where the lines to the bends leave the outlines: %s',
    (place) => {
      const { b, bend, ends } = PLACES[place]
      const path = arrowLine(FIRST, b, { line: 'straight', bends: [bend] })

      expect(corners(path)).toEqual([ends[0], tenth(bend), ends[1]])
      expect(pieces(path)).toEqual([[tenth(bend)], [ends[1]]])
    }
  )

  it.each(['curve', 'auto'] as const)('draws `%s` through the bends as a smooth curve', (line) => {
    const { b, bend } = PLACES['side by side']

    const path = arrowLine(FIRST, b, { line, bends: [bend] })

    expect([tenth(path.start), tenth(path.end)]).toEqual(PLACES['side by side'].ends)
    expect(pieces(path)).toEqual([
      [
        [126.7, 71.7],
        [182.7, 130],
        [220, 130]
      ],
      [
        [257.3, 130],
        [313.3, 71.7],
        [332, 60]
      ]
    ])
  })

  it('takes the control points of two bends from the neighbours of each piece', () => {
    const bends = [
      { x: 180, y: 130 },
      { x: 260, y: -70 }
    ]
    const path = arrowLine(FIRST, shapeAt(320, 0), { line: 'curve', bends })
    const [p0, p1, p2, p3] = [path.start, ...bends, path.end]

    const toward = (b: LinePoint, a: LinePoint, c: LinePoint, sign: 1 | -1): [number, number] =>
      tenth({ x: b.x + (sign * (c.x - a.x)) / 6, y: b.y + (sign * (c.y - a.y)) / 6 })
    expect(pieces(path)).toEqual([
      [toward(p0, p0, p1, 1), toward(p1, p0, p2, -1), tenth(p1)],
      [toward(p1, p0, p2, 1), toward(p2, p1, p3, -1), tenth(p2)],
      [toward(p2, p1, p3, 1), toward(p3, p2, p3, -1), tenth(p3)]
    ])
  })

  it('takes the direction of a bend inside a shape, and the facing side for one on its centre', () => {
    const b = shapeAt(320, 0)
    const inside = arrowLine(FIRST, b, { line: 'straight', bends: [{ x: 60, y: 40 }] })
    expect(tenth(inside.start)).toEqual([60, 60])

    const onCentre = arrowLine(FIRST, b, { line: 'straight', bends: [{ x: 60, y: 30 }] })
    expect(tenth(onCentre.start)).toEqual([120, 30])
  })

  it('meets neighbours across each other at their corner', () => {
    const path = arrowLine(shapeAt(0, 70), shapeAt(440, 150), {
      line: 'elbow',
      runs: [h(100), v(300), h(180)]
    })

    expect(corners(path)).toEqual([
      [120, 100],
      [300, 100],
      [300, 180],
      [440, 180]
    ])
  })

  it('joins two level runs by an upright one, halfway to the second shape', () => {
    // The first shape ends at x 200 and the centre of the second is at x 500.
    const path = arrowLine(shapeAt(80, 60, 120, 80), shapeAt(440, 60, 120, 80), {
      line: 'auto',
      runs: [h(100), h(180)]
    })

    expect(corners(path)).toEqual([
      [200, 100],
      [350, 100],
      [350, 180],
      // 180 is below the second shape: the path goes in from the middle of its bottom.
      [500, 180],
      [500, 140]
    ])
  })

  it('joins two level runs halfway to the next upright one', () => {
    const path = arrowLine(shapeAt(80, 60, 120, 80), shapeAt(440, 260, 120, 80), {
      line: 'auto',
      runs: [h(100), h(180), v(420)]
    })

    expect(corners(path)).toEqual([
      [200, 100],
      [310, 100],
      [310, 180],
      [420, 180],
      // The upright run at 420 misses the second shape: in from the middle of its left side.
      [420, 300],
      [440, 300]
    ])
  })

  it('joins each pair of three level runs in turn', () => {
    const path = arrowLine(shapeAt(80, 60, 120, 80), shapeAt(440, 260, 120, 80), {
      line: 'auto',
      runs: [h(100), h(180), h(220)]
    })

    expect(corners(path)).toEqual([
      [200, 100],
      [350, 100],
      [350, 180],
      [425, 180],
      [425, 220],
      [500, 220],
      [500, 260]
    ])
  })

  it('joins two upright runs by a level one', () => {
    // The first shape ends at y 60 and the centre of the second is at y 430.
    const path = arrowLine(shapeAt(0, 0), shapeAt(200, 400), {
      line: 'auto',
      runs: [v(30), v(280)]
    })

    expect(corners(path)).toEqual([
      [30, 60],
      [30, 245],
      [280, 245],
      [280, 400]
    ])
  })

  it('leaves a shape on a run that crosses it 4 or more inside, and from a side if not', () => {
    const b = shapeAt(320, 0)
    const ends = (at: number): [number, number][] =>
      corners(arrowLine(FIRST, b, { line: 'auto', runs: [h(at)] }))

    // 4 inside the top, where the round corner has already nearly reached the side.
    expect(ends(4)).toEqual([
      [119.3, 4],
      [320.7, 4]
    ])
    expect(ends(3.9)).toEqual([
      [60, 0],
      [60, 3.9],
      [380, 3.9],
      [380, 0]
    ])
    expect(ends(180)).toEqual([
      [60, 60],
      [60, 180],
      [380, 180],
      [380, 60]
    ])
  })

  it('leaves from the side an upright run is nearer to', () => {
    const b = shapeAt(0, 240)
    const path = arrowLine(FIRST, b, { line: 'elbow', runs: [v(-80)] })

    expect(corners(path)).toEqual([
      [0, 30],
      [-80, 30],
      [-80, 270],
      [0, 270]
    ])
  })

  it.each([
    ['ellipse', 104.7, 335.3],
    ['diamond', 80, 360]
  ] as const)('leaves the outline of a %s where the run crosses it', (outline, from, to) => {
    const path = arrowLine(shapeAt(0, 0, 120, 60, outline), shapeAt(320, 0, 120, 60, outline), {
      line: 'auto',
      runs: [h(50)]
    })

    expect(corners(path)).toEqual([
      [from, 50],
      [to, 50]
    ])
  })

  it('rounds the corners as an elbow does, and makes one stretch of points as good as on a line', () => {
    const b = shapeAt(320, 0)
    const bent = arrowLine(FIRST, b, { line: 'auto', runs: [h(180)] })
    expect(pieces(bent)[0]).toEqual([[60, 168]])
    expect(pieces(bent)[1].at(-1)).toEqual([72, 180])

    const flat = arrowLine(FIRST, b, { line: 'auto', runs: [h(30), h(30.3)] })
    expect(pieces(flat)).toHaveLength(1)
  })

  it('draws each arrow by the first row of the table that fits', () => {
    const b = shapeAt(320, 240)
    const bends = [{ x: 380, y: 30 }]
    const runs = [h(100)]
    const draw = (shaping: LineShaping): string => JSON.stringify(arrowLine(FIRST, b, shaping))
    const both = (line: LineShaping['line']): string => draw({ line, bends, runs })

    expect(both('elbow')).toBe(draw({ line: 'elbow', runs }))
    expect(draw({ line: 'elbow', bends })).toBe(draw({ line: 'elbow' }))
    expect(both('straight')).toBe(draw({ line: 'straight', bends }))
    expect(both('curve')).toBe(draw({ line: 'curve', bends }))
    expect(both('auto')).toBe(draw({ line: 'auto', bends }))
    expect(draw({ line: 'auto', runs })).toBe(draw({ line: 'elbow', runs }))
    expect(draw({ line: 'straight', runs })).toBe(draw({ line: 'straight' }))
    expect(draw({ line: 'curve', runs })).toBe(draw({ line: 'curve' }))

    // Harnu draws the automatic arrow nobody shaped.
    expect(drawsPath({ line: 'auto' })).toBe(false)
    expect(drawsPath({ line: 'auto', bends: [], runs: [] })).toBe(false)
    expect(drawsPath({ line: 'auto', bends })).toBe(true)
    expect(drawsPath({ line: 'auto', runs })).toBe(true)
    expect(drawsPath({ line: 'curve' })).toBe(true)
  })
})

describe('no other arrow moves', () => {
  // Three rows of three, close enough for the router to share its lanes out.
  const crowd = Array.from({ length: 9 }, (_, i) =>
    shape(`n${i}`, (i % 3) * 260, Math.floor(i / 3) * 170)
  )
  const PAIRS = [
    [0, 1], [1, 2], [3, 4], [4, 5], [6, 7], [7, 8], [0, 3], [3, 6], [1, 4], [4, 7],
    [2, 5], [5, 8], [0, 4], [4, 8], [0, 8], [2, 6], [6, 2], [8, 0], [3, 2], [7, 3]
  ] // prettier-ignore
  const arrows = (chosen: string, style: Record<string, string>): CanvasEdge[] =>
    PAIRS.map(([from, to], i) =>
      arrow(`e${i}`, `n${from}`, `n${to}`, {
        ...(i % 3 === 0 ? { label: `label ${i}` } : {}),
        ...(`e${i}` === chosen ? { props: { style } } : {})
      })
    )

  /** The path data of every arrow of the board. */
  async function paths(edges: CanvasEdge[]): Promise<Record<string, string>> {
    const w = await mountBoard(board(crowd, edges))
    const out = Object.fromEntries(edges.map((e) => [e.id, drawn(w, e.id)]))
    unmountPanes()
    return out
  }

  const others = (all: Record<string, string>, chosen: string): Record<string, string> =>
    Object.fromEntries(Object.entries(all).filter(([id]) => id !== chosen))

  const HEADS = ['none', 'arrow', 'triangle', 'circle', 'diamond', 'bar']
  // A long diagonal through the middle, and a labelled arrow down one side.
  it.each(['e14', 'e6'])(
    'when %s is given each line and each head',
    async (chosen) => {
      const before = await paths(arrows(chosen, {}))
      // The board is crowded enough to tell: without that arrow, others are routed elsewhere.
      const without = await paths(arrows('', {}).filter((e) => e.id !== chosen))
      expect(without).not.toEqual(others(before, chosen))

      for (const line of ['straight', 'curve', 'elbow']) {
        const after = await paths(arrows(chosen, { line }))
        expect(after[chosen], line).not.toBe(before[chosen])
        expect(others(after, chosen), line).toEqual(others(before, chosen))
      }
      for (const end of ['startHead', 'endHead']) {
        for (const head of HEADS) {
          const after = await paths(arrows(chosen, { [end]: head }))
          expect(others(after, chosen), `${end} ${head}`).toEqual(others(before, chosen))
        }
      }
    },
    60_000
  )
})

describe('shaping moves no other arrow', () => {
  const crowd = Array.from({ length: 9 }, (_, i) =>
    shape(`n${i}`, (i % 3) * 260, Math.floor(i / 3) * 170)
  )
  const PAIRS = [
    [0, 1], [1, 2], [3, 4], [4, 5], [6, 7], [7, 8], [0, 3], [3, 6], [1, 4], [4, 7],
    [2, 5], [5, 8], [0, 4], [4, 8], [0, 8], [2, 6], [6, 2], [8, 0], [3, 2], [7, 3]
  ] // prettier-ignore

  async function paths(
    shaped: Record<string, Record<string, unknown>>
  ): Promise<Record<string, string>> {
    const edges = PAIRS.map(([from, to], i) =>
      arrow(`e${i}`, `n${from}`, `n${to}`, {
        ...(i % 3 === 0 ? { label: `label ${i}` } : {}),
        ...(shaped[`e${i}`] ? { props: { path: shaped[`e${i}`] } } : {})
      })
    )
    const w = await mountBoard(board(crowd, edges))
    const out = Object.fromEntries(edges.map((e) => [e.id, drawn(w, e.id)]))
    unmountPanes()
    return out
  }

  // A long diagonal through the middle bent, and a labelled arrow down one side given a run.
  it('when one arrow is bent and a run of another is moved', async () => {
    const before = await paths({})
    const after = await paths({
      e14: { bends: [{ x: 100, y: 300 }] },
      e6: { runs: [{ axis: 'v', at: -60, moved: true }] }
    })

    for (const [id, d] of Object.entries(before)) {
      if (id === 'e14' || id === 'e6') expect(after[id], id).not.toBe(d)
      else expect(after[id], id).toBe(d)
    }
    // Both are drawn through what they were given, not routed round it.
    expect(commands(after.e6).some((c) => c.includes(-60))).toBe(true)
    expect(commands(after.e14).map(([name]) => name)).toEqual(['M', 'C', 'C'])
  }, 60_000)
})

describe('the line in the panel', () => {
  const places = [shape('a', 0, 0), shape('b', 320, 240)]
  /** On the drawn line, halfway, whatever its line. */
  const ON_LINE: [number, number] = [220, 150]

  async function selectArrow(edge: CanvasEdge, at = ON_LINE): Promise<VueWrapper> {
    const w = await mountBoard(board(places, [edge]))
    down(svgOf(w), at)
    up(at)
    await settle()
    return w
  }

  const option = (w: VueWrapper, line: string) => w.find(`[data-testid="canvas-prop-line-${line}"]`)
  const current = (w: VueWrapper): string[] =>
    ['auto', 'straight', 'curve', 'elbow'].filter(
      (line) => option(w, line).attributes('aria-checked') === 'true'
    )

  async function choose(w: VueWrapper, line: string): Promise<void> {
    await option(w, line).trigger('click')
    await settle()
  }

  async function undo(w: VueWrapper): Promise<void> {
    focusPane(w)
    key('z', { ctrlKey: true })
    await settle()
  }

  /** The library redraws on a timer of its own: wait for the line, not for ticks. */
  const redrawn = (w: VueWrapper, done: (d: string) => boolean): Promise<void> =>
    settleUntil(() => done(drawn(w, 'e')))

  it('is the first group, and draws the line that is picked, in one undo step', async () => {
    const w = await selectArrow(arrow('e', 'a', 'b'))
    const harnu = drawn(w, 'e')
    expect(w.findAll('[data-testid^="canvas-prop-group-"]')[0].attributes('data-testid')).toBe(
      'canvas-prop-group-line'
    )
    expect(current(w)).toEqual(['auto'])

    await choose(w, 'elbow')
    await redrawn(w, (d) => d !== harnu)
    expect(current(w)).toEqual(['elbow'])
    expect(commands(drawn(w, 'e'))[0]).toEqual(['M', 120, 30])
    expect(drawn(w, 'e')).not.toBe(harnu)

    await undo(w)
    await redrawn(w, (d) => d === harnu)
    expect(drawn(w, 'e')).toBe(harnu)
    expect(current(w)).toEqual(['auto'])
  })

  it.each([
    ['a line', { props: { style: { line: 'straight' } } }, ['straight'], ON_LINE],
    // The library's router leaves along the top of the two shapes.
    ['only a router', { router: 'manhattan' }, [], [200, 30]],
    ['a stored label place', { label: 'x', props: { path: { labelAt: 0.2 } } }, ['auto'], ON_LINE]
  ] as const)(
    'Automatic gives back the arrow Harnu would draw, from one with %s',
    async (_what, extra, shownBefore, at) => {
      const label = 'label' in extra ? { label: extra.label } : {}
      const plain = await mountBoard(board(places, [arrow('e', 'a', 'b', label)]))
      const harnu = drawn(plain, 'e')
      const harnuLabel = 'label' in extra ? labelAtOf(plain, 'e') : null
      unmountPanes()

      const w = await selectArrow(arrow('e', 'a', 'b', extra), [at[0], at[1]])
      const before = drawn(w, 'e')
      expect(current(w)).toEqual(shownBefore)

      await choose(w, 'auto')
      await redrawn(w, (d) => d === harnu)
      expect(drawn(w, 'e')).toBe(harnu)
      if (harnuLabel) {
        await labelSettles(w, 'e', harnuLabel)
        expect(labelAtOf(w, 'e')).toEqual(harnuLabel)
      }
      expect(current(w)).toEqual(['auto'])
      const saved = (await saveAndRead(w)).edges[0]
      expect(saved).not.toHaveProperty('router')
      expect(saved).not.toHaveProperty('props')

      // And back again: an arrow of its own router is drawn by it once more.
      await undo(w)
      await redrawn(w, (d) => d === before)
      expect(drawn(w, 'e')).toBe(before)
    }
  )

  it('leaves the other props of the arrow as they were', async () => {
    const w = await selectArrow(
      arrow('e', 'a', 'b', {
        props: { weight: 2, path: { labelAt: 0.2 }, style: { line: 'curve', tone: 'red' } }
      })
    )
    await choose(w, 'auto')
    const saved = (await saveAndRead(w)).edges[0]
    expect(saved.props).toEqual({ weight: 2, style: { tone: 'red' } })
  })

  it('a Save keeps a line, and keeps no router the file never had', async () => {
    const w = await selectArrow(arrow('e', 'a', 'b'))
    await choose(w, 'curve')
    const saved = (await saveAndRead(w)).edges[0]
    expect(saved.props).toEqual({ style: { line: 'curve' } })
    expect(saved).not.toHaveProperty('router')
  })
})

describe('an arrow drawn click by click', () => {
  it('takes its focus listener with it', async () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    await mountBoard(board([shape('a', 0, 0)], []))
    const added = add.mock.calls.filter(([type]) => type === 'focusout').map(([, fn]) => fn)
    expect(added).not.toHaveLength(0)

    unmountPanes()
    const removed = remove.mock.calls.filter(([type]) => type === 'focusout').map(([, fn]) => fn)
    expect(removed).toEqual(expect.arrayContaining(added))
    add.mockRestore()
    remove.mockRestore()
  })
})

// ── Where an end is drawn ──────────────────────────────────────────────────

describe('an end is drawn where it is pinned', () => {
  // The library reads an offset strictly between 0 and 1 as a share of the size.
  const OFFSETS = [-40, -1, -0.5, -0.01, 0, 0.01, 0.5, 0.99, 1, 1.01, 60.5]

  it.each(['box', 'ellipse', 'diamond', 'text', 'image'])('on a %s', (kind) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const graph = new Graph({ container: host, width: 800, height: 600, async: false })
    const at = { x: 100, y: 200, width: 150, height: 90 }
    const node = { id: 'n', shape: kind, ...at }
    graph.addNode({ id: node.id, ...at })
    for (const dx of OFFSETS) {
      for (const dy of OFFSETS) {
        const point = { x: at.x + dx, y: at.y + dy }
        const edge = graph.addEdge({
          source: pinned(node, point),
          target: pinned(node, { x: point.x + 7, y: point.y + 11 }),
          attrs: { line: { targetMarker: null } }
        })
        const d = graph.findViewByCell(edge)!.container.querySelectorAll('path')[2]
        expect(commands(d.getAttribute('d')!), `offset ${dx}, ${dy}`).toEqual([
          ['M', Math.round(point.x * 10) / 10, Math.round(point.y * 10) / 10],
          ['L', Math.round((point.x + 7) * 10) / 10, Math.round((point.y + 11) * 10) / 10]
        ])
        edge.remove()
      }
    }
    graph.dispose()
    host.remove()
  })
})
