/**
 * The lines an arrow can be given instead of Harnu's (arrows spec, S-5; `design.md` §6 "Arrow
 * lines"): two outlines and a line in, the path out. Pure, in board units, with no DOM and no
 * library in it. The board draws the path, and the picture, `problems`, the PNG and the SVG read
 * what was drawn.
 *
 * S-6 adds the paths shaped by hand: through bends, and through level and upright runs.
 */

import type { CanvasBend, CanvasRun } from '../../../../main/canvas-path'

export type LineKind = 'straight' | 'curve' | 'elbow'

export interface LinePoint {
  x: number
  y: number
}

export interface LineShape {
  x: number
  y: number
  width: number
  height: number
  outline: 'rect' | 'ellipse' | 'diamond'
  /** How round the corners of a `rect` outline are. Absent: square. */
  radius?: number
}

/** What shapes a path. `auto` is a line only with bends or runs; else Harnu routes the arrow. */
export interface LineShaping {
  line: LineKind | 'auto'
  bends?: readonly CanvasBend[]
  runs?: readonly CanvasRun[]
}

/** A level or upright stretch of a drawn path, and where it stands in the arrow's list of runs. */
export interface DrawnRun {
  axis: CanvasRun['axis']
  from: LinePoint
  to: LinePoint
  /** Its entry of the list; `null` for a stretch the list does not hold. */
  index: number | null
  /** Where an entry for it would go. */
  slot: number
}

/** A straight piece, or with two control points a cubic one, from where the last one ended. */
export interface LineSegment {
  to: LinePoint
  c1?: LinePoint
  c2?: LinePoint
}

export interface LinePath {
  start: LinePoint
  end: LinePoint
  segments: LineSegment[]
  /** The points that steer the line between its ends: the controls of a curve, the turns of an elbow. */
  via: LinePoint[]
  /** Which way the line goes, for one too short to say. */
  heading?: LinePoint
  /** Its level and upright stretches, when it is made of them. */
  runs?: DrawnRun[]
}

export const LINE_KINDS: readonly LineKind[] = ['straight', 'curve', 'elbow']

/** How far a control point of a curve stands out of its side, at least. */
const REACH = 24
/** How round the turns of an elbow are. */
const TURN = 12
/** Samples per cubic when a length along the path is measured. */
const STEPS = 16
/** How far inside a shape's extent, in board units, a run must cross it to leave from there. */
const INSIDE = 4
/** Points closer than this are one point, and a turn flatter than this is no turn. */
const NEAR = 0.5
/** What is left of a line that its end shortening would turn round. */
const SLIVER = 0.02

type Side = 'left' | 'right' | 'top' | 'bottom'

const OUT: Readonly<Record<Side, LinePoint>> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 }
}

const centreOf = (s: LineShape): LinePoint => ({ x: s.x + s.width / 2, y: s.y + s.height / 2 })

/** The middle of a side of the box, which is on the outline of every kind of shape. */
function middle(shape: LineShape, side: Side): LinePoint {
  const centre = centreOf(shape)
  return {
    x: centre.x + (OUT[side].x * shape.width) / 2,
    y: centre.y + (OUT[side].y * shape.height) / 2
  }
}

/** The room between two spans on one axis; negative where they overlap. */
const gap = (a: number, aSize: number, b: number, bSize: number): number =>
  Math.max(a, b) - Math.min(a + aSize, b + bSize)

/** The sides the two shapes turn to each other, and whether they lie left and right. */
function facing(a: LineShape, b: LineShape): { from: Side; to: Side; level: boolean } {
  const level = gap(a.x, a.width, b.x, b.width) >= gap(a.y, a.height, b.y, b.height)
  // With the centres level on that axis the first shape takes its right or bottom side.
  const forward = level ? centreOf(b).x >= centreOf(a).x : centreOf(b).y >= centreOf(a).y
  if (level)
    return forward ? { from: 'right', to: 'left', level } : { from: 'left', to: 'right', level }
  return forward ? { from: 'bottom', to: 'top', level } : { from: 'top', to: 'bottom', level }
}

