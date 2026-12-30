// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import {
  MAX_CANVAS_LABEL_CHARS,
  serializeCanvasDocument,
  type CanvasDocument,
  type CanvasEdge
} from '../src/main/canvas-core'
import { MAX_ARROW_LABEL_CHARS, mergeCanvasPath, readCanvasPath } from '../src/main/canvas-path'
import { nearestOnLine } from '../src/renderer/src/components/canvas/canvas-arrow'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  down,
  mountPaneReady,
  move,
  nodeEl,
  saveAndRead,
  settle,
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
