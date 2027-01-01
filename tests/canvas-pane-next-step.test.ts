// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import type { VueWrapper } from '@vue/test-utils'
import type { CanvasDocument, CanvasNode } from '../src/main/canvas-core'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import {
  down,
  focusPane,
  mountPaneReady,
  nodeEl,
  settle,
  svgOf,
  unmountPanes,
  up
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/**
 * Next step from the keyboard (canvas arrows S-7), in the mounted pane: what Ctrl and an arrow
 * key leave alone. The gesture itself is proved in the built app.
 */

const box = (id: string, x: number): CanvasNode => ({
  id,
  shape: 'box',
  x,
  y: 100,
  width: 132,
  height: 52,
  label: id,
  origin: 'agent'
})

const DOC: CanvasDocument = {
  capycanvas: 1,
  meta: { title: 'Board', createdAt: '2026-08-01T00:00:00.000Z' },
  nodes: [
    {
      id: 'n-f',
      shape: 'frame',
      x: 0,
      y: 60,
      width: 520,
      height: 140,
      label: 'Phase',
      origin: 'agent',
      props: { around: ['n-a', 'n-b'] }
    },
    box('n-a', 20),
    box('n-b', 340)
  ],
  edges: [{ id: 'e-1', source: 'n-a', target: 'n-b', origin: 'agent' }]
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

async function click(el: Element, init: MouseEventInit = {}): Promise<void> {
  down(el, [10, 10], init)
  up([10, 10], init)
  await settle()
}

/** Ctrl and an arrow key, then Ctrl let go; true if anything cancelled one of the arrow keys. */
async function ctrlArrows(): Promise<boolean> {
  let cancelled = false
  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    const ev = new KeyboardEvent('keydown', {
      key,
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    })
    window.dispatchEvent(ev)
    cancelled ||= ev.defaultPrevented
  }
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', bubbles: true }))
  await settle()
  return cancelled
}

const selected = (w: VueWrapper): string[] =>
  [...w.element.querySelectorAll('.x6-widget-selection-box')]
    .map((el) => el.getAttribute('data-cell-id') ?? '')
    .sort()

const board = (w: VueWrapper): string => svgOf(w).innerHTML

describe('Ctrl and an arrow key without one single shape selected', () => {
  const cases: [string, string[], (w: VueWrapper) => Promise<void>][] = [
    ['nothing selected', [], async () => {}],
    [
      'two shapes',
      ['n-a', 'n-b'],
      async (w) => {
        // jsdom has no layout to hit-test: each click is on what is under it.
        document.elementFromPoint = () => nodeEl(w, 'n-a')
        await click(nodeEl(w, 'n-a'))
        document.elementFromPoint = () => nodeEl(w, 'n-b')
        await click(nodeEl(w, 'n-b'), { shiftKey: true })
      }
    ],
    ['a frame', ['n-f'], (w) => click(nodeEl(w, 'n-f'))],
    [
      'an arrow',
      ['e-1'],
      async (w) => {
        const arrow = svgOf(w).querySelector('[data-cell-id="e-1"] path') as Element
        document.elementFromPoint = () => arrow
        await click(arrow)
      }
    ],
    [
      'everything, arrow and frame included',
      ['e-1', 'n-a', 'n-b', 'n-f'],
      async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }))
        await settle()
      }
    ]
  ]

  for (const [what, ids, select] of cases) {
    it(`does what it did before with ${what}: nothing`, async () => {
      const w = await mountPaneReady(['n-a', 'n-b', 'n-f', 'e-1'])
      focusPane(w)
      await select(w)
      focusPane(w)
      expect(selected(w)).toEqual(ids)
      const before = board(w)

      expect(await ctrlArrows(), 'the key is left to the browser').toBe(false)

      expect(board(w)).toBe(before)
      expect(selected(w)).toEqual(ids)
      expect(w.find('[data-testid="diagram-dirty-dot"]').exists()).toBe(false)
      expect(w.find('[data-testid="canvas-ghost"]').exists()).toBe(false)
    })
  }
})

