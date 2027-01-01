/**
 * Next step from the keyboard (design.md §6, "Diagram pane"): where the ghosts go, what the new
 * shape is, how a frame grows to hold it and how far the board scrolls to show it. Plain
 * geometry in board units (screen pixels for the scroll), with no graph in it; the gesture is in
 * `useCanvasNextStep.ts`.
 */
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
function row(from: DrawnRect, size: Size, direction: Direction, count: number, out: number) {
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
