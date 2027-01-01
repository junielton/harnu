/**
 * A step in the middle of an arrow (`design.md` §6 "Editing arrows by hand"): which arrow is lit
 * under a dragged shape, what a release on it writes, and what a deletion of such a step writes.
 */
import type { CanvasEdge } from '../../../../main/canvas-core'
import { mergeCanvasPath } from '../../../../main/canvas-path'
import { nearestOnLine, pathPoints, type PathSegment } from './canvas-arrow'
import { FRAME_SHAPE } from './canvas-cells'
import { mergeCanvasStyle, type CanvasStyleValue } from './canvas-style'
import type { CanvasTool } from './canvas-tools'

/** How near the pointer has to be to a line, in screen pixels, for the line to light. */
export const LIT_WITHIN = 8

/**
 * Could the pressed shape become the middle step of an arrow? It must be the only thing that
 * moves: with more than one thing selected and the shape among them, they all do.
 */
export function takesStep(facts: {
  tool: CanvasTool
  frame: boolean
  /** How many arrows the shape has, coming in or going out. */
  arrows: number
  selected: boolean
  /** How many things are selected on the board. */
  selection: number
}): boolean {
  if (facts.tool !== 'select' || facts.frame || facts.arrows > 0) return false
  return !(facts.selected && facts.selection > 1)
}

interface DrawnLine {
  id: string
  /** The line as it is drawn, in board units. */
  points: readonly { x: number; y: number }[]
}

/** An arrow's line as the board holds it: its path, and that path written out. */
export interface BoardLine {
  id: string
  /** Changes when the line does. */
  d: string
  segments: readonly PathSegment[]
}

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

interface Measured {
  d: string
  box: Box
  points: DrawnLine['points'] | null
}

/** A box the whole line is inside: a curve never leaves the box of its control points. */
function boxOf(segments: readonly PathSegment[]): Box {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const segment of segments) {
    for (const p of [segment.controlPoint1, segment.controlPoint2, segment.end]) {
      if (!p) continue
      box.left = Math.min(box.left, p.x)
      box.top = Math.min(box.top, p.y)
      box.right = Math.max(box.right, p.x)
      box.bottom = Math.max(box.bottom, p.y)
    }
  }
  return box
}

/**
 * The lines that can be near the pointer, measured. A line is measured only once the pointer is
 * inside its box, and what was measured is kept until the line changes or leaves the board.
 */
export function createLineMeasure(measure: typeof pathPoints = pathPoints): {
  /** Of `lines`, in their order, those whose box is within `reach` board units of the pointer. */
  near: (
    lines: readonly BoardLine[],
    pointer: { x: number; y: number },
    reach: number
  ) => DrawnLine[]
  /** How many lines are kept. */
  readonly size: number
} {
  const kept = new Map<string, Measured>()

  function of({ id, d, segments }: BoardLine): Measured {
    const line = kept.get(id)
    if (line?.d === d) return line
    const next = { d, box: boxOf(segments), points: null }
    kept.set(id, next)
    return next
  }

  return {
    near(lines, pointer, reach) {
      const found = lines.flatMap((board) => {
        const line = of(board)
        const { left, top, right, bottom } = line.box
        const outside =
          pointer.x < left - reach ||
          pointer.x > right + reach ||
          pointer.y < top - reach ||
          pointer.y > bottom + reach
        if (outside) return []
        line.points ??= measure(board.segments)
        return [{ id: board.id, points: line.points }]
      })
      if (kept.size > lines.length) {
        const here = new Set(lines.map((line) => line.id))
        for (const id of kept.keys()) if (!here.has(id)) kept.delete(id)
      }
      return found
    },
    get size() {
      return kept.size
    }
  }
}

/**
 * The arrow whose line is nearest the pointer, within {@link LIT_WITHIN} on screen. `lines` come
 * in drawing order, so of two as near the later one, which is on top, is taken.
 */
export function arrowUnder(
  lines: readonly DrawnLine[],
  pointer: { x: number; y: number },
  zoom: number
): string | null {
  let found: string | null = null
  // Never further than the limit; the slack takes in the rounding of a zoomed board.
  let nearest = LIT_WITHIN + 1e-6
  for (const line of lines) {
    const on = nearestOnLine(line.points, pointer)
    if (!on) continue
    const away = Math.hypot(pointer.x - on.x, pointer.y - on.y) * zoom
    if (away > nearest) continue
    nearest = away + 1e-6
    found = line.id
  }
  return found
}

/** `props` with `patch` made to their style, or nothing when that leaves them empty. */
function withStyle(
  props: Record<string, unknown> | undefined,
  patch: Parameters<typeof mergeCanvasStyle>[1]
): Record<string, unknown> | undefined {
  const styled = mergeCanvasStyle(props, patch)
  return styled && Object.keys(styled).length > 0 ? styled : undefined
}

/**
 * `arrow` for new ends: bends, runs, the text's place and `router` were made for the ones it had,
 * so they go.
 */
function unshaped({ props, router: _router, ...rest }: CanvasEdge): CanvasEdge {
  // The keys S-6 ends a hand-made path by; one this build does not know stays.
  const own = mergeCanvasPath(props, { labelAt: null, bends: null, runs: null })
  return { ...rest, ...(own ? { props: own } : {}) }
}

/**
 * `arrow` with `shape` put in its middle: the arrow, now ending at the shape, and a new one of the
 * same style from the shape to the old end. The start head stays on the first and the end head
 * goes to the second; bends, runs, the text's place and `router` go.
 */
export function stepInMiddle(
  arrow: CanvasEdge,
  shape: string,
  id: string
): [CanvasEdge, CanvasEdge] {
  const { props: own, ...rest } = unshaped(arrow)
  const first = withStyle(own, { endHead: null })
  const style = arrow.props?.style as Record<string, unknown> | undefined
  const second = withStyle(style ? { style } : undefined, { startHead: null })
  return [
    { ...rest, target: shape, ...(first ? { props: first } : {}) },
    {
      id,
      source: shape,
      target: arrow.target,
      origin: 'operator',
      ...(second ? { props: second } : {})
    }
  ]
}

/**
 * Taking a step out of the middle, the opposite of {@link stepInMiddle}: the arrow that joins the
 * neighbours of `shape` when it is deleted by hand, or `null` where it is deleted as any other.
 * It is the arrow that came in, now ending where the arrow that went out ended, with that arrow's
 * end head. A frame is not a step.
 */
export function stepOut(
  board: {
    nodes: readonly { id: string; shape: string }[]
    edges: readonly CanvasEdge[]
  },
  shape: string
): CanvasEdge | null {
  const node = board.nodes.find((n) => n.id === shape)
  if (!node || node.shape === FRAME_SHAPE) return null
  const [into, otherIn] = board.edges.filter((e) => e.target === shape)
  const [out, otherOut] = board.edges.filter((e) => e.source === shape)
  if (!into || !out || otherIn || otherOut) return null
  // A loop, and a way there and back to one neighbour, would join a shape to itself.
  if (into.source === out.target) return null
  if (board.edges.some((e) => e.source === into.source && e.target === out.target)) return null
  const head = (out.props?.style as Record<string, unknown> | undefined)?.endHead
  const { props: own, ...rest } = unshaped(into)
  const props = withStyle(own, { endHead: (head as CanvasStyleValue | undefined) ?? null })
  return { ...rest, target: out.target, ...(props ? { props } : {}) }
}
