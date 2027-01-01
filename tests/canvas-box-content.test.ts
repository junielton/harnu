// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import type { CanvasDocument, CanvasNode } from '../src/main/canvas-core'
import { fieldRect, grownBoxSize } from '../src/renderer/src/components/canvas/canvas-box-content'
import { boxLayout, type BoxContent } from '../src/renderer/src/components/canvas/canvas-text'
import { MOCKUP_CARD_SHAPE } from '../src/renderer/src/components/canvas/shapes/mockup-card'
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
  settleUntil,
  svgOf,
  unmountPanes,
  up
} from './helpers/canvas-pane-harness'

installJsdomSvgShim()

/**
 * Canvas shapes S-1: a box gains and loses its icon and subtitle by hand (AC-4), grows only when
 * it cannot show them (AC-5), and no other shape is rewritten by it (AC-7). The pane is mounted
 * whole and driven through the panel and the fields.
 */

const meta = { title: 'Board', createdAt: '2026-08-01T00:00:00.000Z' }

/** `n-a` is wide and tall enough for an icon or a second line, so it never has to grow. */
const KIND_DOC: CanvasDocument = {
  capycanvas: 1,
  meta,
  nodes: [
    {
      id: 'n-f',
      shape: 'frame',
      x: 22,
      y: 6,
      width: 236,
      height: 116,
      label: 'Phase',
      origin: 'agent',
      props: { around: ['n-a'] }
    },
    {
      id: 'n-a',
      shape: 'box',
      x: 40,
      y: 40,
      width: 200,
      height: 64,
      label: 'A',
      origin: 'agent',
      zIndex: 3,
      props: { style: { tone: 'green' } }
    },
    {
      id: 'n-b',
      shape: 'box',
      x: 440,
      y: 240,
      width: 200,
      height: 64,
      label: 'B',
      origin: 'agent'
    },
    {
      id: 'n-k',
      shape: 'box',
      x: 40,
      y: 360,
      width: 200,
      height: 64,
      label: 'K',
      origin: 'operator',
      props: { icon: 'bug', subtitle: 'found' }
    }
  ],
  edges: [
    { id: 'e-1', source: 'n-a', target: 'n-b', label: 'go', origin: 'agent' },
    { id: 'e-2', source: 'n-k', target: 'n-b', origin: 'operator' }
  ]
}

/** Every kind of shape, boxes of both kinds, and arrows. `n-mv` is the one that gets moved. */
const ALL_DOC: CanvasDocument = {
  capycanvas: 1,
  meta,
  nodes: [
    {
      id: 'n-f',
      shape: 'frame',
      x: 22,
      y: 6,
      width: 168,
      height: 104,
      label: 'Phase',
      origin: 'agent',
      props: { around: ['n-plain'] }
    },
    {
      id: 'n-plain',
      shape: 'box',
      x: 40,
      y: 40,
      width: 132,
      height: 52,
      label: 'Plain',
      origin: 'agent'
    },
    {
      id: 'n-icon',
      shape: 'box',
      x: 240,
      y: 40,
      width: 180,
      height: 52,
      label: 'Icon',
      origin: 'agent',
      props: { icon: 'flag', style: { align: 'center', tone: 'red' } }
    },
    {
      id: 'n-sub',
      shape: 'box',
      x: 480,
      y: 40,
      width: 180,
      height: 64,
      label: 'Sub',
      origin: 'operator',
      props: { subtitle: 'second line' }
    },
    {
      id: 'n-both',
      shape: 'box',
      x: 720,
      y: 40,
      width: 180,
      height: 130,
      label: 'Both',
      origin: 'agent',
      props: { icon: 'bot', subtitle: 'two', style: { align: 'right' } }
    },
    {
      id: 'n-ell',
      shape: 'ellipse',
      x: 40,
      y: 200,
      width: 132,
      height: 64,
      label: 'E',
      origin: 'agent'
    },
    {
      id: 'n-dia',
      shape: 'diamond',
      x: 240,
      y: 200,
      width: 132,
      height: 80,
      label: 'D',
      origin: 'agent'
    },
    {
      id: 'n-txt',
      shape: 'text',
      x: 440,
      y: 200,
      width: 160,
      height: 24,
      label: 'note',
      origin: 'operator'
    },
    {
      id: 'n-card',
      shape: MOCKUP_CARD_SHAPE,
      x: 640,
      y: 200,
      width: 260,
      height: 160,
      origin: 'agent',
      props: { title: 'Card' }
    },
    {
      id: 'n-odd',
      shape: 'harnu/unknown',
      x: 40,
      y: 320,
      width: 132,
      height: 52,
      label: '?',
      origin: 'agent',
      zIndex: 7
    },
    {
      id: 'n-mv',
      shape: 'box',
      x: 240,
      y: 420,
      width: 132,
      height: 52,
      label: 'Move',
      origin: 'agent'
    }
  ],
  edges: [
    { id: 'e-1', source: 'n-plain', target: 'n-ell', label: 'go', origin: 'agent' },
    {
      id: 'e-2',
      source: 'n-both',
      target: 'n-card',
      origin: 'operator',
      props: { style: { tone: 'amber', stroke: 'dashed' } }
    }
  ]
}

