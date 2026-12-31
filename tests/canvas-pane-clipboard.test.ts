// @vitest-environment jsdom
// Canvas shapes S-4, the pane's side of a paste: it adds all the copies or none of them, and what
// it adds is saved as it was copied.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { Graph } from '@antv/x6'
import { useUiStore } from '@renderer/stores/ui'
import { pasteIntoCanvas } from '../src/main/canvas-paste'
import {
  MAX_CANVAS_BYTES,
  serializeCanvasDocument,
  type CanvasDocument,
  type CanvasNode
} from '../src/main/canvas-core'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  bodyOf,
  focusPane,
  key,
  mountPaneReady,
  saveAndRead,
  settle,
  unmountPanes
} from './helpers/canvas-pane-harness'
import type { VueWrapper } from '@vue/test-utils'

installJsdomSvgShim()

vi.mock('electron', () => ({ ipcMain: { handle: (): void => {}, on: (): void => {} } }))

const box = (id: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  shape: 'box',
  x: 40,
  y: 40,
  width: 132,
  height: 52,
  label: id,
  origin: 'agent',
  ...over
})

const SMALL: CanvasDocument = {
  capycanvas: 1,
  meta: { updatedAt: '2026-01-01T00:00:00.000Z' },
  nodes: [box('n-a'), box('n-b', { x: 300 })],
  edges: [{ id: 'e-1', source: 'n-a', target: 'n-b', origin: 'agent' }]
}

let doc: CanvasDocument

beforeEach(() => {
  setActivePinia(createPinia())
  doc = structuredClone(SMALL)
  const api: Record<string, unknown> = {
    canvasRead: vi.fn(async (path: string) => ({
      ok: true,
      path,
      assets: 'here',
      doc: structuredClone(doc)
    })),
    canvasWrite: vi.fn(async () => ({ ok: true })),
    canvasPaste: pasteIntoCanvas,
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
  vi.restoreAllMocks()
})

/** The clipboard events the browser would send for the keys, with a clipboard of our own. */
function clipboard(w: VueWrapper, type: 'cut' | 'paste', entry = ''): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { files: [], getData: () => entry, setData: () => {} }
  })
  bodyOf(w).dispatchEvent(event)
}

const entryOf = (nodes: unknown[], edges: unknown[] = []): string =>
  JSON.stringify({ version: 1, copyId: 'c-1', assets: 'there', nodes, edges, images: {} })

const TWO = entryOf(
  [box('n-1', { x: 0 }), box('n-2', { x: 200 })],
  [{ id: 'e-9', source: 'n-1', target: 'n-2', origin: 'agent' }]
)

const ids = (w: VueWrapper, kind: 'node' | 'edge'): string[] =>
  [...w.element.querySelectorAll(`g.x6-${kind}`)]
    .map((el) => el.getAttribute('data-cell-id')!)
    .sort()

const disabled = (w: VueWrapper, testid: string): boolean =>
  w.find(`[data-testid="${testid}"]`).attributes('disabled') !== undefined

const toasts = (): string[] => useUiStore().toasts.map((t) => `${t.kind}: ${t.title}`)
const REFUSED = "danger: These shapes can't be pasted."

async function ready(): Promise<VueWrapper> {
  const w = await mountPaneReady(['n-a', 'n-b', 'e-1'])
  focusPane(w)
  return w
}

async function selectAll(): Promise<void> {
  key('a', { ctrlKey: true })
  await settle()
}

/** The board as it was, nothing to undo or save, and the next edit is a step of its own. */
async function untouched(w: VueWrapper, what: string): Promise<void> {
  expect(ids(w, 'node'), what).toEqual(['n-a', 'n-b'])
  expect(ids(w, 'edge'), what).toEqual(['e-1'])
  expect(disabled(w, 'diagram-undo'), what).toBe(true)
  expect(disabled(w, 'diagram-save'), what).toBe(true)

  await selectAll()
  key('Delete')
  await settle()
  expect(ids(w, 'node'), what).toEqual([])
  key('z', { ctrlKey: true })
  await settle()
  expect(ids(w, 'node'), what).toEqual(['n-a', 'n-b'])
}

/** Make the `nth` shape added throw, before or after the board's model holds it. */
function failOnAdd(method: 'addNode' | 'addEdge', nth: number, after: boolean): void {
  const real = Graph.prototype[method] as (this: Graph, ...args: unknown[]) => unknown
  let calls = 0
  vi.spyOn(Graph.prototype, method).mockImplementation(function (this: Graph, ...args: unknown[]) {
    calls += 1
    if (calls !== nth) return real.apply(this, args) as never
    if (after) real.apply(this, args)
    throw new Error('planted')
  })
}

