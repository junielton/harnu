import { describe, it, expect } from 'vitest'

import { applyCanvasOps } from '../src/main/mcp/canvas-ops'
import {
  emptyCanvasDocument,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasNode
} from '../src/main/canvas-core'
import { toX6Node } from '../src/renderer/src/components/canvas/canvas-cells'
import { TALL_BOX } from '../src/renderer/src/components/canvas/canvas-text'
import type { CanvasPalette } from '../src/renderer/src/components/canvas/canvas-theme'

/**
 * Canvas map S-3 (`docs/specs/2026-12-22-canvas-map/spec.md`): Harnu sizes and places the nodes.
 *
 * Everything runs through `applyCanvasOps`, the pure half of `draw_canvas`, so a test sends what a
 * session sends and reads what the file will hold. Every expected number is worked out from the
 * spec's rules, with the sum beside it.
 */

const NOW = '2026-12-23T12:00:00.000Z'

type Mode = 'auto' | 'rows' | 'down'
type Op = Record<string, unknown>
/** `[source, target, label?]` */
type Arrow = [string, string, string?]

interface Drawing {
  /** Names of the boxes to add, in call order. The name is also the node's id. */
  add?: (string | [string, Op])[]
  arrows?: Arrow[]
  /** Frame id → the node ids it names. */
  frames?: Record<string, string[]>
  /** Extra ops, run before the adds. */
  before?: Op[]
  /** Extra ops, run after everything else. */
  after?: Op[]
  layout?: Mode
  /** Size given to every added box; `null` leaves it to Harnu. */
  size?: { width: number; height: number } | null
}

const SIZE = { width: 160, height: 52 }

function draw(input: Drawing, doc: CanvasDocument = emptyCanvasDocument(NOW)): CanvasDocument {
  const nodeIds: string[] = []
  const ops: Op[] = [...(input.before ?? [])]
  const size = input.size === undefined ? SIZE : input.size
  for (const entry of input.add ?? []) {
    const [name, extra] = typeof entry === 'string' ? [entry, {}] : entry
    nodeIds.push(name)
    ops.push({ op: 'add_node', shape: 'box', label: name, ...size, ...extra })
  }
  for (const [source, target, label] of input.arrows ?? []) {
    ops.push({ op: 'add_edge', source, target, ...(label === undefined ? {} : { label }) })
  }
  for (const [frame, around] of Object.entries(input.frames ?? {})) {
    nodeIds.push(frame)
    ops.push({ op: 'add_node', shape: 'frame', label: frame, props: { around } })
  }
  ops.push(...(input.after ?? []))
  let next = 0
  let edge = doc.edges.length
  const res = applyCanvasOps({
    doc,
    ops,
    layout: input.layout,
    mintId: (prefix) => (prefix === 'n' ? nodeIds[next++] : `e-${edge++}`)
  })
  if (!res.ok) throw new Error(`${res.code}: ${res.error}`)
  return res.doc
}

/** A board as someone left it: nodes where they are, drawn by the operator. */
function board(
  nodes: Record<string, [number, number]>,
  arrows: Arrow[] = [],
  frames: Record<string, string[]> = {},
  layout?: 'rows' | 'down'
): CanvasDocument {
  const doc = emptyCanvasDocument(NOW)
  const framed: CanvasNode[] = Object.entries(frames).map(([id, around]) => ({
    id,
    shape: 'frame',
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    origin: 'operator',
    props: { around }
  }))
  const boxes: CanvasNode[] = Object.entries(nodes).map(([id, [x, y]]) => ({
    id,
    shape: 'box',
    x,
    y,
    ...SIZE,
    label: id,
    origin: 'operator'
  }))
  const edges: CanvasEdge[] = arrows.map(([source, target, label], i) => ({
    id: `e-${i}`,
    source,
    target,
    origin: 'operator',
    ...(label === undefined ? {} : { label })
  }))
  return {
    ...doc,
    meta: { ...doc.meta, ...(layout ? { layout } : {}) },
    nodes: [...framed, ...boxes],
    edges
  }
}

interface Box {
  id: string
  x: number
  y: number
  width: number
  height: number
}

const nodesOf = (doc: CanvasDocument): Box[] =>
  doc.nodes.filter((n) => n.shape !== 'frame') as Box[]
const framesOf = (doc: CanvasDocument): (Box & { around: string[] })[] =>
  doc.nodes
    .filter((n) => n.shape === 'frame')
    .map((n) => ({ ...(n as Box), around: n.props!.around as string[] }))

/** `{ A: [x, y] }` for the nodes of a document, frames left out. */
const at = (doc: CanvasDocument): Record<string, [number, number]> =>
  Object.fromEntries(nodesOf(doc).map((n) => [n.id, [n.x, n.y]]))

const node = (doc: CanvasDocument, id: string): Box => nodesOf(doc).find((n) => n.id === id)!

const right = (b: Box): number => b.x + b.width
const bottom = (b: Box): number => b.y + b.height
const cx = (b: Box): number => b.x + b.width / 2
const cy = (b: Box): number => b.y + b.height / 2

const shared = (a: Box, b: Box): boolean =>
  Math.min(right(a), right(b)) - Math.max(a.x, b.x) > 1 &&
  Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > 1

function overlapping(doc: CanvasDocument): string[] {
  const nodes = nodesOf(doc)
  const out: string[] = []
  nodes.forEach((a, i) => {
    for (const b of nodes.slice(i + 1)) if (shared(a, b)) out.push(`${a.id}+${b.id}`)
  })
  return out
}

/** Nodes lying inside a frame that does not name them. */
function strangers(doc: CanvasDocument): string[] {
  return framesOf(doc).flatMap((frame) =>
    nodesOf(doc)
      .filter((n) => !frame.around.includes(n.id) && shared(frame, n))
      .map((n) => `${n.id} in ${frame.id}`)
  )
}

/** A row ends where a clear band of 84px or more runs through (on a `down` board: a column). */
function rows(doc: CanvasDocument, down = false): Box[][] {
  const lo = (n: Box): number => (down ? n.x : n.y)
  const hi = (n: Box): number => (down ? right(n) : bottom(n))
  const out: Box[][] = []
  let end = -Infinity
  for (const n of [...nodesOf(doc)].sort((a, b) => lo(a) - lo(b))) {
    if (out.length === 0 || lo(n) - end >= 84) out.push([n])
    else out[out.length - 1].push(n)
    end = Math.max(end, hi(n))
  }
  return out
}

/** Arrows that close a loop: depth-first in file order, from the nodes no arrow enters. */
function loops(doc: CanvasDocument): Set<string> {
  const out = new Set<string>()
  const state = new Map<string, 'open' | 'done'>()
  const walk = (id: string): void => {
    state.set(id, 'open')
    for (const e of doc.edges.filter((e) => e.source === id)) {
      if (state.get(e.target) === 'open') out.add(e.id)
      else if (!state.has(e.target)) walk(e.target)
    }
    state.set(id, 'done')
  }
  const joined = nodesOf(doc).filter((n) =>
    doc.edges.some((e) => e.source === n.id || e.target === n.id)
  )
  for (const n of joined) {
    if (!doc.edges.some((e) => e.target === n.id) && !state.has(n.id)) walk(n.id)
  }
  for (const n of joined) if (!state.has(n.id)) walk(n.id)
  return out
}

/** Arrows of one row that do not go on: right on a `rows` board, down on a `down` board. */
function backwards(doc: CanvasDocument, down = false): string[] {
  const rowOf = new Map<string, number>()
  rows(doc, down).forEach((row, i) => row.forEach((n) => rowOf.set(n.id, i)))
  const closing = loops(doc)
  return doc.edges
    .filter((e) => !closing.has(e.id) && rowOf.get(e.source) === rowOf.get(e.target))
    .filter((e) => {
      const s = node(doc, e.source)
      const t = node(doc, e.target)
      return down ? t.y < bottom(s) : t.x < right(s)
    })
    .map((e) => `${e.source}->${e.target}`)
}

/**
 * Lines of a folded frame: a frame folds inside its lane, so when frames share columns an arrow
 * from one lane to another's next line points back, like any line break. Returns the arrows of
 * `backwards` that are not of that kind.
 */
function backwardsOutsideFolds(doc: CanvasDocument, down: boolean): string[] {
  const linesOf = (around: string[]): string[][] => {
    const own = { ...doc, nodes: doc.nodes.filter((n) => around.includes(n.id)) }
    return rows(own).map((line) => line.map((n) => n.id))
  }
  const folded = down
    ? []
    : framesOf(doc)
        .map((f) => linesOf(f.around))
        .filter((lines) => lines.length > 1)
  return backwards(doc, down).filter((arrow) => {
    const [s, t] = arrow.split('->')
    const row = rows(doc, down).find((line) => line.some((n) => n.id === s))!
    const acrossFold = folded.some((lines) =>
      lines.flat().some((id) => row.some((n) => n.id === id))
    )
    const sameLine = folded.some((lines) =>
      lines.some((line) => line.includes(s) && line.includes(t))
    )
    return sameLine || !acrossFold
  })
}

