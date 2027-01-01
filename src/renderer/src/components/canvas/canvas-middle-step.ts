/**
 * A step in the middle of an arrow (`design.md` §6 "Editing arrows by hand"): which arrow is lit
 * under a dragged shape, and what a release on it writes.
 */
import type { CanvasEdge } from '../../../../main/canvas-core'
import { nearestOnLine } from './canvas-arrow'
import { mergeCanvasStyle } from './canvas-style'

/** How near the pointer has to be to a line, in screen pixels, for the line to light. */
const LIT_WITHIN = 8

interface DrawnLine {
  id: string
  /** The line as it is drawn, in board units. */
  points: readonly { x: number; y: number }[]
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
 * `arrow` with `shape` put in its middle: the arrow, now ending at the shape, and a new one of the
 * same style from the shape to the old end. The start head stays on the first and the end head
 * goes to the second; bends, runs, the text's place and `router` go.
 */
export function stepInMiddle(
  arrow: CanvasEdge,
  shape: string,
  id: string
): [CanvasEdge, CanvasEdge] {
  const { props, router: _router, ...rest } = arrow
  const own = props ? { ...props } : undefined
  delete own?.path
  const first = withStyle(own, { endHead: null })
  const style = props?.style as Record<string, unknown> | undefined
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
