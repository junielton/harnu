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