/** `a0 → a1 → … a{n-1}` */
const chain = (prefix: string, n: number): { add: string[]; arrows: Arrow[] } => {
  const add = Array.from({ length: n }, (_, i) => `${prefix}${i}`)
  return { add, arrows: add.slice(1).map((id, i) => [add[i], id] as Arrow) }
}

// ── AC-6 ─────────────────────────────────────────────────────────────────────

describe('sizes from the label', () => {
  const sizeOf = (op: Op): [number, number] => {
    const doc = draw({ add: [['n', { x: 0, y: 0, label: '', ...op }]], size: null })
    const n = node(doc, 'n')
    return [n.width, n.height]
  }
  /** Three nine-letter words make a line of 29: 232px at 12px holds 31 characters. */
  const words = (n: number): string => Array.from({ length: n }, () => 'abcdefghi').join(' ')

  // `canvas-layout.ts` holds its own copy of these two numbers of the pane's.
  it('a text is sized by the px the pane draws its font size at', () => {
    for (const fontSize of ['s', 'm', 'l', 'xl']) {
      const cell = toX6Node(
        {
          id: 't',
          shape: 'text',
          x: 0,
          y: 0,
          label: 'a',
          origin: 'agent',
          props: { style: { fontSize } }
        },
        {} as CanvasPalette
      ) as unknown as { attrs: { label: { fontSize: number } } }
      const px = cell.attrs.label.fontSize
      // one line: 1.4 × px + 8, up to an even px
      expect(sizeOf({ shape: 'text', label: 'a', style: { fontSize } })[1], fontSize).toBe(
        Math.ceil((px * 1.4 + 8) / 2) * 2
      )
    }
  })

  it('the icon moves above the text at the height where the pane moves it', () => {
    const label = words(3)
    const widthAt = (height: number): number =>
      sizeOf({ shape: 'box', label, height, props: { icon: 'file-text' } })[0]
    const [plain] = sizeOf({ shape: 'box', label })
    expect(widthAt(TALL_BOX)).toBe(plain)
    expect(widthAt(TALL_BOX - 2)).toBeGreaterThan(plain)
  })

  it('a box: text plus 48, between 132 and 280, at least 52 high', () => {
    expect(sizeOf({})).toEqual([132, 52])
    // 4 × 7.44 + 48 = 77.76 → the 132 floor; 16.8 + 28 = 44.8 → the 52 floor
    expect(sizeOf({ label: 'Read' })).toEqual([132, 52])
    // 20 × 7.44 + 48 = 196.8 → 198
    expect(sizeOf({ label: 'abcdefghij abcdefghi' })).toEqual([198, 52])
    // two lines of 29: 29 × 7.44 + 48 = 263.76 → 264; 2 × 16.8 + 28 = 61.6 → 62
    expect(sizeOf({ label: words(6) })).toEqual([264, 62])
    // three lines: 3 × 16.8 + 28 = 78.4 → 80
    expect(sizeOf({ label: words(9) })).toEqual([264, 80])
    // a word longer than a line breaks: 31 × 7.44 + 48 = 278.64 → 280
    expect(sizeOf({ label: 'a'.repeat(62) })).toEqual([280, 62])
  })

  it('the label’s own breaks count as lines', () => {
    // 3 × 16.8 + 28 = 78.4 → 80
    expect(sizeOf({ label: 'a\nbb\nccc' })).toEqual([132, 80])
  })

  it('a subtitle widens at 11px and adds 15.4', () => {
    // 24 × 6.82 + 48 = 211.68 → 212; 16.8 + 28 + 15.4 = 60.2 → 62
    expect(sizeOf({ label: 'Read', props: { subtitle: 'reads the file from disk' } })).toEqual([
      212, 62
    ])
    // the width stops at 280
    expect(sizeOf({ label: 'Read', props: { subtitle: 'x'.repeat(100) } })).toEqual([280, 62])
  })

  it('an icon beside the text adds 36 to the width', () => {
    // 4 × 7.44 + 84 = 113.76 → 132
    expect(sizeOf({ label: 'Read', props: { icon: 'bug' } })).toEqual([132, 52])
    // 20 × 7.44 + 84 = 232.8 → 234
    expect(sizeOf({ label: 'abcdefghij abcdefghi', props: { icon: 'bug' } })).toEqual([234, 52])
    // 100 × 6.82 + 84 → the 316 ceiling
    expect(sizeOf({ props: { icon: 'bug', subtitle: 'x'.repeat(100) } })).toEqual([316, 62])
  })

  it('from 120px of height the icon sits above: 32 more high, no wider', () => {
    // six lines: 6 × 16.8 + 28 = 128.8, plus 32 = 160.8 → 162; width 263.76 → 264
    expect(sizeOf({ label: words(18), props: { icon: 'bug' } })).toEqual([264, 162])
    // five lines are 112, so the icon stays beside: 29 × 7.44 + 84 = 299.76 → 300
    expect(sizeOf({ label: words(15), props: { icon: 'bug' } })).toEqual([300, 112])
  })

  it('the text size sets the font', () => {
    // l = 15px: 10 × 9.3 + 48 = 141 → 142; 21 + 28 = 49 → 52
    expect(sizeOf({ label: 'abcdefghij', style: { fontSize: 'l' } })).toEqual([142, 52])
    // xl = 20px: 10 × 12.4 + 48 = 172; 28 + 28 = 56
    expect(sizeOf({ label: 'abcdefghij', style: { fontSize: 'xl' } })).toEqual([172, 56])
  })

  it('an ellipse is its text block over 0.7, at least 132 × 64', () => {
    expect(sizeOf({ shape: 'ellipse' })).toEqual([132, 64])
    // 148.8 / 0.7 = 212.57 → 214
    expect(sizeOf({ shape: 'ellipse', label: 'abcdefghij abcdefghi' })).toEqual([214, 64])
    // three lines: 50.4 / 0.7 = 72, and no float error may push it to 74
    expect(sizeOf({ shape: 'ellipse', label: 'a\nb\nc' })).toEqual([132, 72])
  })

  it('a diamond is its text block over 0.5, at least 132 × 80', () => {
    expect(sizeOf({ shape: 'diamond' })).toEqual([132, 80])
    // 148.8 / 0.5 = 297.6 → 298
    expect(sizeOf({ shape: 'diamond', label: 'abcdefghij abcdefghi' })).toEqual([298, 80])
    // 3 × 16.8 / 0.5 = 100.8 → 102
    expect(sizeOf({ shape: 'diamond', label: 'a\nb\nc' })).toEqual([132, 102])
  })

  it('a text node hugs its own lines and never wraps them', () => {
    // 10 × 7.44 + 8 = 82.4 → 84; 16.8 + 8 = 24.8 → 26
    expect(sizeOf({ shape: 'text', label: 'abcdefghij' })).toEqual([84, 26])
    // 40 × 7.44 + 8 = 305.6 → 306
    expect(sizeOf({ shape: 'text', label: 'a'.repeat(40) })).toEqual([306, 26])
    // 3 × 7.44 + 8 = 30.32 → 32; 50.4 + 8 = 58.4 → 60
    expect(sizeOf({ shape: 'text', label: 'a\nbb\nccc' })).toEqual([32, 60])
  })

  it('an image and a card keep today’s size', () => {
    expect(sizeOf({ shape: 'image' })).toEqual([240, 160])
    expect(sizeOf({ shape: 'harnu/mockup-card' })).toEqual([260, 160])
  })

  it('a dimension the caller gives is kept, the other is computed', () => {
    expect(sizeOf({ label: 'Read', width: 301 })).toEqual([301, 52])
    expect(sizeOf({ label: words(6), height: 41 })).toEqual([264, 41])
    // a given height of 120 or more draws the icon above, so it adds no width
    expect(sizeOf({ label: 'abcdefghij abcdefghi', height: 140, props: { icon: 'bug' } })).toEqual([
      198, 140
    ])
  })
})

// ── AC-4 ─────────────────────────────────────────────────────────────────────

/** The spec's pill: characters × 0.62 × 11 + 22, up to an even px. */
const pillWidth = (label: string): number => Math.ceil((label.length * 6.82 + 22) / 2) * 2

