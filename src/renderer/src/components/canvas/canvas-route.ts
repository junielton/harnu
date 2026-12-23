/**
 * Canvas map S-2 — where an arrow with no router of its own goes (spec
 * `docs/specs/2026-12-22-canvas-map/spec.md`, "Arrows"). Pure geometry: nodes, frames and arrows
 * in, the shape of each line and the place of its pill out. `canvas-routing.ts` puts the result on
 * the X6 graph; nothing here knows about X6 or the DOM.
 *
 * Everything is written for a `rows` board. A `down` board is the same board mirrored over the
 * diagonal: the input is transposed, routed, and the answer transposed back.
 */

export type Side = 'left' | 'right' | 'top' | 'bottom'
export type Layout = 'rows' | 'down'

export interface Point {
  x: number
  y: number
}
export interface RouteBox extends Point {
  width: number
  height: number
}
export interface RouteNode extends RouteBox {
  id: string
  shape: string
}
export interface RouteFrame extends RouteBox {
  id: string
  /** Ids of the nodes it encloses. */
  around: readonly string[]
  /** The box of its name, which no arrow may cross. */
  name?: RouteBox
}
export interface RouteArrow {
  id: string
  source: string
  target: string
  /** Everything that tells two arrows apart to the eye: label, tone, stroke. */
  look: string
  /** The size of its label pill; absent without a label. */
  pill?: { width: number; height: number }
}
export interface RouteInput {
  nodes: readonly RouteNode[]
  frames?: readonly RouteFrame[]
  arrows: readonly RouteArrow[]
  layout?: Layout
}
export interface RouteEnd extends Point {
  side: Side
}
export interface Route {
  id: string
  /** A soft curve, straight runs through `turns`, or left to X6's `manhattan` search. */
  kind: 'curve' | 'path' | 'search'
  start: RouteEnd
  end: RouteEnd
  turns: Point[]
  /** The axis the soft curve leaves along. */
  curve?: 'H' | 'V'
  /** Where the pill's centre sits, as a fraction of the line's length. */
  labelAt: number
}

/** A clear horizontal band this high separates two rows. */
const ROW_GAP = 84
const LANES = [0, 1, 2, 3, 4, 5]
const LANE_STEP = 18
const OVER = 44
const UNDER = 30
/** A lane never comes closer than this to the next row. */
const ROW_CLEARANCE = 20
const SIDE_LANE = 16
/** A curve also serves a target on another row that starts at most this far ahead. */
const CURVE_REACH = 260
/** A line passes inside a box when it goes further in than this. */
const INSIDE = 2
const SHARED_APART = 16
const SHARED_GAP = 24
const SEARCH_AT = 100
const PILL_SPOTS = [0.5, 0.35, 0.65, 0.25, 0.75, 0.15, 0.85]
const CURVE_SAMPLES = 40

const right = (b: RouteBox): number => b.x + b.width
const bottom = (b: RouteBox): number => b.y + b.height
const midX = (b: RouteBox): number => b.x + b.width / 2
const midY = (b: RouteBox): number => b.y + b.height / 2
const contains = (outer: RouteBox, inner: RouteBox): boolean =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  right(outer) >= right(inner) &&
  bottom(outer) >= bottom(inner)

/** The point `t` of the way along a side, measured from the left or the top, on the outline. */
export function sidePoint(node: RouteNode, side: Side, t: number): Point {
  const u = Math.abs(t - 0.5) * 2
  // How far the outline sits inside the bounding box there, as a share of half the box.
  const inset =
    node.shape === 'diamond' ? u : node.shape === 'ellipse' ? 1 - Math.sqrt(1 - u * u) : 0
  if (side === 'left' || side === 'right') {
    const dx = (inset * node.width) / 2
    return { x: side === 'left' ? node.x + dx : right(node) - dx, y: node.y + t * node.height }
  }
  const dy = (inset * node.height) / 2
  return { x: node.x + t * node.width, y: side === 'top' ? node.y + dy : bottom(node) - dy }
}

