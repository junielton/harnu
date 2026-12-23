/**
 * Canvas map S-2 — generated boards for the arrow router, and a measure of the lines it draws
 * that shares no code with it: curves are sampled, and every line is read as segments.
 */
import type {
  Point,
  Route,
  RouteArrow,
  RouteFrame,
  RouteInput,
  RouteNode
} from '../../src/renderer/src/components/canvas/canvas-route'

/** Parallel lines closer than this read as one. */
export const ONE_LINE = 16
/** Two arrows may run together for this long, no longer. */
export const TOGETHER = 24

// ── Boards ────────────────────────────────────────────────────────────────────

/** mulberry32: the same boards on every run. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const LABELS = ['', '', 'yes', 'no', 'redo']

/**
 * A board on a grid with the gaps of S-3 (rows 96px apart, 60px or more between columns): a chain
 * that wraps from row to row, forks, loops back, skips ahead and frames.
 */
export function generatedBoard(seed: number): RouteInput {
  const next = random(seed)
  const int = (low: number, high: number): number => low + Math.floor(next() * (high - low + 1))
  const size = int(6, 40)
  const columns = int(3, 8)
  const xs: number[] = [0]
  for (let c = 1; c < columns; c++) xs.push(xs[c - 1] + 170 + int(60, 140))

  const nodes: RouteNode[] = []
  const rows: RouteNode[][] = []
  let y = 0
  while (nodes.length < size) {
    const row: RouteNode[] = []
    const heights: number[] = []
    for (let c = 0; c < columns && nodes.length < size; c++) {
      // A hole in the grid now and then.
      if (next() < 0.08 && row.length > 0) continue
      const diamond = next() < 0.12
      const width = diamond ? 170 : 160
      const height = diamond ? 112 : 72
      const node = { id: `n${nodes.length}`, shape: diamond ? 'diamond' : 'box', width, height }
      const placed = { ...node, x: xs[c] + (170 - width) / 2, y: y + (112 - height) / 2 }
      nodes.push(placed)
      row.push(placed)
      heights.push(placed.y + height)
      if (!diamond && nodes.length < size && next() < 0.1) {
        const under = {
          id: `n${nodes.length}`,
          shape: 'box',
          x: placed.x,
          y: placed.y + height + 32,
          width,
          height
        }
        nodes.push(under)
        row.push(under)
        heights.push(under.y + height)
      }
    }
    rows.push(row)
    y = Math.max(...heights) + 96
  }

  const arrows: RouteArrow[] = []
  const add = (from: number, to: number, label: string): void => {
    if (from === to || from < 0 || to < 0 || from >= nodes.length || to >= nodes.length) return
    const id = `a${arrows.length}`
    arrows.push({
      id,
      source: `n${from}`,
      target: `n${to}`,
      look: label,
      ...(label ? { pill: { width: 22 + label.length * 7, height: 24 } } : {})
    })
  }
  for (let i = 0; i + 1 < nodes.length; i++) if (next() < 0.85) add(i, i + 1, '')
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].shape === 'diamond') add(i, i + int(2, 4), LABELS[int(2, 3)])
    if (next() < 0.08) add(i, i - int(2, 9), LABELS[int(0, 4)])
    if (next() < 0.06) add(i, i + int(3, 12), LABELS[int(0, 4)])
  }

  const frames: RouteFrame[] = []
  for (const [r, row] of rows.entries()) {
    if (next() > 0.35) continue
    const from = int(0, Math.max(0, row.length - 2))
    const wanted = row.slice(from, from + int(2, 4))
    // Whole columns, so a frame never holds half a stack.
    const inside = row.filter((n) => wanted.some((w) => Math.abs(w.x - n.x) < 1))
    if (inside.length === 0) continue
    const left = Math.min(...inside.map((n) => n.x)) - 18
    const top = Math.min(...inside.map((n) => n.y)) - 34
    const right = Math.max(...inside.map((n) => n.x + n.width)) + 18
    const bottom = Math.max(...inside.map((n) => n.y + n.height)) + 18
    frames.push({
      id: `f${r}`,
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      around: inside.map((n) => n.id),
      name: { x: left + 14, y: top + 3, width: 70, height: 15 }
    })
  }

  return { nodes, frames, arrows }
}

/** The same board drawn top to bottom: x and y swapped. */
export function transposed(input: RouteInput): RouteInput {
  const box = <T extends { x: number; y: number; width: number; height: number }>(b: T): T => ({
    ...b,
    x: b.y,
    y: b.x,
    width: b.height,
    height: b.width
  })
  return {
    nodes: input.nodes.map(box),
    frames: input.frames?.map((f) => ({ ...box(f), name: f.name && box(f.name) })),
    arrows: input.arrows,
    layout: 'down'
  }
}

// ── Measuring ─────────────────────────────────────────────────────────────────

export type Segment = [Point, Point]