/** 26 steps in a line, four forks that merge two steps on, and four dead ends: 38 nodes. */
function flow38(): { add: [string, Op][]; arrows: Arrow[] } {
  const add: [string, Op][] = []
  const arrows: Arrow[] = []
  const names = ['Plan', 'Read the spec', 'Write the failing test', 'Make it pass']
  const step = (id: string, i: number): void => {
    add.push([id, { label: `${names[i % names.length]} ${i}` }])
  }
  for (let i = 0; i < 26; i++) {
    step(`t${i}`, i)
    if (i > 0) arrows.push([`t${i - 1}`, `t${i}`])
  }
  for (const [i, f] of [3, 9, 15, 21].entries()) {
    step(`u${i}`, i + 26)
    step(`v${i}`, i + 30)
    arrows.push([`t${f}`, `u${i}`, 'yes'], [`u${i}`, `t${f + 2}`])
    arrows.push([`t${f}`, `v${i}`, 'no'], [`v${i}`, `t${f + 2}`])
  }
  for (const [i, f] of [5, 11, 17, 23].entries()) {
    step(`l${i}`, i + 34)
    arrows.push([`t${f}`, `l${i}`, 'on failure'])
  }
  return { add, arrows }
}

describe('places without overlap', () => {
  it('a fork and a merge: columns by longest path, centred on one line', () => {
    const doc = draw({
      add: ['A', 'B', 'C', 'D', 'E'],
      arrows: [
        ['A', 'B', 'yes'],
        ['A', 'C'],
        ['B', 'D'],
        ['C', 'D'],
        ['D', 'E']
      ],
      layout: 'rows'
    })
    // the pill "yes" is 44, so the first gap is 84 and the others 60; B and C are 32 apart,
    // and every stack is centred on the tallest, 52 + 32 + 52 = 136
    expect(at(doc)).toEqual({
      A: [0, 42],
      B: [244, 0],
      C: [244, 84],
      D: [464, 42],
      E: [684, 42]
    })
  })

  it('a column is ordered by where the nodes before it stack', () => {
    const doc = draw({
      add: ['A', 'B', 'C', 'D', 'E'],
      arrows: [
        ['A', 'B'],
        ['A', 'C'],
        ['C', 'D'],
        ['B', 'E']
      ],
      layout: 'rows'
    })
    // D is added before E but comes after C, the second of its column
    expect(node(doc, 'E').y).toBe(0)
    expect(node(doc, 'D').y).toBe(84)
  })

  it.each(['rows', 'down'] as const)('38 nodes on a `%s` board do not touch', (layout) => {
    const doc = draw({ ...flow38(), layout, size: null })
    expect(nodesOf(doc)).toHaveLength(38)
    expect(overlapping(doc)).toEqual([])
    expect(backwards(doc, layout === 'down')).toEqual([])
  })

  it('38 nodes sent with no positions come back with the gaps and alignment of S-3', () => {
    const doc = draw({ ...flow38(), size: null })
    expect(nodesOf(doc)).toHaveLength(38)
    expect(overlapping(doc)).toEqual([])
    expect(doc.meta.layout).toBe('rows')

    const lines = rows(doc)
    expect(lines.length).toBeGreaterThan(1)
    lines.forEach((line, i) => {
      // between rows: 96, from the tallest stack
      if (i > 0) {
        const gap = Math.min(...line.map((n) => n.y)) - Math.max(...lines[i - 1].map(bottom))
        expect(Math.abs(gap - 96)).toBeLessThanOrEqual(1)
      }
      const columns: Box[][] = []
      for (const n of [...line].sort((a, b) => cx(a) - cx(b))) {
        const last = columns[columns.length - 1]
        if (last && Math.abs(cx(last[0]) - cx(n)) <= 1) last.push(n)
        else columns.push([n])
      }
      const middles = columns.map((column) => {
        column.sort((a, b) => a.y - b.y)
        // between stacked nodes: 32
        column.slice(1).forEach((n, j) => expect(n.y - bottom(column[j])).toBe(32))
        return (column[0].y + bottom(column[column.length - 1])) / 2
      })
      // the stacks of a row share a vertical centre
      for (const m of middles) expect(Math.abs(m - middles[0])).toBeLessThanOrEqual(1)
      // between two columns: max(60, widest pill between them + 40)
      columns.slice(1).forEach((column, j) => {
        const before = columns[j]
        const pills = doc.edges
          .filter(
            (e) =>
              e.label &&
              before.some((n) => n.id === e.source) &&
              column.some((n) => n.id === e.target)
          )
          .map((e) => pillWidth(e.label!))
        const gap = Math.min(...column.map((n) => n.x)) - Math.max(...before.map(right))
        expect(Math.abs(gap - Math.max(60, ...pills.map((p) => p + 40)))).toBeLessThanOrEqual(1)
      })
    })
  })

  it('a board that had nodes keeps its top left corner', () => {
    const before = board({ A: [500, 300], B: [900, 700], C: [640, 310] }, [
      ['A', 'B'],
      ['B', 'C']
    ])
    const doc = draw({ layout: 'rows' }, before)
    // 500 + 160 + 60 = 720, then 940
    expect(at(doc)).toEqual({ A: [500, 300], B: [720, 300], C: [940, 300] })
  })

  it('a call with every position given moves nothing', () => {
    const before = board({ A: [3, 7], B: [10, 11] }, [['B', 'A']])
    const doc = draw({ add: [['C', { x: 5, y: 9 }]], arrows: [['C', 'A']] }, before)
    expect(at(doc)).toEqual({ A: [3, 7], B: [10, 11], C: [5, 9] })
  })

  it('nodes with no arrow: text above the flow, the rest in rows below, frames last', () => {
    const doc = draw({
      add: [
        ['t1', { shape: 'text', width: 100, height: 26 }],
        ['t2', { shape: 'text', width: 100, height: 26 }],
        'a',
        'b',
        'c',
        'f1',
        'f2'
      ],
      arrows: [['a', 'b']],
      frames: { loose: ['f1', 'f2'] },
      layout: 'rows'
    })
    // the text stack ends 48 above the flow: 26 + 12 + 26 + 48 = 112 is the flow's top.
    // c: 112 + 52 + 96 = 260. The frame's row: 260 + 52 + 96 = 408, its nodes 32 apart.
    expect(at(doc)).toEqual({
      t1: [0, 0],
      t2: [0, 38],
      a: [0, 112],
      b: [220, 112],
      c: [0, 260],
      f1: [0, 408],
      f2: [0, 492]
    })
  })

  it('loose boxes fill rows to the same 1200px', () => {
    const doc = draw({ add: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], layout: 'rows' })
    // five fit (4 × 220 + 160 = 1040); the sixth would end at 1260
    expect(at(doc)).toEqual({
      a: [0, 0],
      b: [220, 0],
      c: [440, 0],
      d: [660, 0],
      e: [880, 0],
      f: [0, 148],
      g: [220, 148]
    })
  })

  it('two frames of loose nodes sit side by side in a row of their own', () => {
    const doc = draw({
      add: ['a', 'b', 'c', 'd'],
      frames: { one: ['a', 'b'], two: ['c', 'd'] },
      layout: 'rows'
    })
    // 72 between them, as between lanes: 160 + 72 = 232
    expect(at(doc)).toEqual({ a: [0, 0], b: [0, 84], c: [232, 0], d: [232, 84] })
    expect(strangers(doc)).toEqual([])
  })
})

// ── AC-5 ─────────────────────────────────────────────────────────────────────

