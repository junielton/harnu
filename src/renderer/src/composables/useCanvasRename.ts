import { nextTick, onBeforeUnmount, ref, type Ref, type ShallowRef } from 'vue'
import type { Cell, Graph, Node } from '@antv/x6'
import { isCanvasFrame } from '../components/canvas/canvas-graph'
import type { X6CellSpec } from '../components/canvas/canvas-cells'
import { FRAME_NAME_INSET, FRAME_NAME_X, FRAME_NAME_Y } from '../components/canvas/canvas-text'
import { operatorNode, placedRect } from '../components/canvas/canvas-edit'
import { blankIntent, type CanvasTool } from '../components/canvas/canvas-tools'
import type { CanvasNode } from '../../../main/canvas-core'

/**
 * Writing on the canvas pane (design.md §6, "Diagram pane"): the inline rename, and placing a new
 * node, which opens that rename. The two are one job because a placed text is only finished once
 * its name is written, and both share the history batch that says so.
 *
 * The input is in the pane's template and its handlers are bound there, so this adds no listeners.
 */
export interface CanvasRenameOptions {
  graph: ShallowRef<Graph | null>
  bodyEl: Ref<HTMLElement | null>
  /** The template ref of the rename input, declared by the pane. */
  renameEl: Ref<HTMLInputElement | null>
  focusBody: () => void
  /** The tool that owns gestures now. */
  activeTool: Ref<CanvasTool>
  /** The press that is in progress or just ended, in client pixels. */
  pressPoint: () => { x: number; y: number }
  nodeKind: (node: Node) => string
  takenIds: () => Set<string>
  toCell: (node: CanvasNode) => X6CellSpec
  selectMade: (g: Graph, cell: Cell) => void
  /** A tool made something: note the use and hand the tool back. */
  toolDone: (tool: CanvasTool) => void
}

export interface CanvasRenameState {
  id: string
  value: string
  left: number
  top: number
  width: number
  height: number
}

export interface CanvasRename {
  /** The rename in progress, positioned over its node; `null` when none. */
  rename: Ref<CanvasRenameState | null>
  startRename: (nodeId: string) => void
  commitRename: () => void
  cancelRename: () => void
  createNode: (node: CanvasNode, tool: CanvasTool) => void
  placeTextOnDoubleClick: () => void
  endPlaceTextBatch: () => void
}