/** Which row each node is in: a row ends where a clear band of 84px or more runs through. */
export function rowsOf(nodes: readonly RouteNode[]): Map<string, number> {
  const out = new Map<string, number>()
  let row = 0
  let end = -Infinity
  for (const node of [...nodes].sort((a, b) => a.y - b.y)) {
    if (out.size > 0 && node.y - end >= ROW_GAP) row++
    end = Math.max(end, bottom(node))
    out.set(node.id, row)
  }
  return out
}

// ── The shapes of each case ───────────────────────────────────────────────────

/** The lanes lane `k` runs in. */
interface Lanes {
  over(row: number): number
  under(row: number): number
  left(node: RouteNode): number
  right(node: RouteNode): number
  L: number
  R: number
}

interface Shape {
  from: Side
  to: Side
  /** Absent for a soft curve. */
  turns?: (s: Point, t: Point, lanes: Lanes) => Point[]
}

const curve = (from: Side, to: Side): Shape => ({ from, to })
const path = (from: Side, to: Side, turns: NonNullable<Shape['turns']>): Shape => ({
  from,
  to,
  turns
})

function shapesFor(source: RouteNode, target: RouteNode, rs: number, rt: number): Shape[] {
  const overRow = path('top', 'top', (s, t, l) => [
    { x: s.x, y: l.over(rs) },
    { x: t.x, y: l.over(rs) }
  ])
  const underRow = path('bottom', 'bottom', (s, t, l) => [
    { x: s.x, y: l.under(rs) },
    { x: t.x, y: l.under(rs) }
  ])

  if (rs === rt) {
    if (target.x >= right(source)) return [curve('right', 'left'), overRow, underRow]
    if (right(target) <= source.x) return [underRow, overRow]
    // One above the other.
    return midY(target) >= midY(source)
      ? [curve('bottom', 'top'), underRow]
      : [curve('top', 'bottom'), overRow, underRow]
  }

  const shapes: Shape[] = []
  const ahead = target.x - right(source)
  if (ahead >= 0 && ahead <= CURVE_REACH) shapes.push(curve('right', 'left'))

  if (rt > rs) {
    const narrower = Math.min(source.width, target.width)
    if (rt === rs + 1 && Math.abs(midX(target) - midX(source)) < narrower / 2) {
      shapes.push(curve('bottom', 'top'))
    }
    shapes.push(
      path('bottom', 'top', (s, t, l) => [
        { x: s.x, y: l.over(rt) },
        { x: t.x, y: l.over(rt) }
      ]),
      path('bottom', 'left', (s, t, l) => [
        { x: s.x, y: l.over(rt) },
        { x: l.left(target), y: l.over(rt) },
        { x: l.left(target), y: t.y }
      ]),
      path('right', 'top', (s, t, l) => [
        { x: l.right(source), y: s.y },
        { x: l.right(source), y: l.over(rt) },
        { x: t.x, y: l.over(rt) }
      ]),
      path('right', 'left', (s, t, l) => [
        { x: l.right(source), y: s.y },
        { x: l.right(source), y: l.over(rt) },
        { x: l.left(target), y: l.over(rt) },
        { x: l.left(target), y: t.y }
      ]),
      path('right', 'top', (s, t, l) => [
        { x: l.R, y: s.y },
        { x: l.R, y: l.over(rt) },
        { x: t.x, y: l.over(rt) }
      ]),
      path('bottom', 'top', (s, t, l) => [
        { x: s.x, y: l.under(rs) },
        { x: l.L, y: l.under(rs) },
        { x: l.L, y: l.over(rt) },
        { x: t.x, y: l.over(rt) }
      ])
    )
    return shapes
  }

  if (rt === rs - 1) {
    shapes.push(
      path('top', 'bottom', (s, t, l) => [
        { x: s.x, y: l.over(rs) },
        { x: t.x, y: l.over(rs) }
      ])
    )
  }
  for (const edge of ['L', 'R'] as const) {
    shapes.push(
      path('bottom', 'top', (s, t, l) => [
        { x: s.x, y: l.under(rs) },
        { x: l[edge], y: l.under(rs) },
        { x: l[edge], y: l.over(rt) },
        { x: t.x, y: l.over(rt) }
      ]),
      path('top', 'bottom', (s, t, l) => [
        { x: s.x, y: l.over(rs) },
        { x: l[edge], y: l.over(rs) },
        { x: l[edge], y: l.under(rt) },
        { x: t.x, y: l.under(rt) }
      ])
    )
  }
  return shapes
}