describe('what keeps the gesture from being offered, or keeps its ghosts right', () => {
  const ghosts = (w: VueWrapper): number => w.findAll('[data-testid="canvas-ghost"]').length

  /** `n-a` selected, the keyboard on the board. */
  async function chosen(): Promise<VueWrapper> {
    const w = await mountPaneReady(['n-a', 'n-b', 'n-f', 'e-1'])
    focusPane(w)
    document.elementFromPoint = () => nodeEl(w, 'n-a')
    await click(nodeEl(w, 'n-a'))
    focusPane(w)
    expect(selected(w)).toEqual(['n-a'])
    return w
  }

  async function ctrlRight(
    target: EventTarget = window,
    init: KeyboardEventInit = {}
  ): Promise<KeyboardEvent> {
    const ev = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      ...init
    })
    target.dispatchEvent(ev)
    await settle()
    return ev
  }

  const paneOf = (w: VueWrapper): Element =>
    w.element.closest?.('[data-testid="diagram-pane"]') ??
    w.element.querySelector('[data-testid="diagram-pane"]')!

  it('throws the ghosts away when the window loses focus', async () => {
    const w = await chosen()
    await ctrlRight()
    expect(ghosts(w)).toBe(1)
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(ghosts(w)).toBe(0)
  })

  it('offers nothing while the links list of another box is open', async () => {
    const api = (window as unknown as { api: Record<string, unknown> }).api
    const links = Array.from({ length: 12 }, (_, i) => ({
      kind: 'pr',
      ref: String(i + 1),
      by: 'operator'
    }))
    const doc = structuredClone(DOC)
    doc.nodes[2].props = { links }
    ;(window as unknown as { api: unknown }).api = {
      ...Object.fromEntries(
        ['canvasWatchStart', 'canvasWatchStop'].map((k) => [k, async () => undefined])
      ),
      onCanvasChanged: () => () => {},
      canvasRead: async (path: string) => ({ ok: true, path, doc: structuredClone(doc) }),
      canvasLinks: async () => ({ repo: null, links: [] })
    }
    const w = await chosen()
    // The "+n" of the box that is not selected: the list is its, the selection stays.
    const more = nodeEl(w, 'n-b').querySelector('[data-canvas-link-more]') as Element
    document.elementFromPoint = () => more
    await click(more)
    expect(document.querySelector('[data-testid="canvas-links-popover"]')).not.toBeNull()
    expect(selected(w)).toEqual(['n-a'])
    focusPane(w)
    const ev = await ctrlRight()
    expect(ev.defaultPrevented).toBe(false)
    expect(ghosts(w)).toBe(0)
    ;(window as unknown as { api: unknown }).api = api
  })

  it('leaves the keys to a text field of the pane', async () => {
    const w = await chosen()
    // Whatever field it is: one the pane does not otherwise know is open.
    const field = paneOf(w).appendChild(document.createElement('input'))
    field.focus()
    const ev = await ctrlRight(field)
    expect(ev.defaultPrevented).toBe(false)
    expect(ghosts(w)).toBe(0)
    field.remove()
  })

  it('offers nothing while a mouse button is held on the pane', async () => {
    const w = await chosen()
    paneOf(w).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect((await ctrlRight()).defaultPrevented).toBe(false)
    expect(ghosts(w)).toBe(0)
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await ctrlRight()
    expect(ghosts(w), 'once it is let go').toBe(1)
  })

  it('offers nothing with Shift or Alt held too', async () => {
    const w = await chosen()
    for (const init of [{ shiftKey: true }, { altKey: true }]) {
      expect((await ctrlRight(window, init)).defaultPrevented).toBe(false)
      expect(ghosts(w)).toBe(0)
    }
  })

  it('draws the ghosts again at the new size when the board zooms', async () => {
    const w = await chosen()
    await ctrlRight()
    const transform = (): string =>
      w.find('[data-testid="canvas-ghost"] g').element.getAttribute('transform')!
    const before = transform()
    await w.find('[aria-label="Zoom in"]').trigger('click')
    await settle()
    const zoom = Number.parseInt(w.find('[data-testid="diagram-zoom"]').text(), 10) / 100
    expect(transform()).not.toBe(before)
    expect(Number(/scale\(([\d.]+)\)/.exec(transform())![1])).toBeCloseTo(zoom, 1)
  })
})