describe('rows keep one direction', () => {
  it('columns fill a row up to 1200px, and every row reads left to right', () => {
    const doc = draw({ ...chain('a', 12), layout: 'rows' })
    // columns every 220: the sixth would end at 5 × 220 + 160 = 1260; rows are 52 + 96 apart
    const expected = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`a${i}`, [(i % 5) * 220, Math.floor(i / 5) * 148]])
    )
    expect(at(doc)).toEqual(expected)
    expect(backwards(doc)).toEqual([])
  })

  it('a column that ends exactly at 1200 stays in the row', () => {
    // 5 × 192 + 4 × 60 = 1200
    const doc = draw({ ...chain('a', 6), size: { width: 192, height: 52 }, layout: 'rows' })
    expect(node(doc, 'a4')).toMatchObject({ x: 1008, y: 0 })
    expect(node(doc, 'a5')).toMatchObject({ x: 0, y: 148 })
  })

  it('an arrow that closes a loop is ignored for placing', () => {
    const { add, arrows } = chain('a', 4)
    const doc = draw({ add, arrows: [...arrows, ['a3', 'a0']], layout: 'rows' })
    expect(at(doc)).toEqual({ a0: [0, 0], a1: [220, 0], a2: [440, 0], a3: [660, 0] })
  })

  it('a group with no start begins at its first node', () => {
    const doc = draw({
      add: ['A', 'B', 'C'],
      arrows: [
        ['A', 'B'],
        ['B', 'C'],
        ['C', 'A']
      ],
      layout: 'rows'
    })
    expect(at(doc)).toEqual({ A: [0, 0], B: [220, 0], C: [440, 0] })
  })

  it('a fork moves to the new row with its branches', () => {
    const { add, arrows } = chain('a', 4)
    const doc = draw({
      add: [...add, 'F', 'G', 'H'],
      arrows: [...arrows, ['a3', 'F'], ['F', 'G'], ['F', 'H']],
      layout: 'rows'
    })
    // F would fit (ends at 1040), its branches would not, so it starts the second row with them
    expect(node(doc, 'F')).toMatchObject({ x: 0, y: 190 })
    expect(node(doc, 'G')).toMatchObject({ x: 220, y: 148 })
    expect(node(doc, 'H')).toMatchObject({ x: 220, y: 232 })
    expect(node(doc, 'a3')).toMatchObject({ x: 660, y: 0 })
  })

  it('a merge stays where it is', () => {
    const { add, arrows } = chain('a', 5)
    // a4 has two arrows into it but only one out to the next column
    const doc = draw({
      add: [...add, 'x', 'G'],
      arrows: [...arrows, ['a3', 'x'], ['x', 'G'], ['a4', 'G']],
      layout: 'rows'
    })
    expect(node(doc, 'a4').y).toBeLessThan(148)
    expect(node(doc, 'G').x).toBe(0)
  })

  it('a fork inside a frame stays with its frame', () => {
    const { add, arrows } = chain('a', 5)
    const doc = draw({
      add: [...add, 'G', 'H'],
      arrows: [...arrows, ['a4', 'G'], ['a4', 'H']],
      frames: { f: ['a3', 'a4'] },
      layout: 'rows'
    })
    expect(node(doc, 'a4')).toMatchObject({ x: 880, y: 0 })
    expect(node(doc, 'G').x).toBe(0)
  })

  it('a fork and its branches that pass 1200 together keep the long row', () => {
    const doc = draw({
      add: ['a', ['F', { width: 600 }], ['G', { width: 700 }], 'H'],
      arrows: [
        ['a', 'F'],
        ['F', 'G'],
        ['F', 'H']
      ],
      layout: 'rows'
    })
    // a ends at 160, F at 820; G does not fit, so F goes down with it: 600 + 60 + 700 = 1360
    expect(node(doc, 'F').x).toBe(0)
    expect(node(doc, 'G').x).toBe(660)
    expect(node(doc, 'a')).toMatchObject({ x: 0, y: 0 })
    expect(node(doc, 'G').y).toBeGreaterThanOrEqual(148)
  })

  it('a single column wider than 1200px takes a row to itself', () => {
    const doc = draw({
      add: ['a', ['W', { width: 1300 }], 'b'],
      arrows: [
        ['a', 'W'],
        ['W', 'b']
      ],
      layout: 'rows'
    })
    expect(at(doc)).toEqual({ a: [0, 0], W: [0, 148], b: [0, 296] })
  })

  it('a row never breaks inside a frame', () => {
    const doc = draw({ ...chain('a', 8), frames: { f: ['a3', 'a4', 'a5', 'a6'] }, layout: 'rows' })
    // a0..a2 end at 600; the frame's four columns (820) do not fit, so they all move down;
    // a7 follows them: 820 + 60 + 160 = 1040
    expect(at(doc)).toEqual({
      a0: [0, 0],
      a1: [220, 0],
      a2: [440, 0],
      a3: [0, 148],
      a4: [220, 148],
      a5: [440, 148],
      a6: [660, 148],
      a7: [880, 148]
    })
  })

  it('a frame wider than 1200px folds inside itself, and the next column starts a row', () => {
    const { add, arrows } = chain('a', 9)
    const doc = draw({
      add,
      arrows,
      frames: { f: add.slice(0, 8) },
      layout: 'rows'
    })
    // five columns, then a second line 96 below from the frame's left edge; the lane is
    // 52 + 96 + 52 = 200, and a8 starts the next row at 200 + 96
    expect(at(doc)).toEqual({
      a0: [0, 0],
      a1: [220, 0],
      a2: [440, 0],
      a3: [660, 0],
      a4: [880, 0],
      a5: [0, 148],
      a6: [220, 148],
      a7: [440, 148],
      a8: [0, 296]
    })
    expect(strangers(doc)).toEqual([])
  })

  it('frames that share columns fold at the same columns, lane under lane', () => {
    const p = chain('p', 8)
    const q = chain('q', 8)
    const doc = draw({
      add: [...p.add, ...q.add],
      arrows: [...p.arrows, ...q.arrows],
      frames: { P: p.add, Q: q.add },
      layout: 'rows'
    })
    // each lane is 200 high, 72 apart: Q starts at 272
    expect(node(doc, 'p5')).toMatchObject({ x: 0, y: 148 })
    expect(node(doc, 'q0')).toMatchObject({ x: 0, y: 272 })
    expect(node(doc, 'q5')).toMatchObject({ x: 0, y: 420 })
    expect(strangers(doc)).toEqual([])
    expect(overlapping(doc)).toEqual([])
  })

  it('a lane leaves out the lines where it has no node', () => {
    const p = chain('p', 8)
    const q = chain('q', 3)
    const doc = draw({
      add: [...p.add, ...q.add],
      arrows: [...p.arrows, ...q.arrows],
      frames: { P: p.add, Q: q.add },
      layout: 'rows'
    })
    // Q has one line of 52: it ends at 272 + 52, so a following row would start there
    expect(node(doc, 'q0')).toMatchObject({ x: 0, y: 272 })
    const frameQ = framesOf(doc).find((f) => f.id === 'Q')!
    expect(frameQ.height).toBe(34 + 52 + 18)
  })

  it('a gap widens for the pill of the arrows that join its two columns', () => {
    const doc = draw({
      add: ['A', 'B', 'C'],
      arrows: [
        ['A', 'B', 'retry later'],
        ['B', 'C'],
        ['A', 'C', 'a label that joins columns two apart']
      ],
      layout: 'rows'
    })
    // "retry later" is 98 wide: 160 + 98 + 40 = 298; the long label joins no neighbours
    expect(node(doc, 'B').x).toBe(298)
    expect(node(doc, 'C').x).toBe(518)
  })

  it('no row of a long branching flow passes 1200px', () => {
    const doc = draw({ ...flow38(), layout: 'rows', size: null })
    for (const n of nodesOf(doc)) expect(right(n)).toBeLessThanOrEqual(1200)
  })
})

// ── AC-22 ────────────────────────────────────────────────────────────────────

/** 20 steps: plan → (build | docs) → ship, one frame each, and an end. */
function phases(): { add: string[]; arrows: Arrow[]; frames: Record<string, string[]> } {
  const plan = chain('plan', 4)
  const build = chain('build', 5)
  const docs = chain('docs', 5)
  const ship = chain('ship', 4)
  return {
    add: ['start', ...plan.add, ...build.add, ...docs.add, ...ship.add, 'end'],
    arrows: [
      ['start', 'plan0'],
      ...plan.arrows,
      ['plan3', 'build0'],
      ['plan3', 'docs0'],
      ...build.arrows,
      ...docs.arrows,
      ['build4', 'ship0'],
      ['docs4', 'ship0'],
      ...ship.arrows,
      ['ship3', 'end']
    ],
    frames: { Plan: plan.add, Build: build.add, Docs: docs.add, Ship: ship.add }
  }
}

