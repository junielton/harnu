/**
 * T624 S-3 — the graph document: the graph read turned into a canvas document with a layout that
 * gives the same bytes for the same input. Pure; no DOM.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  buildMemoryGraphDocument,
  buildMemoryGraphDocumentInSlices,
  memoryGraphView,
  type MemoryGraphData
} from '../src/renderer/src/lib/memory-graph'
import { validateCanvasDocument, type CanvasDocument } from '../src/main/canvas-core'

type Node = MemoryGraphData['nodes'][number]

const node = (id: string, kind: string, title = id, degree = 1): Node => ({
  id,
  kind,
  title,
  degree,
  scope: 'repo',
  file: `${id}.md`
})

function data(nodes: Node[], edges: MemoryGraphData['edges']): MemoryGraphData {
  return {
    memoryDir: '/memory',
    nodes,
    edges,
    totalNodes: nodes.length,
    truncated: false,
    unresolved: 0
  }
}

const TONES: Record<string, string> = {
  decisions: 'accent',
  decision: 'accent',
  gotcha: 'accent',
  rule: 'accent',
  concept: 'accent',
  'global-rule': 'amber',
  'global-gotcha': 'amber',
  hot: 'green',
  card: 'default',
  other: 'default',
  session: 'muted',
  archive: 'muted',
  learning: 'muted'
}

/** `count` pages: a few hubs, then linked pairs — the shape a real memory has. */
function many(count: number, edgeCount: number): MemoryGraphData {
  const nodes = Array.from({ length: count }, (_, i) =>
    node(`pages/n${String(i).padStart(3, '0')}`, 'gotcha', `A page about subject number ${i}`)
  )
  const seen = new Set<string>()
  const edges: MemoryGraphData['edges'] = []
  for (let i = 0; edges.length < edgeCount; i++) {
    const from = nodes[(i * 7) % count].id
    const to = nodes[(i * 13 + 1 + Math.floor(i / count)) % count].id
    if (from === to || seen.has(`${from} ${to}`)) continue
    seen.add(`${from} ${to}`)
    edges.push({ from, to })
  }
  return data(nodes, edges)
}

const boxes = (doc: CanvasDocument): { x: number; y: number; w: number; h: number }[] =>
  doc.nodes.map((n) => ({ x: n.x, y: n.y, w: n.width!, h: n.height! }))

/** How many pairs of boxes cover each other. */
function overlaps(doc: CanvasDocument): number {
  const all = boxes(doc)
  let found = 0
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [all[i], all[j]]
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) found++
    }
  }
  return found
}

