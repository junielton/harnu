import { onBeforeUnmount, onMounted, ref, watch, type Ref, type ShallowRef } from 'vue'
import type { Cell, Edge, Graph, Node } from '@antv/x6'
import {
  changePath,
  MAX_ARROW_BENDS,
  mergeCanvasPath,
  readCanvasPath
} from '../../../main/canvas-path'
import { isCanvasFrame, operatorEdgeSpec } from '../components/canvas/canvas-graph'
import { CANVAS_DERIVED_CHANGE } from '../components/canvas/canvas-cells'
import { drawPreview, drawToPoint, routeCanvasNow } from '../components/canvas/canvas-routing'
import { moveEnd, setLabelPlace, setPath } from '../components/canvas/canvas-arrow-actions'
import {
  planFromDot,
  planFromLine,
  released,
  removed,
  shapedAt,
  type Shaped,
  type ShapeDot,
  type ShapePlan
} from '../components/canvas/canvas-shape'
import { shapeOf, textShare } from '../components/canvas/canvas-shape-board'
import type { LinePath } from '../components/canvas/canvas-line'
import {
  nearestOnLine,
  pathPoints,
  pointInRect,
  type EdgeEnds
} from '../components/canvas/canvas-arrow'
import {
  pressTakes,
  type ArrowEnd,
  type PressScene,
  type PressTake
} from '../components/canvas/canvas-press'
import {
  AIM_REACH,
  AIM_SIDE_REACH,
  aimAt,
  aimSide,
  refusesEnd,
  type AimShape,
  outlineDepth
} from '../components/canvas/canvas-aim'
import { isDrawGesture } from '../components/canvas/canvas-edit'
import type { CanvasTool } from '../components/canvas/canvas-tools'
import type { CanvasPalette } from '../components/canvas/canvas-theme'
import type { CanvasSelection } from './useCanvasSelection'

/**
 * Editing arrows by hand (design.md §6, "Editing arrows by hand"): the dots of a selected
 * arrow, moving one of its ends, drawing a new arrow, taking an arrow by its line, bending it or
 * moving a run of it, sliding its text along it and the double press that writes on it.
 *
 * X6 has no tool that does this (its end handle hides the arrowhead), so the presses are read
 * in the body's capture phase, and one taken here never reaches X6. While a gesture runs, the
 * arrow on the board is a PREVIEW written with derived changes: never an undo step, never a
 * dirty board. It is put back before the one real change of the release, and before anything
 * reads the graph as the document.
 */
export interface CanvasArrowsOptions {
  graph: ShallowRef<Graph | null>
  bodyEl: Ref<HTMLElement | null>
  /** The element X6 draws into. */
  hostEl: Ref<HTMLElement | null>
  /** The palette in force now. */
  palette: () => CanvasPalette
  /** The tool that owns gestures now. */
  /** The tool chosen in the toolbar, whatever Space makes of it for a moment. */
  tool: () => CanvasTool
  activeTool: Ref<CanvasTool>
  selection: Pick<CanvasSelection, 'selectedIds' | 'selectOnly' | 'selectMade'>
  toolDone: (tool: CanvasTool) => void
  /** Open the text of an arrow for writing. */
  write: (edgeId: string) => void
}

export interface OverlayOutline {
  node: string
  shape: 'rect' | 'ellipse' | 'diamond'
  x: number
  y: number
  width: number
  height: number
  radius: number
}

export interface OverlayDot {
  edge: string
  end: ArrowEnd
  x: number
  y: number
}

export interface OverlayPathDot {
  edge: string
  kind: ShapeDot['kind']
  at: number
  kept: boolean
  x: number
  y: number
}

/** What `CanvasArrowOverlay.vue` draws, in pixels of the pane's body. */
export interface ArrowOverlayData {
  outline: OverlayOutline | null
  dots: OverlayDot[]
  /** The dots along the line of the one selected arrow. */
  path: OverlayPathDot[]
  /** The dot under the pointer. */
  hot: Point | null
  aim: { x: number; y: number } | null
}

export type ArrowCursor = 'grab' | 'grabbing' | 'pointer'

export interface CanvasArrows {
  overlay: Ref<ArrowOverlayData>
  cursor: Ref<ArrowCursor | null>
  onPress: (ev: MouseEvent) => void
  onHover: (ev: MouseEvent) => void
  onLeave: () => void
  onClickCapture: (ev: MouseEvent) => void
  onDoubleClickCapture: (ev: MouseEvent) => void
  /** The end of a press: the second of a double one, if it was not dragged, writes. */
  onRelease: (ev: MouseEvent) => void
  /** Write on the arrow selected alone; says whether there was one. */
  writeSelected: () => boolean
  inFlight: () => boolean
  /** Drop the gesture in flight and put the board back as it was. */
  cancel: () => void
  /** The tool that owns gestures changed, by choice or because Space borrows the hand. */
  toolChanged: () => void
}

interface Point {
  x: number
  y: number
}

/** Everything a preview may change on an arrow, as it was before. */
interface Look {
  source: Edge.TerminalData
  target: Edge.TerminalData
  vertices: Point[]
  router: unknown
  connector: unknown
  label: unknown
  data: unknown
}

