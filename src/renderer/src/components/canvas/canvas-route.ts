/**
 * Canvas map S-2 — where an arrow with no router of its own goes (spec
 * `docs/specs/2026-12-22-canvas-map/spec.md`, "Arrows"). Pure geometry: nodes, frames and arrows
 * in, the shape of each line and the place of its pill out. `canvas-routing.ts` puts the result on
 * the X6 graph; nothing here knows about X6 or the DOM.
 *
 * Everything is written for a `rows` board. A `down` board is the same board mirrored over the
 * diagonal: the input is transposed, routed, and the answer transposed back.
 */
import { ROW_BAND } from '../../../../main/canvas-layout'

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
  /** Where the file says the pill sits; the router then only keeps the other pills clear of it. */
  labelAt?: number
}
export interface RouteInput {
  nodes: readonly RouteNode[]
  frames?: readonly RouteFrame[]
  arrows: readonly RouteArrow[]
  layout?: Layout
  /** Labels already placed on lines the router does not draw: the other labels keep clear. */
  reserved?: readonly RouteBox[]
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

const LANES = [0, 1, 2, 3, 4, 5]
const LANE_STEP = 18
const OVER = 44
const UNDER = 30
/** A lane stays this far from the rows on both sides of its gap. */
const ROW_CLEARANCE = 16
/**
 * The lanes of a row gap, in steps away from the line's own row: the third goes back towards it,
 * so the narrow gap between two rows still holds four.
 */
const GAP_LANES = [0, 1, -1, 2, 3, 4]
const SIDE_LANE = 16
/** A curve also serves a target on another row that starts at most this far ahead. */
const CURVE_REACH = 260
/** A line passes inside a box when it goes further in than this. */
const INSIDE = 2
const SHARED_APART = 16
const SHARED_GAP = 24
/** Two runs side by side for longer than this read as one line: one of the arrows is hidden. */
const HIDDEN_AT = 24
const CROSSING_COST = 100
/** A straight run closer than this to a node that is not one of its ends hugs it. */
const HUG_GAP = 10
/** More than any other lane of the same shape costs: in the last step, the next lane wins. */
const HUG_COST = 3
/** Two arrows leaving one side of a node may run as one this far: it is a fork. */
const TRUNK = 96
/** An arrow this much longer than the straight turns between its ends goes round the board. */
const ROUND = 600
const SHARED_COST = 10
const HIDDEN_COST = 20
/** One more point of cost for each this much an arrow goes beyond its ends' distance. */
const DETOUR_PER = 100
const DETOUR_MOST = 15
const PILL_SPOTS = [0.5, 0.35, 0.65, 0.25, 0.75, 0.15, 0.85]
/**
 * What a label may cover, worst first: each weighs more than all that follows it can add up to. A
 * sibling's line comes before the rest, since a label over it names neither arrow.
 */
const ON_NODE = 1_000_000
const ON_NAME = 100_000
const ON_LABEL = 10_000
const ON_SIBLING = 1_000
const CURVE_SAMPLES = 40

const right = (b: RouteBox): number => b.x + b.width
const bottom = (b: RouteBox): number => b.y + b.height
const midX = (b: RouteBox): number => b.x + b.width / 2
const midY = (b: RouteBox): number => b.y + b.height / 2
/** Is there more than `by` between the two boxes, along either axis? */
const clear = (a: RouteBox, b: RouteBox, by: number): boolean =>
  a.x > right(b) + by || b.x > right(a) + by || a.y > bottom(b) + by || b.y > bottom(a) + by
const boundsOf = (points: readonly Point[]): RouteBox => {
  let left = Infinity
  let top = Infinity
  let far = -Infinity
  let low = -Infinity
  for (const p of points) {
    left = Math.min(left, p.x)
    top = Math.min(top, p.y)
    far = Math.max(far, p.x)
    low = Math.max(low, p.y)
  }
  return { x: left, y: top, width: far - left, height: low - top }
}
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
    if (out.size > 0 && node.y - end >= ROW_BAND) row++
    end = Math.max(end, bottom(node))
    out.set(node.id, row)
  }
  return out
}

// ── The shapes of each case ───────────────────────────────────────────────────

