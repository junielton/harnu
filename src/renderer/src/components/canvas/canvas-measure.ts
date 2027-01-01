/**
 * What a drawn board actually looks like, read from the graph's own SVG (canvas map S-4): the
 * geometry `canvas-problems.ts` judges, and the lines and routes a picture is compared by.
 *
 * Everything is in board units, so it reads the same at any pan and zoom.
 */

import type { Graph, CellView } from '@antv/x6'
import type { CanvasDocument } from '../../../../main/canvas-core'
import { FRAME_SHAPE } from './canvas-cells'
import type { BoardGeometry, MeasuredText } from './canvas-problems'
import type { Point, RouteBox } from './canvas-route'

/** Board units between two samples of an arrow's path. */
const SAMPLE = 3
/** The parts of an HTML card that hold text, and those that end in an ellipsis. */
const CARD_TEXT = '[class^="canvas-mockup-card__"]:not([class*="__head"])'
const CARD_CUT = '.canvas-mockup-card__title, .canvas-mockup-card__subtitle'
const TEXT_IS_LOOSE = new Set(['text', 'image'])

/**
 * Whether a card's text does not fit it: a name ending in an ellipsis, or a card too short, which
 * slices a line, drops body lines or lets a part run past its bottom edge.
 */
function cardCut(view: Element): boolean {
  const card = view.querySelector('.canvas-mockup-card')
  if (!card) return false
  const floor = card.getBoundingClientRect().bottom
  return [...card.querySelectorAll(CARD_TEXT)].some(
    (el) =>
      (el.matches(CARD_CUT) && el.scrollWidth > el.clientWidth) ||
      el.scrollHeight > el.clientHeight + 1 ||
      el.getBoundingClientRect().bottom > floor
  )
}

const viewOf = (graph: Graph, id: string): CellView | null => {
  const cell = graph.getCellById(id)
  return cell ? graph.findViewByCell(cell) : null
}

const containerOf = (graph: Graph, id: string): Element | null =>
  viewOf(graph, id)?.container ?? null

/** The line of an arrow, asked for by name: it is one of three paths. */
const lineOf = (graph: Graph, id: string): SVGPathElement | null =>
  (viewOf(graph, id)?.findOne('line') ?? null) as SVGPathElement | null

/** Turns a screen rectangle of an element of this graph into board units. */
function boardRects(graph: Graph): (el: Element) => RouteBox | null {
  const viewport = graph.container.querySelector('.x6-graph-svg-viewport') as SVGGraphicsElement
  const toBoard = viewport.getScreenCTM()!.inverse()
  return (el) => {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return null
    const a = new DOMPoint(r.left, r.top).matrixTransform(toBoard)
    const b = new DOMPoint(r.right, r.bottom).matrixTransform(toBoard)
    return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }
  }
}

function sampled(path: SVGPathElement): Point[] {
  const total = path.getTotalLength()
  const points: Point[] = []
  for (let at = 0; at < total; at += SAMPLE) points.push(path.getPointAtLength(at))
  points.push(path.getPointAtLength(total))
  return points.map((p) => ({ x: p.x, y: p.y }))
}

export function measureBoard(graph: Graph, doc: CanvasDocument): BoardGeometry {
  const rectOf = boardRects(graph)
  const texts: MeasuredText[] = []
  const add = (owner: string, el: Element, loose: boolean): void => {
    const box = rectOf(el)
    if (box) texts.push({ owner, box, loose })
  }

  const nodes = doc.nodes.map((node) => {
    const cell = graph.getCellById(node.id)
    const box = cell.getBBox()
    const view = containerOf(graph, node.id)!
    for (const el of view.querySelectorAll('text')) {
      if (el.textContent && el.getAttribute('display') !== 'none') {
        add(node.id, el, TEXT_IS_LOOSE.has(node.shape))
      }
    }
    for (const el of view.querySelectorAll(CARD_TEXT)) add(node.id, el, false)
    const around = node.props?.around
    // A cut label leaves its whole text in a `title` (`canvas-label.ts`); a card cuts its own.
    const cut = view.hasAttribute('title') || cardCut(view)
    return {
      id: node.id,
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      ...(node.shape === FRAME_SHAPE
        ? { around: Array.isArray(around) ? (around as string[]) : [] }
        : {}),
      ...(cut ? { cut } : {})
    }
  })

  const arrows = doc.edges.map((edge) => {
    const pill = containerOf(graph, edge.id)?.querySelector('[data-canvas-pill]')
    if (pill) add(edge.id, pill, true)
    const line = lineOf(graph, edge.id)
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      points: line ? sampled(line) : []
    }
  })

  return { layout: doc.meta.layout === 'down' ? 'down' : 'rows', nodes, arrows, texts }
}

/** The lines every label broke into, and the points every arrow's path goes through. */
export function drawnAsShown(graph: Graph): {
  lines: Record<string, string[]>
  routes: Record<string, Point[]>
} {
  const lines: Record<string, string[]> = {}
  for (const cell of graph.getCells()) {
    const view = containerOf(graph, cell.id)
    lines[cell.id] = [...(view?.querySelectorAll('text') ?? [])].flatMap((text) => {
      const spans = [...text.querySelectorAll(':scope > tspan')]
      return (spans.length ? spans : [text]).map((el) => el.textContent ?? '')
    })
  }
  const routes: Record<string, Point[]> = {}
  for (const edge of graph.getEdges()) {
    const d = lineOf(graph, edge.id)?.getAttribute('d') ?? ''
    routes[edge.id] = [...d.matchAll(/[MLCQ]([^MLCQZ]*)/g)].map(([, body]) => {
      const nums = body
        .trim()
        .split(/[\s,]+/)
        .map(Number)
      return { x: nums[nums.length - 2], y: nums[nums.length - 1] }
    })
  }
  return { lines, routes }
}
