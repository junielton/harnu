import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  type ComputedRef,
  type Ref,
  type ShallowRef
} from 'vue'
import type { Cell, Graph, Node } from '@antv/x6'
import { isCanvasFrame, operatorEdgeSpec } from '../components/canvas/canvas-graph'
import { FRAME_SHAPE } from '../components/canvas/canvas-cells'
import { arrowEdgeEnds, pointInRect, topmostNodeId } from '../components/canvas/canvas-arrow'
import {
  ERASE_REACH_PX,
  edgeWithinReach,
  eraseReach,
  eraseRemovalOrder,
  strokeSamples
} from '../components/canvas/canvas-erase'
import {
  isDrawGesture,
  operatorNode,
  placedRect,
  rectFromDrag
} from '../components/canvas/canvas-edit'
import {
  CANVAS_TOOLS,
  blankIntent,
  isShapeTool,
  nodeIntent,
  pressSpace,
  releaseSpace,
  shapeForTool,
  type CanvasTool,
  type ShapeTool,
  type ToolState
} from '../components/canvas/canvas-tools'
import type { CanvasPalette } from '../components/canvas/canvas-theme'
import type { CanvasRename } from './useCanvasRename'
import type { CanvasSelection } from './useCanvasSelection'

/**
 * The canvas pane's tool gestures (design.md §6, "Diagram pane"): draw, place, arrow, eraser,
 * pan, and Space held as a temporary Hand. New gestures belong here, not in the pane.
 *
 * A gesture starts on a graph or body event the pane wires to this, and ends on a `window`
 * listener this adds and removes itself. The Space release and the window losing focus are
 * listened for while the pane is mounted.
 */
export interface CanvasGesturesOptions {
  graph: ShallowRef<Graph | null>
  bodyEl: Ref<HTMLElement | null>
  /** The palette in force now. */
  palette: () => CanvasPalette
  toolState: Ref<ToolState>
  /** The tool that owns gestures now. */
  activeTool: Ref<CanvasTool>
  setToolState: (next: ToolState) => void
  markUsed: (tool: CanvasTool) => void
  /** A tool made something: note the use and hand the tool back. */
  toolDone: (tool: CanvasTool) => void
  focusBody: () => void
  nodeKind: (node: Node) => string
  takenIds: () => Set<string>
  selection: Pick<
    CanvasSelection,
    'rememberPress' | 'addBandToPress' | 'keepThroughRelease' | 'selectMade' | 'forgetRemoved'
  >
  text: Pick<CanvasRename, 'createNode' | 'startRename' | 'endPlaceTextBatch'>
}

export interface CanvasGestures {
  /** The body's capture-phase press: seen before X6 sees it. */
  onBodyMouseDownCapture: (ev: MouseEvent) => void
  /** Where the last press landed, in client pixels. */
  pressPoint: () => { x: number; y: number }
  onBlankMouseDown: (event: { e: MouseEvent }) => void
  onNodeMouseDown: (event: { e: MouseEvent; node: Node }) => void
  onEdgeMouseDown: (event: { e: MouseEvent; edge: Cell }) => void
  /** Is a gesture in flight? */
  inFlight: () => boolean
  cancelGesture: () => void
  /** End an Eraser stroke only: a redraw keeps every other gesture. */
  cancelErase: () => void
  holdSpace: () => void
  bodyCursor: ComputedRef<string>
  drawPreviewStyle: ComputedRef<Record<string, string> | null>
  arrowPreviewLine: ComputedRef<{ x1: number; y1: number; x2: number; y2: number } | null>
}

/** A tool gesture in flight, in graph-local coordinates where it matters. */
type Gesture =
  | {
      kind: 'create'
      tool: ShapeTool | 'text'
      start: { x: number; y: number }
      /** The node the press landed on, or `null` for empty board. */
      node: { id: string; shape: string } | null
    }
  | {
      kind: 'pan'
      client: { x: number; y: number }
      origin: { tx: number; ty: number }
      moved: boolean
    }
  | {
      kind: 'arrow'
      /** The node the arrow starts from. */
      source: string
    }
  | {
      kind: 'erase'
      /** What the press landed on: a blank press that never drags erases nothing. */
      on: 'blank' | 'cell'
      /** The press, graph-local, for the click-or-drag test. */
      start: { x: number; y: number }
      /** The last CLIENT point the stroke was probed at. */
      last: { x: number; y: number }
      /** Past the click threshold: from here on every move is probed. */
      dragged: boolean
      /** Everything the stroke has crossed, in marking order. */
      marked: Map<string, 'node' | 'edge'>
    }