describe('frames keep to themselves', () => {
  it.each(['rows', 'down'] as const)('four phases, two in parallel, on a `%s` board', (layout) => {
    const doc = draw({ ...phases(), layout })
    expect(nodesOf(doc)).toHaveLength(20)
    expect(overlapping(doc)).toEqual([])
    expect(strangers(doc)).toEqual([])
    expect(backwards(doc, layout === 'down')).toEqual([])
    const frames = framesOf(doc)
    frames.forEach((a, i) => {
      for (const b of frames.slice(i + 1)) expect(shared(a, b)).toBe(false)
    })
    const lines = rows(doc)
    if (layout === 'rows') expect(lines.length).toBeGreaterThan(1)
    // no frame is split between rows
    for (const frame of frames) {
      if (layout === 'down') continue
      const own = lines.filter((line) => line.some((n) => frame.around.includes(n.id)))
      expect(own).toHaveLength(1)
    }
    if (layout === 'down') return
    // A frame that would cross the row limit starts the next row whole: columns of 160, 60 apart,
    // a5 would end at 1260, so the row breaks before a4, not before a5.
    const { add, arrows } = chain('a', 7)
    const cut = draw({ add, arrows, frames: { f: ['a4', 'a5', 'a6'] }, layout })
    expect(rows(cut).map((row) => row.map((n) => n.id).sort())).toEqual([
      ['a0', 'a1', 'a2', 'a3'],
      ['a4', 'a5', 'a6']
    ])
  })

  it('a node outside the frames, in a column a lane crosses, goes 72 under the last lane', () => {
    const doc = draw({
      add: ['p0', 'p1', 'p2', 'x'],
      arrows: [
        ['p0', 'p1'],
        ['p1', 'p2'],
        ['p0', 'x']
      ],
      frames: { P: ['p0', 'p1', 'p2'] },
      layout: 'rows'
    })
    // the lane is 52 high; x starts at 52 + 72
    expect(at(doc)).toEqual({ p0: [0, 0], p1: [220, 0], p2: [440, 0], x: [220, 124] })
    expect(strangers(doc)).toEqual([])
  })

  it('a framed node with no arrow goes to the bottom of its frame’s last column', () => {
    const doc = draw({
      add: ['a', 'b', 'z'],
      arrows: [['a', 'b']],
      frames: { f: ['a', 'b', 'z'] },
      layout: 'rows'
    })
    // the lane is b, z: 52 + 32 + 52 = 136, and a is centred in it
    expect(at(doc)).toEqual({ a: [0, 42], b: [220, 0], z: [220, 84] })
  })

  it('a frame that follows another starts after all of its columns', () => {
    const doc = draw({
      add: ['p1', 'p2', 'p3', 'q1', 'q2'],
      arrows: [
        ['p1', 'p2'],
        ['p2', 'p3'],
        ['q1', 'q2'],
        ['p1', 'q1']
      ],
      frames: { P: ['p1', 'p2', 'p3'], Q: ['q1', 'q2'] },
      layout: 'rows'
    })
    // q1 would share p2's column; it starts in the column after p3 instead
    expect(node(doc, 'q1').x).toBe(660)
    expect(node(doc, 'q2').x).toBe(880)
    expect(strangers(doc)).toEqual([])
  })

  it('a frame follows another through a node no frame names', () => {
    const doc = draw({
      add: ['p1', 'p2', 'p3', 'mid', 'q1', 'q2'],
      arrows: [
        ['p1', 'p2'],
        ['p2', 'p3'],
        ['q1', 'q2'],
        ['p1', 'mid'],
        ['mid', 'q1']
      ],
      frames: { P: ['p1', 'p2', 'p3'], Q: ['q1', 'q2'] },
      layout: 'rows'
    })
    // q1 would take p3's column; it starts in the column after it
    expect(node(doc, 'q1').x).toBe(660)
    expect(strangers(doc)).toEqual([])
  })

  // The verb runs in Electron's main process: a slow layout freezes the whole app.
  it('a board full of frames is laid out without stalling', { timeout: 60_000 }, () => {
    // 500 frames of 3 in one chain: 2000 nodes with their frames, the most a board holds
    const ids = Array.from({ length: 1500 }, (_, i) => `c${i}`)
    const start = board(
      Object.fromEntries(ids.map((id) => [id, [0, 0] as [number, number]])),
      ids.slice(1).map((id, i): Arrow => [ids[i], id]),
      Object.fromEntries(
        Array.from({ length: 500 }, (_, f) => [`F${f}`, ids.slice(f * 3, f * 3 + 3)])
      )
    )
    const before = performance.now()
    draw({ layout: 'rows' }, start)
    // well under a second here; one walk per pair of frames took about 9 s
    expect(performance.now() - before).toBeLessThan(4000)
  })
})

// ── AC-19 ────────────────────────────────────────────────────────────────────

describe('down never wraps', () => {
  it('every level is below the one before, 48 apart, and the file remembers it', () => {
    const doc = draw({ ...chain('a', 30), layout: 'down' })
    // 52 + 48
    expect(at(doc)).toEqual(
      Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`a${i}`, [0, i * 100]]))
    )
    expect(doc.meta.layout).toBe('down')
  })

  it('68 where the frames change, 48 inside one, whatever the pills', () => {
    const doc = draw({
      add: ['a', 'b', 'c', 'd'],
      arrows: [
        ['a', 'b', 'a rather long label here'],
        ['b', 'c'],
        ['c', 'd']
      ],
      frames: { f: ['b', 'c'] },
      layout: 'down'
    })
    // 52 + 68 = 120, then + 100 = 220, then 220 + 52 + 68 = 340
    expect(at(doc)).toEqual({ a: [0, 0], b: [0, 120], c: [0, 220], d: [0, 340] })
  })

  it('nodes side by side are 32 apart and centred on one another', () => {
    const doc = draw({
      add: ['A', 'B', 'C', 'D'],
      arrows: [
        ['A', 'B'],
        ['A', 'C'],
        ['B', 'D']
      ],
      layout: 'down'
    })
    // the level of B and C is 160 + 32 + 160 = 352 wide; the levels of A and D are centred on it
    expect(at(doc)).toEqual({ A: [96, 0], B: [0, 100], C: [192, 100], D: [96, 200] })
  })

  it('lanes sit side by side, 72 apart', () => {
    const doc = draw({
      add: ['p1', 'p2', 'q1', 'q2'],
      arrows: [
        ['p1', 'p2'],
        ['q1', 'q2']
      ],
      frames: { P: ['p1', 'p2'], Q: ['q1', 'q2'] },
      layout: 'down'
    })
    expect(at(doc)).toEqual({ p1: [0, 0], p2: [0, 100], q1: [232, 0], q2: [232, 100] })
    expect(strangers(doc)).toEqual([])
  })

  it('nodes with no arrow are placed as in `rows`: text above, the rest in rows below', () => {
    const doc = draw({
      add: [['t', { shape: 'text', width: 100, height: 26 }], 'a', 'b', 'c', 'd'],
      arrows: [['a', 'b']],
      layout: 'down'
    })
    // flow top: 26 + 48 = 74; its bottom: 74 + 152 = 226; loose boxes at 226 + 96, side by side
    expect(at(doc)).toEqual({ t: [0, 0], a: [0, 74], b: [0, 174], c: [0, 322], d: [220, 322] })
  })
})

// ── AC-25 ────────────────────────────────────────────────────────────────────

describe('picks the direction', () => {
  const modeOf = (input: Drawing): unknown => draw(input).meta.layout

  it('a flow that fits one row reads left to right', () => {
    const doc = draw(chain('a', 5))
    expect(doc.meta.layout).toBe('rows')
    expect(rows(doc)).toHaveLength(1)
  })

  it('one that does not fit, and fits 1470 × 1470 top to bottom, goes down', () => {
    const doc = draw(chain('a', 6))
    expect(doc.meta.layout).toBe('down')
    expect(at(doc).a5).toEqual([0, 500])
    // 15 levels are 15 × 52 + 14 × 48 = 1452 high
    expect(modeOf(chain('a', 15))).toBe('down')
  })

  it('a longer one goes in rows, over several of them', () => {
    // 16 levels are 1552 high
    const doc = draw(chain('a', 16))
    expect(doc.meta.layout).toBe('rows')
    expect(rows(doc).length).toBeGreaterThan(2)
  })

  it('a folded frame counts as not fitting one row', () => {
    const { add, arrows } = chain('a', 8)
    expect(modeOf({ add, arrows, frames: { f: add } })).toBe('down')
  })

  it('`auto` chooses the same way, on a board that already has nodes', () => {
    const before = draw({ ...chain('a', 6), layout: 'rows' })
    expect(draw({ layout: 'auto' }, before).meta.layout).toBe('down')
  })

  it.each([
    ['rows', 4],
    // 8 steps are the ones `auto` sends down
    ['rows', 8],
    ['rows', 40],
    ['down', 4],
    ['down', 40]
  ] as const)('`%s` is obeyed for %i steps', (layout, n) => {
    expect(modeOf({ ...chain('a', n), layout })).toBe(layout)
  })

  it('a board of nodes with no arrow stays in rows', () => {
    expect(modeOf({ add: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })).toBe('rows')
  })
})

// ── AC-12 ────────────────────────────────────────────────────────────────────