type Gesture =
  | {
      kind: 'move'
      edge: string
      end: ArrowEnd
      /** The cell the preview writes to; a reload puts another in its place. */
      cell: Edge
      look: Look
      start: Point
      /** A modifier held: a click takes the arrow out of the selection, a drag still moves. */
      toggle: boolean
    }
  /** `byTool`: started in the Arrow tool, so a press that does not move starts a click-by-click. */
  | { kind: 'draw'; source: string; start: Point; byTool: boolean }
  | {
      /** An arrow being drawn click by click. `pressed`: the press whose release is awaited. */
      kind: 'clicks'
      source: string
      bends: Point[]
      pressed: Point | null
    }
  | {
      /** A press on a line or a label: a click selects. A drag slides a label or shapes a line. */
      kind: 'take'
      edge: string
      start: Point
      toggle: boolean
      onLabel: boolean
    }
  | {
      kind: 'slide'
      edge: string
      /** The cell the preview writes to, and its label as it was. */
      cell: Edge
      label: Edge.Label
      /** The share of the line the text is at. */
      at: number
    }
  | {
      /** A dot of the path, or the line itself, being dragged. */
      kind: 'shape'
      edge: string
      /** The cell the preview writes to, and its data as it was. */
      cell: Edge
      data: Record<string, unknown>
      start: Point
      toggle: boolean
      plan: ShapePlan
      /** The share of the line its text was at; none without a text. */
      labelAt: number | undefined
      /** What the last move made of it. */
      made: { shaped: Shaped; path: LinePath | null } | null
    }

/** The id of the arrow being drawn. It is in the graph only during the drag. */
const DRAFT_ID = 'harnu-draft-arrow'
const DERIVED = { [CANVAS_DERIVED_CHANGE]: true }
const LISTENER = { capture: true } as const
/** Two presses this close in time and place are a double one. */
const DOUBLE_MS = 400
const DOUBLE_PX = 6
/** The tools in which an arrow is written on. */
const WRITING_TOOLS: readonly CanvasTool[] = ['select', 'hand', 'arrow']
const EMPTY: ArrowOverlayData = { outline: null, dots: [], path: [], hot: null, aim: null }

function lookOf(edge: Edge): Look {
  return {
    source: edge.getSource(),
    target: edge.getTarget(),
    vertices: edge.getVertices().map((v) => ({ x: v.x, y: v.y })),
    router: edge.getRouter(),
    connector: edge.getConnector(),
    label: edge.getLabelAt(0),
    data: edge.getData()
  }
}

/** Write an arrow's data as a preview: never an undo step, never a dirty board. */
function previewData(edge: Edge, data: unknown): void {
  edge.setData(data, { overwrite: true, ...DERIVED })
}

function restore(edge: Edge, look: Look): void {
  previewData(edge, look.data)
  edge.setTerminal('source', look.source as Edge.TerminalCellData, undefined, DERIVED)
  edge.setTerminal('target', look.target as Edge.TerminalCellData, undefined, DERIVED)
  edge.setVertices(look.vertices, DERIVED)
  if (look.router) edge.setRouter(look.router as Edge.RouterData, DERIVED)
  else edge.removeRouter(DERIVED)
  if (look.connector) edge.setConnector(look.connector as Edge.ConnectorData, DERIVED)
  else edge.removeConnector(DERIVED)
  if (look.label) edge.setLabelAt(0, look.label as Edge.Label, DERIVED)
}

const routerOf = (edge: Edge): string | undefined =>
  (edge.getData() as { router?: string } | undefined)?.router

/** The data of an arrow whose end is on another shape: its runs go with the old one. */
function movedData(data: unknown): unknown {
  const was = data as { props?: Record<string, unknown> }
  const props = changePath(was.props, { kind: 'end' })
  return props === was.props ? data : { ...was, props }
}

/**
 * The arrow with its end at the pointer: through its bends when it has them, else one straight
 * line from the other shape's outline.
 */
function previewToPoint(g: Graph, edge: Edge, end: ArrowEnd, other: string, p: Point): void {
  if (drawToPoint(g, edge, end, other, p)) return
  const fixed = end === 'source' ? 'target' : 'source'
  edge.setTerminal(fixed, { cell: other, connectionPoint: 'boundary' }, undefined, DERIVED)
  edge.setTerminal(end, { x: p.x, y: p.y }, undefined, DERIVED)
  edge.setVertices([], DERIVED)
  edge.setRouter({ name: 'normal' }, DERIVED)
  edge.setConnector({ name: 'normal' }, DERIVED)
  const label = edge.getLabelAt(0)
  if (!label) return
  const distance = readCanvasPath((edge.getData() as { props?: unknown }).props).labelAt ?? 0.5
  edge.setLabelAt(0, { ...label, position: { distance } }, DERIVED)
}

/** The arrow as it will be after a release on `node`: routed, unless it has its own router. */
function previewOnNode(g: Graph, edge: Edge, end: ArrowEnd, node: string, other: string): void {
  const fixed = end === 'source' ? 'target' : 'source'
  edge.setTerminal(fixed, { cell: other }, undefined, DERIVED)
  edge.setTerminal(end, { cell: node }, undefined, DERIVED)
  edge.setVertices([], DERIVED)
  edge.setRouter({ name: routerOf(edge) ?? 'manhattan' }, DERIVED)
  edge.setConnector({ name: 'rounded', args: { radius: 8 } }, DERIVED)
  routeCanvasNow(g)
}

const kindOf = (node: Node): string =>
  String((node.getData() as { kind?: unknown } | undefined)?.kind ?? node.shape)

