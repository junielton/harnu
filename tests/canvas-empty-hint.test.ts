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
  mountPane,
  move,
  settle,
  svgOf,
  unmountPanes,
  up
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/**
 * "This canvas is empty" says what is on the board, not what is in the file: a board that
 * opened empty stops saying it with the first shape, and says it again with the last one gone.
 */

const EMPTY: CanvasDocument = {
  capycanvas: 1,
  meta: { updatedAt: '2026-01-01T00:00:00.000Z' },
  nodes: [],
  edges: []
}

const BOX: CanvasDocument['nodes'][number] = {
  id: 'n-a',
  shape: 'box',
  x: 40,
  y: 40,
  width: 120,
  height: 60,
  label: 'a',
  origin: 'agent'
}

let doc: CanvasDocument

beforeEach(() => {
  setActivePinia(createPinia())
  doc = structuredClone(EMPTY)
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

if (!('elementFromPoint' in document)) {
  ;(document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null
}

afterEach(() => {
  unmountPanes()
  document.body.innerHTML = ''
})

const saysEmpty = (w: VueWrapper): boolean => w.text().includes('This canvas is empty.')

async function open(): Promise<VueWrapper> {
  const w = mountPane()
  for (let i = 0; i < 20 && !w.element.querySelector('svg'); i++) await settle()
  await settle()
  focusPane(w)
  return w
}

async function press(k: string, init: KeyboardEventInit = {}): Promise<void> {
  key(k, init)
  await settle()
}

async function drawBox(w: VueWrapper): Promise<void> {
  await press('r')
  down(svgOf(w), [200, 200])
  move([400, 320])
  up([400, 320])
  await settle()
  await w.find('[data-testid="diagram-rename-input"]').trigger('keydown', { key: 'Enter' })
  await settle()
  focusPane(w)
}

async function paste(w: VueWrapper): Promise<void> {
  const entry = JSON.stringify({
    version: 1,
    copyId: 'c-1',
    assets: 'there',
    nodes: [BOX],
    edges: [],
    images: {}
  })
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { files: [], getData: () => entry, setData: () => {} }
  })
  bodyOf(w).dispatchEvent(event)
  for (let i = 0; i < 20 && !w.element.querySelector('g.x6-node'); i++) await settle()
}

describe('“This canvas is empty” on a board that opened empty', () => {
  it('goes with the first shape drawn, before any save, and follows undo and redo', async () => {
    const w = await open()
    expect(saysEmpty(w)).toBe(true)

    await drawBox(w)
    expect(saysEmpty(w), 'drawn').toBe(false)

    while (w.find('[data-testid="diagram-undo"]').attributes('disabled') === undefined) {
      await press('z', { ctrlKey: true })
    }
    expect(saysEmpty(w), 'undone').toBe(true)

    await press('z', { ctrlKey: true, shiftKey: true })
    expect(saysEmpty(w), 'redone').toBe(false)
  })

  it('goes with a pasted shape, and comes back when the last one is deleted', async () => {
    const w = await open()
    await paste(w)
    expect(saysEmpty(w), 'pasted').toBe(false)

    await press('a', { ctrlKey: true })
    await press('Delete')
    expect(saysEmpty(w), 'deleted').toBe(true)

    await press('z', { ctrlKey: true })
    expect(saysEmpty(w), 'the delete undone').toBe(false)
  })
})

describe('“This canvas is empty” on a board that opened with a shape', () => {
  it('appears when it is deleted, and goes when undo restores it', async () => {
    doc.nodes.push(structuredClone(BOX))
    const w = await open()
    for (let i = 0; i < 20 && !w.element.querySelector('g.x6-node'); i++) await settle()
    expect(saysEmpty(w)).toBe(false)

    await press('a', { ctrlKey: true })
    await press('Delete')
    expect(saysEmpty(w), 'deleted').toBe(true)

    await press('z', { ctrlKey: true })
    expect(saysEmpty(w), 'restored').toBe(false)
  })
})