/** Where each lane line runs. Every line has a lane of its own, 0 to 5. */
interface Lanes {
  over(row: number): number
  under(row: number): number
  left(node: RouteNode): number
  right(node: RouteNode): number
  L(): number
  R(): number
}
/** The lane of the line named `line`. */
type LaneOf = (line: string) => number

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
        { x: l.R(), y: s.y },
        { x: l.R(), y: l.over(rt) },
        { x: t.x, y: l.over(rt) }
      ]),
      path('bottom', 'top', (s, t, l) => [
        { x: s.x, y: l.under(rs) },
        { x: l.L(), y: l.under(rs) },
        { x: l.L(), y: l.over(rt) },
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
        { x: l[edge](), y: l.under(rs) },
        { x: l[edge](), y: l.over(rt) },
        { x: t.x, y: l.over(rt) }
      ]),
      path('top', 'bottom', (s, t, l) => [
        { x: s.x, y: l.over(rs) },
        { x: l[edge](), y: l.over(rs) },
        { x: l[edge](), y: l.under(rt) },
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
  // Most segments are wholly to one side: no need to clip those.
  if ((a.x <= lowX && b.x <= lowX) || (a.x >= highX && b.x >= highX)) return false
  if ((a.y <= lowY && b.y <= lowY) || (a.y >= highY && b.y >= highY)) return false
  const dx = b.x - a.x
  const dy = b.y - a.y
  let from = 0
  let to = 1
  // One edge of the box at a time, without building a list: this runs for every candidate line.
  for (let edge = 0; edge < 4; edge++) {
    const p = edge === 0 ? -dx : edge === 1 ? dx : edge === 2 ? -dy : dy
    const q =
      edge === 0 ? a.x - lowX : edge === 1 ? highX - a.x : edge === 2 ? a.y - lowY : highY - a.y
    if (p === 0) {
      if (q <= 0) return false
    } else if (p < 0) from = Math.max(from, q / p)
    else to = Math.min(to, q / p)
  }
  return from < to
}

/**
 * How far two parallel runs closer than 16px overlap, negative for the gap between their ends;
 * `null` when they are not side by side.
 */
function besideBy(a: Segment, b: Segment): number | null {
  for (const axis of ['x', 'y'] as const) {
    const cross = axis === 'x' ? 'y' : 'x'
    const along = (s: Segment): boolean => Math.abs(s[0][cross] - s[1][cross]) < 0.5
    if (!along(a) || !along(b)) continue
    if (Math.abs(a[0][cross] - b[0][cross]) >= SHARED_APART) return null
    return (
      Math.min(Math.max(a[0][axis], a[1][axis]), Math.max(b[0][axis], b[1][axis])) -
      Math.max(Math.min(a[0][axis], a[1][axis]), Math.min(b[0][axis], b[1][axis]))
    )
  }
  return null
}

/** Fewer, longer pieces of a sampled curve: enough to see what runs beside it, much cheaper. */
const coarse = (points: readonly Point[]): Segment[] =>
  segmentsOf(points.filter((_, i) => i % 4 === 0))

/** Are the two segments within a line's width of each other's extent? */
const near = ([p, q]: Segment, [r, s]: Segment): boolean =>
  Math.min(r.x, s.x) - Math.max(p.x, q.x) < SHARED_APART &&
  Math.min(p.x, q.x) - Math.max(r.x, s.x) < SHARED_APART &&
  Math.min(r.y, s.y) - Math.max(p.y, q.y) < SHARED_APART &&
  Math.min(p.y, q.y) - Math.max(r.y, s.y) < SHARED_APART

/** How much of `a` runs on one line with `b`, at any angle: a curve is many short segments. */
function sideBySide(a: readonly Segment[], b: readonly Segment[]): number {
  let total = 0
  for (const mine of a) {
    const [p, q] = mine
    const size = Math.hypot(q.x - p.x, q.y - p.y)
    if (size === 0) continue
    const ux = (q.x - p.x) / size
    const uy = (q.y - p.y) / size
    let beside = 0
    for (const other of b) {
      if (!near(mine, other)) continue
      const [r, s] = other
      const theirs = Math.hypot(s.x - r.x, s.y - r.y)
      if (Math.abs(ux * (s.y - r.y) - uy * (s.x - r.x)) > 0.1 * theirs) continue
      const off = Math.abs(ux * ((r.y + s.y) / 2 - p.y) - uy * ((r.x + s.x) / 2 - p.x))
      if (off >= SHARED_APART) continue
      const from = (r.x - p.x) * ux + (r.y - p.y) * uy
      const to = (s.x - p.x) * ux + (s.y - p.y) * uy
      beside += Math.max(0, Math.min(size, Math.max(from, to)) - Math.max(0, Math.min(from, to)))
    }
    total += Math.min(size, beside)
  }
  return total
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
  /** The line in few pieces, to measure what runs beside it. */
  pieces: Segment[]
  /** The box round the line: nothing clear of it needs a closer look. */
  bounds: RouteBox
  /** Nodes and frame names the line passes inside. */
  crossed: number
  /** Nodes a straight run is nearly touching; counted only in the last step. */
  hugs: number
  /** Arrows it runs along for long enough to hide one of the two. */
  hidden: number
  /** How much longer the line is than the straight turns between its ends. */
  excess: number
  /** What it was drawn with, to weigh it again. */
  drawnWith: { laneOf: LaneOf; startAt: number; endAt: number }
  cost: number
}

/** Never cross a node or a frame name; then never hide another arrow; then the cheapest. */
const better = (a: Placed, b: Placed): boolean =>
  a.crossed !== b.crossed
    ? a.crossed < b.crossed
    : a.hidden !== b.hidden
      ? a.hidden < b.hidden
      : a.cost < b.cost

interface Board {
  nodes: ReadonlyMap<string, RouteNode>
  frames: readonly RouteFrame[]
  rows: Map<string, number>
  lanes(laneOf: LaneOf): Lanes
}

function lanesOf(
  nodes: readonly RouteNode[],
  frames: readonly RouteFrame[],
  rows: Map<string, number>
): Board['lanes'] {
  const tops: number[] = []
  const bottoms: number[] = []
  for (const node of nodes) {
    const row = rows.get(node.id)!
    tops[row] = Math.min(tops[row] ?? Infinity, node.y)
    bottoms[row] = Math.max(bottoms[row] ?? -Infinity, bottom(node))
  }
  const frameOf = new Map(frames.flatMap((f) => f.around.map((id) => [id, f] as const)))
  // The outer lanes go round frames too, an emptied one included: it keeps its last size.
  const everything = [...nodes, ...frames.filter((f) => f.width > 0)]
  const leftmost = Math.min(...everything.map((b) => b.x))
  const rightmost = Math.max(...everything.map(right))
  // Between the clearances of the two rows of a gap, the far one first.
  const within = (at: number, low: number, high: number): number =>
    Math.min(Math.max(at, low), high)
  return (laneOf) => {
    const out = (line: string): number => laneOf(line) * LANE_STEP
    const off = (line: string): number => GAP_LANES[laneOf(line)] * LANE_STEP
    return {
      over: (row) =>
        within(
          tops[row] - OVER - off(`over ${row}`),
          (bottoms[row - 1] ?? -Infinity) + ROW_CLEARANCE,
          tops[row] - ROW_CLEARANCE
        ),
      under: (row) =>
        within(
          bottoms[row] + UNDER + off(`under ${row}`),
          bottoms[row] + ROW_CLEARANCE,
          (tops[row + 1] ?? Infinity) - ROW_CLEARANCE
        ),
      left: (node) =>
        Math.min(node.x, frameOf.get(node.id)?.x ?? node.x) - SIDE_LANE - out(`left ${node.id}`),
      right: (node) => {
        const frame = frameOf.get(node.id)
        const edge = Math.max(right(node), frame ? right(frame) : right(node))
        return edge + SIDE_LANE + out(`right ${node.id}`)
      },
      L: () => leftmost - SIDE_LANE - out('L'),
      R: () => rightmost + SIDE_LANE + out('R')
    }
  }
}

/** What a candidate of `arrow` is measured against: the arrows placed before it. */
interface Against {
  board: Board
  arrow: RouteArrow
  placed: readonly Placed[]
  /** Those it must not ride along: not the same arrow to the eye. */
  unlike: readonly Placed[]
  /** The first pass, where every end is still in the middle of its side. */
  endsNotSplit: boolean
  /** Is the shared start of a fork forgiven? Only for an arrow that would go round without. */
  forks: boolean
  /** Does a run beside a node cost? Only in the last step, when every other line is known. */
  hugging: boolean
}

function against(
  board: Board,
  arrow: RouteArrow,
  placed: readonly Placed[],
  endsNotSplit: boolean,
  { forks = false, hugging = false } = {}
): Against {
  const unlike = placed.filter(
    (p) =>
      p.arrow.look !== arrow.look ||
      (p.arrow.source !== arrow.source && p.arrow.target !== arrow.target)
  )
  return { board, arrow, placed, unlike, endsNotSplit, forks, hugging }
}

/** A way that is clear and not round the board. */
const isShort = (p: Placed): boolean => p.excess <= ROUND && p.crossed === 0 && p.hidden === 0

/** Draw one candidate and add up what is wrong with it. */
function weigh(
  { board, arrow, placed, unlike, endsNotSplit, forks, hugging }: Against,
  shape: Shape,
  laneOf: LaneOf,
  startAt: number,
  endAt: number
): Placed {
  const source = board.nodes.get(arrow.source)!
  const target = board.nodes.get(arrow.target)!
  const start: RouteEnd = { side: shape.from, ...sidePoint(source, shape.from, startAt) }
  const end: RouteEnd = { side: shape.to, ...sidePoint(target, shape.to, endAt) }
  // The lanes the turns ask for, each once.
  const lines = new Map<string, number>()
  const lanes = board.lanes((line) => {
    const lane = laneOf(line)
    lines.set(line, lane)
    return lane
  })
  const turns = shape.turns ? shape.turns(start, end, lanes) : []
  const kind: Route['kind'] = shape.turns ? 'path' : 'curve'
  const points = shape.turns
    ? [start, ...turns, end]
    : curvePoints(start, end, shape.from === 'right' ? 'H' : 'V')
  const segments = segmentsOf(points)
  const runs = straightRuns({ kind, start, end, turns })

  const bounds = boundsOf(points)
  const passes = (box: RouteBox): boolean =>
    !clear(bounds, box, 0) && segments.some((s) => enters(s, box, INSIDE))
  let crossed = 0
  let hugs = 0
  let cost = 0
  for (const node of board.nodes.values()) {
    if (node === source || node === target) continue
    // A node holding both ends is a backdrop: there is no way around it.
    if (contains(node, source) && contains(node, target)) continue
    if (passes(node)) crossed++
    else if (
      hugging &&
      kind === 'path' &&
      !clear(bounds, node, HUG_GAP) &&
      segments.some((s) => enters(s, node, -HUG_GAP))
    ) {
      hugs++
    }
  }
  for (const frame of board.frames) {
    if (frame.name && passes(frame.name)) crossed++
    const own = frame.around.includes(source.id) || frame.around.includes(target.id)
    if (!own && passes(frame)) cost += kind === 'curve' ? 40 : 4
  }
  cost += crossed * CROSSING_COST + hugs * HUG_COST

  // An arrival and a departure on one side of a node are split before they are drawn.
  const stubsIn = (p: Placed): [Segment, Segment][] => {
    const out: [Segment, Segment][] = []
    if (p.arrow.target === arrow.source && p.end.side === shape.from && runs.length > 0) {
      out.push([runs[0], p.runs[p.runs.length - 1]])
    }
    if (p.arrow.source === arrow.target && p.start.side === shape.to && runs.length > 0) {
      out.push([runs[runs.length - 1], p.runs[0]])
    }
    return out
  }
  const pieces = kind === 'curve' ? coarse(points) : segments
  // Arrows that leave one side of a node from one point start as one line: a fork, not a hiding.
  const forkWith = (p: Placed): [Segment, Segment] | null =>
    forks &&
    p.arrow.source === arrow.source &&
    p.start.side === start.side &&
    p.start.x === start.x &&
    p.start.y === start.y &&
    runs.length > 0 &&
    p.runs.length > 0
      ? [runs[0], p.runs[0]]
      : null
  let hidden = 0
  for (const other of unlike) {
    if (clear(bounds, other.bounds, SHARED_GAP)) continue
    const split = endsNotSplit ? stubsIn(other) : []
    const fork = forkWith(other)
    let most = 0
    for (const run of runs) {
      let longest = -Infinity
      for (const theirs of other.runs) {
        if (split.some(([mine, his]) => mine === run && his === theirs)) continue
        const beside = besideBy(run, theirs) ?? -Infinity
        if (beside <= TRUNK && fork?.[0] === run && fork[1] === theirs) continue
        longest = Math.max(longest, beside)
      }
      most = Math.max(most, longest)
      if (longest > -SHARED_GAP) cost += SHARED_COST
    }
    // Straight runs say nothing of the slant middle of a curve: there the samples are measured.
    const curved = kind === 'curve' || other.kind === 'curve'
    const together = curved && split.length === 0 ? sideBySide(pieces, other.pieces) : most
    if (together > HIDDEN_AT) {
      cost += HIDDEN_COST
      hidden++
    }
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
  const length = segments.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0)
  const excess = length - Math.abs(end.x - start.x) - Math.abs(end.y - start.y)
  cost += Math.min(DETOUR_MOST, Math.floor(Math.max(0, excess) / DETOUR_PER))
  // Past the cap the shorter line still wins a tie.
  cost += Math.max(0, excess - DETOUR_MOST * DETOUR_PER) / 10_000
  cost += endAt === 0.75 ? 0.5 : endAt === 0.9 ? 1 : 0
  for (const lane of lines.values()) cost += 0.01 * lane

  return {
    arrow,
    kind,
    start,
    end,
    turns,
    runs,
    points,
    pieces,
    bounds,
    crossed,
    hugs,
    hidden,
    excess,
    drawnWith: { laneOf, startAt, endAt },
    cost
  }
}

/**
 * The cheapest lanes for one shape: the best single lane for all of its lines, then line by line
 * from start to end, twice, each time with the others held.
 */
function inLanes(on: Against, shape: Shape, startAt: number, endAt: number): Placed {
  const lines: string[] = []
  // Clamped lanes of a narrow gap often draw the same line: that one is weighed once.
  const drawn = new Set<string>()
  const source = on.board.nodes.get(on.arrow.source)!
  const target = on.board.nodes.get(on.arrow.target)!
  const start: RouteEnd = { side: shape.from, ...sidePoint(source, shape.from, startAt) }
  const end: RouteEnd = { side: shape.to, ...sidePoint(target, shape.to, endAt) }
  const seen = (laneOf: LaneOf): boolean => {
    if (!shape.turns) return false
    const key = shape
      .turns(start, end, on.board.lanes(laneOf))
      .map((p) => `${p.x},${p.y}`)
      .join(' ')
    if (drawn.has(key)) return true
    drawn.add(key)
    return false
  }
  let best: Placed | undefined
  let single = 0
  for (const lane of shape.turns ? LANES : [0]) {
    const laneOf: LaneOf = (line) => {
      if (!lines.includes(line)) lines.push(line)
      return lane
    }
    if (seen(laneOf)) continue
    const next = weigh(on, shape, laneOf, startAt, endAt)
    if (!best || better(next, best)) {
      best = next
      single = lane
    }
  }
  // One line has nothing to add to the single lane, and a clean line nothing to gain.
  const clean = best!.crossed === 0 && best!.hidden === 0 && !(on.hugging && best!.hugs > 0)
  if (lines.length < 2 || clean) return best!
  const chosen = new Map(lines.map((line) => [line, single]))
  for (let pass = 0; pass < 2; pass++) {
    for (const line of lines) {
      let keep = chosen.get(line)!
      for (const lane of LANES) {
        const laneOf: LaneOf = (name) => (name === line ? lane : chosen.get(name)!)
        if (seen(laneOf)) continue
        const next = weigh(on, shape, laneOf, startAt, endAt)
        if (better(next, best!)) {
          best = next
          keep = lane
        }
      }
      chosen.set(line, keep)
    }
  }
  return best!
}

const cheapest = (candidates: Placed[]): Placed =>
  candidates.reduce((best, next) => (better(next, best) ? next : best))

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
  const forking = new Set<string>()
  for (const arrow of order) {
    const source = nodes.get(arrow.source)!
    const target = nodes.get(arrow.target)!
    const options = shapesFor(source, target, rows.get(source.id)!, rows.get(target.id)!)
    const choose = (on: Against, among: Shape[]): { shape: Shape; placed: Placed } =>
      among
        .map((shape) => ({ shape, placed: inLanes(on, shape, 0.5, 0.5) }))
        .reduce((best, next) => (better(next.placed, best.placed) ? next : best))
    let best = choose(against(board, arrow, first, true), options)
    // Going round the board only to stay off a sibling's first stretch is worse than sharing it.
    // Never from a diamond, where a "no" must not hide under a "yes".
    if (best.placed.excess > ROUND && source.shape !== 'diamond') {
      // Only a shape that leaves by a side a sibling already uses has a fork to forgive.
      const sides = new Set(
        first.filter((p) => p.arrow.source === source.id).map((p) => p.start.side)
      )
      const siblings = options.filter((shape) => sides.has(shape.from))
      const forked =
        siblings.length > 0 && choose(against(board, arrow, first, true, { forks: true }), siblings)
      // The way round uses no fork, so the two costs compare.
      if (forked && isShort(forked.placed) && forked.placed.cost < best.placed.cost) {
        best = forked
        forking.add(arrow.id)
      }
    }
    first.push(best.placed)
    shapes.set(arrow.id, best.shape)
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
    const on = against(board, arrow, final, false, { forks: forking.has(arrow.id) })
    let best = inLanes(on, shape, startAt, endAt)
    // Another end costs a little: it is only worth a look when something is in the way here.
    if (best.crossed > 0 || best.hidden > 0 || best.cost >= SHARED_COST) {
      best = cheapest([best, inLanes(on, shape, startAt, 0.75), inLanes(on, shape, startAt, 0.9)])
    }
    final.push(
      best.crossed > 0
        ? { ...best, kind: 'search', turns: [], runs: [], points: [], pieces: [] }
        : best
    )
  }

  // Last, with every line drawn: a run beside a node takes another lane when that hides no more.
  for (const [i, drawn] of final.entries()) {
    if (drawn.kind !== 'path') continue
    const { arrow, drawnWith } = drawn
    const others = final.filter((_, j) => j !== i)
    const forks = forking.has(arrow.id)
    const on = against(board, arrow, others, false, { forks, hugging: true })
    const shape = shapes.get(arrow.id)!
    const now = weigh(on, shape, drawnWith.laneOf, drawnWith.startAt, drawnWith.endAt)
    if (now.hugs === 0) continue
    const next = inLanes(on, shape, drawnWith.startAt, drawnWith.endAt)
    if (next.crossed === 0 && next.hidden <= now.hidden && next.hugs < now.hugs) final[i] = next
  }

  const pills = placePills(board, final, arrows, input.reserved)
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
      labelAt: arrow.labelAt ?? pills.get(arrow.id) ?? 0.5
    }
  })
}