function aimShapes(g: Graph): AimShape[] {
  return g
    .getNodes()
    .filter((n) => !isCanvasFrame(n))
    .map((n) => {
      const kind = kindOf(n)
      const { x, y, width, height } = n.getBBox()
      return {
        id: n.id,
        outline: kind === 'diamond' ? 'diamond' : kind === 'ellipse' ? 'ellipse' : 'rect',
        x,
        y,
        width,
        height,
        z: n.getZIndex() ?? 0
      }
    })
}

/** The arrows of the board but `except` and the one being drawn. */
const otherArrows = (g: Graph, except?: string): EdgeEnds[] =>
  g
    .getEdges()
    .filter((e) => e.id !== except && e.id !== DRAFT_ID)
    .map((e) => ({ source: e.getSourceCellId(), target: e.getTargetCellId() }))

export function useCanvasArrows(options: CanvasArrowsOptions): CanvasArrows {
  const { graph, bodyEl, hostEl, activeTool, selection } = options

  const overlay = ref<ArrowOverlayData>(EMPTY)
  const cursor = ref<ArrowCursor | null>(null)

  let gesture: Gesture | null = null
  /** The last click of an arrow drawn click by click: a press right after it makes a double one. */
  let clicked: { at: number; point: Point; on: 'shape' | 'board' | 'end' } | null = null
  /** The double-click to come is part of that drawing: nothing else answers it. */
  let swallowDouble = false
  /** The last press was taken here: the click and double-click it makes are ours too. */
  let taken = false
  /** The last press on an arrow, and the double press whose release will write. */
  let lastPress: { at: number; point: Point; cell: Cell; onDot: boolean } | null = null
  let writeNext: { edge: string; index?: number; start: Point } | null = null
  /** The shape lit now, the pointer it is lit for, and the dot under the pointer. */
  let lit: { node: string; at: Point } | null = null
  let hot: { edge: string; end: ArrowEnd } | { edge: string; index: number } | null = null

  // ── Reading the board ─────────────────────────────────────────────────────
  const local = (g: Graph, ev: MouseEvent): Point => {
    const p = g.clientToLocal(ev.clientX, ev.clientY)
    return { x: p.x, y: p.y }
  }

  const onBoard = (ev: Event): Element | null => {
    const host = hostEl.value
    return host && ev.target instanceof Element && host.contains(ev.target) ? ev.target : null
  }

  const inPane = (ev: MouseEvent): boolean => {
    const box = bodyEl.value
    return !!box && pointInRect({ x: ev.clientX, y: ev.clientY }, box.getBoundingClientRect())
  }

  const selectedArrows = (g: Graph): Edge[] =>
    selection.selectedIds.value
      .map((id) => g.getCellById(id))
      .filter((c): c is Edge => !!c && c.isEdge())

  /** The dots along the line of the one arrow selected alone, in the Select tool. */
  function pathDots(
    g: Graph
  ): { edge: Edge; shape: NonNullable<ReturnType<typeof shapeOf>> } | null {
    const selected = selectedArrows(g)
    if (selected.length !== 1 || activeTool.value !== 'select') return null
    // While an end is dragged only the end dots show.
    if (gesture?.kind === 'move') return null
    const shape = shapeOf(g, selected[0])
    return shape ? { edge: selected[0], shape } : null
  }

  /** Where an arrow's end is drawn, in graph-local units. */
  function endPoint(g: Graph, edge: Edge, end: ArrowEnd): Point | null {
    const view = g.findViewByCell(edge)
    if (!view?.isEdgeView()) return null
    // Not there until X6 has drawn the arrow once.
    const p = end === 'source' ? view.sourcePoint : view.targetPoint
    return p ? { x: p.x, y: p.y } : null
  }

  /**
   * The arrow whose text covers `p`, by the rectangle of its pill on the board: a text near an end
   * is half under the shape, which is drawn over it, and a press there is still the text's.
   */
  function textAt(g: Graph, p: Point): string | null {
    const at = g.localToClient(p.x, p.y)
    let found: string | null = null
    for (const edge of g.getEdges()) {
      const pill = g.findViewByCell(edge)?.container.querySelector('[data-canvas-pill]')
      if (pill && pointInRect(at, pill.getBoundingClientRect())) found = edge.id
    }
    return found
  }

  function sceneAt(g: Graph, target: Element, p: Point): PressScene {
    const zoom = g.zoom()
    const selected = selectedArrows(g)
    const cellOf = (selector: string): string | null =>
      target.closest(selector)?.getAttribute('data-cell-id') ?? null
    const nodeId = cellOf('.x6-node')
    const node = nodeId ? g.getCellById(nodeId) : null
    const frame = node?.isNode() && isCanvasFrame(node) ? node.id : null
    const shape = node?.isNode() && !frame ? node.id : null

    const dots: PressScene['dots'] = []
    if (selected.length === 1) {
      for (const end of ['source', 'target'] as const) {
        const at = endPoint(g, selected[0], end)
        if (at) {
          dots.push({
            edge: selected[0].id,
            end,
            distance: Math.hypot(at.x - p.x, at.y - p.y) * zoom
          })
        }
      }
    }
    const lines: PressScene['lines'] = []
    for (const edge of g.getEdges()) {
      const view = g.findViewByCell(edge)
      const closest = view?.isEdgeView() ? view.getClosestPoint(p) : null
      if (!closest) continue
      lines.push({
        edge: edge.id,
        distance: Math.hypot(closest.x - p.x, closest.y - p.y) * zoom,
        selected: selected.includes(edge)
      })
    }
    const along = pathDots(g)
    // A shape is drawn over every arrow, so a text under the pointer's shape is hidden there.
    const over = shape === null ? undefined : aimShapes(g).find((s) => s.id === shape)
    return {
      dots,
      pathDots: along?.shape.dots.map((dot, index) => ({
        edge: along.edge.id,
        index,
        distance: Math.hypot(dot.shown.x - p.x, dot.shown.y - p.y) * zoom
      })),
      label: target.closest('.x6-edge-label') ? cellOf('.x6-edge') : textAt(g, p),
      textDepth: over ? outlineDepth(over, p) * zoom : 0,
      handle: !!target.closest('.x6-widget-transform-resize'),
      port: target.closest('[magnet="true"]') ? shape : null,
      shape,
      lines,
      frame
    }
  }

  const takeAt = (g: Graph, target: Element, ev: MouseEvent): PressTake =>
    pressTakes(sceneAt(g, target, local(g, ev)))

  const isArrowTake = (
    take: PressTake
  ): take is Extract<PressTake, { kind: 'end' | 'dot' | 'label' | 'line' }> =>
    take.kind === 'end' || take.kind === 'dot' || take.kind === 'label' || take.kind === 'line'

  /** The shape that would take an end at `p`. */
  const aim = (g: Graph, p: Point, refuses: (id: string) => boolean): string | null =>
    aimAt(p, aimShapes(g), refuses, AIM_REACH / g.zoom())

  // ── The overlay ───────────────────────────────────────────────────────────
  function refresh(): void {
    const g = graph.value
    if (!g) return
    const toBody = (p: Point): Point => {
      const at = g.localToGraph(p.x, p.y)
      return { x: at.x, y: at.y }
    }
    const arrows =
      gesture?.kind === 'move'
        ? selectedArrows(g).filter((e) => e.id === (gesture as { edge: string }).edge)
        : selectedArrows(g)
    const dots: OverlayDot[] = []
    for (const edge of arrows) {
      for (const end of ['source', 'target'] as const) {
        const at = endPoint(g, edge, end)
        if (at) dots.push({ edge: edge.id, end, ...toBody(at) })
      }
    }

    let outline: OverlayOutline | null = null
    let dot: Point | null = null
    const node = lit ? g.getCellById(lit.node) : null
    if (lit && node?.isNode()) {
      const box = node.getBBox()
      const tl = toBody(box)
      const zoom = g.zoom()
      const kind = kindOf(node)
      outline = {
        node: node.id,
        shape: kind === 'diamond' ? 'diamond' : kind === 'ellipse' ? 'ellipse' : 'rect',
        x: tl.x,
        y: tl.y,
        width: box.width * zoom,
        height: box.height * zoom,
        radius: Number(node.attr('body/rx') ?? 0) * zoom
      }
      const side = aimSide(lit.at, box, AIM_SIDE_REACH / zoom)
      dot = side ? toBody(side) : null
    }
    const along = pathDots(g)
    const path = (along?.shape.dots ?? []).map((d) => ({
      edge: along!.edge.id,
      kind: d.kind,
      at: d.at,
      kept: d.kept,
      ...toBody(d.shown)
    }))
    const on = hot
    let under: Point | undefined
    if (on && 'end' in on) under = dots.find((d) => d.edge === on.edge && d.end === on.end)
    else if (on && along?.edge.id === on.edge) under = path[on.index]
    overlay.value = { outline, dots, path, hot: under ?? null, aim: dot }

    // X6 frames several selected cells together; arrows alone show their dots and no frame.
    const cells = g.getSelectedCells()
    bodyEl.value?.toggleAttribute(
      'data-canvas-only-arrows',
      cells.length > 0 && cells.every((c) => c.isEdge())
    )
  }

  function clearHover(): void {
    cursor.value = null
    lit = null
    hot = null
  }

  // ── Gestures ──────────────────────────────────────────────────────────────
  function begin(next: Gesture): void {
    cancel()
    gesture = next
    window.addEventListener('mousemove', onMove, LISTENER)
    window.addEventListener('mouseup', onUp, LISTENER)
  }

  /** Put the board back and stop listening; says what was in flight. */
  function end(): Gesture | null {
    const done = gesture
    const g = graph.value
    window.removeEventListener('mousemove', onMove, LISTENER)
    window.removeEventListener('mouseup', onUp, LISTENER)
    gesture = null
    clearHover()
    if (!done || !g) return done
    if (done.kind === 'slide' && g.getCellById(done.edge) === done.cell) {
      done.cell.setLabelAt(0, done.label, DERIVED)
    } else if (done.kind === 'shape' && g.getCellById(done.edge) === done.cell) {
      previewData(done.cell, done.data)
      routeCanvasNow(g)
    } else if (done.kind === 'move' && g.getCellById(done.edge) === done.cell) {
      restore(done.cell, done.look)
      routeCanvasNow(g)
    } else if ((done.kind === 'draw' || done.kind === 'clicks') && g.getCellById(DRAFT_ID)) {
      g.removeCell(DRAFT_ID, DERIVED)
      routeCanvasNow(g)
    }
    refresh()
    return done
  }

  function cancel(): void {
    clicked = null
    if (gesture) end()
  }

  /**
   * The tool that owns gestures changed. An arrow drawn click by click goes on while its own
   * tool is still the chosen one: Space only borrows the hand.
   */
  function toolChanged(): void {
    if (gesture?.kind !== 'clicks' || options.tool() !== 'arrow') cancel()
  }

  /** The shape a move would connect to at this pointer, or `null`. */
  function moveTarget(
    g: Graph,
    gs: Extract<Gesture, { kind: 'move' }>,
    ev: MouseEvent
  ): string | null {
    if (!inPane(ev)) return null
    const ends = {
      source: (gs.look.source as { cell?: string }).cell ?? '',
      target: (gs.look.target as { cell?: string }).cell ?? ''
    }
    const others = otherArrows(g, gs.edge)
    return aim(g, local(g, ev), (id) => refusesEnd(id, gs.end, ends, others))
  }

  function drawTarget(g: Graph, source: string, ev: MouseEvent): string | null {
    if (!inPane(ev)) return null
    const others = otherArrows(g)
    return aim(g, local(g, ev), (id) => refusesEnd(id, 'target', { source, target: '' }, others))
  }

  /** The draft arrow, made on the first move and again if a reload took it. */
  function draft(g: Graph, source: string): Edge {
    const now = g.getCellById(DRAFT_ID)
    if (now?.isEdge()) return now
    return g.addEdge(
      { ...operatorEdgeSpec(options.palette()), id: DRAFT_ID, source: { cell: source } },
      DERIVED
    )
  }

  /** Move the text to the point of its own line nearest the pointer. */
  function slide(g: Graph, gs: Extract<Gesture, { kind: 'slide' }>, ev: MouseEvent): void {
    const view = g.findViewByCell(gs.cell)
    if (g.getCellById(gs.edge) !== gs.cell || !view?.isEdgeView()) {
      cancel()
      return
    }
    // Measured on points of our own: X6's are off on a curve. There is no path until X6 has
    // drawn the arrow once.
    const nearest = nearestOnLine(pathPoints(view.path?.segments ?? []), local(g, ev))
    if (!nearest) return
    gs.at = Math.round(nearest.share * 1e4) / 1e4
    gs.cell.setLabelAt(0, { ...gs.label, position: { distance: gs.at } }, DERIVED)
    cursor.value = 'grabbing'
  }

  /** A drag of a dot, or of the line itself: what it will change, decided now. */
  function shapeGesture(
    g: Graph,
    edgeId: string,
    start: Point,
    toggle: boolean,
    index?: number
  ): Extract<Gesture, { kind: 'shape' }> | null {
    const cell = g.getCellById(edgeId)
    if (!cell?.isEdge()) return null
    const shape = shapeOf(g, cell)
    if (!shape) return null
    const from = g.clientToLocal(start.x, start.y)
    const press = { x: from.x, y: from.y }
    const plan =
      index === undefined
        ? planFromLine(shape.drawn, press)
        : planFromDot(shape.drawn, shape.dots[index], press)
    if (!plan) return null
    return {
      kind: 'shape',
      edge: edgeId,
      cell,
      data: cell.getData() as Record<string, unknown>,
      start,
      toggle,
      plan,
      labelAt: textShare(cell),
      made: null
    }
  }

  /** What the arrow's `props.path` takes from a shaping: the lists, and where its text stays. */
  const patchOf = (
    gs: Extract<Gesture, { kind: 'shape' }>,
    shaped: Shaped
  ): Shaped & { labelAt?: number } => ({
    ...shaped,
    ...(gs.labelAt === undefined ? {} : { labelAt: gs.labelAt })
  })

  function shapeTo(g: Graph, gs: Extract<Gesture, { kind: 'shape' }>, ev: MouseEvent): void {
    if (g.getCellById(gs.edge) !== gs.cell) {
      cancel()
      return
    }
    if (!gs.made && !dragged(g, gs.start, ev)) return
    const shaped = shapedAt(gs.plan, local(g, ev), g.zoom())
    const props = mergeCanvasPath(
      gs.data.props as Record<string, unknown> | undefined,
      patchOf(gs, shaped)
    )
    previewData(gs.cell, { ...gs.data, props })
    gs.made = { shaped, path: drawPreview(g, gs.cell) }
    cursor.value = 'grabbing'
    refresh()
  }

  /** The one change of a shaping drag; dragged back to where it was, it changes nothing. */
  function shapeDone(g: Graph, gs: Extract<Gesture, { kind: 'shape' }>): void {
    if (!gs.made || g.getCellById(gs.edge) !== gs.cell) return
    const { shaped, path } = gs.made
    const kept = path ? released(gs.plan, shaped, path, g.zoom()) : shaped
    const was = readCanvasPath(gs.data.props)
    const same =
      'bends' in kept
        ? JSON.stringify(kept.bends) === JSON.stringify(was.bends ?? [])
        : JSON.stringify(kept.runs) === JSON.stringify(was.runs ?? [])
    if (!same) setPath(gs.cell, patchOf(gs, kept))
  }

  /**
   * A double press on a dot: a bend or a moved run is taken away, and any other dot has nothing
   * to undo, so the press writes on the arrow as it does beside the dot.
   */
  function doubleDot(g: Graph, edgeId: string, index: number): void {
    const cell = g.getCellById(edgeId)
    if (!cell?.isEdge()) return
    const shape = shapeOf(g, cell)
    const dot = shape?.dots[index]
    const left = shape && dot ? removed(shape.drawn, dot) : null
    if (!left) return options.write(edgeId)
    const labelAt = textShare(cell)
    setPath(cell, { ...left, ...(labelAt === undefined ? {} : { labelAt }) })
  }

  /** A drag that began on a label, in Select, is a slide from here on. */
  function slideFrom(
    g: Graph,
    gs: Extract<Gesture, { kind: 'take' }>,
    ev: MouseEvent
  ): Extract<Gesture, { kind: 'slide' }> | null {
    const cell = g.getCellById(gs.edge)
    if (!gs.onLabel || !cell?.isEdge() || !dragged(g, gs.start, ev)) return null
    const label = cell.getLabelAt(0)
    return label ? { kind: 'slide', edge: gs.edge, cell, label, at: 0 } : null
  }

  /** What a new arrow holds: the operator's, through the bends clicked so far. */
  function newData(bends: Point[]): Record<string, unknown> {
    const data = operatorEdgeSpec(options.palette()).data as Record<string, unknown>
    if (bends.length === 0) return data
    return { ...data, props: { path: { bends } } }
  }

  /** The draft as it will be after a release here: on a shape, or through its bends to here. */
  function previewDraft(g: Graph, source: string, bends: Point[], ev: MouseEvent): void {
    const p = local(g, ev)
    const node = drawTarget(g, source, ev)
    lit = node ? { node, at: p } : null
    const edge = draft(g, source)
    previewData(edge, newData(bends))
    if (node) previewOnNode(g, edge, 'target', node, source)
    else {
      routeCanvasNow(g)
      previewToPoint(g, edge, 'target', source, p)
    }
  }

  function addArrow(g: Graph, source: string, target: string, bends: Point[]): void {
    const edge = g.addEdge({
      ...operatorEdgeSpec(options.palette()),
      data: newData(bends),
      source: { cell: source },
      target: { cell: target }
    })
    // Drawn with the tool, it is selected like a new shape, so Delete takes a mistake back.
    if (activeTool.value === 'arrow') {
      selection.selectMade(g, edge)
      options.toolDone('arrow')
    }
  }

  /** A click of an arrow drawn click by click: it ends it, adds a bend, or does nothing. */
  function clickOn(g: Graph, gs: Extract<Gesture, { kind: 'clicks' }>, ev: MouseEvent): void {
    const pressed = gs.pressed
    gs.pressed = null
    if (!pressed || !inPane(ev)) return
    if (!g.getCellById(gs.source)) {
      cancel()
      return
    }
    const release = { at: ev.timeStamp, point: { x: ev.clientX, y: ev.clientY } }
    const node = drawTarget(g, gs.source, ev)
    if (node) {
      end()
      addArrow(g, gs.source, node, gs.bends)
      clicked = { ...release, on: 'end' }
      return
    }
    const p = local(g, ev)
    // On a shape that refuses: nothing.
    if (aim(g, p, () => false)) return
    clicked = { ...release, on: 'board' }
    // Nor where the last bend already is, nor with no room for another.
    const last = gs.bends.at(-1)
    const again = !!last && Math.hypot(p.x - last.x, p.y - last.y) * g.zoom() <= DOUBLE_PX
    if (again || gs.bends.length >= MAX_ARROW_BENDS) return
    gs.bends = [...gs.bends, { x: Math.round(p.x), y: Math.round(p.y) }]
    previewDraft(g, gs.source, gs.bends, ev)
    refresh()
  }

  /** What the last click landed on, when this press makes a double one with it. */
  function secondPress(ev: MouseEvent): 'shape' | 'board' | 'end' | null {
    const was = clicked
    clicked = null
    const double =
      was &&
      ev.timeStamp - was.at <= DOUBLE_MS &&
      Math.hypot(ev.clientX - was.point.x, ev.clientY - was.point.y) <= DOUBLE_PX
    return double ? was.on : null
  }

  /** A press that belongs to an arrow drawn click by click. */
  function takeClick(ev: MouseEvent): boolean {
    const second = secondPress(ev)
    // A double one: on the first shape it opens its name, as it did; elsewhere it is nothing.
    if (second) {
      cancel()
      swallowDouble = second === 'end'
    } else if (gesture?.kind === 'clicks') {
      // With Space held the press pans the board, and the arrow waits.
      if (activeTool.value !== 'arrow') return false
      gesture.pressed = { x: ev.clientX, y: ev.clientY }
    } else return false
    taken = true
    ev.stopPropagation()
    ev.preventDefault()
    return true
  }

  function onMove(ev: MouseEvent): void {
    const g = graph.value
    let gs = gesture
    if (!g || !gs) return
    if (gs.kind === 'clicks') {
      if (!g.getCellById(gs.source)) cancel()
      else if (inPane(ev)) {
        previewDraft(g, gs.source, gs.bends, ev)
        refresh()
      }
      return
    }
    // No button held: the release landed somewhere the pane never heard about.
    if (ev.buttons === 0) {
      cancel()
      return
    }
    if (gs.kind === 'take') {
      // A drag that began on the line shapes it; one that began on the text slides it.
      const next =
        gs.onLabel || !dragged(g, gs.start, ev)
          ? slideFrom(g, gs, ev)
          : shapeGesture(g, gs.edge, gs.start, gs.toggle)
      if (!next) return
      gesture = next
      gs = next
    }
    if (gs.kind === 'shape') {
      shapeTo(g, gs, ev)
      return
    }
    if (gs.kind === 'slide') {
      slide(g, gs, ev)
      return
    }
    const p = local(g, ev)
    if (gs.kind === 'move') {
      const cell = g.getCellById(gs.edge)
      if (!cell?.isEdge()) {
        cancel()
        return
      }
      if (cell !== gs.cell) {
        gs.cell = cell
        gs.look = lookOf(cell)
      }
      const other = (gs.look[gs.end === 'source' ? 'target' : 'source'] as { cell: string }).cell
      const node = moveTarget(g, gs, ev)
      lit = node ? { node, at: p } : null
      const was = (gs.look[gs.end] as { cell?: string }).cell
      previewData(gs.cell, node === was ? gs.look.data : movedData(gs.look.data))
      if (node) previewOnNode(g, gs.cell, gs.end, node, other)
      else {
        routeCanvasNow(g)
        previewToPoint(g, gs.cell, gs.end, other, p)
      }
      cursor.value = 'grabbing'
    } else {
      if (!g.getCellById(gs.source)) {
        cancel()
        return
      }
      previewDraft(g, gs.source, [], ev)
    }
    refresh()
  }

  function onUp(ev: MouseEvent): void {
    const g = graph.value
    const gs = gesture
    if (!g || !gs || ev.button !== 0) return
    if (gs.kind === 'clicks') {
      clickOn(g, gs, ev)
      return
    }
    // A click changes nothing: with the reach, its release could find a shape the press did not.
    let node: string | null = null
    if ((gs.kind === 'move' || gs.kind === 'draw') && dragged(g, gs.start, ev)) {
      node = gs.kind === 'move' ? moveTarget(g, gs, ev) : drawTarget(g, gs.source, ev)
    }
    // Put back first: what follows is then the one change undo has to know about.
    end()
    if (gs.kind === 'slide') {
      const edge = g.getCellById(gs.edge)
      // Selected or not, the arrow stays as it was.
      if (edge === gs.cell) setLabelPlace(gs.cell, gs.at)
    } else if (
      gs.kind === 'take' ||
      ((gs.kind === 'move' || gs.kind === 'shape') && gs.toggle && !dragged(g, gs.start, ev))
    ) {
      finishTake(g, gs, ev)
    } else if (gs.kind === 'shape') {
      // Let go outside the pane it goes back, as an end does.
      if (inPane(ev)) shapeDone(g, gs)
    } else if (gs.kind === 'move') {
      const edge = g.getCellById(gs.edge)
      const was = (gs.look[gs.end] as { cell?: string }).cell
      if (node && node !== was && edge?.isEdge()) moveEnd(edge, gs.end, node)
    } else if (gs.byTool && !dragged(g, gs.start, ev)) {
      begin({ kind: 'clicks', source: gs.source, bends: [], pressed: null })
      clicked = { at: ev.timeStamp, point: gs.start, on: 'shape' }
    } else if (node && g.getCellById(gs.source)) {
      addArrow(g, gs.source, node, [])
    }
  }

  /** Did the pointer go far enough from the press, given in client pixels, to be a drag? */
  function dragged(g: Graph, start: Point, ev: MouseEvent): boolean {
    const from = g.clientToLocal(start.x, start.y)
    const to = local(g, ev)
    return isDrawGesture(from.x, from.y, to.x, to.y, g.zoom())
  }

  function finishTake(
    g: Graph,
    gs: Extract<Gesture, { kind: 'take' | 'move' | 'shape' }>,
    ev: MouseEvent
  ): void {
    if (dragged(g, gs.start, ev)) return
    const edge = g.getCellById(gs.edge)
    if (!edge) return
    if (!gs.toggle) selection.selectOnly(g, [gs.edge])
    else if (g.isSelected(edge)) g.unselect(edge)
    else g.select(edge)
  }

  // ── Writing ───────────────────────────────────────────────────────────────
  /** The arrow a press is the second of a double one on, and the dot of its path it is on. */
  function doublePress(
    g: Graph,
    target: Element,
    ev: MouseEvent
  ): { edge: string; index?: number } | null {
    const was = lastPress
    lastPress = null
    if (ev.shiftKey || ev.ctrlKey || ev.metaKey || !WRITING_TOOLS.includes(activeTool.value)) {
      return null
    }
    const take = takeAt(g, target, ev)
    if (!isArrowTake(take)) return null
    // The cell, not its id: an arrow removed and brought back between two presses is another.
    const cell = g.getCellById(take.edge)
    if (!cell) return null
    const point = { x: ev.clientX, y: ev.clientY }
    if (
      was?.cell === cell &&
      ev.timeStamp - was.at <= DOUBLE_MS &&
      Math.hypot(point.x - was.point.x, point.y - was.point.y) <= DOUBLE_PX
    ) {
      // A dot the first press brought up, by selecting the arrow, was not what was pressed.
      const dot = take.kind === 'dot' && was.onDot
      return { edge: take.edge, ...(dot ? { index: take.index } : {}) }
    }
    lastPress = { at: ev.timeStamp, point, cell, onDot: take.kind === 'dot' }
    return null
  }

  function onRelease(ev: MouseEvent): void {
    const next = writeNext
    writeNext = null
    const g = graph.value
    if (!g || !next || ev.button !== 0 || dragged(g, next.start, ev)) return
    if (next.index === undefined) options.write(next.edge)
    else doubleDot(g, next.edge, next.index)
  }

  function writeSelected(): boolean {
    const g = graph.value
    if (!g || !WRITING_TOOLS.includes(activeTool.value)) return false
    const ids = selection.selectedIds.value
    if (ids.length !== 1 || !g.getCellById(ids[0])?.isEdge()) return false
    options.write(ids[0])
    return true
  }

  // ── The body's events ─────────────────────────────────────────────────────
  function onPress(ev: MouseEvent): void {
    taken = false
    writeNext = null
    swallowDouble = false
    const g = graph.value
    const target = onBoard(ev)
    if (!g || !target || ev.button !== 0) return
    if (takeClick(ev)) return
    const start = { x: ev.clientX, y: ev.clientY }
    const double = doublePress(g, target, ev)
    if (double) writeNext = { ...double, start }
    let next: Gesture | null = null
    if (activeTool.value === 'arrow') {
      const source = aim(g, local(g, ev), () => false)
      if (source) next = { kind: 'draw', source, start, byTool: true }
    } else if (activeTool.value === 'select') {
      const take = takeAt(g, target, ev)
      const toggle = ev.shiftKey || ev.ctrlKey || ev.metaKey
      if (take.kind === 'end') {
        const cell = g.getCellById(take.edge) as Edge
        const { edge, end } = take
        next = { kind: 'move', edge, end, cell, look: lookOf(cell), start, toggle }
      } else if (take.kind === 'dot') {
        next = shapeGesture(g, take.edge, start, toggle, take.index)
      } else if (take.kind === 'label' || take.kind === 'line') {
        next = { kind: 'take', edge: take.edge, start, toggle, onLabel: take.kind === 'label' }
      } else if (take.kind === 'port') {
        next = { kind: 'draw', source: take.node, start, byTool: false }
      }
    }
    if (!next) return
    taken = true
    ev.stopPropagation()
    ev.preventDefault()
    begin(next)
    if (next.kind === 'move' || next.kind === 'shape') cursor.value = 'grabbing'
  }

  function onHover(ev: MouseEvent): void {
    // A button held is a drag, ours or X6's: ours writes the cursor itself.
    if (gesture || ev.buttons !== 0) return
    clearHover()
    const g = graph.value
    const target = onBoard(ev)
    if (g && target) {
      const p = local(g, ev)
      if (activeTool.value === 'arrow') {
        const node = aim(g, p, () => false)
        lit = node ? { node, at: p } : null
      } else if (activeTool.value === 'select') {
        const take = takeAt(g, target, ev)
        if (take.kind === 'end') {
          hot = { edge: take.edge, end: take.end }
          cursor.value = 'grab'
        } else if (take.kind === 'dot') {
          hot = { edge: take.edge, index: take.index }
          cursor.value = 'grab'
        } else if (take.kind === 'label') cursor.value = 'grab'
        else if (take.kind === 'line') cursor.value = 'pointer'
      }
    }
    refresh()
  }

  function onLeave(): void {
    if (gesture) return
    clearHover()
    refresh()
  }

  function onClickCapture(ev: MouseEvent): void {
    if (taken && onBoard(ev)) ev.stopPropagation()
  }

  /** A double-click near an arrow is the arrow's: no text is placed there. */
  function onDoubleClickCapture(ev: MouseEvent): void {
    const g = graph.value
    const target = onBoard(ev)
    const swallow = swallowDouble
    swallowDouble = false
    if (!g || !target || !WRITING_TOOLS.includes(activeTool.value)) return
    if (swallow || isArrowTake(takeAt(g, target, ev))) ev.stopPropagation()
  }

  // ── Following the board ───────────────────────────────────────────────────
  // X6 draws after the model changes, and pans and zooms without changing it: the overlay
  // follows what is on screen.
  const observer = new MutationObserver(() => refresh())
  /** The focus leaving the pane gives up an arrow drawn click by click. */
  function onFocusOut(ev: FocusEvent): void {
    if (gesture?.kind !== 'clicks') return
    const pane = bodyEl.value?.closest('[data-testid="diagram-pane"]')
    if (pane && !pane.contains(ev.relatedTarget as globalThis.Node | null)) cancel()
  }

  onMounted(() => {
    document.addEventListener('focusout', onFocusOut)
    if (hostEl.value) {
      observer.observe(hostEl.value, { subtree: true, childList: true, attributes: true })
    }
    window.addEventListener('blur', cancel)
  })
  watch([() => selection.selectedIds.value, activeTool], () => refresh(), { flush: 'post' })

  // Registered before the pane's own unmount hook, so the graph is still there to put back.
  onBeforeUnmount(() => {
    observer.disconnect()
    document.removeEventListener('focusout', onFocusOut)
    window.removeEventListener('blur', cancel)
    cancel()
  })

  return {
    overlay,
    cursor,
    onPress,
    onHover,
    onLeave,
    onClickCapture,
    onDoubleClickCapture,
    onRelease,
    writeSelected,
    // A press that has not moved yet counts too: whatever drops it drops the drag to come.
    inFlight: () => gesture !== null,
    cancel,
    toolChanged
  }
}