describe('buildMemoryGraphDocument', () => {
  const nodes = Object.keys(TONES).map((kind, i) => node(`pages/k${i}`, kind))
  const edges = nodes.slice(1).map((n) => ({ from: nodes[0].id, to: n.id }))

  it('builds a valid deterministic canvas document with tones by kind', () => {
    const random = vi.spyOn(Math, 'random')
    const input = data(nodes, edges)
    const doc = buildMemoryGraphDocument(input)

    const checked = validateCanvasDocument(JSON.parse(JSON.stringify(doc)))
    expect(checked.ok).toBe(true)
    expect(doc.nodes.map((n) => n.id)).toEqual(nodes.map((n) => n.id))
    expect(doc.nodes.every((n) => n.shape === 'box' && n.origin === 'agent')).toBe(true)
    expect(
      Object.fromEntries(
        doc.nodes.map((n, i) => [nodes[i].kind, (n.props?.style as { tone: string }).tone])
      )
    ).toEqual(TONES)
    expect(doc.edges.map((e) => ({ from: e.source, to: e.target }))).toEqual(edges)
    expect(doc.nodes.every((n) => Number.isInteger(n.x) && Number.isInteger(n.y))).toBe(true)

    expect(JSON.stringify(buildMemoryGraphDocument(input))).toBe(JSON.stringify(doc))
    // Positions start from the ids, not from the order the pages arrive in.
    const reversed = buildMemoryGraphDocument(data([...nodes].reverse(), [...edges].reverse()))
    const at = (d: CanvasDocument): Record<string, string> =>
      Object.fromEntries(d.nodes.map((n) => [n.id, `${n.x},${n.y}`]))
    expect(at(reversed)).toEqual(at(doc))
    expect(random).not.toHaveBeenCalled()
    random.mockRestore()
  })

  it('cuts a long title to 40 characters and sizes the box to its label', () => {
    const long = 'A title that goes on and on about what broke in the parser last week'
    const doc = buildMemoryGraphDocument(
      data([node('a', 'card', long), node('b', 'card', 'Short')], [{ from: 'a', to: 'b' }])
    )
    const [a, b] = doc.nodes
    expect([...a.label!]).toHaveLength(40)
    expect(a.label!.endsWith('…')).toBe(true)
    expect(long.startsWith(a.label!.slice(0, -1))).toBe(true)
    expect(b.label).toBe('Short')
    expect(a.width!).toBeGreaterThan(b.width!)
    expect(a.height).toBe(32)
  })

  // Widths measured on 12px Noto Sans, with the CJK and emoji faces it falls back to.
  it.each([
    ['Chinese', '漢'.repeat(40), 480],
    ['Japanese', 'あア'.repeat(20), 480],
    ['fullwidth', 'Ａ'.repeat(40), 480],
    ['emoji', '🚀'.repeat(40), 593],
    ['wide capitals', 'WWWWWWWW MMMMMMMM WWWWWWWW MMMMMMMM WWW', 400],
    ['round capitals', 'GOOGLE OAUTH QUOTA DOWNGRADED QUOTE GOOD', 312]
  ])('gives a title in %s a box that holds it', (_, title, textWidth) => {
    const [box] = buildMemoryGraphDocument(data([node('pages/a', 'gotcha', title)], [])).nodes
    expect(box.width).toBeGreaterThanOrEqual(textWidth + 8)
  })

  it.each([
    'the login form drops the session cookie',
    'ROTATE THE API KEYS BEFORE THE RELEASE',
    'memory window summary mismatch',
    'Where we left off',
    'pages/gotcha-empty'
  ])('keeps the size of the box of an ordinary title: %s', (title) => {
    const [box] = buildMemoryGraphDocument(data([node('pages/a', 'gotcha', title)], [])).nodes
    expect(box.width).toBe(title.length * 7 + 24)
  })

  it('draws every arrow straight and muted', () => {
    const doc = buildMemoryGraphDocument(data(nodes, edges))
    expect(doc.edges.every((e) => e.router === 'normal')).toBe(true)
    expect(doc.edges.every((e) => (e.props?.style as { tone: string }).tone === 'muted')).toBe(true)
  })

  it.each([
    ['60 well linked pages', many(60, 140)],
    ['300 pages and 1,500 links', many(300, 1500)],
    [
      '80 separate pairs',
      data(
        Array.from({ length: 160 }, (_, i) =>
          node(`pages/n${String(i).padStart(3, '0')}`, 'card', `One half of a pair, ${i}`)
        ),
        Array.from({ length: 80 }, (_, i) => ({
          from: `pages/n${String(i * 2).padStart(3, '0')}`,
          to: `pages/n${String(i * 2 + 1).padStart(3, '0')}`
        }))
      )
    ]
  ])('no box covers another: %s', (_name, input) => {
    expect(overlaps(buildMemoryGraphDocument(input))).toBe(0)
  })

  it('lays a large graph out in slices that give the same bytes', async () => {
    const input = many(300, 1500)
    let pauses = 0
    const doc = await buildMemoryGraphDocumentInSlices(input, async () => {
      pauses++
      return true
    })
    expect(pauses).toBeGreaterThanOrEqual(20)
    expect(JSON.stringify(doc)).toBe(JSON.stringify(buildMemoryGraphDocument(input)))
  })

  it('stops the layout when the view is gone', async () => {
    let pauses = 0
    const doc = await buildMemoryGraphDocumentInSlices(many(300, 1500), async () => ++pauses < 3)
    expect(doc).toBeNull()
    expect(pauses).toBe(3)
  })
})

/** One connected chain per size; the ids do not say which group is the biggest. */
function grouped(sizes: number[]): MemoryGraphData {
  const nodes: Node[] = []
  const edges: MemoryGraphData['edges'] = []
  sizes.forEach((size, g) => {
    for (let i = 0; i < size; i++) {
      const id = `pages/g${String(g).padStart(2, '0')}-${String(i).padStart(2, '0')}`
      nodes.push(node(id, 'gotcha', `A page of group ${g}, number ${i}`))
      if (i > 0) edges.push({ from: id, to: nodes[nodes.length - 2].id })
    }
  })
  return data(nodes, edges)
}

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** The box around each group of a {@link grouped} document, with the group's size. */
function groupBoxes(doc: CanvasDocument): (Box & { size: number })[] {
  const out = new Map<string, Box & { size: number }>()
  for (const n of doc.nodes) {
    const key = n.id.slice(0, n.id.lastIndexOf('-'))
    const b = out.get(key) ?? {
      left: Infinity,
      top: Infinity,
      right: -Infinity,
      bottom: -Infinity,
      size: 0
    }
    out.set(key, {
      left: Math.min(b.left, n.x),
      top: Math.min(b.top, n.y),
      right: Math.max(b.right, n.x + n.width!),
      bottom: Math.max(b.bottom, n.y + n.height!),
      size: b.size + 1
    })
  }
  return [...out.values()]
}

const apart = (a: Box, b: Box, gap: number): boolean =>
  a.right + gap <= b.left ||
  b.right + gap <= a.left ||
  a.bottom + gap <= b.top ||
  b.bottom + gap <= a.top

