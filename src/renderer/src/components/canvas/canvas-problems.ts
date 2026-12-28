/**
 * What is wrong with a board, from its measured geometry (canvas map S-4).
 *
 * Pure: `canvas-measure.ts` reads the boxes, the drawn paths and the drawn texts from a graph, and
 * everything here works on those numbers, in board units. The thresholds are the spec's
 * (`docs/specs/2026-12-22-canvas-map/spec.md`, S-4).
 */

import { loopArrows } from '../../../../main/canvas-layout'
import { rowsOf, type Point, type RouteBox } from './canvas-route'

export type ProblemKind =
  | 'label-cut'
  | 'overlap'
  | 'text-collision'
  | 'arrow-crosses-node'
  | 'stranger-in-frame'
  | 'shared-end'
  | 'arrows-overlap'
  | 'arrow-crosses-label'
  | 'backwards'
  | 'small-text'

export interface CanvasProblem {
  kind: ProblemKind
  ids: string[]
}

export interface MeasuredNode {
  id: string
  box: RouteBox
  /** Present on a frame only: the ids it names. */
  around?: readonly string[]
  /** Its label was drawn with an ellipsis. */
  cut?: boolean
}

export interface MeasuredArrow {
  id: string
  source: string
  target: string
  /** Along the drawn path, start to end, a few units apart. */
  points: Point[]
}

export interface MeasuredText {
  /** The node or arrow it belongs to. */
  owner: string
  box: RouteBox
  /** No shape around it: a `text` node, an image caption, an arrow's pill. */
  loose: boolean
}

export interface BoardGeometry {
  layout: 'rows' | 'down'
  /** In file order, frames included. */
  nodes: MeasuredNode[]
  /** In file order. */
  arrows: MeasuredArrow[]
  texts: MeasuredText[]
}

const OVERLAP = 1
const INSIDE = 1
const HEAD_TO_TAIL = 8
const ALONGSIDE = 2.5
const ALONGSIDE_FOR = 24
const ALONGSIDE_SINE = Math.sin((11 * Math.PI) / 180)

const right = (b: RouteBox): number => b.x + b.width
const bottom = (b: RouteBox): number => b.y + b.height

/** Whether two rectangles share more than 1px in both directions. */
function shares(a: RouteBox, b: RouteBox): boolean {
  return (
    Math.min(right(a), right(b)) - Math.max(a.x, b.x) > OVERLAP &&
    Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > OVERLAP
  )
}

/** Liang–Barsky: whether a segment has any length inside the rectangle. */
function segmentEnters(a: Point, b: Point, box: RouteBox): boolean {
  const dx = b.x - a.x
  const dy = b.y - a.y
  let from = 0
  let to = 1
  for (const [p, q] of [
    [-dx, a.x - box.x],
    [dx, right(box) - a.x],
    [-dy, a.y - box.y],
    [dy, bottom(box) - a.y]
  ]) {
    if (p === 0) {
      if (q <= 0) return false
      continue
    }
    if (p < 0) from = Math.max(from, q / p)
    else to = Math.min(to, q / p)
    if (from >= to) return false
  }
  return true
}

/** Whether a path goes more than 1px into a box. */
function passesInside(points: readonly Point[], box: RouteBox): boolean {
  const inner = {
    x: box.x + INSIDE,
    y: box.y + INSIDE,
    width: box.width - 2 * INSIDE,
    height: box.height - 2 * INSIDE
  }
  if (inner.width <= 0 || inner.height <= 0) return false
  return points.some((p, i) => i > 0 && segmentEnters(points[i - 1], p, inner))
}

/** The unit vector from `a` to `b`, or nothing when they are one point. */
function direction(a: Point, b: Point): Point | null {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  return length === 0 ? null : { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const squared = dx * dx + dy * dy
  const t =
    squared === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / squared))
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

