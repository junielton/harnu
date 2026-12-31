/**
 * The lines an arrow can be given instead of Harnu's (arrows spec, S-5; `design.md` §6 "Arrow
 * lines"): two outlines and a line in, the path out. Pure, in board units, with no DOM and no
 * library in it. The board draws the path, and the picture, `problems`, the PNG and the SVG read
 * what was drawn.
 */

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
}

/** What shapes a path. */
export interface LineShaping {
  line: LineKind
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
}

export const LINE_KINDS: readonly LineKind[] = ['straight', 'curve', 'elbow']

/** How far a control point of a curve stands out of its side, at least. */
const REACH = 24
/** How round the turns of an elbow are. */
const TURN = 12
/** Samples per cubic when a length along the path is measured. */
const STEPS = 16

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
  const u = Math.abs(dx) / (shape.width / 2)
  const v = Math.abs(dy) / (shape.height / 2)
  const reach =
    shape.outline === 'ellipse'
      ? Math.hypot(u, v)
      : shape.outline === 'diamond'
        ? u + v
        : Math.max(u, v)
  return { x: centre.x + dx / reach, y: centre.y + dy / reach }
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
function turnsOnly(points: readonly LinePoint[]): LinePoint[] {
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
function rounded(points: readonly LinePoint[]): LinePath {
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
  const points = turnsOnly([start, ...turns, end])
  return rounded(points.length > 1 ? points : [start, end])
}

/** The path of an arrow from shape `a` to shape `b` that was given a line. */
export function arrowLine(a: LineShape, b: LineShape, shaping: LineShaping): LinePath {
  if (shaping.line === 'straight') return straight(a, b)
  return shaping.line === 'curve' ? curve(a, b) : elbow(a, b)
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
  const at = (p: LinePoint): string => `${p.x} ${p.y}`
  const pieces = path.segments.map((segment, i) => {
    const end = at(i === path.segments.length - 1 ? to : segment.to)
    return segment.c1 && segment.c2 ? `C ${at(segment.c1)} ${at(segment.c2)} ${end}` : `L ${end}`
  })
  return [`M ${at(from)}`, ...pieces].join(' ')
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
