// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import type { Graph } from '@antv/x6'
import { setActivePinia, createPinia } from 'pinia'
import type { CanvasDocument, CanvasEdge, CanvasNode } from '../src/main/canvas-core'
import { toX6Node } from '../src/renderer/src/components/canvas/canvas-cells'
import { FLOW_DASH } from '../src/renderer/src/components/canvas/canvas-style'
import type { CanvasPalette } from '../src/renderer/src/components/canvas/canvas-theme'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  focusPane,
  key,
  mountPaneReady,
  nodeEl,
  settle,
  settleUntil,
  unmountPanes
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/**
 * Canvas shapes S-3: the border of a shape moves. Arrows and shapes share one limit of eight,
 * arrows first, both in the file's order. What the built app draws and how it moves is
 * `tests/e2e/ci/canvas-motion.spec.ts`.
 */

const FLOW = { style: { motion: 'flow' } }
const KINDS = ['box', 'ellipse', 'diamond', 'box']
const SHAPES = ['s-1', 's-2', 's-3', 's-4']
const arrowIds = (n: number): string[] => Array.from({ length: n }, (_, i) => `f-${i + 1}`)

const node = (
  id: string,
  shape: string,
  x: number,
  props?: Record<string, unknown>,
  zIndex?: number
): CanvasNode => ({
  id,
  shape,
  x,
  y: 200,
  width: 132,
  height: 64,
  origin: 'agent',
  ...(props ? { props } : {}),
  ...(zIndex ? { zIndex } : {})
})

/**
 * A board with `arrows` moving arrows and four moving shapes. The text takes no motion, and it
 * and the still arrow stand first in the file: neither may take a place. The shapes stack in the
 * reverse of their file order.
 */
function board(arrows: number): CanvasDocument {
  const arrow = (id: string, props?: Record<string, unknown>): CanvasEdge => ({
    id,
    source: 'n-a',
    target: 'n-b',
    origin: 'agent',
    ...(props ? { props } : {})
  })
  return {
    capycanvas: 1,
    meta: { title: 'Board', createdAt: '2026-08-01T00:00:00.000Z' },
    nodes: [
      node('n-note', 'text', 0, FLOW),
      node('n-a', 'box', 200),
      node('n-b', 'box', 600),
      ...SHAPES.map((id, i) => node(id, KINDS[i], 800 + i * 200, FLOW, 9 - i))
    ],
    edges: [arrow('e-still'), ...arrowIds(arrows).map((id) => arrow(id, FLOW))]
  }
}

let doc = board(6)

beforeEach(() => {
  setActivePinia(createPinia())
  const api: Record<string, unknown> = {
    canvasRead: vi.fn(async (path: string) => ({ ok: true, path, doc: structuredClone(doc) })),
    canvasWatchStart: vi.fn(async () => undefined),
    canvasWatchStop: vi.fn(async () => undefined),
    onCanvasChanged: () => () => {}
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {})
  })
})

afterEach(() => {
  unmountPanes()
  document.body.innerHTML = ''
})

async function open(arrows: number): Promise<{ w: VueWrapper; g: Graph }> {
  doc = board(arrows)
  const w = await mountPaneReady([...doc.nodes, ...doc.edges].map((c) => c.id))
  return { w, g: (w.vm as unknown as { graph: Graph }).graph }
}

const movingOf = (w: VueWrapper, ids: readonly string[]): string[] =>
  ids.filter((id) => nodeEl(w, id)?.classList.contains('canvas-flow'))
const movingShapes = (w: VueWrapper): string[] => movingOf(w, ['n-note', ...SHAPES, 's-new'])

async function expectShapes(w: VueWrapper, ids: string[], why: string): Promise<void> {
  await settleUntil(() => movingShapes(w).join() === ids.join(), 2000)
  expect(movingShapes(w), why).toEqual(ids)
}

async function undo(w: VueWrapper): Promise<void> {
  focusPane(w)
  key('z', { ctrlKey: true })
  await settle()
}

