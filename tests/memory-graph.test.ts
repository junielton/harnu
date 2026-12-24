/**
 * T624 S-3 — the graph document: the graph read turned into a canvas document with a layout that
 * gives the same bytes for the same input. Pure; no DOM.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  buildMemoryGraphDocument,
  buildMemoryGraphDocumentInSlices,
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