// ── Geometry of a line ────────────────────────────────────────────────────────

type Segment = [Point, Point]

/** The points of the soft curve X6's `smooth` connector draws between two ends. */
function curvePoints(s: Point, t: Point, axis: 'H' | 'V'): Point[] {
  const c1 = axis === 'H' ? { x: (s.x + t.x) / 2, y: s.y } : { x: s.x, y: (s.y + t.y) / 2 }
  const c2 = axis === 'H' ? { x: (s.x + t.x) / 2, y: t.y } : { x: t.x, y: (s.y + t.y) / 2 }
  return Array.from({ length: CURVE_SAMPLES + 1 }, (_, i) => {
    const p = i / CURVE_SAMPLES
    const q = 1 - p
    const at = (a: number, b: number, c: number, d: number): number =>
      q * q * q * a + 3 * q * q * p * b + 3 * q * p * p * c + p * p * p * d
    return { x: at(s.x, c1.x, c2.x, t.x), y: at(s.y, c1.y, c2.y, t.y) }
  })
}

const segmentsOf = (points: readonly Point[]): Segment[] =>
  points.slice(1).map((p, i) => [points[i], p])

const isFlat = ([a, b]: Segment): boolean => Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5

/** The straight runs of a routed line, which other arrows must not ride along. */
export function straightRuns(route: Pick<Route, 'kind' | 'start' | 'end' | 'turns'>): Segment[] {
  if (route.kind === 'search') return []
  const segments = segmentsOf([route.start, ...route.turns, route.end])
  return segments.filter((s) => isFlat(s) && Math.hypot(s[1].x - s[0].x, s[1].y - s[0].y) > 0.5)
}

/** Does the segment pass through the box, shrunk by `by` on every side? */
function enters([a, b]: Segment, box: RouteBox, by = 0): boolean {
  const lowX = box.x + by
  const highX = right(box) - by
  const lowY = box.y + by
  const highY = bottom(box) - by
  if (lowX >= highX || lowY >= highY) return false
  const dx = b.x - a.x
  const dy = b.y - a.y
  let from = 0
  let to = 1
  for (const [p, q] of [
    [-dx, a.x - lowX],
    [dx, highX - a.x],
    [-dy, a.y - lowY],
    [dy, highY - a.y]
  ]) {
    if (p === 0) {
      if (q <= 0) return false
    } else if (p < 0) from = Math.max(from, q / p)
    else to = Math.min(to, q / p)
  }
  return from < to
}

/** Parallel, closer than 16px, and overlapping or within 24px end to end. */
function sharesRun(a: Segment, b: Segment): boolean {
  for (const axis of ['x', 'y'] as const) {
    const cross = axis === 'x' ? 'y' : 'x'
    const along = (s: Segment): boolean => Math.abs(s[0][cross] - s[1][cross]) < 0.5
    if (!along(a) || !along(b)) continue
    if (Math.abs(a[0][cross] - b[0][cross]) >= SHARED_APART) return false
    const overlap =
      Math.min(Math.max(a[0][axis], a[1][axis]), Math.max(b[0][axis], b[1][axis])) -
      Math.max(Math.min(a[0][axis], a[1][axis]), Math.min(b[0][axis], b[1][axis]))
    return overlap > -SHARED_GAP
  }
  return false
}

// ── Choosing ──────────────────────────────────────────────────────────────────

interface Placed {
  arrow: RouteArrow
  kind: Route['kind']
  start: RouteEnd
  end: RouteEnd
  turns: Point[]
  runs: Segment[]
  points: Point[]
  cost: number
}