describe('a paste or a duplicate that cannot be added', () => {
  const cases: [string, 'addNode' | 'addEdge', number, boolean][] = [
    ['the second shape, not added', 'addNode', 2, false],
    ['the second shape, added and then thrown', 'addNode', 2, true],
    ['the arrow', 'addEdge', 1, true]
  ]

  for (const [what, method, nth, after] of cases) {
    it(`leaves the board as it was on a paste: ${what}`, async () => {
      const w = await ready()
      failOnAdd(method, nth, after)
      clipboard(w, 'paste', TWO)
      await settle()
      expect(toasts()).toEqual([REFUSED])
      vi.restoreAllMocks()
      await untouched(w, what)
    })

    it(`leaves the board as it was on a duplicate: ${what}`, async () => {
      const w = await ready()
      await selectAll()
      failOnAdd(method, nth, after)
      key('d', { ctrlKey: true })
      await settle()
      expect(toasts()).toEqual([REFUSED])
      vi.restoreAllMocks()
      await untouched(w, what)
    })
  }

  it('takes back a shape the undo history never saw', async () => {
    const w = await ready()
    // As when the drawing throws first: the board holds the shape and nothing recorded it.
    const real = Graph.prototype.addNode
    vi.spyOn(Graph.prototype, 'addNode').mockImplementation(function (this: Graph, ...args) {
      this.disableHistory()
      real.apply(this, args as Parameters<typeof real>)
      this.enableHistory()
      throw new Error('planted')
    })
    clipboard(w, 'paste', TWO)
    await settle()
    expect(toasts()).toEqual([REFUSED])
    vi.restoreAllMocks()
    await untouched(w, 'unseen')
  })

  it('keeps unsaved work, and its undo step, when a paste fails', async () => {
    const w = await ready()
    await selectAll()
    key('d', { ctrlKey: true })
    await settle()
    const before = ids(w, 'node')
    failOnAdd('addNode', 1, true)
    clipboard(w, 'paste', TWO)
    await settle()
    vi.restoreAllMocks()
    expect(ids(w, 'node')).toEqual(before)
    expect(disabled(w, 'diagram-save')).toBe(false)
    key('z', { ctrlKey: true })
    await settle()
    expect(ids(w, 'node')).toEqual(['n-a', 'n-b'])
  })
})

/**
 * Make a listener inside the board throw while it handles the next shape added. X6 does not close
 * its own batches then. A graph listener runs before the undo history has seen the shape, a model
 * listener after.
 */
function failInside(method: 'addNode', event: 'cell:added', where: 'graph' | 'model'): void {
  const real = Graph.prototype[method] as (this: Graph, ...args: unknown[]) => unknown
  let planted = false
  vi.spyOn(Graph.prototype, method).mockImplementation(function (this: Graph, ...args: unknown[]) {
    if (!planted) {
      planted = true
      const on = where === 'graph' ? this : this.model
      on.once(event, () => {
        throw new Error('planted')
      })
    }
    return real.apply(this, args) as never
  })
}

describe('a paste that fails inside the board', () => {
  for (const where of ['graph', 'model'] as const) {
    it(`leaves the board as it was: a ${where} listener`, async () => {
      const w = await ready()
      failInside('addNode', 'cell:added', where)
      clipboard(w, 'paste', TWO)
      await settle()
      expect(toasts()).toEqual([REFUSED])
      vi.restoreAllMocks()
      await untouched(w, where)
    })
  }
})

describe('a cut that fails part way', () => {
  it('closes its undo step', async () => {
    const w = await ready()
    await selectAll()
    // The shapes go, and then the call fails with a batch of X6's own still open, as a throw
    // inside X6 leaves it.
    const real = Graph.prototype.removeCells
    vi.spyOn(Graph.prototype, 'removeCells').mockImplementation(function (this: Graph, ...args) {
      real.apply(this, args)
      this.startBatch('inside X6')
      throw new Error('planted')
    })
    // The event's own error is the browser's to report.
    const reported: string[] = []
    const report = (event: ErrorEvent): void => {
      event.preventDefault()
      reported.push(event.message)
    }
    window.addEventListener('error', report)
    clipboard(w, 'cut')
    await settle()
    window.removeEventListener('error', report)
    vi.restoreAllMocks()
    expect(reported.join()).toContain('planted')
    expect(ids(w, 'node')).toEqual([])

    // What did go comes back with one undo, and the next edit is a step of its own.
    key('z', { ctrlKey: true })
    await settle()
    expect(ids(w, 'node')).toEqual(['n-a', 'n-b'])
    await selectAll()
    key('Delete')
    await settle()
    expect(ids(w, 'node')).toEqual([])
    key('z', { ctrlKey: true })
    await settle()
    expect(ids(w, 'node')).toEqual(['n-a', 'n-b'])
  })
})