/** The line as drawn, in segments: a curve is sampled, a searched line is unknown. */
export function drawn(route: Route): Segment[] {
  if (route.kind === 'search') return []
  const { start: s, end: t } = route
  let points: Point[] = [s, ...route.turns, t]
  if (route.kind === 'curve') {
    const c1 = route.curve === 'H' ? { x: (s.x + t.x) / 2, y: s.y } : { x: s.x, y: (s.y + t.y) / 2 }
    const c2 = route.curve === 'H' ? { x: (s.x + t.x) / 2, y: t.y } : { x: t.x, y: (s.y + t.y) / 2 }
    points = Array.from({ length: 33 }, (_, i) => {
      const p = i / 32
      const q = 1 - p
      const at = (a: number, b: number, c: number, d: number): number =>
        q * q * q * a + 3 * q * q * p * b + 3 * q * p * p * c + p * p * p * d
      return { x: at(s.x, c1.x, c2.x, t.x), y: at(s.y, c1.y, c2.y, t.y) }
    })
  }
  return points
    .slice(1)
    .map((p, i): Segment => [points[i], p])
    .filter(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y) > 0.01)
}

/** How long `a` runs on one line with `b`, and the longest such stretch. */
export function together(
  a: readonly Segment[],
  b: readonly Segment[]
): { length: number; where: Segment | null } {
  let length = 0
  let longest = 0
  let where: Segment | null = null
  for (const [p, q] of a) {
    const size = Math.hypot(q.x - p.x, q.y - p.y)
    const ux = (q.x - p.x) / size
    const uy = (q.y - p.y) / size
    for (const [r, s] of b) {
      const other = Math.hypot(s.x - r.x, s.y - r.y)
      if (Math.abs(ux * (s.y - r.y) - uy * (s.x - r.x)) / other > 0.1) continue
      const off = Math.abs(ux * ((r.y + s.y) / 2 - p.y) - uy * ((r.x + s.x) / 2 - p.x))
      if (off >= ONE_LINE) continue
      const from = (r.x - p.x) * ux + (r.y - p.y) * uy
      const to = (s.x - p.x) * ux + (s.y - p.y) * uy
      const low = Math.max(0, Math.min(from, to))
      const high = Math.min(size, Math.max(from, to))
      if (high <= low) continue
      length += high - low
      if (high - low > longest) {
        longest = high - low
        where = [
          { x: p.x + ux * low, y: p.y + uy * low },
          { x: p.x + ux * high, y: p.y + uy * high }
        ]
      }
    }
  }
  return { length, where }
}

/** Does any segment go more than 2px into the box? */
export function passesInside(
  segments: readonly Segment[],
  box: { x: number; y: number; width: number; height: number }
): boolean {
  const low = { x: box.x + 2, y: box.y + 2 }
  const high = { x: box.x + box.width - 2, y: box.y + box.height - 2 }
  return segments.some(([a, b]) => {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2) || 1
    for (let i = 0; i <= steps; i++) {
      const x = a.x + ((b.x - a.x) * i) / steps
      const y = a.y + ((b.y - a.y) * i) / steps
      if (x > low.x && x < high.x && y > low.y && y < high.y) return true
    }
    return false
  })
}

/**
 * Is there no free lane left beside this straight stretch? The lanes of a gap are what lies
 * between the nodes on each side of it, 16px off each, and no further than the sixth lane
 * (106px) from the node where one side is open. A spot is free when no other arrow runs within
 * a line's width of it, along this stretch.
 */
export function gapIsFull(
  stretch: Segment,
  nodes: readonly RouteNode[],
  others: readonly (readonly Segment[])[]
): boolean {
  const [a, b] = stretch
  const flatY = Math.abs(a.y - b.y) < 0.5
  if (!flatY && Math.abs(a.x - b.x) >= 0.5) return false
  const along = flatY ? 'x' : 'y'
  const across = flatY ? 'y' : 'x'
  const span = flatY ? 'width' : 'height'
  const thick = flatY ? 'height' : 'width'
  const from = Math.min(a[along], b[along])
  const to = Math.max(a[along], b[along])
  const at = a[across]
  let low = -Infinity
  let high = Infinity
  for (const node of nodes) {
    if (node[along] >= to || node[along] + node[span] <= from) continue
    if (node[across] + node[thick] <= at) low = Math.max(low, node[across] + node[thick] + 16)
    else if (node[across] >= at) high = Math.min(high, node[across] - 16)
  }
  if (low === -Infinity) low = high - 90
  if (high === Infinity) high = low + 90
  const runs = others.flatMap((segments) =>
    segments.filter(
      ([p, q]) =>
        Math.abs(p[across] - q[across]) < 0.5 &&
        Math.min(Math.max(p[along], q[along]), to) - Math.max(Math.min(p[along], q[along]), from) >
          TOGETHER
    )
  )
  for (let spot = low; spot <= high; spot += 2) {
    if (runs.every(([p]) => Math.abs(p[across] - spot) >= ONE_LINE)) return false
  }
  return true
}
