// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import type { CanvasDocument, CanvasNode } from '../src/main/canvas-core'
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
  svgOf,
  unmountPanes,
  up
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/**
 * Editing arrows by hand, through the mounted pane (arrows spec, S-2): the rules of a press and
 * of a drag that the end-to-end file does not reach.
 *
 * Under the jsdom SVG shim a client point IS the graph-local point, and the board is at 100%.
 */

const node = (id: string, x: number, y: number, extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  shape: 'box',
  x,
  y,
  width: 132,
  height: 52,
  label: id,
  origin: 'agent',
  ...extra
})

// n-m stands between n-a and n-r, so an arrow from n-a to n-r has to go around it.
const DOC: CanvasDocument = {
  capycanvas: 1,
  meta: { title: 'Board', createdAt: '2026-08-01T00:00:00.000Z' },
  nodes: [
    node('n-a', 40, 40),
    node('n-b', 320, 200),
    node('n-c', 40, 320),
    node('n-d', 560, 320, { shape: 'diamond', width: 120, height: 80 }),
    node('n-m', 300, 40),
    node('n-r', 560, 40)
  ],
  edges: [{ id: 'e-1', source: 'n-a', target: 'n-b', label: 'IPC', origin: 'agent' }]
}
const BOARD = [...DOC.nodes.map((n) => n.id), 'e-1']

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

type Point = [number, number]

/** A pane with a body of real size (jsdom has none) and the keyboard on it. */
async function ready(): Promise<VueWrapper> {
  const w = await mountPaneReady(BOARD)
  bodyOf(w).getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0 }) as DOMRect
  focusPane(w)
  return w
}

const linePath = (w: VueWrapper, id = 'e-1'): string =>
  nodeEl(w, id).querySelector('path[marker-end]')!.getAttribute('d')!

/** The first point of a drawn line. */
function lineStart(w: VueWrapper): Point {
  const parts = linePath(w).split(' ')
  return [Number(parts[1]), Number(parts[2])]
}

/** A click on the arrow's line, which selects it. */
async function selectArrow(w: VueWrapper, init: MouseEventInit = {}): Promise<void> {
  const at = lineStart(w)
  // A point of the line 20px on, clear of the end and of its shape.
  const [dx, dy] = direction(w)
  const on: Point = [at[0] + dx * 20, at[1] + dy * 20]
  down(svgOf(w), on, init)
  up(on, init)
  await settle()
}

/** The unit vector of the line's first segment. */
function direction(w: VueWrapper): Point {
  const n = linePath(w).split(' ').map(Number)
  const nums = n.filter((v) => !Number.isNaN(v))
  const [x0, y0, x1, y1] = nums
  const length = Math.hypot(x1 - x0, y1 - y0)
  return [(x1 - x0) / length, (y1 - y0) / length]
}

const dots = (w: VueWrapper): number => w.findAll('[data-testid="canvas-end-dot"]').length

function dotAt(w: VueWrapper, end: 'source' | 'target'): Point {
  const dot = w.find(`[data-testid="canvas-end-dot"][data-end="${end}"]`)
  return [Number(dot.attributes('cx')), Number(dot.attributes('cy'))]
}

const dirty = (w: VueWrapper): boolean => w.find('[data-testid="diagram-dirty-dot"]').exists()

const centre = (id: string): Point => {
  const n = DOC.nodes.find((d) => d.id === id)!
  return [n.x + n.width! / 2, n.y + n.height! / 2]
}

/** Drag an end of the selected arrow to a point and let go there. */
async function moveEnd(w: VueWrapper, end: 'source' | 'target', to: Point): Promise<void> {
  down(svgOf(w), dotAt(w, end))
  move(to)
  up(to)
  await settle()
}

async function arm(w: VueWrapper, letter: 'a' | 'v'): Promise<void> {
  focusPane(w)
  key(letter)
  await settle()
}