type EraseGesture = Extract<Gesture, { kind: 'erase' }>

/**
 * The dimming a crossed-but-not-yet-erased cell gets (`design.md` §6, Eraser
 * mark). A class on the cell's VIEW, never a cell attribute: marking is not an
 * edit, so it never lights the dirty dot or enters the undo history.
 */
const ERASE_MARK = 'canvas-erase-mark'
/** The eraser's history batch: one stroke, one undo step. */
const ERASE_BATCH = 'erase'

/**
 * CAPTURE phase, and that is not a detail. X6 handles the drag's `mouseup` on
 * `document` and stops its propagation, so a bubble-phase listener on `window`
 * — the last hop in the bubble chain — never sees the release: the preview rect
 * stayed on screen and no box was ever created. Capture runs window → document
 * → target, so it lands before X6 can swallow it. Found in the real app;
 * jsdom's dispatch reaches the listener either way, so it does not reproduce
 * there. `removeEventListener` must be given the same flag or it removes
 * nothing. Every tool gesture (draw, place, pan) ends through it.
 */
const DRAW_LISTENER = { capture: true } as const

export function useCanvasGestures(options: CanvasGesturesOptions): CanvasGestures {
  const { graph, bodyEl, toolState, activeTool, focusBody, selection, text } = options

  // ── The press ─────────────────────────────────────────────────────────────
  /**
   * The press point in CLIENT pixels, read off the native event. The point X6
   * hands its `blank:mousedown`/`node:mousedown` listeners is snapped to the
   * 16px grid, which would put a placed shape up to 8px off the click and make a
   * pan jump on its first move — so every tool gesture starts from this instead.
   */
  let pressClient = { x: 0, y: 0 }

  function onBodyMouseDownCapture(ev: MouseEvent): void {
    pressClient = { x: ev.clientX, y: ev.clientY }
    selection.rememberPress()
  }

  function pressPoint(): { x: number; y: number } {
    return pressClient
  }

  // ── Gestures: draw, place, pan ────────────────────────────────────────────
  let gesture: Gesture | null = null

  /** A Hand gesture is in flight (the cursor reads `grabbing`). */
  const panning = ref(false)
  const bodyCursor = computed<string>(() =>
    panning.value
      ? 'grabbing'
      : (CANVAS_TOOLS.find((t) => t.id === activeTool.value)?.cursor ?? 'default')
  )

  /** The in-flight Rectangle draw, in graph-local coordinates; `null` when not drawing. */
  const drawStart = ref<{ x: number; y: number } | null>(null)
  const drawNow = ref<{ x: number; y: number } | null>(null)

  /**
   * The preview rectangle, positioned in the BODY's coordinate space. The graph
   * is panned and zoomed underneath, so the rect is computed in world units and
   * projected back through `localToClient` — drawing it in client pixels instead
   * would drift the moment the operator draws at anything but 100%.
   */
  const drawPreviewStyle = computed<Record<string, string> | null>(() => {
    const g = graph.value
    const a = drawStart.value
    const b = drawNow.value
    const box = bodyEl.value
    if (!g || !a || !b || !box) return null
    const tl = g.localToClient(Math.min(a.x, b.x), Math.min(a.y, b.y))
    const br = g.localToClient(Math.max(a.x, b.x), Math.max(a.y, b.y))
    const host = box.getBoundingClientRect()
    return {
      left: `${tl.x - host.left}px`,
      top: `${tl.y - host.top}px`,
      width: `${Math.max(0, br.x - tl.x)}px`,
      height: `${Math.max(0, br.y - tl.y)}px`
    }
  })

  /**
   * The in-flight Arrow, in graph-local coordinates: from the source node's
   * centre to the pointer. Drawn as an overlay, never as a graph cell, so the
   * preview can never enter the undo history or reach a Save.
   */
  const arrowFrom = ref<{ x: number; y: number } | null>(null)
  const arrowNow = ref<{ x: number; y: number } | null>(null)

  /** The preview line in the BODY's coordinate space, projected like the draw preview. */
  const arrowPreviewLine = computed<{ x1: number; y1: number; x2: number; y2: number } | null>(
    () => {
      const g = graph.value
      const a = arrowFrom.value
      const b = arrowNow.value
      const box = bodyEl.value
      if (!g || !a || !b || !box) return null
      const from = g.localToClient(a.x, a.y)
      const to = g.localToClient(b.x, b.y)
      const host = box.getBoundingClientRect()
      return {
        x1: from.x - host.left,
        y1: from.y - host.top,
        x2: to.x - host.left,
        y2: to.y - host.top
      }
    }
  )

  function beginGesture(next: Gesture): void {
    // A press after a lost release: end the old gesture first, or its listeners
    // stay doubled and an erase stroke's marks are left on the board for good.
    cancelGesture()
    gesture = next
    window.addEventListener('mousemove', onGestureMove, DRAW_LISTENER)
    window.addEventListener('mouseup', onGestureUp, DRAW_LISTENER)
  }

  function endGesture(): void {
    window.removeEventListener('mousemove', onGestureMove, DRAW_LISTENER)
    window.removeEventListener('mouseup', onGestureUp, DRAW_LISTENER)
    if (gesture?.kind === 'erase') clearEraseMarks(gesture)
    gesture = null
    drawStart.value = null
    drawNow.value = null
    arrowFrom.value = null
    arrowNow.value = null
    panning.value = false
  }

  /** Esc mid-gesture, or a tool switch: drop the gesture, create nothing. */
  function cancelGesture(): void {
    if (gesture) endGesture()
  }

  function cancelErase(): void {
    if (gesture?.kind === 'erase') cancelGesture()
  }

  function inFlight(): boolean {
    return gesture !== null
  }

  function onBlankMouseDown({ e }: { e: MouseEvent }): void {
    // Left button only: right-drag belongs to panning in every tool (see
    // `canvas-graph.ts`).
    if (e.button !== 0) return
    focusBody()
    const tool = activeTool.value
    if (tool === 'select') {
      // The plugin owns the drag (rubberband) and the click (clear selection).
      // `shift` makes the drag ADD to the selection — X6 replaces it natively.
      if (e.shiftKey) selection.addBandToPress()
      return
    }
    startToolGesture(tool, null)
  }

  function onNodeMouseDown({ e, node }: { e: MouseEvent; node: Node }): void {
    if (e.button !== 0) return
    const tool = activeTool.value
    // Select: X6's own select/move — nodes are interactive only in this tool.
    if (tool === 'select') return
    focusBody()
    startToolGesture(tool, { id: node.id, shape: options.nodeKind(node) })
  }

  /**
   * A press on an EDGE. Select keeps X6's own handling (select the edge). The
   * Eraser erases it. In every other tool an edge is not a target, so the press
   * is a press on blank board: Hand pans, Rectangle and Text place, Arrow does
   * nothing. Either way the tool owns it, so X6 must not select the edge on the
   * release (`keepThroughRelease`, set in `startToolGesture`).
   */
  function onEdgeMouseDown({ e, edge }: { e: MouseEvent; edge: Cell }): void {
    if (e.button !== 0) return
    const tool = activeTool.value
    if (tool === 'select') return
    focusBody()
    startToolGesture(tool, null, tool === 'eraser' ? edge.id : null)
  }

  function startToolGesture(
    tool: CanvasTool,
    node: { id: string; shape: string } | null,
    edgeId: string | null = null
  ): void {
    const g = graph.value
    if (!g) return
    // Whatever X6's Selection plugin does on this release, a non-Select tool
    // leaves the selection as it was unless it creates something.
    selection.keepThroughRelease()
    const { x, y } = g.clientToLocal(pressClient.x, pressClient.y)
    switch (tool) {
      case 'hand': {
        const t = g.translate()
        beginGesture({
          kind: 'pan',
          client: { ...pressClient },
          origin: { tx: t.tx, ty: t.ty },
          moved: false
        })
        panning.value = true
        return
      }
      case 'rectangle':
      case 'diamond':
      case 'ellipse':
        beginGesture({ kind: 'create', tool, start: { x, y }, node })
        drawStart.value = { x, y }
        drawNow.value = { x, y }
        return
      case 'text':
        // No preview: a text is placed at the press point whatever the drag.
        beginGesture({ kind: 'create', tool, start: { x, y }, node })
        return
      case 'arrow': {
        // Only a node starts an arrow (spec §5: no free arrows in v1). A press
        // on blank board shows nothing; the toolbar hint already says why.
        if (!node || node.shape === FRAME_SHAPE) return
        if (nodeIntent(tool, 'press', node.shape) !== 'start-arrow') return
        const cell = g.getCellById(node.id)
        if (!cell || !cell.isNode()) return
        const centre = cell.getBBox().getCenter()
        beginGesture({ kind: 'arrow', source: node.id })
        arrowFrom.value = { x: centre.x, y: centre.y }
        arrowNow.value = { x, y }
        return
      }
      case 'eraser': {
        const gs: Gesture = {
          kind: 'erase',
          on: node || edgeId ? 'cell' : 'blank',
          start: { x, y },
          last: { ...pressClient },
          dragged: false,
          marked: new Map()
        }
        beginGesture(gs)
        // A press on a node or an edge erases it even without a drag (spec §5),
        // so it is marked at once. A blank press marks nothing until it drags.
        const pressedCell = g.getCellById(node?.id ?? edgeId ?? '')
        if (pressedCell) markForErase(g, gs, pressedCell)
        return
      }
      default:
        return
    }
  }

  // ── Eraser (spec §5) ──────────────────────────────────────────────────────
  function markForErase(g: Graph, gs: EraseGesture, cell: Cell): void {
    if (gs.marked.has(cell.id)) return
    const view = g.findViewByCell(cell)
    if (!view) return
    view.addClass(ERASE_MARK)
    gs.marked.set(cell.id, cell.isEdge() ? 'edge' : 'node')
  }

  function clearEraseMarks(gs: EraseGesture): void {
    const g = graph.value
    if (!g) return
    for (const id of gs.marked.keys()) {
      const cell = g.getCellById(id)
      const view = cell ? g.findViewByCell(cell) : null
      view?.removeClass(ERASE_MARK)
    }
  }

  /**
   * Mark what lies under one CLIENT point of the stroke: every node there, and
   * every edge whose rendered path passes within `ERASE_REACH_PX` screen pixels.
   * A point outside the pane's body probes nothing — what lies there in world
   * space is hidden past the pane's edge, so the operator cannot mean it.
   */
  function probeErase(g: Graph, gs: EraseGesture, client: { x: number; y: number }): void {
    const box = bodyEl.value
    if (!box || !pointInRect(client, box.getBoundingClientRect())) return
    const p = g.clientToLocal(client.x, client.y)
    for (const n of g.getNodesFromPoint(p.x, p.y)) {
      if (!isCanvasFrame(n)) markForErase(g, gs, n)
    }
    // A frame is taken on its outline or name only, which is what takes the pointer there.
    const hit = document.elementFromPoint?.(client.x, client.y)?.closest('.x6-node')
    const frame = hit ? g.getCellById(hit.getAttribute('data-cell-id') ?? '') : null
    if (frame?.isNode() && isCanvasFrame(frame)) markForErase(g, gs, frame)
    const reach = eraseReach(g.zoom())
    for (const edge of g.getEdges()) {
      if (gs.marked.has(edge.id)) continue
      const view = g.findViewByCell(edge)
      const closest = view?.isEdgeView() ? view.getClosestPoint(p) : null
      if (edgeWithinReach(p, closest, reach)) markForErase(g, gs, edge)
    }
  }

  function moveErase(g: Graph, gs: EraseGesture, ev: MouseEvent): void {
    const client = { x: ev.clientX, y: ev.clientY }
    if (!gs.dragged) {
      const p = g.clientToLocal(client.x, client.y)
      // Under the click threshold the stroke is still a press: nothing beyond
      // the pressed cell is marked, so a plain press erases just that.
      if (!isDrawGesture(gs.start.x, gs.start.y, p.x, p.y, g.zoom())) return
      gs.dragged = true
      probeErase(g, gs, gs.last)
    }
    for (const s of strokeSamples(gs.last, client, ERASE_REACH_PX)) probeErase(g, gs, s)
    gs.last = client
  }

  /**
   * The release: remove everything the stroke marked as ONE undo step, edges
   * attached to an erased node included (X6 removes them with it, inside the
   * same batch). A blank press that never dragged erases nothing. The release
   * may land outside the pane or the window: the marks were made while the
   * operator could see them, so they are honoured either way.
   */
  function finishErase(g: Graph, gs: EraseGesture): void {
    if (gs.on === 'blank' && blankIntent('eraser', gs.dragged ? 'drag' : 'click') !== 'erase')
      return
    const ids = eraseRemovalOrder(gs.marked)
    if (ids.length === 0) return
    // Never nest: a placed text's batch is closed by its rename, which a press
    // elsewhere has already blurred — this only guards the impossible case.
    text.endPlaceTextBatch()
    g.startBatch(ERASE_BATCH)
    try {
      for (const id of ids) {
        const cell = g.getCellById(id)
        if (cell) g.removeCell(cell)
      }
    } finally {
      g.stopBatch(ERASE_BATCH)
    }
    // X6's Selection drops removed cells itself; the repair it runs after this
    // release must not bring one back.
    selection.forgetRemoved(g)
    options.markUsed('eraser')
  }

  function onGestureMove(ev: MouseEvent): void {
    const g = graph.value
    const gs = gesture
    if (!g || !gs) return
    if (gs.kind === 'pan') {
      const dx = ev.clientX - gs.client.x
      const dy = ev.clientY - gs.client.y
      if (dx !== 0 || dy !== 0) gs.moved = true
      g.translate(gs.origin.tx + dx, gs.origin.ty + dy)
      return
    }
    if (gs.kind === 'arrow') {
      const p = g.clientToLocal(ev.clientX, ev.clientY)
      arrowNow.value = { x: p.x, y: p.y }
      return
    }
    if (gs.kind === 'erase') {
      // No button held: the release landed somewhere the pane never heard about
      // (a native menu, say). Hovering on must not keep marking, and the next
      // release must not commit a stroke the operator already let go of.
      if (ev.buttons === 0) {
        cancelGesture()
        return
      }
      moveErase(g, gs, ev)
      return
    }
    if (isShapeTool(gs.tool)) {
      const p = g.clientToLocal(ev.clientX, ev.clientY)
      drawNow.value = { x: p.x, y: p.y }
    }
  }

  function onGestureUp(ev: MouseEvent): void {
    const gs = gesture
    // A right or middle release mid-stroke is not the end of an erase: only the
    // primary button that started it can commit it.
    if (gs?.kind === 'erase' && ev.button !== 0) return
    endGesture()
    const g = graph.value
    if (!g || !gs) return
    if (gs.kind === 'pan') {
      if (gs.moved) options.markUsed('hand')
      return
    }
    if (gs.kind === 'arrow') {
      finishArrow(g, gs.source, ev)
      return
    }
    if (gs.kind === 'erase') {
      finishErase(g, gs)
      return
    }
    const a = gs.start
    const p = g.clientToLocal(ev.clientX, ev.clientY)
    // Click or drag? BOTH ends are world coordinates measured through the
    // graph's own transform from NATIVE client points, and the threshold is
    // converted with `g.zoom()`. X6's wrapped event object is not a reliable
    // source of `clientX` in Electron — an earlier version read it there and
    // the comparison silently became `NaN >= 6`, so every drag was classified as
    // a click. jsdom did not reproduce it; the real app did.
    const dragged = isDrawGesture(a.x, a.y, p.x, p.y, g.zoom())
    const intent = gs.node
      ? nodeIntent(gs.tool, dragged ? 'drag' : 'press', gs.node.shape)
      : blankIntent(gs.tool, dragged ? 'drag' : 'click')
    switch (intent) {
      case 'place-shape':
        if (gs.tool === 'text') return
        text.createNode(
          operatorNode(
            placedRect(a.x, a.y, shapeForTool(gs.tool)),
            options.takenIds(),
            '',
            shapeForTool(gs.tool)
          ),
          gs.tool
        )
        return
      case 'draw-shape':
        if (gs.tool === 'text') return
        text.createNode(
          operatorNode(
            rectFromDrag(a.x, a.y, p.x, p.y),
            options.takenIds(),
            '',
            shapeForTool(gs.tool)
          ),
          gs.tool
        )
        return
      case 'place-text':
        text.createNode(
          operatorNode(placedRect(a.x, a.y, 'text'), options.takenIds(), '', 'text'),
          gs.tool
        )
        return
      case 'edit-text':
        // On the RELEASE, not the press: a press's default action moves focus to
        // the body, which would blur — and so commit — a rename opened on it.
        if (gs.node) text.startRename(gs.node.id)
        return
      default:
        return
    }
  }

  /**
   * The Arrow's release: an operator edge from `source` to the node on top under
   * the pointer, or nothing (see `arrowEdgeEnds`). A release outside the pane's
   * body is "elsewhere" even when a node lies under that point in world space,
   * hidden past the pane's edge: the operator cannot see it, so cannot mean it.
   */
  function finishArrow(g: Graph, source: string, ev: MouseEvent): void {
    const box = bodyEl.value
    if (!box || !pointInRect({ x: ev.clientX, y: ev.clientY }, box.getBoundingClientRect())) return
    const p = g.clientToLocal(ev.clientX, ev.clientY)
    const hits = g
      .getNodesFromPoint(p.x, p.y)
      .filter((n) => !isCanvasFrame(n))
      .map((n) => ({ id: n.id, zIndex: n.getZIndex() ?? 0 }))
    const sourceCell = g.getCellById(source)
    // The source can vanish mid-drag: a reload keeps an Arrow in flight (an
    // agent's write, a Save's echo), and the new document may no longer hold
    // it. An edge from a missing node would dangle. The preview is already gone
    // (`endGesture` ran before this).
    if (!sourceCell || !sourceCell.isNode()) return
    const outgoing = g.getOutgoingEdges(sourceCell) ?? []
    const ends = arrowEdgeEnds(
      source,
      topmostNodeId(hits),
      outgoing.map((e) => ({ source: e.getSourceCellId(), target: e.getTargetCellId() }))
    )
    if (!ends) return
    const edge = g.addEdge({
      ...operatorEdgeSpec(options.palette()),
      source: { cell: ends.source },
      target: { cell: ends.target }
    })
    // Selected, like a new shape: a Delete right after takes a mistake back.
    selection.selectMade(g, edge)
    options.toolDone('arrow')
  }

  // ── Space held: a temporary Hand (spec §4.3) ──────────────────────────────
  function holdSpace(): void {
    if (!toolState.value.spaceHeld) options.setToolState(pressSpace(toolState.value))
  }

  /** Releasing Space restores the tool. Not focus-gated: a release must always land. */
  function onWindowKeyup(ev: KeyboardEvent): void {
    if (ev.key !== ' ' || !toolState.value.spaceHeld) return
    ev.preventDefault()
    options.setToolState(releaseSpace(toolState.value))
  }

  /** The window lost focus: a Space keyup will never arrive here (Review Focus 3),
   *  so the pane must not stay stuck in Hand. */
  function onWindowBlur(): void {
    // A gesture in flight may never see its release either (it can land in
    // another window), so it goes too — no preview left on screen.
    cancelGesture()
    if (toolState.value.spaceHeld) options.setToolState(releaseSpace(toolState.value))
  }

  onMounted(() => {
    window.addEventListener('keyup', onWindowKeyup)
    window.addEventListener('blur', onWindowBlur)
  })

  // Registered before the pane's own unmount hook, so the graph is still there
  // for the eraser to take its marks off.
  onBeforeUnmount(() => {
    window.removeEventListener('keyup', onWindowKeyup)
    window.removeEventListener('blur', onWindowBlur)
    endGesture()
  })

  return {
    onBodyMouseDownCapture,
    pressPoint,
    onBlankMouseDown,
    onNodeMouseDown,
    onEdgeMouseDown,
    inFlight,
    cancelGesture,
    cancelErase,
    holdSpace,
    bodyCursor,
    drawPreviewStyle,
    arrowPreviewLine
  }
}
