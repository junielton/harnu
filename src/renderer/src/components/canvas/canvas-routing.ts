/**
 * Canvas map S-2 — puts the routes of `canvas-route.ts` on the X6 graph, and the paths of
 * `canvas-line.ts` on the arrows that were given a line of their own.
 *
 * Everything written here is derived from where the nodes are now, so it is marked
 * `harnuDerived`: never an undo step, never a dirty board, and never in the file (the Save
 * read-back takes an arrow's ends by node id and its router from `data`, which this does not
 * touch). The one real write is `followPaths`: bends and runs that move with their shapes.
 */
import type { CanvasDocument } from '../../../../main/canvas-core'
import { Graph, ObjectExt, Point, type Edge, type Node } from '@antv/x6'
import { changePath, readCanvasPath } from '../../../../main/canvas-path'
import { BOX_RADIUS, CANVAS_DERIVED_CHANGE, FRAME_CELL_SHAPE } from './canvas-cells'
import { measureWith } from './canvas-label'
import { markMoving } from './canvas-motion'
import {
  arrowLine,
  drawsPath,
  LINE_KINDS,
  linePathData,
  linePoints,
  rounded,
  turnsOnly,
  type LineShaping,
  type LinePath,
  type LinePoint,
  type LineShape
} from './canvas-line'
import {
  pointAt,
  routeArrows,
  type Layout,
  type Route,
  type RouteArrow,
  type RouteBox,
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

/** The connector that draws a path of `canvas-line.ts` as it is, ends aside. */
const LINE_CONNECTOR = 'harnu-line'
Graph.registerConnector(
  LINE_CONNECTOR,
  (from, to, _via, args) => linePathData((args as { path: LinePath }).path, from, to),
  true
)

/**
 * The anchor of a pinned end: `dx`, `dy` board units from the corner of the shape's own box.
 * The library's corner anchors read an offset between 0 and 1 as a share of the size, and
 * measure from the drawn element, which a text wider than its shape makes bigger.
 */
const PINNED_ANCHOR = 'harnu-pinned'
Graph.registerAnchor(
  PINNED_ANCHOR,
  (view, _magnet, _ref, args) => {
    const { dx, dy } = args as unknown as { dx: number; dy: number }
    const { x, y } = view.cell.getBBox()
    return new Point(x + dx, y + dy)
  },
  true
)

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
          },
          labelAt: readCanvasPath(data.props).labelAt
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