let doc: CanvasDocument = KIND_DOC
const canvasRead = vi.fn(async (p: string) => ({ ok: true as const, path: p, doc }))
const canvasWrite = vi.fn(async (p: string) => ({ ok: true as const, path: p, bytes: 1 }))

beforeEach(() => {
  doc = KIND_DOC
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

// jsdom lacks `document.elementFromPoint`, which X6 calls on a node's `mouseup`.
if (!('elementFromPoint' in document)) {
  ;(document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null
}

afterEach(() => {
  unmountPanes()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

// ── helpers ─────────────────────────────────────────────────────────────────
const ids = (d: CanvasDocument): string[] => [...d.nodes, ...d.edges].map((c) => c.id)

/** The middle of a node, where a press lands (the jsdom CTM is the identity). */
function middle(id: string): [number, number] {
  const n = doc.nodes.find((node) => node.id === id)!
  return [n.x + (n.width ?? 132) / 2, n.y + (n.height ?? 52) / 2]
}

async function select(w: VueWrapper, ...chosen: string[]): Promise<void> {
  chosen.forEach((id, i) => {
    const init = i === 0 ? {} : { shiftKey: true }
    down(nodeEl(w, id), middle(id), init)
    up(middle(id), init)
  })
  await settle()
}

const selected = (w: VueWrapper): string[] =>
  [...svgOf(w).querySelectorAll('.x6-node-selected')]
    .map((el) => el.getAttribute('data-cell-id') ?? '?')
    .sort()

async function click(w: VueWrapper, testid: string): Promise<void> {
  const el = w.find(`[data-testid="${testid}"]`)
  expect(el.exists(), `no ${testid}`).toBe(true)
  await el.trigger('click')
  await settle()
}

async function chooseIcon(w: VueWrapper, name: string | null): Promise<void> {
  await click(w, 'canvas-content-icon')
  // The popover is on the page, outside the pane.
  const testid = name === null ? 'canvas-icon-none' : `canvas-icon-${name}`
  const option = document.querySelector<HTMLElement>(`[data-testid="${testid}"]`)
  expect(option, `no ${testid}`).not.toBeNull()
  option!.click()
  await settle()
}

async function writeSubtitle(w: VueWrapper, text: string): Promise<void> {
  await click(w, 'canvas-content-subtitle')
  const input = w.find('[data-testid="diagram-rename-input"]')
  expect(input.exists(), 'no subtitle field').toBe(true)
  await input.setValue(text)
  await input.trigger('keydown', { key: 'Enter' })
  await settle()
}

async function press(w: VueWrapper, chord: 'undo' | 'redo'): Promise<void> {
  focusPane(w)
  key('z', { ctrlKey: true, shiftKey: chord === 'redo' })
  await settle()
}

const iconOf = (w: VueWrapper, id: string): string | null =>
  nodeEl(w, id).querySelector('[data-canvas-icon]')?.getAttribute('data-canvas-icon') ?? null
const texts = (w: VueWrapper, id: string): string[] =>
  [...nodeEl(w, id).querySelectorAll('text')]
    .map((t) => t.textContent?.replace(/\u200b/g, '').trim() ?? '')
    .filter((t) => t !== '')
const paths = (w: VueWrapper): (string | null)[] =>
  ['e-1', 'e-2'].map(
    (id) =>
      w.element.querySelector(`[data-cell-id="${id}"] path[marker-end]`)?.getAttribute('d') ?? null
  )
const nodeOf = (d: CanvasDocument, id: string): CanvasNode => d.nodes.find((n) => n.id === id)!
const bytes = (value: unknown): string => JSON.stringify(value)

// ── AC-4 ────────────────────────────────────────────────────────────────────
describe('a box changes kind', () => {
  it('a plain box that gains an icon keeps everything about it, through undo and redo', async () => {
    const w = await mountPaneReady(ids(KIND_DOC))
    await settle()
    const routes = paths(w)
    await select(w, 'n-a')

    await chooseIcon(w, 'flag')
    await settleUntil(() => iconOf(w, 'n-a') === 'flag')
    expect(iconOf(w, 'n-a')).toBe('flag')
    expect(selected(w)).toEqual(['n-a'])
    expect(paths(w)).toEqual(routes)

    await press(w, 'undo')
    await settleUntil(() => iconOf(w, 'n-a') === null)
    expect(iconOf(w, 'n-a')).toBeNull()
    expect(texts(w, 'n-a')).toEqual(['A'])
    expect(paths(w)).toEqual(routes)

    await press(w, 'redo')
    await settleUntil(() => iconOf(w, 'n-a') === 'flag')
    expect(iconOf(w, 'n-a')).toBe('flag')
    expect(paths(w)).toEqual(routes)

    const saved = await saveAndRead(w)
    const before = nodeOf(KIND_DOC, 'n-a')
    expect(nodeOf(saved, 'n-a')).toEqual({ ...before, props: { ...before.props, icon: 'flag' } })
    expect(saved.nodes.map((n) => n.id)).toEqual(KIND_DOC.nodes.map((n) => n.id))
    expect(bytes(saved.edges)).toBe(bytes(KIND_DOC.edges))
    expect(bytes(nodeOf(saved, 'n-f'))).toBe(bytes(nodeOf(KIND_DOC, 'n-f')))
  })

  it('a plain box that gains a subtitle is drawn with it, and undo gives the plain box back', async () => {
    const w = await mountPaneReady(ids(KIND_DOC))
    await settle()
    const routes = paths(w)
    await select(w, 'n-a')

    await writeSubtitle(w, 'second')
    await settleUntil(() => texts(w, 'n-a').includes('second'))
    expect(texts(w, 'n-a')).toEqual(['A', 'second'])
    expect(selected(w)).toEqual(['n-a'])
    expect(paths(w)).toEqual(routes)

    await press(w, 'undo')
    await settleUntil(() => texts(w, 'n-a').length === 1)
    expect(texts(w, 'n-a')).toEqual(['A'])
    expect(paths(w)).toEqual(routes)

    await press(w, 'redo')
    await settleUntil(() => texts(w, 'n-a').length === 2)
    const saved = await saveAndRead(w)
    const before = nodeOf(KIND_DOC, 'n-a')
    expect(nodeOf(saved, 'n-a')).toEqual({
      ...before,
      props: { ...before.props, subtitle: 'second' }
    })
    expect(bytes(saved.edges)).toBe(bytes(KIND_DOC.edges))
  })

  it('a box that loses its icon and its subtitle is plain again, in the same place', async () => {
    const w = await mountPaneReady(ids(KIND_DOC))
    await settle()
    const routes = paths(w)
    await select(w, 'n-k')

    await chooseIcon(w, null)
    await writeSubtitle(w, '   ')
    await settleUntil(() => iconOf(w, 'n-k') === null && texts(w, 'n-k').length === 1)
    expect(iconOf(w, 'n-k')).toBeNull()
    expect(texts(w, 'n-k')).toEqual(['K'])
    // The parts go too, not only their attributes: nothing of the icon is left to draw.
    expect(nodeEl(w, 'n-k').querySelectorAll('[data-canvas-icon-frame]')).toHaveLength(0)
    expect(nodeEl(w, 'n-k').querySelectorAll('text')).toHaveLength(1)
    expect(selected(w)).toEqual(['n-k'])
    expect(paths(w)).toEqual(routes)

    const saved = await saveAndRead(w)
    const { props: _props, ...plain } = nodeOf(KIND_DOC, 'n-k')
    expect(nodeOf(saved, 'n-k')).toEqual(plain)

    await press(w, 'undo')
    await press(w, 'undo')
    await settleUntil(() => iconOf(w, 'n-k') === 'bug')
    expect(iconOf(w, 'n-k')).toBe('bug')
    expect(texts(w, 'n-k')).toEqual(['K', 'found'])
    expect(paths(w)).toEqual(routes)
  })
})

// ── AC-5 ────────────────────────────────────────────────────────────────────
const content = (over: Partial<BoxContent> = {}): Omit<BoxContent, 'width' | 'height'> => ({
  label: 'Hello',
  fontSize: 12,
  icon: false,
  subtitle: '',
  align: undefined,
  measure: (text) => text.length * 7,
  measureSub: (text) => text.length * 6,
  ...over
})
/** `count` words of nine letters. */
const words = (count: number): string => Array(count).fill('abcdefghi').join(' ')

describe('grows to fit', () => {
  it('a box that shows everything keeps its size', () => {
    const size = { width: 316, height: 52 }
    expect(grownBoxSize(content({ icon: true }), size)).toEqual(size)
    const tall = { width: 180, height: 130 }
    expect(grownBoxSize(content({ icon: true, subtitle: 'two' }), tall)).toEqual(tall)
  })

  it('takes the first width that shows everything at its own height', () => {
    // 21 letters are 147 wide on one line; the text area is the width less 24.
    const label = 'abcdefghij klmnopqrst'
    expect(grownBoxSize(content({ label }), { width: 100, height: 52 })).toEqual({
      width: 171,
      height: 52
    })
    // With an icon beside the text the area is the width less 60.
    expect(grownBoxSize(content({ label, icon: true }), { width: 100, height: 52 })).toEqual({
      width: 207,
      height: 52
    })
  })

  it('takes the first height at the limit width, below 120, then the narrowest width', () => {
    expect(grownBoxSize(content({ label: words(12) }), { width: 132, height: 52 })).toEqual({
      width: 227,
      height: 92
    })
  })

  it('does the same when the height passes 120 and the icon moves above the text', () => {
    expect(
      grownBoxSize(content({ label: words(24), icon: true }), { width: 132, height: 52 })
    ).toEqual({ width: 297, height: 159 })
  })

  it('a subtitle too long for the limit counts as shown, cut', () => {
    const got = grownBoxSize(content({ label: 'Hi', subtitle: 'x'.repeat(100) }), {
      width: 132,
      height: 52
    })
    expect(got).toEqual({ width: 280, height: 57 })
  })

  it('a box already wider than the limit only grows in height, from its size rounded up', () => {
    const got = grownBoxSize(content({ label: words(30) }), { width: 399.5, height: 39.2 })
    expect(got.width).toBe(400)
    expect(got.height).toBeGreaterThan(52)
    const at = (height: number): boolean =>
      boxLayout({ ...content({ label: words(30) }), width: 400, height }).truncated
    expect(at(got.height)).toBe(false)
    expect(at(got.height - 1)).toBe(true)
  })

  it('grows with the act, in place, moving nothing else, and undo takes the size back', async () => {
    const w = await mountPaneReady(ids(KIND_DOC))
    await settle()
    await select(w, 'n-a')
    const long = 'a subtitle that is far too long for a box only two hundred wide'
    await writeSubtitle(w, long)

    const grown = await saveAndRead(w)
    const before = nodeOf(KIND_DOC, 'n-a')
    const after = nodeOf(grown, 'n-a')
    expect([after.x, after.y]).toEqual([before.x, before.y])
    expect(after.width).toBeGreaterThan(before.width!)
    expect(after.width).toBeLessThanOrEqual(280)
    for (const id of ['n-f', 'n-b', 'n-k']) {
      expect(bytes(nodeOf(grown, id))).toBe(bytes(nodeOf(KIND_DOC, id)))
    }

    await press(w, 'undo')
    const undone = await saveAndRead(w)
    expect(bytes(nodeOf(undone, 'n-a'))).toBe(bytes(before))
  })

  it('a visit that only renames, or that takes content away, resizes nothing', async () => {
    doc = {
      ...KIND_DOC,
      nodes: KIND_DOC.nodes.map((n) => (n.id === 'n-k' ? { ...n, width: 60, height: 30 } : n))
    }
    const w = await mountPaneReady(ids(doc))
    await settle()
    await select(w, 'n-k')
    await chooseIcon(w, null)
    const saved = await saveAndRead(w)
    expect([nodeOf(saved, 'n-k').width, nodeOf(saved, 'n-k').height]).toEqual([60, 30])
  })
})

// ── AC-7 ────────────────────────────────────────────────────────────────────
describe('untouched boxes', () => {
  it('a board with one shape moved saves every other shape and arrow byte for byte', async () => {
    doc = ALL_DOC
    const w = await mountPaneReady(ids(ALL_DOC))
    await settle()
    const from = middle('n-mv')
    down(nodeEl(w, 'n-mv'), from)
    move([from[0] + 50, from[1] + 30])
    up([from[0] + 50, from[1] + 30])
    await settle()

    const saved = await saveAndRead(w)
    expect(nodeOf(saved, 'n-mv').x).not.toBe(nodeOf(ALL_DOC, 'n-mv').x)
    for (const node of ALL_DOC.nodes.filter((n) => n.id !== 'n-mv')) {
      expect(bytes(nodeOf(saved, node.id)), node.id).toBe(bytes(node))
    }
    expect(bytes(saved.edges)).toBe(bytes(ALL_DOC.edges))
  })

  it('removing an icon leaves no align that only the icon explained, and keeps any other', async () => {
    doc = ALL_DOC
    const w = await mountPaneReady(ids(ALL_DOC))
    await settle()
    await select(w, 'n-icon', 'n-both')
    await chooseIcon(w, null)

    const saved = await saveAndRead(w)
    expect(nodeOf(saved, 'n-icon').props).toEqual({ style: { tone: 'red' } })
    expect(nodeOf(saved, 'n-both').props).toEqual({ subtitle: 'two', style: { align: 'right' } })
    expect(bytes(nodeOf(saved, 'n-plain'))).toBe(bytes(nodeOf(ALL_DOC, 'n-plain')))
  })
})

describe('where the fields sit', () => {
  const layout = boxLayout({
    ...content({ label: 'Build', subtitle: 'two hours', icon: true }),
    width: 200,
    height: 64
  })
  const box = { left: 0, top: 0, height: 64 }

  it.each([0.5, 1, 1.5])('the name field never covers the subtitle, at zoom %s', (zoom) => {
    const name = fieldRect('name', layout, box, zoom, 12, false)
    const subTop = (layout.sub!.y - (11 * 1.4) / 2) * zoom
    expect(name.height).toBeGreaterThanOrEqual(20)
    expect(name.top + name.height).toBeLessThanOrEqual(subTop + 0.01)
  })
})

// ── AC-5, third step (delta 1) ──────────────────────────────────────────────
describe('a box grows no wider than it needs', () => {
  const from = { width: 132, height: 52 }

  it('a short subtitle makes a small box taller, not wider', () => {
    expect(grownBoxSize(content({ label: 'Plan', subtitle: 'under the box' }), from)).toEqual({
      width: 132,
      height: 57
    })
  })

  it('goes back to the narrowest width that holds the subtitle', () => {
    // 25 letters are 150 wide; the text area is the width less 24.
    const subtitle = 'x'.repeat(25)
    expect(grownBoxSize(content({ label: 'Plan', subtitle }), from)).toEqual({
      width: 174,
      height: 57
    })
  })

  it('keeps a long name whole on the lines the new height holds', () => {
    const c = content({ label: words(12) })
    const got = grownBoxSize(c, from)
    expect(got.height).toBe(92)
    expect(got.width).toBeLessThan(280)
    expect(boxLayout({ ...c, ...got }).truncated).toBe(false)
    expect(boxLayout({ ...c, width: got.width - 1, height: got.height }).truncated).toBe(true)
  })

  it('stays at the limit for a subtitle the limit cuts, beside an icon or not', () => {
    const subtitle = 'x'.repeat(100)
    expect(grownBoxSize(content({ label: 'Hi', subtitle }), from)).toEqual({
      width: 280,
      height: 57
    })
    expect(grownBoxSize(content({ label: 'Hi', subtitle, icon: true }), from)).toEqual({
      width: 316,
      height: 57
    })
  })

  it('leaves room for an icon beside the text', () => {
    // With an icon beside the text the area is the width less 60; "under the box" is 78.
    expect(
      grownBoxSize(content({ label: 'Plan', subtitle: 'under the box', icon: true }), from)
    ).toEqual({ width: 138, height: 57 })
  })

  it('goes back to the box’s own width with the icon above the text', () => {
    const c = content({ label: words(24), icon: true })
    const got = grownBoxSize(c, from)
    expect(got.height).toBe(159)
    expect(got.width).toBeLessThan(316)
    const layout = boxLayout({ ...c, ...got })
    expect(layout.truncated).toBe(false)
    expect(layout.icon!.y).toBeLessThan(layout.name.y)
    expect(layout.icon!.x + 24 / 2).toBeCloseTo(got.width / 2, 0)
  })

  it.each([
    ['a short subtitle', 'Plan', 'ok'],
    ['a medium subtitle', 'Plan', 'under the box'],
    ['a long subtitle', 'Plan', 'x'.repeat(60)],
    ['a long name', 'Run the integration tests', 'under the box'],
    ['a name that wraps', words(12), 'under the box']
  ])('gives the same size in either order: %s', (_case, label, subtitle) => {
    const icon = content({ label, icon: true })
    const sub = content({ label, subtitle })
    const both = content({ label, subtitle, icon: true })
    for (const size of [from, { width: 160, height: 56 }]) {
      const iconFirst = grownBoxSize(both, grownBoxSize(icon, size))
      const subtitleFirst = grownBoxSize(both, grownBoxSize(sub, size))
      expect(iconFirst).toEqual(subtitleFirst)
    }
  })
})

// ── Findings of the second session (delta 1) ────────────────────────────────
describe('what grows a box and what does not', () => {
  const withNode = (id: string, over: Partial<CanvasNode>): CanvasDocument => ({
    ...KIND_DOC,
    nodes: KIND_DOC.nodes.map((n) => (n.id === id ? { ...n, ...over } : n))
  })
  const sizeOf = (d: CanvasDocument, id: string): unknown[] => [
    nodeOf(d, id).width,
    nodeOf(d, id).height
  ]

  it('choosing an icon grows a box whose name no longer fits beside it, and undo shrinks it', async () => {
    doc = withNode('n-a', { width: 132, height: 52, label: 'abcdefghij klmnopqrst uvwxyz' })
    const w = await mountPaneReady(ids(doc))
    await settle()
    await select(w, 'n-a')
    await chooseIcon(w, 'flag')

    const saved = await saveAndRead(w)
    expect(sizeOf(saved, 'n-a')).not.toEqual([132, 52])

    await press(w, 'undo')
    expect(sizeOf(await saveAndRead(w), 'n-a')).toEqual([132, 52])
  })

  it('a visit that renames a box and never opens its subtitle resizes nothing', async () => {
    doc = withNode('n-k', { width: 60, height: 30 })
    const w = await mountPaneReady(ids(doc))
    await settle()
    nodeEl(w, 'n-k').dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, clientX: 70, clientY: 375 })
    )
    await settle()
    const input = w.find('[data-testid="diagram-rename-input"]')
    expect(input.attributes('aria-label')).toBe('Rename this node')
    await input.setValue('a much longer name than this small box can show')
    await input.trigger('keydown', { key: 'Enter' })
    await settle()

    const saved = await saveAndRead(w)
    expect(nodeOf(saved, 'n-k').label).toBe('a much longer name than this small box can show')
    expect(sizeOf(saved, 'n-k')).toEqual([60, 30])
  })

  it.each(['', '   '])(
    'a visit that only renames leaves the size, with the subtitle field opened over %j',
    async (stored) => {
      doc = withNode('n-k', { width: 60, height: 30, props: { subtitle: stored } })
      const w = await mountPaneReady(ids(doc))
      await settle()
      await select(w, 'n-k')
      await click(w, 'canvas-content-subtitle')
      const field = (): ReturnType<typeof w.find> => w.find('[data-testid="diagram-rename-input"]')
      await field().trigger('keydown', { key: 'Tab', shiftKey: true })
      await settle()
      await field().setValue('a much longer name than this small box can show')
      await field().trigger('keydown', { key: 'Enter' })
      await settle()

      const saved = await saveAndRead(w)
      expect(nodeOf(saved, 'n-k').label).toBe('a much longer name than this small box can show')
      expect(sizeOf(saved, 'n-k')).toEqual([60, 30])
      expect(nodeOf(saved, 'n-k').props).toEqual({ subtitle: stored })
    }
  )

  it.each(['Enter', 'Tab'])(
    'an empty subtitle the file holds is left alone by a visit that changes nothing: %s',
    async (leave) => {
      doc = withNode('n-b', { props: { subtitle: '' } })
      const w = await mountPaneReady(ids(doc))
      await settle()
      await select(w, 'n-b')
      await click(w, 'canvas-content-subtitle')
      const input = w.find('[data-testid="diagram-rename-input"]')
      await input.trigger('keydown', { key: leave })
      await settle()

      expect(w.find('[data-testid="diagram-dirty-dot"]').exists()).toBe(false)
      expect(w.find('[data-testid="diagram-undo"]').attributes('disabled')).toBeDefined()
      const moved = nodeOf(doc, 'n-a')
      await select(w, 'n-a')
      down(nodeEl(w, 'n-a'), middle('n-a'))
      move([moved.x + 150, moved.y + 60])
      up([moved.x + 150, moved.y + 60])
      await settle()
      expect(nodeOf(await saveAndRead(w), 'n-b').props).toEqual({ subtitle: '' })
    }
  )
})

// ── The row (links S-2) ─────────────────────────────────────────────────────
describe('a box with a row', () => {
  const layout = (height: number, over: Partial<BoxContent> = {}) =>
    boxLayout({ ...content({ icon: true, subtitle: 'two', ...over }), width: 200, height })

  it('lays its content out as a box 24 less high', () => {
    for (const height of [57, 120, 200]) {
      expect(layout(height, { row: 50 })).toEqual(layout(height - 24))
    }
  })

  it('grows only when its content and the row do not fit', () => {
    const size = { width: 200, height: 120 }
    expect(grownBoxSize(content({ label: 'Plan', row: 50 }), size)).toEqual(size)
    expect(
      grownBoxSize(content({ label: 'Build', icon: true, subtitle: 'two hours', row: 50 }), {
        width: 200,
        height: 64
      })
    ).toEqual({ width: 200, height: 81 })
  })

  it('lays out a box lower than its row as one with none', () => {
    for (const height of [8, 20, 23]) {
      expect(layout(height, { row: 50 })).toEqual(layout(height))
    }
  })

  it('grows a box lower than its row when it gains one', () => {
    const grown = grownBoxSize(content({ label: 'Plan', row: 50 }), { width: 200, height: 20 })
    expect(grown.width).toBe(200)
    expect(grown.height).toBeGreaterThanOrEqual(24 + 12 * 1.3)
  })

  it('grows to the width its row needs', () => {
    expect(grownBoxSize(content({ label: '', row: 50 }), { width: 48, height: 80 })).toEqual({
      width: 50,
      height: 80
    })
  })
})