describe('eight things move', () => {
  it('six arrows and four shapes: the six arrows and the first two shapes of the file', async () => {
    const { w } = await open(6)
    await expectShapes(w, ['s-1', 's-2'], 'the first two by file order, not by stacking')
    expect(movingOf(w, ['e-still', ...arrowIds(6)])).toEqual(arrowIds(6))
  })

  it('deleting an arrow lets the third shape move, and undo takes its place back', async () => {
    const { w, g } = await open(6)
    await expectShapes(w, ['s-1', 's-2'], 'before')

    g.removeCells([g.getCellById('f-1')!])
    await expectShapes(w, ['s-1', 's-2', 's-3'], 'one place is free')

    await undo(w)
    await expectShapes(w, ['s-1', 's-2'], 'the arrow is back')
  })

  it('with eight arrows no shape moves', async () => {
    const { w } = await open(8)
    await settleUntil(() => movingOf(w, arrowIds(8)).length === 8, 2000)
    expect(movingOf(w, arrowIds(8))).toEqual(arrowIds(8))
    expect(movingShapes(w)).toEqual([])
  })

  it('a shape made on the board comes after those of the file, however it stacks', async () => {
    const { w, g } = await open(5)
    await expectShapes(w, ['s-1', 's-2', 's-3'], 'before')

    g.addNode({
      id: 's-new',
      shape: 'rect',
      x: 0,
      y: 400,
      width: 132,
      height: 52,
      zIndex: 0,
      data: { origin: 'operator', kind: 'box', props: FLOW }
    })
    await settleUntil(() => nodeEl(w, 's-new') !== null)
    await expectShapes(w, ['s-1', 's-2', 's-3'], 'the new one waits, whatever its stacking')

    g.removeCells([g.getCellById('s-2')!])
    await expectShapes(w, ['s-1', 's-3', 's-4'], 'the next of the file first')
    g.removeCells([g.getCellById('s-4')!])
    await expectShapes(w, ['s-1', 's-3', 's-new'], 'then the new one')
  })

  it('new shapes that change places in the stack are counted again', async () => {
    const { w, g } = await open(7)
    await expectShapes(w, ['s-1'], 'one place')
    g.removeCells(SHAPES.map((id) => g.getCellById(id)!))
    for (const [id, zIndex] of [
      ['s-new', 20],
      ['s-newer', 21]
    ] as const) {
      g.addNode({
        id,
        shape: 'rect',
        x: 0,
        y: 400,
        width: 132,
        height: 52,
        zIndex,
        data: { origin: 'operator', kind: 'box', props: FLOW }
      })
      await settleUntil(() => nodeEl(w, id) !== null)
    }
    const both = ['s-new', 's-newer']
    await settleUntil(() => movingOf(w, both).join() === 's-new', 2000)
    expect(movingOf(w, both), 'the lower one is first in the file').toEqual(['s-new'])

    // Sent to the front, so a Save now writes it after the other.
    g.getCellById('s-new')!.setZIndex(30)
    await settleUntil(() => movingOf(w, both).join() === 's-newer', 2000)
    expect(movingOf(w, both)).toEqual(['s-newer'])
  })

  it('counts again when a shape stops or starts moving', async () => {
    const { w, g } = await open(6)
    await expectShapes(w, ['s-1', 's-2'], 'before')
    const first = g.getCellById('s-1')!

    first.setData({ origin: 'agent', kind: 'box' }, { overwrite: true })
    await expectShapes(w, ['s-2', 's-3'], 'the first stopped')

    first.setData({ origin: 'agent', kind: 'box', props: FLOW }, { overwrite: true })
    await expectShapes(w, ['s-1', 's-2'], 'and is first again')
  })
})

// Delta 1: a border that moves with no tone takes the arrows' accent. The mark is what
// `main.css` colours; the colour itself is `tests/e2e/ci/canvas-motion.spec.ts`.
describe('a moving border with no tone', () => {
  const ACCENT = 'canvas-flow-accent'
  const accented = (w: VueWrapper): string[] =>
    ['n-note', ...SHAPES, 'e-still', ...arrowIds(8)].filter((id) =>
      nodeEl(w, id)?.classList.contains(ACCENT)
    )
  const becomes = async (w: VueWrapper, ids: string[], why: string): Promise<void> => {
    await settleUntil(() => accented(w).join() === ids.join(), 2000)
    expect(accented(w), why).toEqual(ids)
  }
  const restyle = (g: Graph, id: string, style: Record<string, unknown>): void => {
    g.getCellById(id)!.setData(
      { origin: 'agent', kind: 'box', props: { style } },
      { overwrite: true }
    )
  }

  it('is marked only while it moves, and never an arrow or a shape past the limit', async () => {
    const { w } = await open(6)
    await becomes(w, ['s-1', 's-2'], 'the two that move; s-3 and s-4 stand past the limit')
  })

  it('follows the tone', async () => {
    const { w, g } = await open(6)
    await becomes(w, ['s-1', 's-2'], 'before')

    restyle(g, 's-1', { motion: 'flow', tone: 'green' })
    await becomes(w, ['s-2'], 'a tone keeps its own colour')
    expect(movingShapes(w), 'and still moves').toEqual(['s-1', 's-2'])

    restyle(g, 's-1', { motion: 'flow', tone: 'accent' })
    await becomes(w, ['s-2'], 'the accent tone is a tone')

    restyle(g, 's-1', { motion: 'flow', tone: 'default' })
    await becomes(w, ['s-1', 's-2'], '`default` is no tone')
  })

  it('None takes the mark away, and the next to move gets it', async () => {
    const { w, g } = await open(6)
    await becomes(w, ['s-1', 's-2'], 'before')

    restyle(g, 's-1', {})
    await becomes(w, ['s-2', 's-3'], 'the quiet outline is back')
  })
})

describe('the look of a moving border', () => {
  const palette = new Proxy({} as CanvasPalette, { get: (_t, k) => `#${String(k)}` })
  const bodyOfNode = (spec: ReturnType<typeof toX6Node>): Record<string, unknown> =>
    (spec.attrs as { body: Record<string, unknown> }).body
  const drawn = (shape: string, props?: Record<string, unknown>): Record<string, unknown> =>
    bodyOfNode(toX6Node({ ...node('n', shape, 0), ...(props ? { props } : {}) }, palette))

  const CASES: [string, string, Record<string, unknown>?][] = [
    ['box', 'box'],
    ['box with an icon', 'box', { icon: 'bug' }],
    ['ellipse', 'ellipse'],
    ['diamond', 'diamond']
  ]
  for (const [name, shape, extra] of CASES) {
    it(`a ${name} takes the arrow’s dashes over its own stroke, and keeps colour and width`, () => {
      const style = { tone: 'green', stroke: 'dotted', strokeWidth: 'bold' }
      const still = drawn(shape, { ...extra, style })
      const moving = drawn(shape, { ...extra, style: { ...style, motion: 'flow' } })
      expect(FLOW_DASH).toBe('10 14')
      expect(still.strokeDasharray).toBe('2 3')
      expect(moving).toEqual({ ...still, strokeDasharray: FLOW_DASH })
    })
  }

  it('a shape that takes no motion draws as it did', () => {
    for (const shape of ['text', 'frame', 'harnu/mockup-card', 'hexagon']) {
      expect(drawn(shape, FLOW), shape).toEqual(drawn(shape))
    }
  })
})
