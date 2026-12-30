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