/** Where the line from the centre of a shape towards `(dx, dy)` leaves its outline. */
function outlineToward(shape: LineShape, dx: number, dy: number): LinePoint {
  const centre = centreOf(shape)
  // A shape with no size is a point: the pointer, while an end is over blank board.
  if (!shape.width || !shape.height) return centre
  const u = Math.abs(dx) / (shape.width / 2)
  const v = Math.abs(dy) / (shape.height / 2)
  const reach =
    shape.outline === 'ellipse'
      ? Math.hypot(u, v)
      : shape.outline === 'diamond'
        ? u + v
        : Math.max(u, v)
  const hit = { x: dx / reach, y: dy / reach }
  const onCorner = shape.outline === 'rect' ? cornerHit(shape, dx, dy, hit) : null
  return { x: centre.x + (onCorner ?? hit).x, y: centre.y + (onCorner ?? hit).y }
}

const cornerRadius = (shape: LineShape): number =>
  Math.min(shape.radius ?? 0, shape.width / 2, shape.height / 2)

/**
 * Where the same line leaves the quarter circle of a round corner, from the centre; nothing
 * when the sharp rectangle is left (`hit`) on a straight part of a side.
 */
function cornerHit(shape: LineShape, dx: number, dy: number, hit: LinePoint): LinePoint | null {
  const r = cornerRadius(shape)
  const flatX = shape.width / 2 - r
  const flatY = shape.height / 2 - r
  if (r <= 0 || Math.abs(hit.x) <= flatX || Math.abs(hit.y) <= flatY) return null
  const q = { x: Math.sign(dx) * flatX, y: Math.sign(dy) * flatY }
  const a = dx * dx + dy * dy
  const b = dx * q.x + dy * q.y
  const c = q.x * q.x + q.y * q.y - r * r
  const t = (b + Math.sqrt(Math.max(0, b * b - a * c))) / a
  return { x: dx * t, y: dy * t }
}

function straight(a: LineShape, b: LineShape): LinePath {
  const from = centreOf(a)
  const to = centreOf(b)
  const dx = to.x - from.x
  const dy = to.y - from.y
  const sides = facing(a, b)
  const apart = dx !== 0 || dy !== 0
  const start = apart ? outlineToward(a, dx, dy) : middle(a, sides.from)
  const end = apart ? outlineToward(b, -dx, -dy) : middle(b, sides.to)
  return { start, end, segments: [{ to: end }], via: [] }
}

function curve(a: LineShape, b: LineShape): LinePath {
  const { from, to, level } = facing(a, b)
  const start = middle(a, from)
  const end = middle(b, to)
  const along = level ? end.x - start.x : end.y - start.y
  const reach = Math.max(REACH, Math.abs(along) / 2)
  const c1 = { x: start.x + OUT[from].x * reach, y: start.y + OUT[from].y * reach }
  const c2 = { x: end.x + OUT[to].x * reach, y: end.y + OUT[to].y * reach }
  return { start, end, segments: [{ c1, c2, to: end }], via: [c1, c2] }
}

const same = (a: LinePoint, b: LinePoint): boolean => a.x === b.x && a.y === b.y

/** The points of a run of level and upright pieces, without repeats or a turn that does not turn. */
export function turnsOnly(points: readonly LinePoint[]): LinePoint[] {
  const out: LinePoint[] = []
  for (const point of points) {
    const last = out.at(-1)
    if (last && same(last, point)) continue
    const before = out.at(-2)
    if (
      before &&
      last &&
      ((before.x === last.x && last.x === point.x) || (before.y === last.y && last.y === point.y))
    ) {
      out.pop()
    }
    out.push(point)
  }
  return out
}

/** `from`, moved `distance` towards `to`. */
function toward(from: LinePoint, to: LinePoint, distance: number): LinePoint {
  const share = distance / Math.hypot(to.x - from.x, to.y - from.y)
  return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share }
}

/** A path through `points`, each turn rounded at {@link TURN} or half of the shorter run. */
export function rounded(points: readonly LinePoint[]): LinePath {
  const start = points[0]
  const end = points[points.length - 1]
  const segments: LineSegment[] = []
  for (let i = 1; i < points.length - 1; i++) {
    const [before, turn, after] = [points[i - 1], points[i], points[i + 1]]
    const run = (p: LinePoint): number => Math.hypot(p.x - turn.x, p.y - turn.y)
    const radius = Math.min(TURN, run(before) / 2, run(after) / 2)
    const into = toward(turn, before, radius)
    const out = toward(turn, after, radius)
    // A quadratic through the corner, written as the cubic X6 and SVG both take.
    const pull = (p: LinePoint): LinePoint => ({
      x: p.x / 3 + (turn.x * 2) / 3,
      y: p.y / 3 + (turn.y * 2) / 3
    })
    segments.push({ to: into }, { c1: pull(into), c2: pull(out), to: out })
  }
  segments.push({ to: end })
  return { start, end, segments, via: points.slice(1, -1) }
}

