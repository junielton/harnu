/**
 * Canvas map S-2 — puts the routes of `canvas-route.ts` on the X6 graph.
 *
 * Everything written here is derived from where the nodes are now, so it is marked
 * `harnuDerived`: never an undo step, never a dirty board, and never in the file (the Save
 * read-back takes an arrow's ends by node id and its router from `data`, which this does not
 * touch).
 */
import type { CanvasDocument } from '../../../../main/canvas-core'
import type { Edge, Graph, Node } from '@antv/x6'
import { CANVAS_DERIVED_CHANGE, FRAME_CELL_SHAPE } from './canvas-cells'
import { measureWith } from './canvas-label'
import { markMoving } from './canvas-motion'
import {
  routeArrows,
  type Layout,
  type Route,
  type RouteArrow,
  type RouteEnd,
  type RouteFrame,
  type RouteNode
} from './canvas-route'
import { EDGE_STYLE_KIND, readCanvasStyle } from './canvas-style'
import {
  FRAME_NAME_INSET,
  FRAME_NAME_SIZE,
  FRAME_NAME_X,
  FRAME_NAME_Y,
  LABEL_LINE_HEIGHT,
  PILL_FONT_SIZE,
  PILL_HEIGHT,
  PILL_PADDING
} from './canvas-text'

/** How many steps X6's search may take before it gives up. */
const SEARCH_BUDGET = 100_000

const DERIVED = { [CANVAS_DERIVED_CHANGE]: true }

interface Data {
  kind?: unknown
  label?: unknown
  router?: unknown
  props?: unknown
}
const dataOf = (cell: Node | Edge): Data => (cell.getData() as Data | undefined) ?? {}

function aroundOf(props: unknown): string[] {
  const around = (props as { around?: unknown } | undefined)?.around
  return Array.isArray(around) ? around.filter((id): id is string => typeof id === 'string') : []
}

function frameOf(node: Node, fontFamily: string): RouteFrame {
  const { x, y } = node.getPosition()
  const { width, height } = node.getSize()
  const label = String(node.attr('label/text') ?? node.attr('text/text') ?? '')
  const around = aroundOf(dataOf(node).props)
  const named = measureWith(FRAME_NAME_SIZE, fontFamily, 600)(label)
  const tall = FRAME_NAME_SIZE * LABEL_LINE_HEIGHT
  return {
    id: node.id,
    x,
    y,
    width,
    height,
    around,
    ...(label
      ? {
          name: {
            x: x + FRAME_NAME_X,
            y: y + FRAME_NAME_Y - tall / 2,
            width: Math.min(named, Math.max(0, width - FRAME_NAME_INSET)),
            height: tall
          }
        }
      : {})
  }
}

function arrowOf(edge: Edge, fontFamily: string): RouteArrow {
  const data = dataOf(edge)
  const label = typeof data.label === 'string' ? data.label : ''
  const style = readCanvasStyle(data.props, EDGE_STYLE_KIND)
  return {
    id: edge.id,
    source: edge.getSourceCellId(),
    target: edge.getTargetCellId(),
    look: JSON.stringify([label, style.tone, style.stroke, style.motion]),
    ...(label
      ? {
          pill: {
            width: measureWith(PILL_FONT_SIZE, fontFamily)(label) + PILL_PADDING,
            height: PILL_HEIGHT
          }
        }
      : {})
  }
}

interface Settings {
  layout: Layout
  fontFamily: string
  /** The arrow ids of the file, in its order. */
  order: readonly string[]
  /** And its shape ids. */
  nodeOrder: readonly string[]
}
const settings = new WeakMap<Graph, Settings>()
/** The graphs with a node being dragged by the pointer. */
const dragging = new WeakSet<Graph>()

/** An end pinned to the point the router chose, as an offset from its node's corner. */
function pinned(node: RouteNode, end: RouteEnd): Edge.TerminalCellData {
  return {
    cell: node.id,
    anchor: { name: 'topLeft', args: { dx: end.x - node.x, dy: end.y - node.y } },
    connectionPoint: 'anchor'
  }
}

