// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import type { CanvasDocument, CanvasNode } from '../src/main/canvas-core'
import { applyCanvasOps } from '../src/main/mcp/canvas-ops'
import { pasteIntoCanvas } from '../src/main/canvas-paste'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  down,
  focusPane,
  key,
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
 * Canvas links and texts S-1: a box's `text`, `links` and `run` live in the file. A Save rewrites
 * no shape nobody touched, whether it has none of the keys or values this version does not know,
 * and neither a session's write nor a copy made by hand drops or reorders them.
 */

const box = (id: string, x: number, y: number, props?: Record<string, unknown>): CanvasNode => ({
  id,
  shape: 'box',
  x,
  y,
  width: 132,
  height: 76,
  label: id,
  origin: 'agent',
  ...(props === undefined ? {} : { props })
})

const ODD_TEXT = [
  { by: 'robot', body: 'from later' },
  { by: 'agent', body: 'mine', pinned: true },
  { by: 'operator', body: 'theirs' }
]
const ODD_LINKS = [
  { kind: 'issue', ref: '9', by: 'agent' },
  { by: 'operator', ref: 'T1', kind: 'card' }
]
const ODD_RUN = { effort: 'max2', budget: 3, by: 'agent' }

const meta = { title: 'Board', createdAt: '2026-12-31T00:00:00.000Z' }
const PLAIN: CanvasDocument = {
  capycanvas: 1,
  meta,
  nodes: [
    box('n-a', 40, 40),
    box('n-sub', 240, 40, { subtitle: 'second line', icon: 'flag' }),
    box('n-mv', 40, 240)
  ],
  edges: [{ id: 'e-1', source: 'n-a', target: 'n-sub', origin: 'agent' }]
}
const NEWER: CanvasDocument = {
  capycanvas: 1,
  meta,
  nodes: [
    box('n-a', 40, 40, { links: ODD_LINKS, subtitle: 's', run: ODD_RUN, text: ODD_TEXT }),
    box('n-sub', 240, 40, { text: 'a later Harnu', links: { pinned: 1 }, run: 'fast' }),
    box('n-empty', 440, 40, { text: [], links: [], run: {} }),
    box('n-full', 640, 40, {
      text: [{ by: 'agent', body: '# Title' }],
      links: [{ kind: 'url', ref: 'https://example.test', by: 'agent' }],
      run: { model: 'sonnet', effort: 'high', by: 'operator' }
    }),
    box('n-mv', 40, 240, { run: ODD_RUN, text: ODD_TEXT })
  ],
  edges: []
}

let doc: CanvasDocument = PLAIN
const canvasRead = vi.fn(async (p: string) => ({
  ok: true as const,
  path: p,
  assets: 'here',
  doc: structuredClone(doc)
}))
const canvasWrite = vi.fn(async (p: string) => ({ ok: true as const, path: p, bytes: 1 }))

beforeEach(() => {
  canvasRead.mockClear()
  canvasWrite.mockClear()
  const api = {
    canvasRead,
    canvasWrite,
    // The real copy maker of the main process.
    canvasPaste: pasteIntoCanvas,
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

// jsdom lacks `document.elementFromPoint`, which X6 calls on a node's `mouseup`.
if (!('elementFromPoint' in document)) {
  ;(document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null
}

afterEach(() => {
  unmountPanes()
  document.body.innerHTML = ''
})

const bytes = (v: unknown): string => JSON.stringify(v)
const nodeOf = (d: CanvasDocument, id: string): CanvasNode => d.nodes.find((n) => n.id === id)!
const middle = (id: string): [number, number] => {
  const n = nodeOf(doc, id)
  return [n.x + n.width! / 2, n.y + n.height! / 2]
}
const ready = async (board: CanvasDocument): ReturnType<typeof mountPaneReady> => {
  doc = board
  const w = await mountPaneReady([...board.nodes, ...board.edges].map((c) => c.id))
  await settle()
  return w
}

describe('untouched boards', () => {
  it.each([
    ['none of the keys', PLAIN],
    ['values this version does not know', NEWER]
  ])('a board with %s, saved after one shape moved, keeps every other byte', async (_n, board) => {
    const w = await ready(board)
    const from = middle('n-mv')
    down(nodeEl(w, 'n-mv'), from)
    move([from[0] + 50, from[1] + 30])
    up([from[0] + 50, from[1] + 30])
    await settle()

    const saved = await saveAndRead(w)
    expect(nodeOf(saved, 'n-mv').x).not.toBe(nodeOf(board, 'n-mv').x)
    expect(bytes(nodeOf(saved, 'n-mv').props)).toBe(bytes(nodeOf(board, 'n-mv').props))
    for (const node of board.nodes.filter((n) => n.id !== 'n-mv')) {
      expect(bytes(nodeOf(saved, node.id)), node.id).toBe(bytes(node))
    }
    expect(bytes(saved.edges)).toBe(bytes(board.edges))
  })

  it('a duplicate made by hand carries the three keys as they are', async () => {
    const w = await ready(NEWER)
    for (const id of ['n-a', 'n-full']) {
      down(nodeEl(w, id), middle(id), id === 'n-a' ? {} : { shiftKey: true })
      up(middle(id), id === 'n-a' ? {} : { shiftKey: true })
    }
    await settle()
    focusPane(w)
    key('d', { ctrlKey: true })
    await settle()

    const saved = await saveAndRead(w)
    const copies = saved.nodes.filter((n) => !NEWER.nodes.some((o) => o.id === n.id))
    expect(copies.map((n) => bytes(n.props)).sort()).toEqual(
      ['n-a', 'n-full'].map((id) => bytes(nodeOf(NEWER, id).props)).sort()
    )
  })

  it.each([
    ['addText', { addText: 'new' }],
    ['replaceText', { replaceText: 'new' }],
    ['links', { links: [{ kind: 'pr', ref: '4' }] }],
    ['run', { run: { model: 'haiku' } }]
  ])('unknown values keep their order when a session writes %s', (_field, fields) => {
    const board: CanvasDocument = {
      capycanvas: 1,
      meta,
      nodes: [box('n-a', 40, 40, { links: ODD_LINKS, text: ODD_TEXT })],
      edges: []
    }
    const res = applyCanvasOps({
      doc: board,
      ops: [{ op: 'update_node', id: 'n-a', ...fields }],
      mintId: (prefix) => `${prefix}-1`
    })
    if (!res.ok) throw new Error(res.error)
    const props = res.doc.nodes[0].props as { text: unknown[]; links: unknown[] }
    // What was there stays first, in its order, and byte for byte.
    expect(bytes(props.text.slice(0, ODD_TEXT.length))).toBe(bytes(ODD_TEXT))
    expect(bytes(props.links.slice(0, ODD_LINKS.length))).toBe(bytes(ODD_LINKS))
  })
})
