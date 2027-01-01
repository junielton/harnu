// Small pure values the canvas gestures share. Which shape takes an arrow's end is decided
// in `canvas-aim.ts`.

/** An edge's two ends, by node id. */
export interface EdgeEnds {
  source: string
  target: string
}

/** Is a client point inside a client rect (edges included)? */
export function pointInRect(
  p: { x: number; y: number },
  r: { left: number; top: number; right: number; bottom: number }
): boolean {
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom
}

/** A piece of a drawn line, as X6's path holds it: `M`, `L`, `C` or `Z`. */
export interface PathSegment {
  type: string
  start?: { x: number; y: number } | null
  controlPoint1?: { x: number; y: number }
  controlPoint2?: { x: number; y: number }
  end: { x: number; y: number }
}

type Cubic = [Point, Point, Point, Point]
type Point = { x: number; y: number }

/** How far the points of a curve may be from the curve, in board units. */
const FLAT = 0.1
/** A curve is halved at most this many times, whatever its size. */
const DEEPEST = 16

/** How far `p` is from the piece `a`–`b`. */
function fromPiece(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const square = dx * dx + dy * dy
  const t =
    square === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / square))
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t)
}

const half = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** Add the points of `curve` to `points`, its start left out. */
function flatten([a, b, c, d]: Cubic, points: Point[], depth: number): void {
  // A curve stays inside its control points, so with both near the chord it is the chord.
  if (depth >= DEEPEST || (fromPiece(b, a, d) <= FLAT && fromPiece(c, a, d) <= FLAT)) {
    points.push(d)
    return
  }
  const [ab, bc, cd] = [half(a, b), half(b, c), half(c, d)]
  const [abc, bcd] = [half(ab, bc), half(bc, cd)]
  const middle = half(abc, bcd)
  flatten([a, ab, abc, middle], points, depth + 1)
  flatten([middle, bcd, cd, d], points, depth + 1)
}

/**
 * Points along a drawn line, near enough to it to measure by. X6's own `toPoints` halves a curve
 * only while its middle is off the chord, so it gives a symmetric S as its two ends.
 */
export function pathPoints(segments: readonly PathSegment[]): Point[] {
  const points: Point[] = []
  for (const segment of segments) {
    const { type, controlPoint1, controlPoint2, end } = segment
    const to = { x: end.x, y: end.y }
    // Only a curve's start is read: X6 throws on the start of a move.
    const start = type === 'C' ? segment.start : null
    if (start && controlPoint1 && controlPoint2) {
      flatten([{ x: start.x, y: start.y }, controlPoint1, controlPoint2, to], points, 0)
    } else points.push(to)
  }
  return points
}

/**
 * The point of a polyline nearest to `p`, and how far along the line it is as a share of its
 * whole length; `null` for no line. X6's own ratio is off on a curve.
 */
export function nearestOnLine(
  line: readonly { x: number; y: number }[],
  p: { x: number; y: number }
): { x: number; y: number; share: number } | null {
  if (line.length === 0) return null
  let best = { x: line[0].x, y: line[0].y, along: 0 }
  let off = Math.hypot(p.x - best.x, p.y - best.y)
  let total = 0
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]
    const dx = line[i].x - a.x
    const dy = line[i].y - a.y
    const length = Math.hypot(dx, dy)
    if (length === 0) continue
    const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (length * length)))
    const x = a.x + dx * t
    const y = a.y + dy * t
    const away = Math.hypot(p.x - x, p.y - y)
    if (away < off) {
      off = away
      best = { x, y, along: total + length * t }
    }
    total += length
  }
  return { x: best.x, y: best.y, share: total === 0 ? 0 : best.along / total }
}