interface Board {
  nodes: ReadonlyMap<string, RouteNode>
  frames: readonly RouteFrame[]
  rows: Map<string, number>
  lanes: Lanes[]
}

function lanesOf(
  nodes: readonly RouteNode[],
  frames: readonly RouteFrame[],
  rows: Map<string, number>
): Lanes[] {
  const tops: number[] = []
  const bottoms: number[] = []
  for (const node of nodes) {
    const row = rows.get(node.id)!
    tops[row] = Math.min(tops[row] ?? Infinity, node.y)
    bottoms[row] = Math.max(bottoms[row] ?? -Infinity, bottom(node))
  }
  const frameOf = (node: RouteNode): RouteFrame | undefined =>
    frames.find((f) => f.around.includes(node.id))
  // The outer lanes go round frames too, an emptied one included: it keeps its last size.
  const everything = [...nodes, ...frames.filter((f) => f.width > 0)]
  const leftmost = Math.min(...everything.map((b) => b.x))
  const rightmost = Math.max(...everything.map(right))
  return LANES.map((k) => {
    const out = k * LANE_STEP
    return {
      over: (row) =>
        Math.max(tops[row] - OVER - out, (bottoms[row - 1] ?? -Infinity) + ROW_CLEARANCE),
      under: (row) =>
        Math.min(bottoms[row] + UNDER + out, (tops[row + 1] ?? Infinity) - ROW_CLEARANCE),
      left: (node) => Math.min(node.x, frameOf(node)?.x ?? node.x) - SIDE_LANE - out,
      right: (node) => {
        const frame = frameOf(node)
        return Math.max(right(node), frame ? right(frame) : right(node)) + SIDE_LANE + out
      },
      L: leftmost - SIDE_LANE - out,
      R: rightmost + SIDE_LANE + out
    }
  })
}

/** Draw one candidate and add up what is wrong with it. */
function weigh(
  board: Board,
  arrow: RouteArrow,
  shape: Shape,
  lane: number,
  startAt: number,
  endAt: number,
  placed: readonly Placed[]
): Placed {
  const source = board.nodes.get(arrow.source)!
  const target = board.nodes.get(arrow.target)!
  const start: RouteEnd = { side: shape.from, ...sidePoint(source, shape.from, startAt) }
  const end: RouteEnd = { side: shape.to, ...sidePoint(target, shape.to, endAt) }
  const turns = shape.turns ? shape.turns(start, end, board.lanes[lane]) : []
  const kind: Route['kind'] = shape.turns ? 'path' : 'curve'
  const points = shape.turns
    ? [start, ...turns, end]
    : curvePoints(start, end, shape.from === 'right' ? 'H' : 'V')
  const segments = segmentsOf(points)
  const runs = straightRuns({ kind, start, end, turns })

  const passes = (box: RouteBox): boolean => segments.some((s) => enters(s, box, INSIDE))
  let cost = 0
  for (const node of board.nodes.values()) {
    if (node === source || node === target) continue
    // A node holding both ends is a backdrop: there is no way around it.
    if (contains(node, source) && contains(node, target)) continue
    if (passes(node)) cost += SEARCH_AT
  }
  for (const frame of board.frames) {
    if (frame.name && passes(frame.name)) cost += SEARCH_AT
    const own = frame.around.includes(source.id) || frame.around.includes(target.id)
    if (!own && passes(frame)) cost += kind === 'curve' ? 40 : 4
  }
  const unlike = placed.filter(
    (p) =>
      p.arrow.look !== arrow.look ||
      (p.arrow.source !== arrow.source && p.arrow.target !== arrow.target)
  )
  for (const run of runs) {
    cost += 10 * unlike.filter((p) => p.runs.some((other) => sharesRun(run, other))).length
  }
  if (kind !== 'curve' && shape.from !== 'right' && target.x - right(source) >= 36) cost += 6
  const otherLookLeaves = placed.some(
    (p) =>
      p.arrow.source === arrow.source && p.start.side === shape.from && p.arrow.look !== arrow.look
  )
  if (otherLookLeaves) cost += 5
  if (shape.from === shape.to) {
    cost += placed.filter(
      (p) =>
        (p.arrow.target === arrow.source && p.end.side === shape.from) ||
        (p.arrow.source === arrow.target && p.start.side === shape.to)
    ).length
  }
  cost += endAt === 0.75 ? 0.5 : endAt === 0.9 ? 1 : 0
  cost += 0.01 * lane

  return { arrow, kind, start, end, turns, runs, points, cost }
}