// ── Pills ─────────────────────────────────────────────────────────────────────

/** The point `ratio` of the way along a polyline, by length. */
export function pointAt(points: readonly Point[], ratio: number): Point {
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
  fileOrder: readonly RouteArrow[],
  reserved: readonly RouteBox[] = []
): Map<string, number> {
  const out = new Map<string, number>()
  const taken: RouteBox[] = [...reserved]
  // Stored places first, so every other pill keeps clear of them whatever the file's order.
  for (const arrow of fileOrder) {
    const line = lines.find((p) => p.arrow.id === arrow.id)!
    if (!arrow.pill || arrow.labelAt === undefined || line.kind === 'search') continue
    const centre = pointAt(line.points, arrow.labelAt)
    const { width, height } = arrow.pill
    taken.push({ x: centre.x - width / 2, y: centre.y - height / 2, width, height })
  }
  for (const arrow of fileOrder) {
    const line = lines.find((p) => p.arrow.id === arrow.id)!
    // A line the search draws is not known here, so its pill stays in the middle.
    if (!arrow.pill || arrow.labelAt !== undefined || line.kind === 'search') continue
    const source = board.nodes.get(arrow.source)!
    const target = board.nodes.get(arrow.target)!
    const { width, height } = arrow.pill
    // Arrows from one node run and cross close together: a label over both names neither.
    const siblings = lines.filter((o) => o !== line && o.arrow.source === arrow.source)
    let best = { at: 0.5, cost: Infinity, box: { x: 0, y: 0, width, height } }
    for (const at of PILL_SPOTS) {
      const centre = pointAt(line.points, at)
      const box = { x: centre.x - width / 2, y: centre.y - height / 2, width, height }
      const onSibling = siblings.some((o) => segmentsOf(o.points).some((s) => enters(s, box)))
      let cost = onSibling ? ON_SIBLING : 0
      for (const node of board.nodes.values()) {
        const backdrop = contains(node, source) && contains(node, target)
        if (!backdrop && overlaps(box, node)) cost += ON_NODE
      }
      for (const pill of taken) if (overlaps(box, pill)) cost += ON_LABEL
      for (const frame of board.frames) {
        if (frame.name && overlaps(box, frame.name)) cost += ON_NAME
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
    reserved: input.reserved?.map(flipBox),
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