describe('groups of linked pages', () => {
  const sizes = [2, 6, 3, 9, 2, 5, 2]

  it('are placed apart, the biggest first and the small ones last', () => {
    const boxesOf = groupBoxes(buildMemoryGraphDocument(grouped(sizes)))

    for (let i = 0; i < boxesOf.length; i++) {
      for (let j = i + 1; j < boxesOf.length; j++) {
        expect(apart(boxesOf[i], boxesOf[j], 40)).toBe(true)
      }
    }
    // Read row by row, left to right, the groups go from the biggest to the smallest.
    const read = [...boxesOf].sort((a, b) => a.top - b.top || a.left - b.left)
    expect(read.map((b) => b.size)).toEqual([9, 6, 5, 3, 2, 2, 2])
    const big = boxesOf.filter((b) => b.size > 3)
    const small = boxesOf.filter((b) => b.size <= 3)
    const bigEnd = Math.max(...big.map((b) => b.bottom))
    expect(small.every((b) => b.top >= bigEnd)).toBe(true)
  })

  it('keeps pairs in columns, one box above the other so the arrow shows', () => {
    const doc = buildMemoryGraphDocument(grouped([8, ...Array.from({ length: 24 }, () => 2)]))
    const pairs = doc.nodes.slice(8)
    const centres = new Set<number>()
    for (let i = 0; i < pairs.length; i += 2) {
      const [a, b] = [pairs[i], pairs[i + 1]]
      expect(Math.abs(a.x + a.width! / 2 - (b.x + b.width! / 2))).toBeLessThanOrEqual(1)
      expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(32 + 24)
      centres.add(Math.round(a.x + a.width! / 2))
    }
    expect(centres.size).toBeLessThan(12)
  })

  it('gives the same bytes whatever order the groups arrive in', () => {
    const input = grouped(sizes)
    const doc = buildMemoryGraphDocument(input)
    const reversed = buildMemoryGraphDocument(
      data([...input.nodes].reverse(), [...input.edges].reverse())
    )
    const at = (d: CanvasDocument): Record<string, string> =>
      Object.fromEntries(d.nodes.map((n) => [n.id, `${n.x},${n.y}`]))
    expect(at(reversed)).toEqual(at(doc))
  })
})

describe('memoryGraphView', () => {
  const around = (doc: CanvasDocument): Box => {
    const all = groupBoxes(doc)
    return {
      left: Math.min(...all.map((b) => b.left)),
      top: Math.min(...all.map((b) => b.top)),
      right: Math.max(...all.map((b) => b.right)),
      bottom: Math.max(...all.map((b) => b.bottom))
    }
  }
  const biggest = (doc: CanvasDocument): Box => groupBoxes(doc).sort((a, b) => b.size - a.size)[0]

  it('fits a picture whose labels stay readable', () => {
    const doc = buildMemoryGraphDocument(grouped([4, 2]))
    expect(memoryGraphView(doc, { width: 1000, height: 700 })).toEqual({ fit: true })
  })

  it('never opens below 9px labels: it centres on the biggest group', () => {
    const doc = buildMemoryGraphDocument(grouped([2, 60, 2, 2]))
    const view = memoryGraphView(doc, { width: 300, height: 200 })
    const group = biggest(doc)
    expect(view).toEqual({
      fit: false,
      zoom: 0.75,
      x: Math.round((group.left + group.right) / 2),
      y: Math.round((group.top + group.bottom) / 2)
    })
  })

  it('does not waste the screen past the edge of the picture', () => {
    const doc = buildMemoryGraphDocument(grouped([6, ...Array.from({ length: 150 }, () => 2)]))
    const [width, height] = [1000, 700]
    const view = memoryGraphView(doc, { width, height })
    if (view.fit) throw new Error('expected a picture too big to fit')
    const [all, group] = [around(doc), biggest(doc)]
    const half = { x: width / view.zoom / 2, y: height / view.zoom / 2 }
    expect(view.x - half.x).toBeGreaterThanOrEqual(all.left - 60)
    expect(view.y - half.y).toBeGreaterThanOrEqual(all.top - 60)
    // The biggest group is whole on the screen.
    expect(group.left).toBeGreaterThanOrEqual(view.x - half.x)
    expect(group.top).toBeGreaterThanOrEqual(view.y - half.y)
    expect(group.right).toBeLessThanOrEqual(view.x + half.x)
    expect(group.bottom).toBeLessThanOrEqual(view.y + half.y)
  })
})

describe('the size of a large picture', () => {
  it("fits the shape of this repository whole at the canvas's smallest zoom, in a default pane", () => {
    // 36 small clusters and 30 pairs: the pane is 998 x 657, the fit padding 40, the floor 20%.
    const doc = buildMemoryGraphDocument(
      grouped([...Array.from({ length: 36 }, () => 7), ...Array.from({ length: 30 }, () => 2)])
    )
    const right = Math.max(...doc.nodes.map((n) => n.x + n.width!))
    const bottom = Math.max(...doc.nodes.map((n) => n.y + n.height!))
    const left = Math.min(...doc.nodes.map((n) => n.x))
    const top = Math.min(...doc.nodes.map((n) => n.y))

    expect((right - left) * 0.2).toBeLessThanOrEqual(998 - 80)
    expect((bottom - top) * 0.2).toBeLessThanOrEqual(657 - 80)
  })
})
