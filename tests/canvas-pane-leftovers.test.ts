// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { CanvasDocument } from '../src/main/canvas-core'
import { pasteIntoCanvas } from '../src/main/canvas-paste'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  bodyOf,
  down,
  focusPane,
  key,
  mountPaneReady,
  move,
  nodeEl,
  settle,
  unmountPanes,
  up
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/** Two faults that both canvas branches had: the keyboard after `Esc`, and a paste mid-drag. */

const box = (id: string, x: number): CanvasDocument['nodes'][number] => ({
  id,
  shape: 'box',
  x,
  y: 40,
  width: 120,
  height: 60,
  label: id,
  origin: 'agent'
})

const DOC: CanvasDocument = {
  capycanvas: 1,
  meta: { updatedAt: '2026-01-01T00:00:00.000Z' },
  nodes: [box('n-a', 40), box('n-b', 300)],
  edges: []
}

const canvasWrite = vi.fn(async () => ({ ok: true }))

beforeEach(() => {
  setActivePinia(createPinia())
  canvasWrite.mockClear()
  const api: Record<string, unknown> = {
    canvasRead: vi.fn(async (path: string) => ({
      ok: true,
      path,
      assets: 'here',
      doc: structuredClone(DOC)
    })),
    canvasWrite,
    canvasPaste: pasteIntoCanvas,
    canvasWatchStart: vi.fn(async () => undefined),
    canvasWatchStop: vi.fn(async () => undefined),
    onCanvasChanged: () => () => {}
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {})
  })
})

if (!('elementFromPoint' in document)) {
  ;(document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null
}

afterEach(() => {
  unmountPanes()
  document.body.innerHTML = ''
})

async function ready(): Promise<VueWrapper> {
  const w = await mountPaneReady(['n-a', 'n-b'])
  focusPane(w)
  return w
}

async function press(k: string, init: KeyboardEventInit = {}): Promise<void> {
  key(k, init)
  await settle()
}

const nodes = (w: VueWrapper): number => w.element.querySelectorAll('g.x6-node').length
const at = (w: VueWrapper, id: string): string => nodeEl(w, id).getAttribute('transform')!
const canUndo = (w: VueWrapper): boolean =>
  w.find('[data-testid="diagram-undo"]').attributes('disabled') === undefined

describe('Esc with the focus on an option of the panel', () => {
  it('leaves the keyboard on the board, so Ctrl+S still saves', async () => {
    const w = await ready()
    await press('a', { ctrlKey: true })
    const options = w.findAll('[data-testid="canvas-prop-group-tone"] button')
    await options[2].trigger('click')
    await settle()

    const option = options[2].element as HTMLButtonElement
    option.focus()
    expect(document.activeElement).toBe(option)
    option.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    await settle()

    expect(w.find('[data-testid="canvas-properties"]').exists()).toBe(false)
    expect(document.activeElement).toBe(bodyOf(w))

    await press('s', { ctrlKey: true })
    expect(canvasWrite).toHaveBeenCalledTimes(1)
  })
})

/** Select `n-a`, then start dragging it 40 to the right, leaving the button down. */
async function dragging(w: VueWrapper): Promise<void> {
  const shape = (): Element => nodeEl(w, 'n-a').querySelector('rect')!
  down(shape(), [60, 60])
  up([60, 60])
  await settle()
  down(shape(), [60, 60])
  move([80, 60])
  move([100, 60])
  await settle()
}

async function dropAfterMoreMoves(): Promise<void> {
  move([140, 60])
  move([180, 60])
  up([180, 60])
  await settle()
}

describe('a copy added while the mouse drags a shape', () => {
  it.each(['Ctrl+D', 'a paste'])('%s leaves the drag one undo step', async (how) => {
    const w = await ready()
    const start = at(w, 'n-a')
    await dragging(w)
    expect(at(w, 'n-a'), 'the drag is under way').not.toBe(start)

    if (how === 'Ctrl+D') {
      await press('d', { ctrlKey: true })
    } else {
      const entry = JSON.stringify({
        version: 1,
        copyId: 'c-1',
        assets: 'there',
        nodes: [box('n-z', 0)],
        edges: [],
        images: {}
      })
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: { files: [], getData: () => entry, setData: () => {} }
      })
      bodyOf(w).dispatchEvent(event)
      for (let i = 0; i < 20 && nodes(w) < 3; i++) await settle()
    }
    expect(nodes(w), 'the copy is on the board').toBe(3)
    await dropAfterMoreMoves()

    await press('z', { ctrlKey: true })
    expect(at(w, 'n-a'), 'one undo takes the whole drag back').toBe(start)
    expect(canUndo(w), 'and there is nothing left to undo').toBe(false)
  })
})