function bounds(points: readonly Point[]): RouteBox {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

const near = (a: RouteBox, b: RouteBox, by: number): boolean =>
  a.x <= right(b) + by && b.x <= right(a) + by && a.y <= bottom(b) + by && b.y <= bottom(a) + by

/** The longest unbroken stretch of `a` that runs beside `b`, either way, within 2.5px and 11°. */
function alongside(a: readonly Point[], b: readonly Point[]): number {
  const segments = b.slice(1).flatMap((end, i) => {
    const way = direction(b[i], end)
    return way ? [{ start: b[i], end, way }] : []
  })
  let longest = 0
  let run = 0
  let previous: Point | null = null
  a.forEach((p, i) => {
    const way = direction(a[Math.max(0, i - 1)], a[Math.min(a.length - 1, i + 1)])
    const beside =
      way !== null &&
      segments.some(
        (s) =>
          Math.abs(way.x * s.way.y - way.y * s.way.x) <= ALONGSIDE_SINE &&
          distanceToSegment(p, s.start, s.end) <= ALONGSIDE
      )
    if (!beside) {
      run = 0
      previous = null
      return
    }
    if (previous) run += Math.hypot(p.x - previous.x, p.y - previous.y)
    previous = p
    longest = Math.max(longest, run)
  })
  return longest
}

function arrowPairs(arrows: readonly MeasuredArrow[]): CanvasProblem[] {
  const out: CanvasProblem[] = []
  const drawn = arrows
    .filter((a) => a.points.length > 1)
    .map((a) => ({ ...a, in: bounds(a.points) }))
  for (let i = 0; i < drawn.length; i++) {
    for (let j = i + 1; j < drawn.length; j++) {
      const a = drawn[i]
      const b = drawn[j]
      if (!near(a.in, b.in, HEAD_TO_TAIL)) continue
      const lands = (head: MeasuredArrow, tail: MeasuredArrow): boolean => {
        const end = head.points[head.points.length - 1]
        return Math.hypot(end.x - tail.points[0].x, end.y - tail.points[0].y) <= HEAD_TO_TAIL
      }
      if (lands(a, b)) out.push({ kind: 'shared-end', ids: [a.id, b.id] })
      else if (lands(b, a)) out.push({ kind: 'shared-end', ids: [b.id, a.id] })
      if (a.source === b.source || a.target === b.target) continue
      if (alongside(a.points, b.points) > ALONGSIDE_FOR) {
        out.push({ kind: 'arrows-overlap', ids: [a.id, b.id] })
      }
    }
  }
  return out
}

/** Arrows that read against the board: right to left in a row, or upwards on a `down` board. */
function backwards(geometry: BoardGeometry): CanvasProblem[] {
  const nodes = geometry.nodes.filter((n) => !n.around)
  const box = new Map(nodes.map((n) => [n.id, n.box]))
  const arrows = geometry.arrows.filter((a) => box.has(a.source) && box.has(a.target))
  const loops = loopArrows(
    nodes.map((n) => n.id),
    arrows
  )
  const rows = rowsOf(nodes.map((n) => ({ id: n.id, shape: '', ...n.box })))
  // A step whose every way out goes back into the flow (a retry) may sit behind its source.
  const excused = (a: MeasuredArrow): boolean => {
    if (loops.has(a)) return true
    const out = arrows.filter((b) => b.source === a.target)
    return out.length > 0 && out.every((b) => loops.has(b))
  }
  return arrows
    .filter((a) => {
      const source = box.get(a.source)!
      const target = box.get(a.target)!
      // A `down` board never wraps, so anything above is a step back; a `rows` board reads each
      // row left to right, and the next row is a line break.
      const behind =
        geometry.layout === 'down'
          ? bottom(target) <= source.y
          : right(target) <= source.x && rows.get(a.source) === rows.get(a.target)
      return behind && !excused(a)
    })
    .map((a) => ({ kind: 'backwards', ids: [a.id] }))
}

/** Every problem of a board but `small-text`, which belongs to a picture and not to the board. */
export function boardProblems(geometry: BoardGeometry): CanvasProblem[] {
  const nodes = geometry.nodes.filter((n) => !n.around)
  const frames = geometry.nodes.filter((n) => n.around)
  const out: CanvasProblem[] = []

  for (const n of geometry.nodes) if (n.cut) out.push({ kind: 'label-cut', ids: [n.id] })

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (shares(nodes[i].box, nodes[j].box)) {
        out.push({ kind: 'overlap', ids: [nodes[i].id, nodes[j].id] })
      }
    }
  }

  const loose = geometry.texts.filter((t) => t.loose)
  loose.forEach((text, i) => {
    for (const n of nodes) {
      if (n.id !== text.owner && shares(text.box, n.box)) {
        out.push({ kind: 'text-collision', ids: [text.owner, n.id] })
      }
    }
    for (const other of loose.slice(i + 1)) {
      if (other.owner !== text.owner && shares(text.box, other.box)) {
        out.push({ kind: 'text-collision', ids: [text.owner, other.owner] })
      }
    }
  })

  for (const arrow of geometry.arrows) {
    for (const n of nodes) {
      if (n.id !== arrow.source && n.id !== arrow.target && passesInside(arrow.points, n.box)) {
        out.push({ kind: 'arrow-crosses-node', ids: [arrow.id, n.id] })
      }
    }
    for (const text of geometry.texts) {
      if (text.owner !== arrow.id && passesInside(arrow.points, text.box)) {
        out.push({ kind: 'arrow-crosses-label', ids: [arrow.id, text.owner] })
      }
    }
  }

  for (const frame of frames) {
    for (const n of nodes) {
      if (!frame.around!.includes(n.id) && shares(frame.box, n.box)) {
        out.push({ kind: 'stranger-in-frame', ids: [frame.id, n.id] })
      }
    }
  }

  out.push(...arrowPairs(geometry.arrows), ...backwards(geometry))

  // Two texts of one owner would name the same pair twice.
  const seen = new Set<string>()
  return out.filter((p) => {
    const key = `${p.kind} ${p.ids.join(' ')}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** The nodes `ids` stands for: an arrow's id stands for its two ends. */
export function nodesOf(geometry: BoardGeometry, ids: readonly string[]): Set<string> {
  const arrows = new Map(geometry.arrows.map((a) => [a.id, a]))
  return new Set(
    ids.flatMap((id) => {
      const arrow = arrows.get(id)
      return arrow ? [arrow.source, arrow.target] : [id]
    })
  )
}

/**
 * The cells an export of `ids` draws: those nodes (an arrow's id stands for its two ends, a
 * frame's for itself and what it is around) and the arrows between them.
 */
export function cellsShownFor(geometry: BoardGeometry, ids: readonly string[]): Set<string> {
  const shown = nodesOf(geometry, ids)
  for (const node of geometry.nodes) {
    if (node.around && shown.has(node.id)) for (const id of node.around) shown.add(id)
  }
  for (const arrow of geometry.arrows) {
    if (shown.has(arrow.source) && shown.has(arrow.target)) shown.add(arrow.id)
  }
  return shown
}

/** The problems that name at least one node of `ids`, directly or as an arrow's end. */
export function problemsForIds(
  problems: readonly CanvasProblem[],
  geometry: BoardGeometry,
  ids: readonly string[]
): CanvasProblem[] {
  const wanted = nodesOf(geometry, ids)
  return problems.filter((p) => [...nodesOf(geometry, p.ids)].some((id) => wanted.has(id)))
}

// ── The area a picture covers ─────────────────────────────────────────────────

const MARGIN = 24
/** A session's picture: small enough to hand a model. */
const LONGEST = 1568
/** An exported image: sharp, and only smaller when a side would pass this. */
const EXPORT_LONGEST = 8192
const MAX_SCALE = 2

export interface PictureFrame extends RouteBox {
  /** Image pixels per board unit. */
  scale: number
  pixels: { width: number; height: number }
}

/** `area` with 24 units around it, at most 2 image pixels per unit and `longest` pixels a side. */
function frameOf(area: RouteBox, longest: number): PictureFrame {
  const width = area.width + 2 * MARGIN
  const height = area.height + 2 * MARGIN
  const scale = Math.min(MAX_SCALE, longest / Math.max(width, height))
  return {
    x: area.x - MARGIN,
    y: area.y - MARGIN,
    width,
    height,
    // Rounded here, so the `scale` that is answered and `small-text` are one judgement.
    scale: Math.round(scale * 100) / 100,
    pixels: {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale))
    }
  }
}

/** The area and size of the picture a session gets. */
export const pictureFrame = (area: RouteBox): PictureFrame => frameOf(area, LONGEST)

/** The area and size of an image the operator or a session exports. */
export const exportFrame = (area: RouteBox): PictureFrame => frameOf(area, EXPORT_LONGEST)