describe('an end reaches a shape 24px outside it, and no further', () => {
  // n-a ends at x 172 and y 40..92.
  it.each([
    [195, 1],
    [198, 0]
  ])('an arrow started at x %i: %i arrow(s) made', async (x, made) => {
    const w = await ready()
    await arm(w, 'a')
    down(svgOf(w), [x, 66])
    move(centre('n-c'))
    up(centre('n-c'))
    await settle()
    expect(w.findAll('g.x6-edge')).toHaveLength(1 + made)
  })
})

describe('the lit outline follows the shape', () => {
  it('a diamond lights a diamond', async () => {
    const w = await ready()
    await arm(w, 'a')
    bodyOf(w).dispatchEvent(new MouseEvent('mouseleave'))
    svgOf(w).dispatchEvent(
      new MouseEvent('mousemove', { bubbles: true, clientX: 690, clientY: 360 })
    )
    await settle()
    const outline = w.find('[data-testid="canvas-aim-outline"]')
    expect(outline.attributes('data-node')).toBe('n-d')
    expect(outline.find('rect').exists()).toBe(false)
    // Its four corners are the middles of the sides of the shape's box.
    expect(outline.find('polygon').attributes('points')).toBe('620,320 680,360 620,400 560,360')
  })
})

describe('a modified click toggles an arrow', () => {
  it.each(['shiftKey', 'ctrlKey', 'metaKey'] as const)('%s on the line', async (mod) => {
    const w = await ready()
    await selectArrow(w, { [mod]: true })
    expect(dots(w)).toBe(2)
    await selectArrow(w, { [mod]: true })
    expect(dots(w)).toBe(0)
  })

  it.each(['shiftKey', 'ctrlKey', 'metaKey'] as const)(
    '%s on an end dot of the one selected arrow removes it from the selection',
    async (mod) => {
      const w = await ready()
      await selectArrow(w)
      const at = dotAt(w, 'target')
      down(svgOf(w), at, { [mod]: true })
      up(at, { [mod]: true })
      await settle()
      expect(dots(w)).toBe(0)
      expect(dirty(w)).toBe(false)
    }
  )
})

describe('a drag of an end that is given up', () => {
  it('a move with no button held: the release was lost, the arrow goes back', async () => {
    const w = await ready()
    await selectArrow(w)
    const was = linePath(w)
    down(svgOf(w), dotAt(w, 'target'))
    move(centre('n-c'))
    move([400, 500], { buttons: 0 })
    await settle()
    up(centre('n-c'))
    await settle()
    expect(dirty(w)).toBe(false)
    expect(linePath(w)).toBe(was)
  })

  it('Ctrl+Z mid-drag cancels the drag, then undoes', async () => {
    const w = await ready()
    await selectArrow(w)
    await moveEnd(w, 'target', centre('n-c'))
    down(svgOf(w), dotAt(w, 'target'))
    move(centre('n-d'))
    key('z', { ctrlKey: true })
    await settle()
    up(centre('n-d'))
    await settle()
    // The undo is there to redo: the release wrote nothing over it.
    key('z', { ctrlKey: true, shiftKey: true })
    await settle()
    expect((await saveAndRead(w)).edges[0]).toMatchObject({ source: 'n-a', target: 'n-c' })
  })
})

describe('a moved end is routed again', () => {
  it('the line after the release, and after its undo, is the line a fresh load draws', async () => {
    const w = await ready()
    await selectArrow(w)
    const before = linePath(w)
    await moveEnd(w, 'target', centre('n-r'))
    const moved = linePath(w)
    const saved = await saveAndRead(w)
    expect(saved.edges[0].target).toBe('n-r')

    key('z', { ctrlKey: true })
    await settle()
    expect(linePath(w), 'after undo').toBe(before)

    unmountPanes()
    onDisk = saved
    const fresh = await mountPaneReady(BOARD)
    await settle()
    expect(moved, 'after the release').toBe(linePath(fresh))
  })
})
