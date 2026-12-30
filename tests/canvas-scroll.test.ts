// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import type { CanvasDocument } from '../src/main/canvas-core'
import type { Graph } from '@antv/x6'
import {
  isOverBoard,
  selectionCorner,
  wheelDistance
} from '../src/renderer/src/components/canvas/canvas-scroll'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  bodyOf,
  down,
  move,
  mountPaneReady,
  settle,
  svgOf,
  unmountPanes,
  up,
  waitFor
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/** Canvas shapes S-2: the wheel moves the board. */

const DOC: CanvasDocument = {
  capycanvas: 1,
  meta: { title: 'Board', createdAt: '2026-08-01T00:00:00.000Z' },
  nodes: [
    {
      id: 'n-a',
      shape: 'box',
      x: 40,
      y: 40,
      width: 132,
      height: 52,
      label: 'Browser',
      origin: 'agent'
    }
  ],
  edges: []
}

beforeEach(() => {
  setActivePinia(createPinia())
  const api: Record<string, unknown> = {
    canvasRead: vi.fn(async (path: string) => ({ ok: true, path, doc: structuredClone(DOC) })),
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

const PIXEL = 0
const LINE = 1
const PAGE = 2

const wheel = (
  deltaX: number,
  deltaY: number,
  deltaMode = PIXEL,
  shiftKey = false
): { deltaX: number; deltaY: number; deltaMode: number; shiftKey: boolean } => ({
  deltaX,
  deltaY,
  deltaMode,
  shiftKey
})

describe('every kind of wheel', () => {
  it('pixels are the distance, on both axes at once, with their signs', () => {
    expect(wheelDistance(wheel(30, -48), 600)).toEqual({ x: 30, y: -48 })
    expect(wheelDistance(wheel(0, 100), 600)).toEqual({ x: 0, y: 100 })
    expect(wheelDistance(wheel(-12.5, 0), 600)).toEqual({ x: -12.5, y: 0 })
  })

  it('a line is 16 px, on both axes', () => {
    expect(wheelDistance(wheel(2, -3, LINE), 600)).toEqual({ x: 32, y: -48 })
  })

  it('a page is the height of the pane, on both axes', () => {
    expect(wheelDistance(wheel(1, -2, PAGE), 600)).toEqual({ x: 600, y: -1200 })
    expect(wheelDistance(wheel(0, 1, PAGE), 320)).toEqual({ x: 0, y: 320 })
  })

  it('Shift turns an up and down wheel sideways, in every unit', () => {
    expect(wheelDistance(wheel(0, 100, PIXEL, true), 600)).toEqual({ x: 100, y: 0 })
    expect(wheelDistance(wheel(0, -3, LINE, true), 600)).toEqual({ x: -48, y: 0 })
    expect(wheelDistance(wheel(0, 1, PAGE, true), 600)).toEqual({ x: 600, y: 0 })
  })

  it('Shift leaves a device that already reports sideways as it is', () => {
    // macOS turns Shift + wheel sideways itself; a touchpad reports both axes.
    expect(wheelDistance(wheel(100, 0, PIXEL, true), 600)).toEqual({ x: 100, y: 0 })
    expect(wheelDistance(wheel(20, 40, PIXEL, true), 600)).toEqual({ x: 20, y: 40 })
  })

  it('moves a mounted pane by the distance, lines and pages included', async () => {
    const w = await mountPaneReady(['n-a'])
    // The pane's own height, under its header: the test DOM has no layout.
    Object.defineProperty(bodyOf(w), 'clientHeight', { configurable: true, value: 500 })
    const from = offsetOf(w)
    const send = (init: WheelEventInit): void => {
      svgOf(w).dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }))
    }

    send({ deltaX: 2, deltaY: 3, deltaMode: LINE })
    await settle()
    expect(offsetOf(w)).toEqual({ x: from.x - 32, y: from.y - 48 })

    send({ deltaY: 1, deltaMode: PAGE })
    await settle()
    expect(offsetOf(w)).toEqual({ x: from.x - 32, y: from.y - 548 })

    send({ deltaY: -40, shiftKey: true })
    await settle()
    expect(offsetOf(w)).toEqual({ x: from.x + 8, y: from.y - 548 })
  })
})