function elbow(a: LineShape, b: LineShape): LinePath {
  const { from, to, level } = facing(a, b)
  const start = middle(a, from)
  const end = middle(b, to)
  const halfway = level ? (start.x + end.x) / 2 : (start.y + end.y) / 2
  const turns = level
    ? [
        { x: halfway, y: start.y },
        { x: halfway, y: end.y }
      ]
    : [
        { x: start.x, y: halfway },
        { x: end.x, y: halfway }
      ]
  const found = turnsOnly([start, ...turns, end])
  const points = found.length > 1 ? found : [start, end]
  const pieces = points.slice(1).map((to) => ({ to, index: null, slot: 0 }))
  return { ...rounded(points), runs: drawnRuns(points[0], pieces) }
}

/** Straight pieces through the bends, or a Catmull-Rom spline through the ends and them. */
function throughBends(
  a: LineShape,
  b: LineShape,
  bends: readonly CanvasBend[],
  smooth: boolean
): LinePath {
  const sides = facing(a, b)
  const leave = (shape: LineShape, toward: LinePoint, side: Side): LinePoint => {
    const centre = centreOf(shape)
    const dx = toward.x - centre.x
    const dy = toward.y - centre.y
    return dx !== 0 || dy !== 0 ? outlineToward(shape, dx, dy) : middle(shape, side)
  }
  const start = leave(a, bends[0], sides.from)
  const end = leave(b, bends[bends.length - 1], sides.to)
  const points = [start, ...bends.map(({ x, y }) => ({ x, y })), end]
  if (!smooth) {
    const segments = points.slice(1).map((to) => ({ to }))
    return { start, end, segments, via: points.slice(1, -1) }
  }
  const segments = points.slice(1).map((to, i) => {
    const from = points[i]
    const before = points[i - 1] ?? from
    const after = points[i + 2] ?? to
    const c1 = { x: from.x + (to.x - before.x) / 6, y: from.y + (to.y - before.y) / 6 }
    const c2 = { x: to.x - (after.x - from.x) / 6, y: to.y - (after.y - from.y) / 6 }
    return { c1, c2, to }
  })
  // The first and last of these give the library the direction the heads point in.
  const via = segments.flatMap(({ c1, c2, to }) => [c1, c2, to]).slice(0, -1)
  return { start, end, segments, via }
}

type Axis = CanvasRun['axis']

/** The coordinate of `p` along a run of this axis. */
const along = (p: LinePoint, axis: Axis): number => (axis === 'h' ? p.x : p.y)

/** The point of a run at `at`, `distance` along it. */
const onRun = (axis: Axis, distance: number, at: number): LinePoint =>
  axis === 'h' ? { x: distance, y: at } : { x: at, y: distance }

/** Whether the run crosses the shape well enough to leave its outline there. */
function crosses(shape: LineShape, { axis, at }: CanvasRun): boolean {
  const low = axis === 'h' ? shape.y : shape.x
  const size = axis === 'h' ? shape.height : shape.width
  return at >= low + INSIDE && at <= low + size - INSIDE
}

/** Where a run that crosses the shape leaves its outline, on the side `sign` points to. */
function crossing(shape: LineShape, { axis, at }: CanvasRun, sign: 1 | -1): LinePoint {
  const centre = centreOf(shape)
  const halfAlong = (axis === 'h' ? shape.width : shape.height) / 2
  const halfAcross = (axis === 'h' ? shape.height : shape.width) / 2
  const off = Math.abs(at - (axis === 'h' ? centre.y : centre.x))
  const r = cornerRadius(shape)
  const round = off - (halfAcross - r)
  const reach =
    shape.outline === 'ellipse'
      ? halfAlong * Math.sqrt(1 - (off / halfAcross) ** 2)
      : shape.outline === 'diamond'
        ? halfAlong * (1 - off / halfAcross)
        : round > 0
          ? halfAlong - r + Math.sqrt(r * r - round * round)
          : halfAlong
  return onRun(axis, along(centre, axis) + sign * reach, at)
}