const cheapest = (candidates: Placed[]): Placed =>
  candidates.reduce((best, next) => (next.cost < best.cost ? next : best))

/** Arrows in file order, those back to an earlier node of the same row last. */
function routingOrder(board: Board, arrows: readonly RouteArrow[]): RouteArrow[] {
  const back = (a: RouteArrow): boolean =>
    board.rows.get(a.source) === board.rows.get(a.target) &&
    board.nodes.get(a.target)!.x < board.nodes.get(a.source)!.x
  return [...arrows.filter((a) => !back(a)), ...arrows.filter(back)]
}

function routeRows(input: RouteInput): Route[] {
  const nodes = new Map(input.nodes.map((n) => [n.id, n]))
  const frames = input.frames ?? []
  const rows = rowsOf(input.nodes)
  const board: Board = { nodes, frames, rows, lanes: lanesOf(input.nodes, frames, rows) }
  const arrows = input.arrows.filter(
    (a) => a.source !== a.target && nodes.has(a.source) && nodes.has(a.target)
  )
  const order = routingOrder(board, arrows)

  // First pass: which shape, with every end in the middle of its side.
  const first: Placed[] = []
  const shapes = new Map<string, Shape>()
  for (const arrow of order) {
    const source = nodes.get(arrow.source)!
    const target = nodes.get(arrow.target)!
    let best: { shape: Shape; placed: Placed } | undefined
    for (const shape of shapesFor(source, target, rows.get(source.id)!, rows.get(target.id)!)) {
      for (const lane of shape.turns ? LANES : [0]) {
        const placed = weigh(board, arrow, shape, lane, 0.5, 0.5, first)
        if (!best || placed.cost < best.placed.cost) best = { shape, placed }
      }
    }
    first.push(best!.placed)
    shapes.set(arrow.id, best!.shape)
  }

  // Second pass: a side with both arrivals and departures splits them.
  const arrives = new Set(first.map((p) => `${p.arrow.target} ${p.end.side}`))
  const leaves = new Set(first.map((p) => `${p.arrow.source} ${p.start.side}`))
  const both = (node: string, side: Side): boolean =>
    arrives.has(`${node} ${side}`) && leaves.has(`${node} ${side}`)
  const final: Placed[] = []
  for (const arrow of order) {
    const shape = shapes.get(arrow.id)!
    const startAt = both(arrow.source, shape.from) ? 2 / 3 : 0.5
    const endAt = both(arrow.target, shape.to) ? 1 / 3 : 0.5
    const candidates: Placed[] = []
    for (const lane of shape.turns ? LANES : [0]) {
      for (const at of [endAt, 0.75, 0.9]) {
        candidates.push(weigh(board, arrow, shape, lane, startAt, at, final))
      }
    }
    const best = cheapest(candidates)
    final.push(
      best.cost >= SEARCH_AT ? { ...best, kind: 'search', turns: [], runs: [], points: [] } : best
    )
  }

  const pills = placePills(board, final, arrows)
  const byId = new Map(final.map((p) => [p.arrow.id, p]))
  return arrows.map((arrow) => {
    const placed = byId.get(arrow.id)!
    return {
      id: arrow.id,
      kind: placed.kind,
      start: placed.start,
      end: placed.end,
      turns: placed.turns,
      ...(placed.kind === 'curve'
        ? { curve: placed.start.side === 'right' ? ('H' as const) : ('V' as const) }
        : {}),
      labelAt: pills.get(arrow.id) ?? 0.5
    }
  })
}

// ── Pills ─────────────────────────────────────────────────────────────────────

