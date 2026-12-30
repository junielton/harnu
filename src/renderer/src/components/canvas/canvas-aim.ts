// Which shape takes an end of an arrow (arrows spec, S-2): one set of rules for moving an end
// and for drawing a new arrow. Pure, in whatever unit the caller's points and boxes share; the
// pane passes board units and divides the screen distances by the zoom.

import type { ArrowEnd } from './canvas-press'
import type { EdgeEnds } from './canvas-arrow'

/** How far outside its drawn outline a shape still takes an end, in screen pixels. */
export const AIM_REACH = 24
/** How near the middle of a side the aim dot shows, in screen pixels. */
export const AIM_SIDE_REACH = 14

interface Point {
  x: number
  y: number
}

interface Box extends Point {
  width: number
  height: number
}

export interface AimShape extends Box {
  id: string
  outline: 'rect' | 'ellipse' | 'diamond'
  /** Stacking order; on a tie the later shape of the list is drawn above. */
  z: number
}

/** Sides of an ellipse's outline when measured: at any board size the error is under 1px. */
const ELLIPSE_STEPS = 64

function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t =
    length === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

const toOutline = (p: Point, corners: Point[]): number =>
  Math.min(...corners.map((c, i) => toSegment(p, c, corners[(i + 1) % corners.length])))

/** Whether `p` is inside the drawn outline of a shape, and how far it is from it either way. */
function measure(shape: AimShape, p: Point): { inside: boolean; distance: number } {
  const rx = shape.width / 2
  const ry = shape.height / 2
  const cx = shape.x + rx
  const cy = shape.y + ry
  if (shape.outline === 'rect') {
    const dx = Math.abs(p.x - cx) - rx
    const dy = Math.abs(p.y - cy) - ry
    return dx <= 0 && dy <= 0
      ? { inside: true, distance: Math.min(-dx, -dy) }
      : { inside: false, distance: Math.hypot(Math.max(0, dx), Math.max(0, dy)) }
  }
  const u = Math.abs(p.x - cx) / (rx || 1)
  const v = Math.abs(p.y - cy) / (ry || 1)
  if (shape.outline === 'diamond') {
    const corners = [
      { x: cx, y: shape.y },
      { x: shape.x + shape.width, y: cy },
      { x: cx, y: shape.y + shape.height },
      { x: shape.x, y: cy }
    ]
    return { inside: u + v <= 1, distance: toOutline(p, corners) }
  }
  const curve = Array.from({ length: ELLIPSE_STEPS }, (_, i) => {
    const angle = (i / ELLIPSE_STEPS) * Math.PI * 2
    return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) }
  })
  return { inside: u * u + v * v <= 1, distance: toOutline(p, curve) }
}

/** Distance from `p` to the drawn outline of a shape; 0 anywhere inside it. */
export function outlineDistance(shape: AimShape, p: Point): number {
  const { inside, distance } = measure(shape, p)
  return inside ? 0 : distance
}

/** How far inside the drawn outline of a shape `p` is; 0 anywhere outside it. */
export function outlineDepth(shape: AimShape, p: Point): number {
  const { inside, distance } = measure(shape, p)
  return inside ? distance : 0
}

/**
 * The shape that takes an end dropped at `p`. The shape under the pointer decides alone, even
 * when it refuses; otherwise the nearest one within `reach` that accepts.
 */
export function aimAt(
  p: Point,
  shapes: readonly AimShape[],
  refuses: (id: string) => boolean,
  reach: number
): string | null {
  let under: AimShape | null = null
  let near: { shape: AimShape; distance: number } | null = null
  for (const shape of shapes) {
    const distance = outlineDistance(shape, p)
    if (distance === 0) {
      if (!under || shape.z >= under.z) under = shape
    } else if (distance <= reach && !refuses(shape.id)) {
      const closer = !near || distance < near.distance
      if (closer || (distance === near!.distance && shape.z >= near!.shape.z)) {
        near = { shape, distance }
      }
    }
  }
  if (under) return refuses(under.id) ? null : under.id
  return near ? near.shape.id : null
}

/** The middle of the side of `box` within `reach` of `p`, or `null`. */
export function aimSide(p: Point, box: Box, reach: number): Point | null {
  const middles = [
    { x: box.x + box.width / 2, y: box.y },
    { x: box.x + box.width, y: box.y + box.height / 2 },
    { x: box.x + box.width / 2, y: box.y + box.height },
    { x: box.x, y: box.y + box.height / 2 }
  ]
  const distance = (m: Point): number => Math.hypot(p.x - m.x, p.y - m.y)
  const nearest = middles.sort((a, b) => distance(a) - distance(b))[0]
  return distance(nearest) <= reach ? nearest : null
}

/**
 * Whether `candidate` refuses to take end `end` of `arrow`: the shape at the other end, or one
 * that would repeat an arrow going the same way. `others` are every other arrow of the board.
 */
export function refusesEnd(
  candidate: string,
  end: ArrowEnd,
  arrow: EdgeEnds,
  others: readonly EdgeEnds[]
): boolean {
  const next = { ...arrow, [end]: candidate }
  if (next.source === next.target) return true
  return others.some((e) => e.source === next.source && e.target === next.target)
}