/** The side of the shape that a run missing it is nearer to, by the centre. */
function nearerSide(shape: LineShape, { axis, at }: CanvasRun): Side {
  const centre = centreOf(shape)
  if (axis === 'h') return at < centre.y ? 'top' : 'bottom'
  return at < centre.x ? 'left' : 'right'
}

interface Piece {
  to: LinePoint
  index: number | null
  slot: number
}

const near = (a: LinePoint, b: LinePoint): boolean => Math.hypot(a.x - b.x, a.y - b.y) < NEAR

const inLine = (a: LinePoint, b: LinePoint, c: LinePoint): boolean =>
  (Math.abs(a.x - b.x) < NEAR && Math.abs(b.x - c.x) < NEAR) ||
  (Math.abs(a.y - b.y) < NEAR && Math.abs(b.y - c.y) < NEAR)

/** The pieces with points that touch made one, and stretches on one line made one. */
function joined(start: LinePoint, pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = []
  for (const piece of pieces) {
    const last = out.at(-1)
    const at = last?.to ?? start
    if (near(at, piece.to)) continue
    const before = out.at(-2)?.to ?? start
    if (!last || !inLine(before, at, piece.to)) {
      out.push({ ...piece })
      continue
    }
    // The stretch keeps the entry of the list, whichever half had it.
    if (last.index === null) {
      last.index = piece.index
      last.slot = piece.slot
    }
    last.to = piece.to
    if (near(before, last.to)) out.pop()
  }
  return out
}

/** The level and upright stretches from `start` through `pieces`. */
const drawnRuns = (start: LinePoint, pieces: readonly Piece[]): DrawnRun[] =>
  pieces.map(({ to, index, slot }, i) => {
    const from = pieces[i - 1]?.to ?? start
    return { axis: Math.abs(from.y - to.y) < NEAR ? 'h' : 'v', from, to, index, slot }
  })

/** A cornered path through the runs of the list, from the first shape to the second. */
function throughRuns(a: LineShape, b: LineShape, runs: readonly CanvasRun[]): LinePath {
  const first = runs[0]
  const last = runs[runs.length - 1]
  /** Where the next run across run `i` lies, or the centre of the second shape. */
  const across = (i: number, axis: Axis): number =>
    runs.find((run, j) => j > i && run.axis !== axis)?.at ?? along(centreOf(b), axis)

  const pieces: Piece[] = []
  let start: LinePoint
  if (crosses(a, first)) {
    const ahead = across(0, first.axis) >= along(centreOf(a), first.axis)
    start = crossing(a, first, ahead ? 1 : -1)
  } else {
    start = middle(a, nearerSide(a, first))
    const foot = onRun(first.axis, along(centreOf(a), first.axis), first.at)
    pieces.push({ to: foot, index: null, slot: 0 })
  }
  let at = pieces[0]?.to ?? start

  const add = (to: LinePoint, index: number | null, slot: number): void => {
    pieces.push({ to, index, slot })
    at = to
  }
  runs.forEach((run, i) => {
    const next = runs[i + 1]
    if (next && next.axis !== run.axis) {
      add(onRun(run.axis, next.at, run.at), i, i)
    } else if (next) {
      // Two runs the same way are joined halfway by one across them.
      const join = (along(at, run.axis) + across(i + 1, run.axis)) / 2
      add(onRun(run.axis, join, run.at), i, i)
      add(onRun(run.axis, join, next.at), null, i + 1)
    }
  })

  const lastIndex = runs.length - 1
  if (crosses(b, last)) {
    const ahead = along(at, last.axis) >= along(centreOf(b), last.axis)
    add(crossing(b, last, ahead ? 1 : -1), lastIndex, lastIndex)
  } else {
    add(onRun(last.axis, along(centreOf(b), last.axis), last.at), lastIndex, lastIndex)
    add(middle(b, nearerSide(b, last)), null, runs.length)
  }

  const kept = joined(start, pieces)
  const points = [start, ...kept.map((piece) => piece.to)]
  if (points.length === 1) points.push(at)
  return { ...rounded(points), runs: drawnRuns(start, kept) }
}

/** Whether `canvas-line.ts` draws the arrow: else Harnu routes it. */
export const drawsPath = ({ line, bends, runs }: LineShaping): boolean =>
  line !== 'auto' || !!bends?.length || !!runs?.length

