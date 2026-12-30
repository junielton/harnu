import { ref, type Ref, type ShallowRef } from 'vue'
import type { Cell, Graph } from '@antv/x6'
import { isCanvasFrame } from '../components/canvas/canvas-graph'
import { FRAME_SHAPE, type X6CellSpec } from '../components/canvas/canvas-cells'
import { duplicateOperatorNode, type CanvasDocumentDraft } from '../components/canvas/canvas-edit'
import type { CanvasNode } from '../../../main/canvas-core'

/**
 * The canvas pane's selection (design.md §6, "Diagram pane"): the mirror the panel reads, the
 * repair around X6's own mouseup handling, and the two actions that work on what is selected.
 *
 * It adds no listeners of its own. The pane wires the graph events to it in `wireEditing`, where
 * their order against the Selection plugin's listeners is decided.
 */
export interface CanvasSelectionOptions {
  graph: ShallowRef<Graph | null>
  /** The operator, not the pane's own repair, selected something. */
  onOperatorSelect: () => void
  /** The board as it stands, unsaved edits included; `null` with no document. */
  draft: () => CanvasDocumentDraft | null
  takenIds: () => Set<string>
  toCell: (node: CanvasNode) => X6CellSpec
}

export interface CanvasSelection {
  /** The selection, mirrored from X6's `selection:changed` so the panel can react. */
  selectedIds: Ref<string[]>
  /** A press, seen before X6: remember the selection it is about to change. */
  rememberPress: () => void
  /** `shift`+drag in Select: union the old selection back in once the band finishes. */
  addBandToPress: () => void
  /** A tool other than Select owns this gesture: the selection stays as it was. */
  keepThroughRelease: () => void
  /** Select what a gesture has just made, and keep it through the release. */
  selectMade: (g: Graph, cell: Cell) => void
  /** Cells were removed mid-gesture: the repair must not bring one back. */
  forgetRemoved: (g: Graph) => void
  /** Replace the selection with these ids. */
  selectOnly: (g: Graph, ids: readonly string[]) => void
  /** Put the selection back after a redraw: the pane re-selecting, not the operator. */
  reselect: (g: Graph, ids: readonly string[]) => void
  onBlankMouseUp: () => void
  restorePendingSelection: () => void
  onSelectionChanged: (event: { selected: Cell[] }) => void
  deleteSelection: () => void
  duplicateSelection: () => void
}

export function useCanvasSelection(options: CanvasSelectionOptions): CanvasSelection {
  const { graph } = options
  const selectedIds = ref<string[]>([])

  // ── Selection bookkeeping around X6's own mouseup handling ────────────────
  /**
   * The selection as it stood just BEFORE this press, captured on the body in
   * the capture phase — i.e. before X6 sees the event. It has to be that early:
   * X6's rubberband `clean()`s the selection as it starts, inside the very
   * `blank:mousedown` dispatch the pane listens to.
   */
  let preGestureSelection: string[] = []
  /** `shift`+drag in Select: union this back in once the rubberband finishes. */
  let additiveSelection: string[] | null = null
  /**
   * What the selection must be once X6 finishes the current release. A tool
   * other than Select owns its gesture, but X6's Selection plugin still reacts
   * to the same mouseup — `cell:mouseup` selects the pressed node and
   * `blank:click` clears everything. Both run after the pane's capture-phase
   * release, so the pane re-applies its answer after them.
   */
  let pendingSelection: string[] | null = null
  /** The pane, not the operator, is re-selecting: not a use of the Select tool. */
  let repairingSelection = false

  function rememberPress(): void {
    const g = graph.value
    preGestureSelection = g ? g.getSelectedCells().map((c) => c.id) : []
    additiveSelection = null
    pendingSelection = null
  }

  function addBandToPress(): void {
    additiveSelection = [...preGestureSelection]
  }

  function keepThroughRelease(): void {
    pendingSelection = [...preGestureSelection]
  }

  function selectMade(g: Graph, cell: Cell): void {
    g.cleanSelection()
    g.select(cell)
    pendingSelection = [cell.id]
  }

  function forgetRemoved(g: Graph): void {
    if (pendingSelection) pendingSelection = pendingSelection.filter((id) => g.getCellById(id))
  }

  function selectIds(g: Graph, ids: readonly string[]): void {
    const cells = ids.map((id) => g.getCellById(id)).filter((c) => c !== null)
    if (cells.length > 0) g.select(cells)
  }

  function selectOnly(g: Graph, ids: readonly string[]): void {
    g.cleanSelection()
    g.select(ids.map((id) => g.getCellById(id)).filter((c) => c !== null))
  }

  function reselect(g: Graph, ids: readonly string[]): void {
    repairingSelection = true
    try {
      selectIds(g, ids)
    } finally {
      repairingSelection = false
    }
  }

  function restorePendingSelection(): void {
    const g = graph.value
    const ids = pendingSelection
    // NOT consumed here: one release can reach X6 as BOTH `cell:mouseup` and
    // `blank:click` — an Eraser press removes the very view it landed on, so X6
    // reads the rest of that release as blank board and clears the selection
    // again after the first repair. It is reset by the next press instead
    // (`rememberPress`).
    if (!g || !ids) return
    repairingSelection = true
    try {
      g.cleanSelection()
      selectIds(g, ids)
    } finally {
      repairingSelection = false
    }
  }

  /**
   * The rubberband has just replaced the selection. A band never picks a frame (it is picked
   * by its outline or name), and with shift the old selection is added back.
   */
  function onBlankMouseUp(): void {
    const g = graph.value
    const ids = additiveSelection
    additiveSelection = null
    if (!g) return
    const frames = g.getSelectedCells().filter((c) => c.isNode() && isCanvasFrame(c))
    if (frames.length > 0) g.unselect(frames)
    if (ids) selectIds(g, ids)
  }

  function onSelectionChanged({ selected }: { selected: Cell[] }): void {
    selectedIds.value = selected.map((c) => c.id)
    if (!repairingSelection && selected.length > 0) options.onOperatorSelect()
  }

  // ── Delete, duplicate ─────────────────────────────────────────────────────
  function deleteSelection(): void {
    const g = graph.value
    if (!g) return
    const cells = g.getSelectedCells()
    if (cells.length === 0) return
    g.removeCells(cells)
  }

  /**
   * Duplicate the selected NODES (⌘/Ctrl-D). Stamped `operator` rather than
   * inheriting the source's stamp — see `duplicateOperatorNode`. Edges are not
   * duplicated: a copied edge would have to point at the copies or at the
   * originals, and neither answer is right often enough to guess.
   */
  function duplicateSelection(): void {
    const g = graph.value
    const draft = g ? options.draft() : null
    if (!g || !draft) return
    const selected = new Set(g.getSelectedCells().map((c) => c.id))
    const sources = draft.nodes.filter((n) => selected.has(n.id) && n.shape !== FRAME_SHAPE)
    if (sources.length === 0) return
    const taken = options.takenIds()
    const created: string[] = []
    for (const source of sources) {
      const copy = duplicateOperatorNode(source, taken)
      taken.add(copy.id)
      g.addNode(options.toCell(copy))
      created.push(copy.id)
    }
    selectOnly(g, created)
  }

  return {
    selectedIds,
    rememberPress,
    addBandToPress,
    keepThroughRelease,
    selectMade,
    forgetRemoved,
    selectOnly,
    reselect,
    onBlankMouseUp,
    restorePendingSelection,
    onSelectionChanged,
    deleteSelection,
    duplicateSelection
  }
}