function applyRoute(
  edge: Edge,
  route: Route,
  nodes: ReadonlyMap<string, RouteNode>,
  frames: readonly RouteFrame[]
): void {
  const source = nodes.get(edge.getSourceCellId())!
  const target = nodes.get(edge.getTargetCellId())!
  // Not `setSource(data, options)`: the types allow it, but X6 reads that second argument as
  // terminal data and the write would count as an edit.
  edge.setTerminal('source', pinned(source, route.start), undefined, DERIVED)
  edge.setTerminal('target', pinned(target, route.end), undefined, DERIVED)
  edge.setVertices(route.kind === 'path' ? route.turns : [], DERIVED)

  if (route.kind === 'search') {
    // The frames around its own ends must not wall the search in.
    const open = frames.filter((f) => f.around.includes(source.id) || f.around.includes(target.id))
    edge.setRouter(
      {
        name: 'manhattan',
        args: {
          maxLoopCount: SEARCH_BUDGET,
          startDirections: [route.start.side],
          endDirections: [route.end.side],
          excludeNodes: open.map((f) => f.id)
        }
      },
      DERIVED
    )
    edge.setConnector({ name: 'rounded', args: { radius: 8 } }, DERIVED)
  } else {
    edge.setRouter({ name: 'normal' }, DERIVED)
    edge.setConnector(
      route.kind === 'curve'
        ? { name: 'smooth', args: { direction: route.curve } }
        : { name: 'rounded', args: { radius: 12 } },
      DERIVED
    )
  }

  const label = edge.getLabelAt(0)
  if (label) {
    edge.setLabelAt(0, { ...label, position: { distance: route.labelAt } }, DERIVED)
  }
}

/**
 * The cells in the order a Save would write them: those of the file where the file has them,
 * new ones after. The graph's own order differs once an undo brings a deleted one back, and
 * for shapes it follows the stacking.
 */
function inFileOrder<T extends Node | Edge>(cells: T[], ids: readonly string[]): T[] {
  const rank = new Map(ids.map((id, i) => [id, i]))
  const at = (cell: T): number => rank.get(cell.id) ?? ids.length
  return cells.sort((a, b) => at(a) - at(b))
}

/** Mark what moves, counted over the arrows and shapes as a Save would order them. */
function markInFileOrder(graph: Graph, { order, nodeOrder }: Settings): void {
  // `getCells` is in stacking order, the one a Save writes new shapes in; `getNodes` is not.
  const shapes = graph.getCells().filter((cell): cell is Node => cell.isNode())
  markMoving(graph, inFileOrder(graph.getEdges(), order), inFileOrder(shapes, nodeOrder))
}

/**
 * Route every arrow that has no router of its own, from where the nodes and frames are now.
 * An arrow still being drawn (no node at one end) is left alone.
 */
function routeCanvas(graph: Graph, now: Settings): void {
  const { layout, fontFamily, order } = now
  const nodes: RouteNode[] = []
  const frames: RouteFrame[] = []
  for (const node of graph.getNodes()) {
    if (node.shape === FRAME_CELL_SHAPE) {
      frames.push(frameOf(node, fontFamily))
    } else {
      const { x, y } = node.getPosition()
      const { width, height } = node.getSize()
      nodes.push({ id: node.id, shape: String(dataOf(node).kind ?? 'box'), x, y, width, height })
    }
  }
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const ordered = inFileOrder(graph.getEdges(), order)
  const edges = ordered.filter((edge) => {
    if (dataOf(edge).router !== undefined) return false
    return byId.has(edge.getSourceCellId()) && byId.has(edge.getTargetCellId())
  })
  const routes = routeArrows({
    nodes,
    frames,
    arrows: edges.map((edge) => arrowOf(edge, fontFamily)),
    layout
  })
  const found = new Map(routes.map((r) => [r.id, r]))
  for (const edge of edges) {
    const route = found.get(edge.id)
    if (route) applyRoute(edge, route, byId, frames)
  }
  markInFileOrder(graph, now)
}