describe('over the board', () => {
  it('is the board and what is drawn in it, not what floats on it', async () => {
    const w = await mountPaneReady(['n-a'])
    const board = svgOf(w).parentElement!
    expect(isOverBoard(svgOf(w), board)).toBe(true)
    expect(isOverBoard(board, board)).toBe(true)
    expect(isOverBoard(bodyOf(w).querySelector('[role="toolbar"]'), board)).toBe(false)
    expect(isOverBoard(null, board)).toBe(false)
    expect(isOverBoard(svgOf(w), null)).toBe(false)
  })

  it('counts the whole pane while something is dragged, and only then', async () => {
    const w = await mountPaneReady(['n-a'])
    const toolbar = bodyOf(w).querySelector('[role="toolbar"]')!
    const zoom = (): string => w.find('[data-testid="diagram-zoom"]').text()
    const send = async (init: WheelEventInit): Promise<void> => {
      toolbar.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }))
      await settle()
    }
    const at = offsetOf(w)

    await send({ deltaY: 40 })
    await send({ deltaY: -100, ctrlKey: true })
    expect(offsetOf(w)).toEqual(at)
    expect(zoom()).toBe('100%')

    down(svgOf(w), [300, 300])
    await send({ deltaY: 40 })
    expect(offsetOf(w)).toEqual({ x: at.x, y: at.y - 40 })
    await send({ deltaY: -100, ctrlKey: true })
    await waitFor('the zoom', () => zoom() !== '100%')
    up([300, 300])

    // A release the pane never heard of: the next move, with no button held, ends the press.
    down(svgOf(w), [300, 300])
    move([310, 310], { buttons: 0 })
    const after = offsetOf(w)
    await send({ deltaY: 40 })
    expect(offsetOf(w)).toEqual(after)
  })

  it('tells a drag under way that a zoom moved the board', async () => {
    const w = await mountPaneReady(['n-a'])
    const zoom = (): string => w.find('[data-testid="diagram-zoom"]').text()
    down(svgOf(w), [300, 300])
    const heard: { x: number; y: number; buttons: number }[] = []
    const hear = (ev: MouseEvent): void => {
      heard.push({ x: ev.clientX, y: ev.clientY, buttons: ev.buttons })
    }
    document.addEventListener('mousemove', hear, true)

    svgOf(w).dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, ctrlKey: true })
    )
    await waitFor('the zoom', () => zoom() !== '100%')

    // The pointer did not move: the pane says where it still is, button held.
    expect(heard).toContainEqual({ x: 300, y: 300, buttons: 1 })
    document.removeEventListener('mousemove', hear, true)
    up([300, 300])
  })

  it('stops listening for the wheel when the pane goes away', async () => {
    const live = new Set<unknown>()
    const add = HTMLElement.prototype.addEventListener
    const remove = HTMLElement.prototype.removeEventListener
    vi.spyOn(HTMLElement.prototype, 'addEventListener').mockImplementation(function (
      this: HTMLElement,
      type,
      fn,
      options
    ) {
      // Ours is the one that is not passive; the test library records events with its own.
      const ours = typeof options === 'object' && options.passive === false
      if (type === 'wheel' && ours && this.dataset?.testid === 'diagram-pane') live.add(fn)
      add.call(this, type, fn, options)
    })
    vi.spyOn(HTMLElement.prototype, 'removeEventListener').mockImplementation(function (
      this: HTMLElement,
      type,
      fn,
      options
    ) {
      if (type === 'wheel' && this.dataset?.testid === 'diagram-pane') live.delete(fn)
      remove.call(this, type, fn, options)
    })
    const w = await mountPaneReady(['n-a'])
    expect(live.size).toBe(1)

    w.unmount()

    expect(live.size).toBe(0)
  })
})

describe('the first corner of a selection box', () => {
  // X6 keeps it in a private member: a version without any part of it must be left alone.
  const data = { clientX: 10, clientY: 20, offsetX: 10, offsetY: 20 }
  const parts = () => ({
    container: document.createElement('div'),
    startSelecting: vi.fn(),
    getEventData: vi.fn(() => ({ ...data }))
  })
  const graphWith = (impl: object | undefined): Graph =>
    ({
      getPlugin: () => ({ selectionImpl: impl }),
      clientToLocal: (x: number, y: number) => ({ x, y }),
      localToClient: (x: number, y: number) => ({ x: x + 5, y: y + 7 })
    }) as unknown as Graph

  it('follows the board when every part is there', () => {
    const impl = parts()
    const corner = selectionCorner(graphWith(impl))
    impl.startSelecting({})
    corner.follow()
    expect(impl.container.style.left).toBe('15px')
    expect(impl.container.style.top).toBe('27px')
  })

  for (const missing of ['startSelecting', 'getEventData', 'container'] as const) {
    it(`does nothing without ${missing}`, () => {
      const impl: Partial<ReturnType<typeof parts>> = parts()
      delete impl[missing]
      const before = impl.startSelecting

      const corner = selectionCorner(graphWith(impl))

      expect(impl.startSelecting).toBe(before)
      expect(() => impl.startSelecting?.({})).not.toThrow()
      expect(() => corner.follow()).not.toThrow()
      expect(() => corner.forget()).not.toThrow()
    })
  }
})

/** Where the board is on screen, read off what X6 draws. */
function offsetOf(w: Parameters<typeof svgOf>[0]): { x: number; y: number } {
  const view = svgOf(w).querySelector('.x6-graph-svg-viewport')
  const matrix = /matrix\(([^)]*)\)/.exec(view?.getAttribute('transform') ?? '')
  const parts = matrix ? matrix[1].split(/[ ,]+/).map(Number) : [1, 0, 0, 1, 0, 0]
  return { x: parts[4], y: parts[5] }
}
