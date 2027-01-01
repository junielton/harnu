/**
 * `canvas-shape.ts` on the graph: what a drag of a drawn arrow can take hold of, and where its
 * dots are, read from what X6 has on screen. Board units throughout.
 */
import type { Edge, Graph } from '@antv/x6'
import { shapedArrow } from './canvas-routing'
import { clearOfLabel, drawnShape, shapeDots, type Drawn, type ShapeDot } from './canvas-shape'
import type { LinePoint } from './canvas-line'

export interface BoardShape {
  drawn: Drawn
  /** Each dot of the arrow, with the place it is shown at. */
  dots: (ShapeDot & { shown: LinePoint })[]
}

/** The rectangle of the arrow's text, on the board. */
function textBox(
  g: Graph,
  edge: Edge
): { x: number; y: number; width: number; height: number } | null {
  const pill = g.findViewByCell(edge)?.container.querySelector('[data-canvas-pill]')
  if (!pill) return null
  const { left, top, right, bottom } = pill.getBoundingClientRect()
  const from = g.clientToLocal(left, top)
  const to = g.clientToLocal(right, bottom)
  return { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y }
}

/** Nothing for an arrow that is never shaped, or that X6 has not drawn yet. */
export function shapeOf(g: Graph, edge: Edge): BoardShape | null {
  const arrow = shapedArrow(g, edge)
  const view = g.findViewByCell(edge)
  if (!arrow || !view?.isEdgeView()) return null
  const line = view.path?.toPoints()?.[0]
  if (!line?.length || !view.sourcePoint || !view.targetPoint) return null
  const drawn = drawnShape(arrow.shaping, arrow.path, {
    corners: [view.sourcePoint, ...view.routePoints, view.targetPoint],
    line
  })
  const zoom = g.zoom()
  const text = textBox(g, edge)
  // X6's points of a curve are too far apart for a dot moved along them to sit on it.
  const walked = drawn.by === 'bends' ? drawn.gaps.flat() : line
  return {
    drawn,
    dots: shapeDots(drawn, zoom).map((dot) => ({
      ...dot,
      shown: clearOfLabel(dot, text, walked, zoom)
    }))
  }
}

/** The share of the line its text is at, which shaping keeps; nothing for an arrow with none. */
export function textShare(edge: Edge): number | undefined {
  const position = edge.getLabelAt(0)?.position
  const share = typeof position === 'number' ? position : position?.distance
  const text = (edge.getData() as { label?: unknown }).label
  if (!text || typeof share !== 'number' || share < 0 || share > 1) return undefined
  return Math.round(share * 1e4) / 1e4
}