/** Every node is 160 × 52, no labels on arrows, one stack per row; E is the row below. */
describe('makes room and leaves the rest', () => {
  /** After each example: arrows go on, columns keep their centre, row gaps are unchanged. */
  function check(doc: CanvasDocument, down: boolean, columns: string[][]): void {
    expect(backwards(doc, down)).toEqual([])
    expect(overlapping(doc)).toEqual([])
    for (const column of columns) {
      const centres = column.map((id) => (down ? cy(node(doc, id)) : cx(node(doc, id))))
      expect(new Set(centres).size).toBe(1)
    }
    const lines = rows(doc, down)
    expect(lines).toHaveLength(2)
    const gap = down
      ? Math.min(...lines[1].map((n) => n.x)) - Math.max(...lines[0].map(right))
      : Math.min(...lines[1].map((n) => n.y)) - Math.max(...lines[0].map(bottom))
    expect(gap).toBe(96)
  }

  describe('on a `rows` board', () => {
    const row = { A: [0, 0], C: [220, 0], D: [440, 0], E: [0, 148] } as const
    const start = (): CanvasDocument =>
      board({ ...row } as Record<string, [number, number]>, [
        ['A', 'C'],
        ['C', 'D']
      ])

    it('after', () => {
      const doc = draw(
        {
          before: [{ op: 'remove_edge', id: 'e-0' }],
          add: ['B'],
          arrows: [
            ['A', 'B'],
            ['B', 'C']
          ]
        },
        start()
      )
      expect(at(doc)).toEqual({ A: [0, 0], B: [220, 0], C: [440, 0], D: [660, 0], E: [0, 148] })
      check(doc, false, [])
    })

    it('beside', () => {
      const before = board({ A: [0, 0], C: [220, 0], E: [0, 148] }, [['A', 'C']])
      const doc = draw({ add: ['B'], arrows: [['A', 'B']] }, before)
      // B goes 32 under C; the row below moves down by 52 + 32
      expect(at(doc)).toEqual({ A: [0, 0], C: [220, 0], B: [220, 84], E: [0, 232] })
      check(doc, false, [['C', 'B']])
    })

    it('before', () => {
      const doc = draw({ add: ['Z'], arrows: [['Z', 'A']] }, start())
      expect(at(doc)).toEqual({ Z: [0, 0], A: [220, 0], C: [440, 0], D: [660, 0], E: [0, 148] })
      check(doc, false, [])
    })

    it('a chain before', () => {
      const doc = draw(
        {
          add: ['Y', 'Z'],
          arrows: [
            ['Y', 'Z'],
            ['Z', 'A']
          ]
        },
        start()
      )
      // Z is placed before A, then Y before Z
      expect(at(doc)).toEqual({
        Y: [0, 0],
        Z: [220, 0],
        A: [440, 0],
        C: [660, 0],
        D: [880, 0],
        E: [0, 148]
      })
      check(doc, false, [])
    })

    it('past a frame', () => {
      const before = board(
        { A: [0, 0], C: [220, 0], D: [440, 0], E: [0, 148] },
        [
          ['A', 'C'],
          ['C', 'D']
        ],
        { f: ['A', 'C'] }
      )
      const doc = draw({ add: ['B'], arrows: [['A', 'B']] }, before)
      // B goes under C, 72 below the frame's lowest node; E ends 96 below B: 124 + 52 + 96
      expect(at(doc)).toEqual({ A: [0, 0], C: [220, 0], D: [440, 0], B: [220, 124], E: [0, 272] })
      expect(strangers(doc)).toEqual([])
      check(doc, false, [['C', 'B']])
    })
  })

  describe('on a `down` board', () => {
    const start = (): CanvasDocument =>
      board(
        { A: [0, 0], C: [0, 100], D: [0, 200], E: [256, 0] },
        [
          ['A', 'C'],
          ['C', 'D']
        ],
        {},
        'down'
      )

    it('after', () => {
      const doc = draw(
        {
          before: [{ op: 'remove_edge', id: 'e-0' }],
          add: ['B'],
          arrows: [
            ['A', 'B'],
            ['B', 'C']
          ]
        },
        start()
      )
      // 52 + 48 between levels
      expect(at(doc)).toEqual({ A: [0, 0], B: [0, 100], C: [0, 200], D: [0, 300], E: [256, 0] })
      expect(doc.meta.layout).toBe('down')
      check(doc, true, [])
    })

    it('beside', () => {
      const before = board({ A: [0, 0], C: [0, 100], E: [256, 0] }, [['A', 'C']], {}, 'down')
      const doc = draw({ add: ['B'], arrows: [['A', 'B']] }, before)
      // B goes 32 to the right of C; what stood to the right moves by 160 + 32
      expect(at(doc)).toEqual({ A: [0, 0], C: [0, 100], B: [192, 100], E: [448, 0] })
      check(doc, true, [['C', 'B']])
    })

    it('before', () => {
      const doc = draw({ add: ['Z'], arrows: [['Z', 'A']] }, start())
      expect(at(doc)).toEqual({ Z: [0, 0], A: [0, 100], C: [0, 200], D: [0, 300], E: [256, 0] })
      check(doc, true, [])
    })

    it('a chain before', () => {
      const doc = draw(
        {
          add: ['Y', 'Z'],
          arrows: [
            ['Y', 'Z'],
            ['Z', 'A']
          ]
        },
        start()
      )
      expect(at(doc)).toEqual({
        Y: [0, 0],
        Z: [0, 100],
        A: [0, 200],
        C: [0, 300],
        D: [0, 400],
        E: [256, 0]
      })
      check(doc, true, [])
    })

    it('past a frame', () => {
      // D is outside the frame, so it is 68 below C: 100 + 52 + 68
      const before = board(
        { A: [0, 0], C: [0, 100], D: [0, 220], E: [256, 0] },
        [
          ['A', 'C'],
          ['C', 'D']
        ],
        { f: ['A', 'C'] },
        'down'
      )
      const doc = draw({ add: ['B'], arrows: [['A', 'B']] }, before)
      // B goes 72 to the right of the frame's widest node; E ends up 96 past B: 232 + 160 + 96
      expect(at(doc)).toEqual({ A: [0, 0], C: [0, 100], D: [0, 220], B: [232, 100], E: [488, 0] })
      expect(strangers(doc)).toEqual([])
      check(doc, true, [['C', 'B']])
    })
  })

  it('the gap next to a new node makes room for its pill', () => {
    const before = board({ A: [0, 0], C: [220, 0] }, [['A', 'C']])
    const doc = draw(
      {
        before: [{ op: 'remove_edge', id: 'e-0' }],
        add: ['B'],
        arrows: [
          ['A', 'B', 'retry later'],
          ['B', 'C', 'yes']
        ]
      },
      before
    )
    // 160 + 98 + 40 = 298, then 298 + 160 + 44 + 40 = 542
    expect(at(doc)).toEqual({ A: [0, 0], B: [298, 0], C: [542, 0] })
  })

  it('column mates move together', () => {
    const before = board({ A: [0, 42], C: [220, 0], D: [220, 84] }, [
      ['A', 'C'],
      ['A', 'D']
    ])
    const doc = draw(
      {
        before: [
          { op: 'remove_edge', id: 'e-0' },
          { op: 'remove_edge', id: 'e-1' }
        ],
        add: ['B'],
        arrows: [
          ['A', 'B'],
          ['B', 'C'],
          ['B', 'D']
        ]
      },
      before
    )
    expect(at(doc)).toEqual({ A: [0, 42], B: [220, 42], C: [440, 0], D: [440, 84] })
  })

  it('a taller node pushes its row and the rows below down, never the row above', () => {
    // three rows of one stack each; B is 120 high and lands in the middle one
    const before = board({ A: [0, 0], C: [0, 148], D: [0, 296] }, [])
    const doc = draw({ add: [['B', { height: 120 }]], arrows: [['C', 'B']] }, before)
    // B is centred on C (174): 174 − 60 = 114, 34 above C's top, so this row and below move 34
    expect(at(doc)).toEqual({ A: [0, 0], C: [0, 182], B: [220, 148], D: [0, 364] })
  })

  it('new nodes joined to nothing placed form a block at the left edge, 96 below', () => {
    const before = board({ A: [40, 20], C: [260, 20] }, [['A', 'C']])
    const doc = draw({ add: ['X', 'Y'], arrows: [['X', 'Y']] }, before)
    // 20 + 52 + 96 = 168
    expect(at(doc)).toEqual({ A: [40, 20], C: [260, 20], X: [40, 168], Y: [260, 168] })
  })

  it('a new node with a position counts as already placed', () => {
    const before = board({ A: [0, 0] })
    const doc = draw(
      {
        add: [['B', { x: 400, y: 0 }], 'C'],
        arrows: [
          ['A', 'B'],
          ['B', 'C']
        ]
      },
      before
    )
    expect(at(doc)).toEqual({ A: [0, 0], B: [400, 0], C: [620, 0] })
  })

  it('a new node its frame names follows the table with no change', () => {
    const before = board({ A: [0, 0], C: [220, 0] }, [['A', 'C']], { f: ['A', 'C'] })
    const doc = draw(
      {
        add: ['B'],
        arrows: [['A', 'B']],
        after: [{ op: 'update_node', id: 'f', props: { around: ['A', 'C', 'B'] } }]
      },
      before
    )
    // B is in the frame, so C's own edges count: 32 under C
    expect(node(doc, 'B')).toMatchObject({ x: 220, y: 84 })
  })

  describe('next to a folded frame', () => {
    // 132 × 52, 60 apart: six columns end at 1092, so c6 and c7 fold to a line at 52 + 96 = 148
    const folded = (): CanvasDocument => {
      const { add, arrows } = chain('c', 8)
      return draw({ add, arrows, frames: { f: add }, size: null, layout: 'rows' })
    }

    it('after its last node, a new node stands outside the whole frame', () => {
      const before = folded()
      expect(at(before).c7).toEqual([192, 148])
      const doc = draw({ add: ['x'], arrows: [['c7', 'x']], size: null }, before)
      // x = 1092, the widest line, + 60; level with c7
      expect(at(doc)).toEqual({ ...at(before), x: [1152, 148] })
      expect(strangers(doc)).toEqual([])
    })

    it('before a node of its second line, the whole frame moves to make space', () => {
      const before = folded()
      const doc = draw({ add: ['x'], arrows: [['x', 'c6']], size: null }, before)
      // the frame starts at 0, so x does; 132 + 60 = 192 to the right for all eight, not one line
      expect(at(doc)).toEqual({
        ...Object.fromEntries(Object.entries(at(before)).map(([id, [x, y]]) => [id, [x + 192, y]])),
        x: [0, 148]
      })
      expect(strangers(doc)).toEqual([])
    })

    it('beside a node of its first line, a new node stands under the whole frame', () => {
      const before = folded()
      const doc = draw({ add: ['x'], arrows: [['c2', 'x']], size: null }, before)
      // under c3 (x = 576); y = the second line's bottom, 200, + 72
      expect(at(doc)).toEqual({ ...at(before), x: [576, 272] })
      expect(strangers(doc)).toEqual([])
    })

    it('a taller node on the second line keeps the 96 between the lines', () => {
      const before = folded()
      const doc = draw(
        { add: [['x', { label: 'x', width: 132, height: 80 }]], arrows: [['c7', 'x']], size: null },
        before
      )
      // centred on c7 it would start at 134, 82 under the first line: the second line moves 14
      expect(at(doc)).toEqual({ ...at(before), c6: [0, 162], c7: [192, 162], x: [1152, 148] })
      expect(rows(doc)).toHaveLength(2)
      expect(strangers(doc)).toEqual([])
    })

    it('a node on the line beside the frame’s first is not one to go beside', () => {
      // f is folded by hand: f1 on one line, f2 on the next; q stands 72 above f1 and f2 → q
      const before = board({ f1: [0, 0], f2: [0, 148], q: [400, -124] }, [['f2', 'q']], {
        f: ['f1', 'f2']
      })
      const doc = draw({ add: ['x'], arrows: [['f2', 'x']] }, before)
      // after f2: 160 + 60, level with it
      expect(at(doc)).toEqual({ ...at(before), x: [220, 148] })
    })
  })

  describe('a new node never covers another', () => {
    it.each(['rows', 'down'] as const)('a wide branch on a `%s` board', (layout) => {
      const before = draw({
        add: ['a', 'b', 'c', 'd', 'e', 'g'],
        arrows: [
          ['a', 'b'],
          ['a', 'c'],
          ['b', 'd'],
          ['b', 'e'],
          ['c', 'g']
        ],
        size: null,
        layout
      })
      // what must be long runs along the reading: wide on `rows`, tall on `down`
      const long =
        layout === 'rows'
          ? 'a rather long label for the new step that needs two lines'
          : 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight'
      const doc = draw(
        { add: [['new', { label: long }]], arrows: [['a', 'new']], size: null },
        before
      )
      expect(overlapping(doc)).toEqual([])
      // columns keep their centre
      const along = (d: CanvasDocument, id: string): number =>
        layout === 'down' ? cy(node(d, id)) : cx(node(d, id))
      for (const [one, other] of [
        ['b', 'c'],
        ['d', 'e'],
        ['e', 'g']
      ]) {
        expect(along(before, one)).toBe(along(before, other))
        expect(Math.abs(along(doc, one) - along(doc, other))).toBeLessThan(1)
      }
    })
  })

  describe('moves only what the new node meets', () => {
    const chainOff = {
      add: ['X', 'Y'],
      arrows: [
        ['A', 'X'],
        ['X', 'Y']
      ] as Arrow[]
    }

    it('a side chain in free space leaves the row where it was', () => {
      const before = board({ A: [0, 0], C: [220, 0], D: [440, 0] }, [
        ['A', 'C'],
        ['C', 'D']
      ])
      const doc = draw(chainOff, before)
      // X goes 32 under C, Y after X: 32 from D is not closer than 32
      expect(at(doc)).toEqual({ A: [0, 0], C: [220, 0], D: [440, 0], X: [220, 84], Y: [440, 84] })
    })

    it('the same on a `down` board', () => {
      const before = board(
        { A: [0, 0], C: [0, 100], D: [0, 200] },
        [
          ['A', 'C'],
          ['C', 'D']
        ],
        {},
        'down'
      )
      const doc = draw(chainOff, before)
      expect(at(doc)).toEqual({ A: [0, 0], C: [0, 100], D: [0, 200], X: [192, 100], Y: [192, 200] })
    })

    it('a column it does not meet stays; one it meets takes its column mates', () => {
      // D is wider than C and centred under it; B lands clear above D
      const before = board({ A: [0, 0], C: [220, 0], D: [200, 100] }, [['A', 'C']])
      before.nodes.find((n) => n.id === 'D')!.width = 200
      const doc = draw(
        {
          before: [{ op: 'remove_edge', id: 'e-0' }],
          add: ['B'],
          arrows: [
            ['A', 'B'],
            ['B', 'C']
          ]
        },
        before
      )
      // C moves 220 to clear B; D, 48 under B, goes with it and stays under C
      expect(at(doc)).toEqual({ A: [0, 0], B: [220, 0], C: [440, 0], D: [420, 100] })
    })

    /** X lands at 220, 0 and is 52 high; a frame's outline starts 34 above its node. */
    const underFrame = (y: number): CanvasDocument =>
      draw(
        { add: ['X'], arrows: [['A', 'X']] },
        board({ A: [0, 0], D: [220, y] }, [], { f: ['D'] })
      )

    it('touching the outline of a frame counts as meeting it', () => {
      // D starts 33 below X: the outline starts at 51, above X's bottom
      expect(at(underFrame(85))).toEqual({ A: [0, 0], X: [220, 0], D: [440, 85] })
    })

    it('clear of the outline, the frame stays', () => {
      // the outline starts at 53
      expect(at(underFrame(87))).toEqual({ A: [0, 0], X: [220, 0], D: [220, 87] })
    })
  })

  it('a new frame beside a node without one is 72 away, clear of it', () => {
    const before = board({ A: [0, 0], B: [220, 0] }, [['A', 'B']])
    const doc = draw(
      {
        add: ['p', 'q'],
        arrows: [
          ['A', 'p'],
          ['p', 'q']
        ],
        frames: { f: ['p', 'q'] }
      },
      before
    )
    // 52 + 72
    expect(at(doc)).toEqual({ A: [0, 0], B: [220, 0], p: [220, 124], q: [440, 124] })
    expect(strangers(doc)).toEqual([])
  })

  it('on a `down` board, a new node outside its neighbour’s frame is 68 below it', () => {
    const before = board({ A: [0, 0] }, [], { f: ['A'] }, 'down')
    const doc = draw({ add: ['B'], arrows: [['A', 'B']] }, before)
    // 52 + 68
    expect(at(doc)).toEqual({ A: [0, 0], B: [0, 120] })
  })
})

