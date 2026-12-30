/**
 * What moves on a board (`design.md` §6 "Board look"): the one count, for arrows and shapes
 * alike. It marks the cells; `main.css` holds the animation, and the SVG export copies it from
 * the same mark.
 */
import type { Edge, Graph, Node } from '@antv/x6'
import { EDGE_STYLE_KIND, readCanvasStyle } from './canvas-style'

/** At most this many things move on a board; the rest keep their dashes and stand still. */
const MOVING_LIMIT = 8
const FLOW_CLASS = 'canvas-flow'

/** A kind that takes no `motion` (a text, a frame, a card) never reads as moving. */
function flows(cell: Edge | Node): boolean {
  const data = cell.getData() as { kind?: unknown; props?: unknown } | undefined
  const kind = cell.isEdge() ? EDGE_STYLE_KIND : String(data?.kind)
  return readCanvasStyle(data?.props, kind).motion === 'flow'
}

/**
 * The first `flow` arrows move, then the first `flow` shapes while there is room. Both lists
 * come in the order a Save would write them.
 */
export function markMoving(graph: Graph, arrows: readonly Edge[], shapes: readonly Node[]): void {
  let moving = 0
  for (const cell of [...arrows, ...shapes]) {
    const moves = flows(cell) && moving < MOVING_LIMIT
    if (moves) moving++
    graph.findViewByCell(cell)?.container.classList.toggle(FLOW_CLASS, moves)
  }
}