/**
 * Draw the arrows of `node` as straight lines until the next full pass. Only arrows that pass
 * routes: a loop, an arrow to a frame and an arrow with its own router are left as they are,
 * because nothing would put them back.
 */
function straighten(graph: Graph, node: Node): void {
  const routable = (id: string): boolean => {
    const cell = graph.getCellById(id)
    return !!cell?.isNode() && cell.shape !== FRAME_CELL_SHAPE
  }
  for (const edge of graph.getConnectedEdges(node)) {
    const source = edge.getSourceCellId()
    const target = edge.getTargetCellId()
    if (dataOf(edge).router !== undefined || source === target) continue
    if (!routable(source) || !routable(target)) continue
    edge.setTerminal('source', { cell: source }, undefined, DERIVED)
    edge.setTerminal('target', { cell: target }, undefined, DERIVED)
    edge.setVertices([], DERIVED)
    edge.setRouter({ name: 'normal' }, DERIVED)
    edge.setConnector({ name: 'normal' }, DERIVED)
  }
}

/**
 * Route `graph` now, and remember how for the changes that follow. The pane calls this once
 * the cells of a document are in.
 */
export function routeRenderedCanvas(graph: Graph, doc: CanvasDocument, fontFamily: string): void {
  const next: Settings = {
    layout: doc.meta.layout === 'down' ? 'down' : 'rows',
    fontFamily,
    order: doc.edges.map((e) => e.id),
    nodeOrder: doc.nodes.map((n) => n.id)
  }
  settings.set(graph, next)
  // A render in the middle of a drag replaces the dragged node, which then never reports its end.
  dragging.delete(graph)
  routeCanvas(graph, next)
}

/** Route now, for a caller that cannot wait for the next turn (an arrow being dragged). */
export function routeCanvasNow(graph: Graph): void {
  const now = settings.get(graph)
  if (now) routeCanvas(graph, now)
}

/** The file changed under the same cells (a Save): remember its orders. */
export function setCanvasFileOrder(graph: Graph, doc: CanvasDocument): void {
  const now = settings.get(graph)
  if (!now) return
  const order = doc.edges.map((e) => e.id)
  settings.set(graph, { ...now, order, nodeOrder: doc.nodes.map((n) => n.id) })
}

/**
 * Route again, once per turn of the event loop, after anything an arrow depends on changes.
 * A node dragged by the pointer is the exception: its arrows only follow it until release.
 */
export function installCanvasRouting(graph: Graph): void {
  let queued = false
  const schedule = (): void => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      const now = settings.get(graph)
      if (now) routeCanvas(graph, now)
    })
  }
  for (const event of [
    'node:added',
    'node:removed',
    'node:change:position',
    'node:change:size',
    'node:change:data',
    'node:change:attrs',
    'edge:added',
    'edge:removed',
    'edge:connected',
    // An end moved to another node, and the undo or redo of that.
    'edge:change:source',
    'edge:change:target',
    'edge:change:data'
  ]) {
    graph.on(event, ({ node, options }: { node?: Node; options?: Record<string, unknown> }) => {
      // Our own restyles repaint; they move nothing.
      if (options?.[CANVAS_DERIVED_CHANGE]) return
      // Every node the drag moves, the others of a selection included.
      if (event === 'node:change:position' && node && dragging.has(graph)) straighten(graph, node)
      else schedule()
    })
  }
  // A restack moves no arrow, but it changes the order new shapes would be written in. Many
  // shapes change place at once, so one count serves them all.
  let restacked = false
  graph.on('node:change:zIndex', () => {
    if (restacked) return
    restacked = true
    queueMicrotask(() => {
      restacked = false
      const now = settings.get(graph)
      if (now) markInFileOrder(graph, now)
    })
  })
  graph.on('node:move', () => {
    dragging.add(graph)
  })
  graph.on('node:moved', () => {
    if (dragging.delete(graph)) schedule()
  })
}