/** The path of an arrow from shape `a` to shape `b` that was given a line, bends or runs. */
export function arrowLine(a: LineShape, b: LineShape, shaping: LineShaping): LinePath {
  const from = centreOf(a)
  const to = centreOf(b)
  const length = Math.hypot(to.x - from.x, to.y - from.y)
  const heading = length
    ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length }
    : OUT[facing(a, b).from]
  return { ...shaped(a, b, shaping), heading }
}

/** The table of S-6: the first row that fits wins, and what it does not use is ignored. */
function shaped(a: LineShape, b: LineShape, { line, bends, runs }: LineShaping): LinePath {
  if (runs?.length && (line === 'elbow' || (line === 'auto' && !bends?.length))) {
    return throughRuns(a, b, runs)
  }
  if (bends?.length && line !== 'elbow') return throughBends(a, b, bends, line !== 'straight')
  if (line === 'straight') return straight(a, b)
  return line === 'curve' ? curve(a, b) : elbow(a, b)
}

const dot = (a: LinePoint, b: LinePoint): number => a.x * b.x + a.y * b.y
const minus = (a: LinePoint, b: LinePoint): LinePoint => ({ x: a.x - b.x, y: a.y - b.y })
const plus = (p: LinePoint, direction: LinePoint, distance: number): LinePoint => ({
  x: p.x + direction.x * distance,
  y: p.y + direction.y * distance
})

/** The direction from `a` to `b`, or `other` where they are one point. */
function direction(a: LinePoint, b: LinePoint, other: LinePoint): LinePoint {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  return length ? { x: (b.x - a.x) / length, y: (b.y - a.y) / length } : other
}

/** The two ends to draw from: the ones asked for, unless they would turn an end piece round. */
function keptEnds(path: LinePath, from: LinePoint, to: LinePoint): [LinePoint, LinePoint] {
  const first = path.segments[0]
  const last = path.segments[path.segments.length - 1]
  const heading = path.heading ?? { x: 1, y: 0 }
  const afterStart = first.c1 ?? first.to
  const beforeEnd = last.c2 ?? path.segments[path.segments.length - 2]?.to ?? path.start
  const out = direction(path.start, afterStart, heading)
  const into = direction(beforeEnd, path.end, heading)
  // One straight piece: its two shortened ends can pass one another.
  if (path.segments.length === 1 && !first.c1) {
    if (dot(minus(to, from), out) > 0) return [from, to]
    const mid = plus(path.start, minus(path.end, path.start), 0.5)
    return [plus(mid, out, -SLIVER / 2), plus(mid, out, SLIVER / 2)]
  }
  return [
    dot(minus(afterStart, from), out) > 0 ? from : plus(afterStart, out, -SLIVER),
    dot(minus(to, beforeEnd), into) > 0 ? to : plus(beforeEnd, into, SLIVER)
  ]
}

/**
 * The path data of `path`. `from` and `to` stand in for its two ends: the board stops the line a
 * little short of the outline, under a head.
 */
export function linePathData(
  path: LinePath,
  from: LinePoint = path.start,
  to: LinePoint = path.end
): string {
  const [head, tail] = keptEnds(path, from, to)
  const at = (p: LinePoint): string => `${p.x} ${p.y}`
  const pieces = path.segments.map((segment, i) => {
    const end = at(i === path.segments.length - 1 ? tail : segment.to)
    return segment.c1 && segment.c2 ? `C ${at(segment.c1)} ${at(segment.c2)} ${end}` : `L ${end}`
  })
  return [`M ${at(head)}`, ...pieces].join(' ')
}

/** `path` as points close enough together to measure a length along it. */
export function linePoints(path: LinePath): LinePoint[] {
  const out = [path.start]
  for (const { c1, c2, to } of path.segments) {
    const from = out[out.length - 1]
    if (!c1 || !c2) {
      out.push(to)
      continue
    }
    for (let i = 1; i <= STEPS; i++) {
      const t = i / STEPS
      const s = 1 - t
      const mix = (a: number, b: number, c: number, d: number): number =>
        s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d
      out.push({ x: mix(from.x, c1.x, c2.x, to.x), y: mix(from.y, c1.y, c2.y, to.y) })
    }
  }
  return out
}