// ── Many boards ──────────────────────────────────────────────────────────────

/** A small fixed-seed generator, so a failure names a board that can be drawn again. */
function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomFlow(seed: number): Drawing & { frames: Record<string, string[]> } {
  const next = random(seed)
  const int = (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1))
  const count = int(2, 28)
  const add: [string, Op][] = []
  const arrows: Arrow[] = []
  for (let i = 0; i < count; i++) {
    const roll = next()
    const shape = roll < 0.7 ? 'box' : roll < 0.8 ? 'ellipse' : roll < 0.92 ? 'diamond' : 'text'
    const label = 'step '.repeat(int(0, next() < 0.1 ? 30 : 5)).trim()
    const props =
      shape === 'box' && next() < 0.3
        ? { props: { icon: 'bug', ...(next() < 0.5 ? { subtitle: 'one line more' } : {}) } }
        : {}
    add.push([`n${i}`, { shape, label, ...props }])
    if (i === 0 || next() < 0.1) continue
    const from = int(Math.max(0, i - 4), i - 1)
    arrows.push([`n${from}`, `n${i}`, ...(next() < 0.2 ? ['yes, then more'] : [])] as Arrow)
    if (next() < 0.15) arrows.push([`n${int(0, i - 1)}`, `n${i}`])
    if (next() < 0.08) arrows.push([`n${i}`, `n${int(0, i - 1)}`])
  }
  const frames: Record<string, string[]> = {}
  let from = 0
  for (let f = 0; f < int(0, 4) && from < count - 1; f++) {
    const start = from + int(0, 3)
    const end = Math.min(count, start + int(1, 6))
    const around = add.slice(start, end).map(([name]) => name)
    if (around.length) frames[`f${f}`] = around
    from = end
  }
  return { add, arrows, frames, size: null }
}