/** An end pinned to a point of its path, as an offset from its node's corner. */
export function pinned(node: RouteNode, end: LinePoint): Edge.TerminalCellData {
  return {
    cell: node.id,
    anchor: { name: PINNED_ANCHOR, args: { dx: end.x - node.x, dy: end.y - node.y } },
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

  placeLabel(edge, route.labelAt)
}

function routeNodeOf(node: Node): RouteNode {
  const { x, y } = node.getPosition()
  const { width, height } = node.getSize()
  return { id: node.id, shape: String(dataOf(node).kind ?? 'box'), x, y, width, height }
}

/**
 * How round the corners are that a shape is painted with. A text and a picture have square ones,
 * only a box can be given them, and `ellipse` and `diamond` never read this.
 */
function radiusOf(node: Node): number {
  if (node.shape === 'image' || dataOf(node).kind === 'text') return 0
  return readCanvasStyle(dataOf(node).props, 'box').corners === 'sharp' ? 0 : BOX_RADIUS
}

/** The two shapes an arrow joins; nothing for a loop, an arrow to a frame or one being drawn. */
function shapesOf(graph: Graph, edge: Edge): [LineNode, LineNode] | null {
  const ids = [edge.getSourceCellId(), edge.getTargetCellId()]
  if (ids[0] === ids[1]) return null
  const [source, target] = ids.map((id) => {
    const cell = id ? graph.getCellById(id) : null
    if (!cell?.isNode() || cell.shape === FRAME_CELL_SHAPE) return null
    return { ...routeNodeOf(cell), radius: radiusOf(cell) }
  })
  return source && target ? [source, target] : null
}

/**
 * The line, bends or runs an arrow was given, which win over its `router` and over Harnu's.
 * Nothing when it has none of them that it draws with.
 */
function shapingOf(edge: Edge): LineShaping | null {
  const shaping = lineOf(edge)
  return drawsPath(shaping) ? shaping : null
}

/** The same keys, drawn with or not. */
function lineOf(edge: Edge): LineShaping {
  const { props } = dataOf(edge)
  const { line } = readCanvasStyle(props, EDGE_STYLE_KIND)
  const { bends, runs } = readCanvasPath(props)
  return { line: LINE_KINDS.find((kind) => kind === line) ?? 'auto', bends, runs }
}

/** A shape a line leaves: how round its corners are decides where. */
type LineNode = RouteNode & { radius: number }

const lineShape = (node: LineNode): LineShape => ({
  ...node,
  outline: node.shape === 'ellipse' || node.shape === 'diamond' ? node.shape : 'rect'
})

/** Put a label at `distance` along its line. */
function placeLabel(edge: Edge, distance: number): void {
  const label = edge.getLabelAt(0)
  if (label) edge.setLabelAt(0, { ...label, position: { distance } }, DERIVED)
}

/** Draw `edge` by the path it was given, between its two shapes as they are now. */
function applyLine(
  edge: Edge,
  shaping: LineShaping,
  [source, target]: [LineNode, LineNode]
): LinePath {
  const path = arrowLine(lineShape(source), lineShape(target), shaping)
  edge.setTerminal('source', pinned(source, path.start), undefined, DERIVED)
  edge.setTerminal('target', pinned(target, path.end), undefined, DERIVED)
  edge.setVertices(path.via, DERIVED)
  edge.setRouter({ name: 'normal' }, DERIVED)
  edge.setConnector({ name: LINE_CONNECTOR, args: { path } }, DERIVED)
  placeLabel(edge, readCanvasPath(dataOf(edge).props).labelAt ?? 0.5)
  return path
}

/**
 * What `edge` is drawn by, and the path when it was given one; nothing for a loop or an arrow
 * to a frame, which are never shaped by hand.
 */
export function shapedArrow(
  graph: Graph,
  edge: Edge
): { shaping: LineShaping; path: LinePath | null } | null {
  const shapes = shapesOf(graph, edge)
  if (!shapes) return null
  const shaping = lineOf(edge)
  const [source, target] = shapes.map(lineShape)
  return { shaping, path: drawsPath(shaping) ? arrowLine(source, target, shaping) : null }
}

/** Draw `edge` as its data says now, while a drag changes it; the path it was given, if any. */
export function drawPreview(graph: Graph, edge: Edge): LinePath | null {
  const shapes = shapesOf(graph, edge)
  const shaping = shapingOf(edge)
  if (shapes && shaping) return applyLine(edge, shaping, shapes)
  routeCanvasNow(graph)
  return null
}

/**
 * An end over blank board: an arrow with bends keeps going through them to the pointer. Says
 * whether it drew; any other arrow is the caller's to draw.
 */
export function drawToPoint(
  graph: Graph,
  edge: Edge,
  end: 'source' | 'target',
  fixed: string,
  point: LinePoint
): boolean {
  const shaping = shapingOf(edge)
  const node = graph.getCellById(fixed)
  if (!shaping?.bends || shaping.line === 'elbow' || !node?.isNode()) return false
  const held: LineNode = { ...routeNodeOf(node), radius: radiusOf(node) }
  const pointer: LineShape = { ...point, width: 0, height: 0, outline: 'rect' }
  const path =
    end === 'source'
      ? arrowLine(pointer, lineShape(held), shaping)
      : arrowLine(lineShape(held), pointer, shaping)
  const other = end === 'source' ? 'target' : 'source'
  edge.setTerminal(
    other,
    pinned(held, end === 'source' ? path.end : path.start),
    undefined,
    DERIVED
  )
  edge.setTerminal(end, { x: point.x, y: point.y }, undefined, DERIVED)
  edge.setVertices(path.via, DERIVED)
  edge.setRouter({ name: 'normal' }, DERIVED)
  edge.setConnector({ name: LINE_CONNECTOR, args: { path } }, DERIVED)
  placeLabel(edge, readCanvasPath(dataOf(edge).props).labelAt ?? 0.5)
  return true
}

/** A write that only follows shapes being dragged: it starts no routing pass. */
const FOLLOWS = 'harnuFollows'

/** Where the shapes of a drag started, and the paths of their arrows then. */
interface Drag {
  from: Map<string, LinePoint>
  props: Map<string, Record<string, unknown> | undefined>
}
const drags = new WeakMap<Graph, Drag>()

/**
 * Bends and runs move with an arrow whose two shapes move by the same amount (the table of
 * S-6), and stay otherwise. Worked out from where the drag began, so the last step is what
 * counts, and written into the drag's own undo step.
 */
function followPaths(graph: Graph, node: Node, previous: LinePoint): void {
  let drag = drags.get(graph)
  if (!drag) drags.set(graph, (drag = { from: new Map(), props: new Map() }))
  const { from, props } = drag
  if (!from.has(node.id)) from.set(node.id, { x: previous.x, y: previous.y })
  const moved = (id: string): LinePoint => {
    const cell = graph.getCellById(id)
    const start = from.get(id)
    if (!cell?.isNode() || !start) return { x: 0, y: 0 }
    const { x, y } = cell.getPosition()
    return { x: x - start.x, y: y - start.y }
  }
  for (const edge of graph.getConnectedEdges(node)) {
    const data = dataOf(edge) as Record<string, unknown>
    const now = data.props as Record<string, unknown> | undefined
    if (!props.has(edge.id)) props.set(edge.id, now)
    const next = changePath(props.get(edge.id), {
      kind: 'moved',
      source: moved(edge.getSourceCellId()),
      target: moved(edge.getTargetCellId())
    })
    if (ObjectExt.isEqual(next, now)) continue
    edge.setData({ ...data, props: next }, { overwrite: true, [FOLLOWS]: true })
  }
}

/**
 * Give an arrow with a `router` of its own back to the library, as `toX6Edge` builds it: a line
 * it was given, or a route it had while it had neither, may still be on it.
 */
function applyOwnRouter(edge: Edge, router: string, [source, target]: RouteNode[]): void {
  edge.setTerminal('source', { cell: source.id }, undefined, DERIVED)
  edge.setTerminal('target', { cell: target.id }, undefined, DERIVED)
  edge.setVertices([], DERIVED)
  edge.setRouter({ name: router }, DERIVED)
  edge.setConnector({ name: 'rounded', args: { radius: 8 } }, DERIVED)
  placeLabel(edge, readCanvasPath(dataOf(edge).props).labelAt ?? 0.5)
}

/** The box of the label of an arrow drawn along `path`, at the place it has there. */
function labelBox(path: LinePath, arrow: RouteArrow): RouteBox | null {
  if (!arrow.pill) return null
  const centre = pointAt(linePoints(path), arrow.labelAt ?? 0.5)
  const { width, height } = arrow.pill
  return { x: centre.x - width / 2, y: centre.y - height / 2, width, height }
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
 * Draw every arrow from where the nodes and frames are now: a line it was given, else its own
 * `router`, else Harnu's route. An arrow still being drawn (no node at one end) is left alone.
 *
 * Harnu's router counts an arrow with a line as the automatic one it was, so choosing a line moves
 * no other arrow; only its answer for that arrow is left unused.
 */
/** What the router reads of a graph: its shapes, its frames and the arrows it routes. */
function routable(
  graph: Graph,
  { fontFamily, order }: Settings
): { nodes: RouteNode[]; frames: RouteFrame[]; ordered: Edge[]; edges: Edge[] } {
  const nodes: RouteNode[] = []
  const frames: RouteFrame[] = []
  for (const node of graph.getNodes()) {
    if (node.shape === FRAME_CELL_SHAPE) {
      frames.push(frameOf(node, fontFamily))
    } else {
      nodes.push(routeNodeOf(node))
    }
  }
  const ids = new Set(nodes.map((n) => n.id))
  const ordered = inFileOrder(graph.getEdges(), order)
  const edges = ordered.filter((edge) => {
    if (dataOf(edge).router !== undefined) return false
    return ids.has(edge.getSourceCellId()) && ids.has(edge.getTargetCellId())
  })
  return { nodes, frames, ordered, edges }
}

function routeCanvas(graph: Graph, now: Settings): void {
  const { layout, fontFamily } = now
  const { nodes, frames, ordered, edges } = routable(graph, now)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const lined = new Set<string>()
  const reserved: RouteBox[] = []
  for (const edge of ordered) {
    const shapes = shapesOf(graph, edge)
    if (!shapes) continue
    const shaping = shapingOf(edge)
    const { router } = dataOf(edge)
    if (shaping) {
      lined.add(edge.id)
      const box = labelBox(applyLine(edge, shaping, shapes), arrowOf(edge, fontFamily))
      if (box) reserved.push(box)
    } else if (typeof router === 'string') {
      applyOwnRouter(edge, router, shapes)
    }
  }
  const routes = routeArrows({
    nodes,
    frames,
    arrows: edges.map((edge) => {
      const arrow = arrowOf(edge, fontFamily)
      // Its label is on the line it was given, and is reserved there.
      return lined.has(edge.id) ? { ...arrow, pill: undefined, labelAt: undefined } : arrow
    }),
    reserved,
    layout
  })
  const found = new Map(routes.map((r) => [r.id, r]))
  for (const edge of edges) {
    const route = found.get(edge.id)
    if (route && !lined.has(edge.id)) applyRoute(edge, route, byId, frames)
  }
  markInFileOrder(graph, now)
}

/** The path X6 draws for a route of Harnu's; nothing where the route is left to its search. */
function routePath(route: Route): LinePath | null {
  const { kind, start, end } = route
  if (kind === 'path') {
    // A turn may repeat a point, which has no corner to round.
    const points = turnsOnly([start, ...route.turns, end])
    return rounded(points.length > 1 ? points : [start, end])
  }
  if (kind !== 'curve') return null
  const [x, y] = [(start.x + end.x) / 2, (start.y + end.y) / 2]
  const level = route.curve === 'H'
  const c1 = level ? { x, y: start.y } : { x: start.x, y }
  const c2 = level ? { x, y: end.y } : { x: end.x, y }
  return { start, end, segments: [{ c1, c2, to: end }], via: [c1, c2] }
}

/**
 * The lines the board would give new plain arrows from `source` to shapes that are not on it
 * yet. `frames` says how the frames will be once those shapes are made, and `elbowed` which of
 * the arrows are made with the elbow line. Nothing is written.
 */
export function previewRoutes(
  graph: Graph,
  source: string,
  shapes: readonly RouteNode[],
  frames: (now: RouteFrame[]) => RouteFrame[],
  elbowed: ReadonlySet<string>
): LinePath[] {
  const now = settings.get(graph)
  if (!now) return []
  const { layout, fontFamily } = now
  const found = routable(graph, now)
  const nodes = [...found.nodes, ...shapes]
  const reserved: RouteBox[] = []
  const lined = new Set<string>()
  for (const edge of found.ordered) {
    const joined = shapesOf(graph, edge)
    const shaping = joined && shapingOf(edge)
    if (!joined || !shaping) continue
    lined.add(edge.id)
    const [a, b] = joined.map(lineShape)
    const box = labelBox(arrowLine(a, b, shaping), arrowOf(edge, fontFamily))
    if (box) reserved.push(box)
  }
  const plain = readCanvasStyle(undefined, EDGE_STYLE_KIND)
  const look = JSON.stringify(['', plain.tone, plain.stroke, plain.motion])
  const arrows: RouteArrow[] = found.edges.map((edge) => {
    const arrow = arrowOf(edge, fontFamily)
    return lined.has(edge.id) ? { ...arrow, pill: undefined, labelAt: undefined } : arrow
  })
  const added = shapes.map((shape) => ({ id: shape.id, source, target: shape.id, look }))
  const routes = routeArrows({
    nodes,
    frames: frames(found.frames),
    arrows: [...arrows, ...added],
    reserved,
    layout
  })
  const byId = new Map(routes.map((r) => [r.id, r]))
  return shapes.map((shape) => {
    const route = byId.get(shape.id)
    const path = !elbowed.has(shape.id) && route && routePath(route)
    if (path) return path
    const from = nodes.find((n) => n.id === source)!
    return arrowLine(lineShape({ ...from, radius: 0 }), lineShape({ ...shape, radius: 0 }), {
      line: 'elbow'
    })
  })
}

/**
 * Draw the arrows of `node` while it is dragged: a line an arrow was given follows the shapes,
 * and the arrows Harnu routes are straight until the next full pass. A loop, an arrow to a frame
 * and an arrow with its own router are left as they are, because nothing would put them back.
 */
function straighten(graph: Graph, node: Node): void {
  for (const edge of graph.getConnectedEdges(node)) {
    const shapes = shapesOf(graph, edge)
    if (!shapes) continue
    const shaping = shapingOf(edge)
    if (shaping) {
      applyLine(edge, shaping, shapes)
    } else if (dataOf(edge).router === undefined) {
      edge.setTerminal('source', { cell: shapes[0].id }, undefined, DERIVED)
      edge.setTerminal('target', { cell: shapes[1].id }, undefined, DERIVED)
      edge.setVertices([], DERIVED)
      edge.setRouter({ name: 'normal' }, DERIVED)
      edge.setConnector({ name: 'normal' }, DERIVED)
    }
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
  drags.delete(graph)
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

interface RoutingEvent {
  node?: Node
  options?: Record<string, unknown>
  previous?: LinePoint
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
    graph.on(event, (args: RoutingEvent) => {
      const { node, options, previous } = args
      // Our own restyles repaint; they move nothing.
      if (options?.[CANVAS_DERIVED_CHANGE] || options?.[FOLLOWS]) return
      // Every node the drag moves, the others of a selection included.
      if (event === 'node:change:position' && node && dragging.has(graph)) {
        if (previous) followPaths(graph, node, previous)
        straighten(graph, node)
      } else schedule()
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
    drags.delete(graph)
    if (dragging.delete(graph)) schedule()
  })
}