/** Shapes with no `label` key, as a session draws them. */
const bare = (id: string, i: number, sized: boolean): Record<string, unknown> => ({
  id,
  shape: 'box',
  x: (i % 10) * 160,
  y: Math.floor(i / 10) * 70,
  ...(sized ? { width: 132, height: 52 } : {}),
  origin: 'agent'
})

const bytesOf = (board: CanvasDocument): number =>
  Buffer.byteLength(serializeCanvasDocument(board), 'utf8')

describe('a copy of a shape with no name', () => {
  it('is saved with no name either, after a duplicate and after a paste', async () => {
    doc = { ...SMALL, nodes: [box('n-a'), box('n-b', { label: undefined })], edges: [] }
    const w = await mountPaneReady(['n-a', 'n-b'])
    focusPane(w)
    await selectAll()
    key('d', { ctrlKey: true })
    await settle()
    clipboard(w, 'paste', entryOf([bare('n-1', 0, true)]))
    await settle()

    const saved = await saveAndRead(w)
    expect(saved.nodes).toHaveLength(5)
    expect(saved.nodes.filter((n) => 'label' in n).map((n) => n.label)).toEqual(['n-a', 'n-a'])
    // And again on the next Save, when the file is what the pane compares with.
    await selectAll()
    key('ArrowRight')
    await settle()
  })

  it('is not added when the sizes Save writes for it would pass the limit', async () => {
    const shapes = Array.from({ length: 40 }, (_, i) => bare(`n-${i + 1}`, i, false))
    // Without their sizes the copies fit in what is left; as Save writes them they do not.
    const rest = { ...SMALL, edges: [], nodes: [box('n-pad', { x: -400, props: { blob: '' } })] }
    const copies = shapes.map((n) => ({ ...n, origin: 'operator' }) as unknown as CanvasNode)
    const room = MAX_CANVAS_BYTES - 600 - bytesOf({ ...rest, nodes: [...rest.nodes, ...copies] })
    doc = { ...rest, nodes: [box('n-pad', { x: -400, props: { blob: 'x'.repeat(room) } })] }

    const w = await mountPaneReady(['n-pad'])
    focusPane(w)
    clipboard(w, 'paste', entryOf(shapes))
    await settle()
    expect(toasts()).toEqual(['danger: This board is full, so nothing was added.'])
    expect(ids(w, 'node')).toEqual(['n-pad'])
  })

  for (const sized of [true, false]) {
    it(`is measured as it is saved on a board near its limit${sized ? '' : ', with no size'}`, async () => {
      const shapes = Array.from({ length: 40 }, (_, i) => bare(`n-${i + 1}`, i, sized))
      const entry = entryOf(shapes)
      const nodes = [box('n-pad', { x: -400, props: { blob: '' } })]
      // What the board holds once the copies are on it, with an empty pad.
      const made = await pasteIntoCanvas({
        kind: 'paste',
        path: '/wt/board.harnucanvas.json',
        board: { ...SMALL, nodes, edges: [] },
        taken: ['n-pad'],
        entry,
        at: { x: 0, y: 0 }
      })
      if (!made.ok) throw new Error(made.reason)
      // Room for the copies as they are (with a size each), and not for 40 `"label": ""`.
      const sizes = made.nodes.map((n) => ({ width: 9999, height: 9999, ...n }))
      const room =
        MAX_CANVAS_BYTES - 300 - bytesOf({ ...SMALL, nodes: [...nodes, ...sizes], edges: [] })
      doc = {
        ...SMALL,
        nodes: [box('n-pad', { x: -400, props: { blob: 'x'.repeat(room) } })],
        edges: []
      }

      const w = await mountPaneReady(['n-pad'])
      focusPane(w)
      clipboard(w, 'paste', entry)
      await settle()
      const saved = await saveAndRead(w)
      expect(saved.nodes).toHaveLength(41)
      expect(saved.nodes.filter((n) => 'label' in n)).toHaveLength(1)
      expect(bytesOf(saved)).toBeLessThanOrEqual(MAX_CANVAS_BYTES)
    })
  }
})