export function useCanvasRename(options: CanvasRenameOptions): CanvasRename {
  const { graph, bodyEl, renameEl, focusBody, nodeKind } = options

  /**
   * Add a node the operator just made, select it, and open its rename: a new
   * shape is always unlabelled, and making them double-click the thing they are
   * already looking at is a step with no decision in it. Then the tool reverts
   * to Select unless Lock is on (spec §4.3).
   */
  function createNode(node: CanvasNode, tool: CanvasTool): void {
    const g = graph.value
    if (!g) return
    // A text is only finished once it has a label, so the add and whatever its
    // rename does (label it, or remove it again) are ONE undo step.
    if (node.shape === 'text') beginPlaceTextBatch(g)
    const cell = g.addNode(options.toCell(node))
    options.selectMade(g, cell)
    options.toolDone(tool)
    void nextTick(() => startRename(node.id))
  }

  /**
   * The history batch a placed text holds open until its rename ends. Without
   * it the add and the rename's label (or its removal, on an empty commit) are
   * two undo steps, and one ⌘Z brings back an invisible empty text that a Save
   * would then write. Closed by `commitRename`/`cancelRename`, and defensively
   * by every path that could otherwise leave it open: a re-render (reload, a
   * disk change, a theme switch) and unmount.
   */
  const PLACE_TEXT_BATCH = 'place-text'
  let placeTextBatch: Graph | null = null

  function beginPlaceTextBatch(g: Graph): void {
    endPlaceTextBatch()
    g.startBatch(PLACE_TEXT_BATCH)
    placeTextBatch = g
  }

  function endPlaceTextBatch(): void {
    const g = placeTextBatch
    placeTextBatch = null
    g?.stopBatch(PLACE_TEXT_BATCH)
  }

  /**
   * Double-click on empty board: in Select, place a text (Excalidraw idiom),
   * centred on the second press — the raw point, not X6's grid-snapped one.
   */
  function placeTextOnDoubleClick(): void {
    const g = graph.value
    if (!g || rename.value) return
    if (blankIntent(options.activeTool.value, 'dblclick') !== 'place-text') return
    const press = options.pressPoint()
    const { x, y } = g.clientToLocal(press.x, press.y)
    createNode(operatorNode(placedRect(x, y, 'text'), options.takenIds(), '', 'text'), 'text')
  }

  // ── Double-click renames (AC U3-1) ────────────────────────────────────────
  const rename = ref<CanvasRenameState | null>(null)

  function startRename(nodeId: string): void {
    const g = graph.value
    const box = bodyEl.value
    if (!g || !box) return
    const cell = g.getCellById(nodeId)
    if (!cell || !cell.isNode()) return
    const own = cell.getBBox()
    // A frame's name is renamed where it is written, not over the whole frame.
    const bbox = isCanvasFrame(cell)
      ? {
          x: own.x + FRAME_NAME_X / 2,
          y: own.y,
          width: own.width - FRAME_NAME_INSET / 2,
          height: 2 * FRAME_NAME_Y
        }
      : own
    const tl = g.localToClient(bbox.x, bbox.y)
    const br = g.localToClient(bbox.x + bbox.width, bbox.y + bbox.height)
    const host = box.getBoundingClientRect()
    rename.value = {
      id: nodeId,
      value: String(cell.attr('label/text') ?? cell.attr('text/text') ?? ''),
      left: tl.x - host.left,
      top: tl.y - host.top,
      width: Math.max(48, br.x - tl.x),
      height: Math.max(20, br.y - tl.y)
    }
    void nextTick(() => {
      renameEl.value?.focus()
      renameEl.value?.select()
    })
  }

  /**
   * Commit the rename to BOTH X6 attribute paths in ONE `attr` call (§4.5, spike
   * trap 3). Both, because a reader that picks the path we did not write reports
   * the name the node had before the rename; one call, because two would cost the
   * operator two presses of undo to take back one rename.
   */
  function commitRename(): void {
    try {
      applyRename()
    } finally {
      endPlaceTextBatch()
    }
  }

  function applyRename(): void {
    const r = rename.value
    rename.value = null
    // The input is about to leave the DOM, taking focus to `<body>` with it —
    // and every board shortcut is gated on the focus being INSIDE this pane, so
    // without this the operator would have to click the board again before
    // Delete or undo did anything.
    void nextTick(focusBody)
    const g = graph.value
    if (!g || !r) return
    const cell = g.getCellById(r.id)
    if (!cell || !cell.isNode()) return
    // A text node IS its label: committed empty, it would be an invisible node
    // nobody can find again, so it goes (spec §5). A framed shape stays,
    // unlabelled.
    if (nodeKind(cell) === 'text' && r.value.trim() === '') {
      g.removeCell(cell)
      return
    }
    cell.attr({ text: { text: r.value }, label: { text: r.value } })
  }

  function cancelRename(): void {
    const r = rename.value
    rename.value = null
    void nextTick(focusBody)
    // Esc on a text that was never given a label (a fresh Text-tool placement)
    // leaves nothing behind, for the same reason an empty commit does not.
    const g = graph.value
    const cell = g && r ? g.getCellById(r.id) : null
    if (g && cell && cell.isNode() && nodeKind(cell) === 'text') {
      const label = String(cell.attr('label/text') ?? cell.attr('text/text') ?? '')
      if (label.trim() === '') g.removeCell(cell)
    }
    endPlaceTextBatch()
  }

  // Registered before the pane's own unmount hook, so the graph is still there.
  onBeforeUnmount(endPlaceTextBatch)

  return {
    rename,
    startRename,
    commitRename,
    cancelRename,
    createNode,
    placeTextOnDoubleClick,
    endPlaceTextBatch
  }
}