describe('many random flows', () => {
  const SEEDS = Array.from({ length: 400 }, (_, i) => i + 1)

  it('never overlap, never frame a stranger, and arrows go on', () => {
    const wrong: string[] = []
    for (const seed of SEEDS) {
      const layout = (['auto', 'rows', 'down'] as const)[seed % 3]
      const doc = draw({ ...randomFlow(seed), layout })
      const down = doc.meta.layout === 'down'
      for (const p of overlapping(doc)) wrong.push(`seed ${seed} (${layout}): overlap ${p}`)
      for (const s of strangers(doc)) wrong.push(`seed ${seed} (${layout}): ${s}`)
      for (const a of backwardsOutsideFolds(doc, down))
        wrong.push(`seed ${seed} (${layout}): backwards ${a}`)
    }
    expect(wrong).toEqual([])
  })

  it('the same input gives the same board', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      expect(draw({ ...randomFlow(seed) })).toEqual(draw({ ...randomFlow(seed) }))
    }
  })

  /** Additions are cheap and their bad cases rare: many more boards than the other checks. */
  const MANY = Array.from({ length: 2000 }, (_, i) => i + 1)

  /**
   * One to three nodes added after, beside or before a node of a board Harnu placed. A framed
   * board keeps its frames; the new nodes get one of their own, join the anchor's, or neither.
   */
  function addition(
    seed: number,
    framed: boolean
  ): { before: CanvasDocument; after: CanvasDocument; added: string[]; down: boolean } | null {
    const down = seed % 2 === 0
    const flow = randomFlow(seed)
    const before = draw({
      ...flow,
      frames: framed ? flow.frames : {},
      layout: down ? 'down' : 'rows'
    })
    const next = random(seed * 104729)
    const joined = nodesOf(before).filter((n) =>
      before.edges.some((e) => e.source === n.id || e.target === n.id)
    )
    const goesOn = joined.filter((n) => before.edges.some((e) => e.source === n.id))
    const ends = joined.filter((n) => !goesOn.includes(n))
    const starts = joined.filter((n) => !before.edges.some((e) => e.target === n.id))
    const kind = Math.floor(next() * 3)
    const pool = [ends, goesOn, starts][kind]
    if (pool.length === 0) return null
    const anchor = pool[Math.floor(next() * pool.length)].id
    const count = 1 + Math.floor(next() * 3)
    const added = Array.from({ length: count }, (_, i) => `new${i}`)
    const label = (): string =>
      next() < 0.4 ? 'a rather long label for the new step that needs two lines' : 'new step'
    // `before`: the chain ends at the anchor; else it starts there
    const path = kind === 2 ? [...added, anchor] : [anchor, ...added]
    const own = framesOf(before).find((f) => f.around.includes(anchor))
    const framing = framed ? Math.floor(next() * 3) : 2
    const join: Op[] =
      framing === 1 && own
        ? [{ op: 'update_node', id: own.id, props: { around: [...own.around, ...added] } }]
        : []
    const after = draw(
      {
        add: added.map((name): [string, Op] => [name, { label: label() }]),
        arrows: path.slice(1).map((id, i): Arrow => [path[i], id]),
        frames: framing === 0 ? { fresh: added } : {},
        after: join,
        size: null
      },
      before
    )
    return { before, after, added, down }
  }

  const freshOverlaps = (a: { before: CanvasDocument; after: CanvasDocument }): string[] => {
    const already = new Set(overlapping(a.before))
    return overlapping(a.after).filter((p) => !already.has(p))
  }

  it('making room never covers a node, on a board without frames', () => {
    const wrong = MANY.flatMap((seed) => {
      const a = addition(seed, false)
      return a ? freshOverlaps(a).map((p) => `seed ${seed}: ${p}`) : []
    })
    expect(wrong).toEqual([])
  })

  it('on framed boards, the additions that still cover a node are these', () => {
    const left = MANY.flatMap((seed) => {
      const a = addition(seed, true)
      return a && freshOverlaps(a).length > 0 ? [{ seed, size: nodesOf(a.before).length }] : []
    })
    const smallest = [...left].sort((a, b) => a.size - b.size)[0]
    console.log(
      `additions that cover a node: ${left.length} of ${MANY.length} framed boards`,
      smallest ? `; smallest seed ${smallest.seed}, ${smallest.size} nodes` : ''
    )
    // a ceiling to lower, never to raise: see the report of canvas map S-3
    expect(left.map((l) => l.seed)).toEqual([])
  })

  it('one new node that meets nothing moves nothing along the reading direction', () => {
    const wrong: string[] = []
    let checked = 0
    for (const seed of MANY) {
      const a = addition(seed, false)
      if (!a || a.added.length > 1) continue
      const along = (n: Box): number => (a.down ? n.y : n.x)
      const lo = (n: Box): number => (a.down ? n.x : n.y)
      const hi = (n: Box): number => (a.down ? right(n) : bottom(n))
      const fresh = node(a.after, 'new0')
      const old = nodesOf(a.before)
      // a row that had to move down is another rule: look only where none did
      const across = (n: Box): number => lo(node(a.after, n.id))
      if (old.some((n) => across(n) !== lo(n))) continue
      // Nothing within 32 across, unless it is well behind. The node it was placed after ends a
      // gap before it, by construction; another one that does pushed it there.
      const tied = new Set(a.after.edges.flatMap((e) => (e.target === 'new0' ? [e.source] : [])))
      const meets = old.some((n) => {
        const reaches = along(n) + (a.down ? n.height : n.width) + 60 - along(fresh)
        const level = lo(fresh) < hi(n) + 32 && lo(n) < hi(fresh) + 32
        return level && (tied.has(n.id) ? reaches > 0 : reaches >= 0)
      })
      if (meets) continue
      checked++
      for (const n of old) {
        if (along(node(a.after, n.id)) !== along(n)) wrong.push(`seed ${seed}: ${n.id} moved`)
      }
    }
    expect(wrong).toEqual([])
    expect(checked).toBeGreaterThan(10)
  })

  it('making room never moves a row above the change', () => {
    const wrong: string[] = []
    for (const seed of SEEDS) {
      const layout = seed % 2 ? 'rows' : 'down'
      const down = layout === 'down'
      const doc = draw({ ...randomFlow(seed), layout })
      const next = random(seed * 7919)
      const nodes = nodesOf(doc).filter((n) =>
        doc.edges.some((e) => e.source === n.id || e.target === n.id)
      )
      if (nodes.length === 0) continue
      const from = nodes[Math.floor(next() * nodes.length)]
      const arrow: Arrow = next() < 0.75 ? [from.id, 'new'] : ['new', from.id]
      const after = draw({ add: ['new'], arrows: [arrow], size: null }, doc)

      const lines = rows(doc, down)
      // the lines of the neighbour's folded frame count as one row with it
      const framed = framesOf(doc).find((f) => f.around.includes(from.id))?.around ?? [from.id]
      const changed = lines.findIndex((line) =>
        line.some((n) => n.id === from.id || (!down && framed.includes(n.id)))
      )
      for (const n of lines.slice(0, changed).flat()) {
        const now = node(after, n.id)
        if (now.x !== n.x || now.y !== n.y) wrong.push(`seed ${seed} (${layout}): ${n.id} moved`)
      }
      if (!after.nodes.some((n) => n.id === 'new')) wrong.push(`seed ${seed}: node not added`)
      for (const n of nodesOf(after)) {
        if (!Number.isInteger(n.x) || !Number.isInteger(n.y)) wrong.push(`seed ${seed}: ${n.id}`)
      }
    }
    expect(wrong).toEqual([])
  })
})
