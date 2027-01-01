/**
 * Next step from the keyboard (design.md §6, "Diagram pane"): where the ghosts go, what the new
 * shape is, how a frame grows to hold it and how far the board scrolls to show it. Plain
 * geometry in board units (screen pixels for the scroll), with no graph in it; the gesture is in
 * `useCanvasNextStep.ts`.
 */
import { arrowLine, type LinePoint } from './canvas-line'
import type { DrawnRect } from './canvas-edit'

export type Direction = 'up' | 'down' | 'left' | 'right'

interface Size {
  width: number
  height: number
}

/** From the shape to its next step, in the direction of travel. */
const NEXT_GAP = 96
/** Between the ghosts of a row, and what a row steps out by on top of its own size. */
const GHOST_GAP = 40
/** A ghost this near a shape is in its way. */
const GHOST_CLEAR = 8
const MAX_STEPS = 12
export const MAX_GHOSTS = 6

/** The new shape from a diamond, a text, an image or a card. */
const PLAIN_BOX = { width: 160, height: 56 }

const DIRECTIONS: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right'
}

export const directionOf = (key: string): Direction | null => DIRECTIONS[key] ?? null

/** The kind and size of the shape made from one of `kind`: a box and an ellipse repeat. */
export function nextShape(kind: string, size: Size): Size & { shape: 'box' | 'ellipse' } {
  if (kind === 'box' || kind === 'ellipse') {
    return { shape: kind, width: size.width, height: size.height }
  }
  return { shape: 'box', ...PLAIN_BOX }
}

/** Nearer than {@link GHOST_CLEAR}: off a corner, by the straight distance between the two. */
const inTheWay = (a: DrawnRect, b: DrawnRect): boolean =>
  Math.hypot(
    Math.max(a.x - b.x - b.width, b.x - a.x - a.width, 0),
    Math.max(a.y - b.y - b.height, b.y - a.y - a.height, 0)
  ) <= GHOST_CLEAR

/** A row of `count` ghosts, `out` board units past its first place. */
function row(
  from: DrawnRect,
  size: Size,
  direction: Direction,
  count: number,
  out: number
): DrawnRect[] {
  const sideways = direction === 'left' || direction === 'right'
  const each = sideways ? size.height : size.width
  const start =
    (sideways ? from.y + from.height / 2 : from.x + from.width / 2) -
    (count * each + (count - 1) * GHOST_GAP) / 2
  const travel = NEXT_GAP + out
  const across = {
    left: from.x - travel - size.width,
    right: from.x + from.width + travel,
    up: from.y - travel - size.height,
    down: from.y + from.height + travel
  }[direction]
  return Array.from({ length: count }, (_, i): DrawnRect => {
    const along = start + i * (each + GHOST_GAP)
    // Whole units, as the shapes are made: what is shown is what is kept clear.
    return {
      x: Math.round(sideways ? across : along),
      y: Math.round(sideways ? along : across),
      width: size.width,
      height: size.height
    }
  })
}

/**
 * The places of `count` ghosts of `size` next to `from`, clear of every one of `shapes` (the
 * others: no frame, and not `from`). The row steps out as one; `null` when no step has room.
 */
export function ghostPlaces(
  from: DrawnRect,
  size: Size,
  direction: Direction,
  count: number,
  shapes: readonly DrawnRect[]
): DrawnRect[] | null {
  const depth = direction === 'left' || direction === 'right' ? size.width : size.height
  for (let step = 0; step <= MAX_STEPS; step++) {
    const places = row(from, size, direction, count, step * (depth + GHOST_GAP))
    if (!places.some((place) => shapes.some((shape) => inTheWay(place, shape)))) return places
  }
  return null
}

/** `frame` grown to hold `nodes` with the margins around them; it never shrinks. */
export function grownFrame(
  frame: DrawnRect,
  nodes: readonly DrawnRect[],
  margin: number,
  marginTop: number
): DrawnRect {
  const x = Math.min(frame.x, ...nodes.map((n) => n.x - margin))
  const y = Math.min(frame.y, ...nodes.map((n) => n.y - marginTop))
  const right = Math.max(frame.x + frame.width, ...nodes.map((n) => n.x + n.width + margin))
  const bottom = Math.max(frame.y + frame.height, ...nodes.map((n) => n.y + n.height + margin))
  return { x, y, width: right - x, height: bottom - y }
}

/** Whether the level or upright piece from `a` to `b` goes into the box; running along it does not. */
const crosses = (a: LinePoint, b: LinePoint, box: DrawnRect): boolean =>
  Math.max(a.x, b.x) > box.x &&
  Math.min(a.x, b.x) < box.x + box.width &&
  Math.max(a.y, b.y) > box.y &&
  Math.min(a.y, b.y) < box.y + box.height

/**
 * Whether the arrow to a step on the left takes the elbow line: out of the left side of `from`,
 * into the right side of `to`, across none of `shapes`. Any other is left to the router.
 */
export function takesElbow(from: DrawnRect, to: DrawnRect, shapes: readonly DrawnRect[]): boolean {
  const { start, via, end } = arrowLine(
    { ...from, outline: 'rect' },
    { ...to, outline: 'rect' },
    { line: 'elbow' }
  )
  if (Math.abs(start.x - from.x) > 0.5 || Math.abs(end.x - to.x - to.width) > 0.5) return false
  const points = [start, ...via, end]
  return !points.slice(1).some((b, i) => shapes.some((box) => crosses(points[i], b, box)))
}

/** How far `at..at+length` moves to lie inside `0..size`, `margin` from its ends. */
const into = (at: number, length: number, size: number, margin: number): number => {
  if (at < margin) return margin - at
  const over = at + length + margin - size
  return over > 0 ? -Math.min(over, at - margin) : 0
}

const overlap = (a: DrawnRect, b: DrawnRect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/**
 * How far the board moves, in screen pixels, to show `rect`: none when it lies in the view and
 * under none of the controls that float on it, and no further than that takes.
 */
export function shiftToShow(
  rect: DrawnRect,
  view: Size,
  covers: readonly DrawnRect[],
  margin: number
): { x: number; y: number } {
  const shift = {
    x: into(rect.x, rect.width, view.width, margin),
    y: into(rect.y, rect.height, view.height, margin)
  }
  for (const cover of covers) {
    const at = { ...rect, x: rect.x + shift.x, y: rect.y + shift.y }
    if (!overlap(at, cover)) continue
    // Out past one side of the control: the nearest that stays in the view.
    const ways = [
      { x: cover.x + cover.width + margin - at.x, y: 0 },
      { x: cover.x - margin - at.width - at.x, y: 0 },
      { x: 0, y: cover.y + cover.height + margin - at.y },
      { x: 0, y: cover.y - margin - at.height - at.y }
    ]
      .filter(
        (way) =>
          into(at.x + way.x, at.width, view.width, 0) === 0 &&
          into(at.y + way.y, at.height, view.height, 0) === 0
      )
      .sort((a, b) => Math.abs(a.x + a.y) - Math.abs(b.x + b.y))
    if (ways.length === 0) continue
    shift.x += ways[0].x
    shift.y += ways[0].y
  }
  return shift
}