/** The point `ratio` of the way along a polyline, by length. */
function pointAt(points: readonly Point[], ratio: number): Point {
  const lengths = segmentsOf(points).map(([a, b]) => Math.hypot(b.x - a.x, b.y - a.y))
  let left = lengths.reduce((sum, l) => sum + l, 0) * ratio
  for (const [i, length] of lengths.entries()) {
    if (left <= length && length > 0) {
      const t = left / length
      const a = points[i]
      const b = points[i + 1]
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
    }
    left -= length
  }
  return points[points.length - 1]
}

const overlaps = (a: RouteBox, b: RouteBox): boolean =>
  a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a)

/** For each labelled arrow, the first spot along it that covers nothing, else the cheapest. */
function placePills(
  board: Board,
  lines: readonly Placed[],
  fileOrder: readonly RouteArrow[]
): Map<string, number> {
  const out = new Map<string, number>()
  const taken: RouteBox[] = []
  for (const arrow of fileOrder) {
    const line = lines.find((p) => p.arrow.id === arrow.id)!
    // A line the search draws is not known here, so its pill stays in the middle.
    if (!arrow.pill || line.kind === 'search') continue
    const source = board.nodes.get(arrow.source)!
    const target = board.nodes.get(arrow.target)!
    const { width, height } = arrow.pill
    let best = { at: 0.5, cost: Infinity, box: { x: 0, y: 0, width, height } }
    for (const at of PILL_SPOTS) {
      const centre = pointAt(line.points, at)
      const box = { x: centre.x - width / 2, y: centre.y - height / 2, width, height }
      let cost = 0
      for (const node of board.nodes.values()) {
        const backdrop = contains(node, source) && contains(node, target)
        if (!backdrop && overlaps(box, node)) cost += 20
      }
      for (const pill of taken) if (overlaps(box, pill)) cost += 20
      for (const frame of board.frames) {
        if (frame.name && overlaps(box, frame.name)) cost += 20
        const corners = [
          { x: frame.x, y: frame.y },
          { x: right(frame), y: frame.y },
          { x: right(frame), y: bottom(frame) },
          { x: frame.x, y: bottom(frame) },
          { x: frame.x, y: frame.y }
        ]
        if (segmentsOf(corners).some((s) => enters(s, box))) cost += 1
      }
      for (const other of lines) {
        if (other !== line && segmentsOf(other.points).some((s) => enters(s, box))) cost += 3
      }
      if (cost < best.cost) best = { at, cost, box }
      if (cost === 0) break
    }
    taken.push(best.box)
    out.set(arrow.id, best.at)
  }
  return out
}

// ── The `down` board ──────────────────────────────────────────────────────────

const flip = <T extends Point>(p: T): T => ({ ...p, x: p.y, y: p.x })
const flipBox = <T extends RouteBox>(b: T): T => ({
  ...flip(b),
  width: b.height,
  height: b.width
})
const FLIPPED_SIDE: Record<Side, Side> = {
  left: 'top',
  top: 'left',
  right: 'bottom',
  bottom: 'right'
}
const flipEnd = (end: RouteEnd): RouteEnd => ({ ...flip(end), side: FLIPPED_SIDE[end.side] })

/** Route every arrow that has a node at both ends; the answer keeps the order of the input. */
export function routeArrows(input: RouteInput): Route[] {
  if (input.layout !== 'down') return routeRows(input)
  const routes = routeRows({
    nodes: input.nodes.map(flipBox),
    frames: input.frames?.map((f) => ({ ...flipBox(f), name: f.name && flipBox(f.name) })),
    arrows: input.arrows.map((a) => ({
      ...a,
      pill: a.pill && { width: a.pill.height, height: a.pill.width }
    }))
  })
  return routes.map((r) => ({
    ...r,
    start: flipEnd(r.start),
    end: flipEnd(r.end),
    turns: r.turns.map(flip),
    ...(r.curve ? { curve: r.curve === 'H' ? ('V' as const) : ('H' as const) } : {})
  }))
}
