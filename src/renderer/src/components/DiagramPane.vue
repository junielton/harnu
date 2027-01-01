<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  shallowRef,
  watch
} from 'vue'
import { useFocusRegion } from '../composables/useTerminalFocus'
import { forgetDraft, setDraftDirty } from '../lib/unsaved-drafts'
import { useI18n } from 'vue-i18n'
import { Minus, Plus, Redo2, RotateCcw, Save, Scan, Shapes, Undo2 } from '@lucide/vue'
import { ObjectExt, type Cell, type Graph, type Node } from '@antv/x6'
import CanvasToolbar from './CanvasToolbar.vue'
import CanvasExportMenu from './CanvasExportMenu.vue'
import CanvasTextSheet from './CanvasTextSheet.vue'
import { useCanvasExport } from '../composables/useCanvasExport'
import { useCanvasNextStep } from '../composables/useCanvasNextStep'
import { useCanvasSheet } from '../composables/useCanvasSheet'
import CanvasPropertiesPanel from './CanvasPropertiesPanel.vue'
import CanvasArrowOverlay from './CanvasArrowOverlay.vue'
import { useHelpersStore, type AnyHelperPane } from '../stores/helpers'
import { useThemeStore } from '../stores/theme'
import { useUiStore } from '../stores/ui'
import { useCanvasSelection } from '../composables/useCanvasSelection'
import { useCanvasRename } from '../composables/useCanvasRename'
import { useCanvasScroll } from '../composables/useCanvasScroll'
import { useCanvasClipboard } from '../composables/useCanvasClipboard'
import type { CanvasPasteRefusal } from '../../../main/canvas-paste'
import { useCanvasContent } from '../composables/useCanvasContent'
import CanvasIconPicker from './CanvasIconPicker.vue'
import { CANVAS_POPOVER_SAVE } from './canvas/canvas-popover'
import { CANVAS_ICON_PATHS } from './canvas/canvas-icons'
import { useCanvasGestures } from '../composables/useCanvasGestures'
import { useCanvasArrows } from '../composables/useCanvasArrows'
import { useCanvasImages } from '../composables/useCanvasImages'
import { useCanvasKeys } from '../composables/useCanvasKeys'
import {
  arrowActions,
  runArrowAction,
  type CanvasAction,
  automaticArrow,
  lineChosen,
  shownLine
} from './canvas/canvas-arrow-actions'
import {
  applyCanvasPalette,
  CANVAS_DERIVED_CHANGE,
  createCanvasGraph,
  fitCanvas,
  hideCanvasResizeHandles,
  isCanvasFrame,
  missingCanvasPlugins,
  openCanvasResizeHandleId,
  renderCanvasDocument,
  restyleCanvasEdge,
  restyleCanvasNode,
  setCanvasPortsVisible,
  showCanvasResizeHandles,
  setCanvasRubberband,
  zoomCanvasBy
} from './canvas/canvas-graph'
import { setCanvasFileOrder } from './canvas/canvas-routing'
import { toX6Edge, toX6Node, type ResolvedImages, type X6CellSpec } from './canvas/canvas-cells'
import { resolveImages } from './canvas/canvas-images'
import {
  takenCellIds,
  buildCanvasDocumentFromCells,
  type CanvasDocumentDraft,
  type CanvasStackMode
} from './canvas/canvas-edit'
import {
  liveStackOrder,
  reorderStack,
  stackRanks,
  type LayerMove,
  type StackNode
} from './canvas/canvas-layers'
import { readCanvasPalette, type CanvasPalette } from './canvas/canvas-theme'
import {
  EDGE_STYLE_KIND,
  mergeCanvasStyle,
  panelValues,
  sharedStyleOptions,
  stylePanelCollapsed,
  stylePanelTop,
  styleKeysFor,
  styleOptionsFor,
  type CanvasStyleKey,
  type CanvasStylePatch,
  type StyleOptions
} from './canvas/canvas-style'
import {
  INITIAL_TOOL_STATE,
  afterCreate,
  effectiveTool,
  nodeIntent,
  selectTool,
  toggleLock,
  toolbarNeedsOwnRow,
  type CanvasTool,
  type ToolState
} from './canvas/canvas-tools'
import type { CanvasDocument, CanvasNode } from '../../../main/canvas-core'
import type { HelperPane } from '../../../preload'

/**
 * File-backed canvas viewer pane (T218 U2, spec §6, design.md §6 — "Diagram
 * pane"). Mounts AntV X6 over a `*.capycanvas.json` document read through U1's
 * confined `canvas:read` IPC and draws it in Harnu's tokens.
 *
 * **An editor since T218 U3 (spec §6, §7).** The operator draws, renames,
 * connects, selects, resizes, deletes, undoes and redoes against the in-memory
 * graph; NOTHING touches the file until an explicit Save (§7.1). Save goes
 * through U1's confined writer, which validates before it writes a byte — this
 * pane never serializes to disk itself.
 *
 * The tool gestures, the selection, renaming, images and the window keys live in
 * `composables/useCanvas*.ts`; this component wires them to the graph and the
 * template. A new gesture goes there (`tests/canvas-gestures.test.ts` holds the
 * size of this file).
 *
 * **The three cases in §7.3 are the whole subtlety.** The file can change under
 * a pane that is *clean* (case A — reload silently, keep the viewport, drop the
 * undo history because it now describes a document that no longer exists) or
 * under one that is *dirty* (case B — never reload; raise the stale banner and
 * let the operator choose). Case C is what happens if they then Save: last
 * write wins, deliberately, and the banner is what makes that informed rather
 * than silent.
 *
 * NON-PTY, like the Markdown/Memory/Explorer panes: reproducible from its
 * `filePath`, never enters `liveHelpers`, mounts and unmounts freely. The
 * terminal's detach-not-dispose rule does not apply — the graph is disposed on
 * unmount and rebuilt on the next mount.
 */
interface Props {
  /** The shared pane union (TabPaneLayer routes only `type:'canvas'` here). */
  pane: AnyHelperPane
  worktreePath: string
}
const props = defineProps<Props>()

const { t } = useI18n()
const helpers = useHelpersStore()
const theme = useThemeStore()
const ui = useUiStore()

/** The pane's persisted `filePath` (TabPaneLayer guarantees a canvas pane). */
const filePath = computed<string>(() => (props.pane as HelperPane).filePath ?? '')

/** Cross-platform basename/dirname — the renderer has no node `path`. */
function basename(p: string): string {
  return (
    p
      .replace(/[/\\]+$/, '')
      .split(/[/\\]/)
      .pop() || p
  )
}
function dirname(p: string): string {
  const trimmed = p.replace(/[/\\]+$/, '')
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return idx <= 0 ? trimmed : trimmed.slice(0, idx)
}

const fileName = computed<string>(() => basename(filePath.value))

type ViewState = { status: 'loading' } | { status: 'ready' } | { status: 'error'; code: string }
const state = ref<ViewState>({ status: 'loading' })

/** The last document read from disk — the authority this pane renders (spec §4). */
const doc = shallowRef<CanvasDocument | null>(null)
/** `props.src` → `data:` URL for every image node whose asset could be read. */
const images = ref<ResolvedImages>({})
/** Zoom percentage shown in the control cluster; kept in sync with the graph. */
const zoomPct = ref(100)

// ── Edit state (spec §7.1) ────────────────────────────────────────────────
/**
 * Unsaved edits present? Drives the dirty dot, the Save enablement and every
 * discard guard.
 *
 * A BOOLEAN, not a content comparison like `MarkdownPane`'s: spec §7.1 defines
 * it as "appears on the first change and clears on a successful Save", and the
 * honest alternative — re-serializing the whole graph on every mutation to
 * diff it — would run per `mousemove` of a node drag against a document capped
 * at 2,000 nodes. The cost of the simpler rule is that undoing back to the
 * original state still reads as dirty; the cost of that is one Save writing
 * bytes identical to what is already on disk, which is harmless.
 */
const dirty = ref(false)
/** A box's open field holds something the board does not have yet (canvas shapes S-1). */
const visitPending = ref(false)
const unsaved = computed(() => dirty.value || visitPending.value)
// Tabs shell S-6: the unsaved edits are unsaved work for the rest of the app too (the pane cap never recycles this
// pane, a close from anywhere asks first, the quit guard names the file), as a markdown pane's are.
watch(
  [unsaved, filePath],
  ([isDirty, path]) => {
    setDraftDirty(
      { paneId: props.pane.id, filePath: path, worktreePath: props.worktreePath },
      isDirty
    )
  },
  { immediate: true }
)
// The edits live in this component: once it is gone they are gone, so nothing is left to guard.
onBeforeUnmount(() => forgetDraft(props.pane.id))
/** §7.3 case B: the file moved under a pane with unsaved edits. */
const staleOnDisk = ref(false)
const canUndo = ref(false)
const canRedo = ref(false)
const saving = ref(false)
/** Nodes on the live graph, saved or not: a board with none has nothing to export. */
const nodeCount = ref(0)

/**
 * Suppresses dirty-tracking while the PANE — not the operator — mutates the
 * graph: a load, a silent reload, a theme redraw, a port-visibility toggle on
 * hover. Every one of those fires the same `cell:*` events an operator edit
 * does, and without this a theme switch or a mouse passing over a node would
 * light the dirty dot.
 */
let programmatic = false
function withoutTracking<T>(fn: () => T): T {
  const prev = programmatic
  programmatic = true
  try {
    return fn()
  } finally {
    programmatic = prev
  }
}

/** What the board holds now, saved or not: the hint goes with the first shape. */
const isEmpty = computed<boolean>(() => state.value.status === 'ready' && nodeCount.value === 0)

/**
 * `canvas:read` deny code → i18n subkey under `diagramPane.error`. The reader
 * refuses with a machine-readable code and never a clamp (§4.2/§4.7), so this
 * is the one place a code becomes a sentence — an operator must never be shown
 * `schema-unsupported` verbatim.
 */
function errorKey(code: string): string {
  const map: Record<string, string> = {
    'invalid-path': 'invalidPath',
    'outside-roots': 'outsideRoots',
    'not-found': 'notFound',
    'too-large': 'tooLarge',
    'read-failed': 'readFailed',
    'write-failed': 'writeFailed',
    'parse-failed': 'invalidDocument',
    'schema-unsupported': 'schemaUnsupported',
    'invalid-document': 'invalidDocument',
    'missing-origin': 'invalidDocument',
    'invalid-origin': 'invalidDocument',
    'duplicate-id': 'invalidDocument',
    'dangling-edge': 'invalidDocument',
    'too-many-nodes': 'tooLarge',
    'too-many-edges': 'tooLarge',
    'label-too-long': 'invalidDocument'
  }
  return `diagramPane.error.${map[code] ?? 'readFailed'}`
}
const errorMessage = computed<string>(() =>
  state.value.status === 'error' ? t(errorKey(state.value.code)) : ''
)

// ── The graph ─────────────────────────────────────────────────────────────
const rootEl = ref<HTMLDivElement | null>(null)
const hostEl = ref<HTMLElement | null>(null)
/** The host's parent — the element whose size actually tracks the pane. */
const bodyEl = ref<HTMLElement | null>(null)
/** `shallowRef`: X6's `Graph` is a large class instance and must never be made
 *  deeply reactive — Vue would proxy its internal model and wreck it. */
const graph = shallowRef<Graph | null>(null)
let palette: CanvasPalette = readCanvasPalette()
let resizeObserver: ResizeObserver | null = null
/** A first fit that found the pane with no size (a tab behind another), still to be run. */
let fitPending = false

function ensureGraph(): Graph | null {
  if (graph.value) return graph.value
  const host = hostEl.value
  if (!host) return null
  palette = readCanvasPalette()
  const box = bodyEl.value
  const g = createCanvasGraph({
    container: host,
    palette,
    editable: true,
    // Read per gesture by X6: nodes move and their ports connect only in
    // Select (spec §5) — in every other tool a press on a node belongs to that
    // tool, and Space-held Hand must pan over a node rather than drag it.
    nodesInteractive: () => activeTool.value === 'select',
    // Explicit size from the PARENT: X6 would otherwise read the host's own
    // `clientWidth`, which is 0 before layout settles and would leave the graph
    // sized to nothing.
    ...(box && box.clientWidth > 0 ? { width: box.clientWidth, height: box.clientHeight } : {})
  })

  // The §3.4 guard, at runtime as well as in the test: if a dependency bump
  // ever lands the broken 3.x-core + 2.x-plugin pairing, the pane says so in
  // the console instead of silently losing selection and the viewport tools.
  const missing = missingCanvasPlugins(g)
  if (missing.length > 0) {
    console.error(
      `[DiagramPane] X6 plugins failed to load: ${missing.join(', ')}. ` +
        'The @antv/x6 pin in package.json is load-bearing — see spec §3.4.'
    )
  }

  wireEditing(g)
  graph.value = g
  applyToolToGraph()
  return g
}

// ── Editing (spec §6, §7.1) ───────────────────────────────────────────────
/**
 * Every graph listener the editor needs, in one place.
 *
 * `cell:added` / `cell:removed` / `cell:change:*` is the widest net X6 offers
 * for "the model moved", which is what dirty must actually mean — a rename
 * writes attrs, a resize writes size, a drag writes position, and watching only
 * the history plugin would miss whatever it chooses not to record.
 */
function wireEditing(g: Graph): void {
  const touched = ({ options }: { options?: Record<string, unknown> }): void => {
    // A derived write (a restyle, the route of an arrow) is not an edit.
    if (programmatic || options?.[CANVAS_DERIVED_CHANGE]) return
    dirty.value = true
    refreshHistoryFlags()
  }
  g.on('cell:added', touched)
  g.on('cell:removed', touched)
  g.on('cell:change:*', touched)
  g.on('history:change', refreshHistoryFlags)
  g.on('cell:added', syncNodeCount)
  g.on('cell:removed', syncNodeCount)

  // Ports are hidden until the pointer is on the node that owns them — see
  // `canvas-cells.ts`. The toggle writes a cell prop, so it MUST go through
  // `withoutTracking` or merely hovering a node would light the dirty dot.
  g.on('node:mouseenter', ({ node }) => {
    withoutTracking(() => setCanvasPortsVisible(g, node.id, true))
  })
  g.on('node:mouseleave', ({ node }) => {
    withoutTracking(() => setCanvasPortsVisible(g, node.id, false))
  })

  g.on('node:dblclick', ({ node, e }) => {
    if (nodeIntent(activeTool.value, 'dblclick', nodeKind(node)) === 'rename-node') {
      startRename(node.id, fieldAt(node.id, e.clientX, e.clientY))
    }
  })
  g.on('blank:dblclick', placeTextOnDoubleClick)
  g.on('blank:mousedown', onBlankMouseDown)
  g.on('node:mousedown', onNodeMouseDown)
  g.on('edge:mousedown', onEdgeMouseDown)

  // These run AFTER the Selection plugin's own listeners on the same events
  // (it registered at graph construction, before this function), which is the
  // whole point: they repair what the plugin just did to the selection.
  g.on('blank:mouseup', onBlankMouseUp)
  g.on('blank:click', restorePendingSelection)
  g.on('cell:mouseup', restorePendingSelection)
  g.on('selection:changed', onSelectionChanged)

  // Node and arrow styles (T536 U3, U5): `data` is the only style state, and the
  // only part of a style change History records. The attrs are re-derived from it
  // here on every data write — the panel's, its undo and its redo alike — in the
  // palette in force now, and that re-derive never enters the undo stack (see
  // `restyleCanvasNode` / `restyleCanvasEdge`). So undo after a theme switch
  // restores a STYLE, never the colours the previous theme resolved it to (U3
  // Review Focus 1).
  g.on('cell:change:data', ({ cell }: { cell: Cell }) => {
    if (cell.isNode() && styleKeysFor(nodeKind(cell)).length > 0) {
      restyleCanvasNode(cell, palette, images.value)
    } else if (cell.isEdge()) {
      restyleCanvasEdge(cell, palette)
    }
    styleRevision.value++
  })
  const restyled = (): void => {
    styleRevision.value++
  }
  // An open field stays on its box while the board moves under it.
  for (const event of ['scale', 'translate', 'resize']) g.on(event, () => repositionRename())
  // The percentage follows every zoom, whoever asked.
  g.on('scale', syncZoom)
  g.on('history:undo', restyled)
  g.on('history:redo', restyled)
  g.on('node:change:size', restyled)
  // An arrow that comes, goes or moves an end changes what an action can do.
  g.on('edge:added', restyled)
  g.on('edge:removed', restyled)
  g.on('edge:change:source', restyled)
  g.on('edge:change:target', restyled)
}

function refreshHistoryFlags(): void {
  const g = graph.value
  canUndo.value = g ? g.canUndo() : false
  canRedo.value = g ? g.canRedo() : false
}

function syncNodeCount(): void {
  nodeCount.value = graph.value?.getNodes().length ?? 0
}

/** Every id currently in play — what a new element must be minted against. */
function takenIds(): Set<string> {
  const g = graph.value
  return g ? takenCellIds(g.getCells()) : new Set()
}

/** For an add that may fail: note whether there is unsaved work; the call returned puts it back. */
function holdUnsaved(): () => void {
  const unsaved = dirty.value
  return () => void (dirty.value = unsaved)
}

/** A node of the document as the X6 cell to add, in the palette and images in force now. */
function toCell(node: CanvasNode): X6CellSpec {
  return toX6Node(node, palette, images.value)
}

// ── Tool modes (T536 U1, spec §4.3, §5) ───────────────────────────────────
/**
 * The pane's tool, in memory and never saved to the file. One per pane
 * instance, so two canvases open side by side keep independent tools.
 */
const toolState = ref<ToolState>({ ...INITIAL_TOOL_STATE })
/** Tools used successfully in this pane's lifetime; the toolbar hides their hint. */
const usedTools = ref(new Set<CanvasTool>())
/** The tool that actually owns gestures — Space held is a temporary Hand. */
const activeTool = computed<CanvasTool>(() => effectiveTool(toolState.value))

/**
 * Every tool change goes through here. A change of the EFFECTIVE tool cancels
 * whatever gesture was in flight (Review Focus 2: no preview left behind) and
 * re-arms the graph for the new owner of a blank drag.
 */
function setToolState(next: ToolState): void {
  const before = effectiveTool(toolState.value)
  toolState.value = next
  if (effectiveTool(next) !== before) {
    cancelGesture()
    arrows.toolChanged()
    applyToolToGraph()
  }
}

/**
 * A blank drag goes to EXACTLY ONE owner. X6's rubberband starts on any plain
 * left drag while it is armed (`modifiers: null`) and is checked before
 * panning, so every tool but Select must switch it off — or one drag would
 * both rubberband and draw/pan (the Task 2 spike, measured live).
 */
function applyToolToGraph(): void {
  const g = graph.value
  if (!g) return
  const select = activeTool.value === 'select'
  setCanvasRubberband(g, select)
  // Resize handles belong to Select too: one left open in another tool would
  // resize the node on a press that should go to that tool.
  if (!select) hideCanvasResizeHandles(g)
}

function markUsed(tool: CanvasTool): void {
  if (!usedTools.value.has(tool)) usedTools.value.add(tool)
}

/** A tool made something: note the use, and revert to Select unless Lock is on. */
function toolDone(tool: CanvasTool): void {
  markUsed(tool)
  setToolState(afterCreate(toolState.value))
}

function onToolbarSelect(tool: CanvasTool): void {
  setToolState(selectTool(toolState.value, tool))
  focusBody()
}
function onToolbarToggleLock(): void {
  setToolState(toggleLock(toolState.value))
  focusBody()
}

/** The document shape of a node (`box`, `text`, …), as `canvas-cells` stamps it. */
function nodeKind(node: Node): string {
  const data = node.getData() as { kind?: unknown } | undefined
  return typeof data?.kind === 'string' ? data.kind : node.shape
}

const selection = useCanvasSelection({
  graph,
  onOperatorSelect: () => {
    if (activeTool.value === 'select') markUsed('select')
  }
})
const {
  selectedIds,
  selectOnly,
  reselect,
  onBlankMouseUp,
  restorePendingSelection,
  onSelectionChanged,
  deleteSelection
} = selection

/** The rename input, while one is open. */
const renameEl = ref<HTMLInputElement | null>(null)
const text = useCanvasRename({
  graph,
  bodyEl,
  renameEl,
  focusBody,
  activeTool,
  pressPoint: () => gestures.pressPoint(),
  nodeKind,
  takenIds,
  toCell,
  selectMade: selection.selectMade,
  toolDone,
  fontFamily: () => palette.fontSans
})
const {
  rename,
  renameLook,
  startRename,
  commitRename: commitName,
  cancelRename,
  tabRename,
  fieldAt,
  reposition: repositionRename,
  dropRename,
  placeTextOnDoubleClick,
  endPlaceTextBatch
} = text
/** Keep whatever is being written: a name, a label or a part of a box's text. */
function commitRename(): void {
  commitName()
  boxText.keep()
}
const boxText = useCanvasSheet({
  graph,
  rootEl,
  bodyEl,
  hostEl,
  tool: () => activeTool.value,
  words: () => ({ open: t('diagramPane.text.open'), fold: t('diagramPane.text.fold') }),
  endVisit: commitName,
  keepSelection: selection.keepThroughRelease,
  focusBoard: focusBody,
  inFlight: () => gestures.inFlight() || arrows.inFlight()
})
watch(
  () => text.pending.value || boxText.pending.value,
  (pending) => (visitPending.value = pending),
  { flush: 'sync' }
)

const gestures = useCanvasGestures({
  graph,
  bodyEl,
  palette: () => palette,
  toolState,
  activeTool,
  setToolState,
  markUsed,
  toolDone,
  focusBody,
  nodeKind,
  takenIds,
  selection,
  text
})
const {
  onBodyMouseDownCapture,
  onBlankMouseDown,
  onNodeMouseDown,
  onEdgeMouseDown,
  cancelGesture,
  cancelErase,
  bodyCursor,
  drawPreviewStyle
} = gestures

// Before the pane's own unmount hook, like the gestures: it puts a preview back on the graph.
const arrows = useCanvasArrows({
  graph,
  bodyEl,
  hostEl,
  palette: () => palette,
  tool: () => toolState.value.tool,
  activeTool,
  selection,
  toolDone,
  write: text.startArrowText
})
const { overlay: arrowOverlay, cursor: arrowCursor } = arrows

const nextStep = useCanvasNextStep({
  graph,
  bodyEl,
  free: () =>
    state.value.status === 'ready' &&
    activeTool.value === 'select' &&
    rename.value === null &&
    iconPicker.value === null &&
    !gestures.inFlight() &&
    !arrows.inFlight(),
  selectedIds,
  kindOf: nodeKind,
  palette: () => palette,
  toCell,
  takenIds,
  selectOnly,
  holdUnsaved,
  startRename: text.startRename,
  covers: () => [
    clusterEl.value,
    toolbarEl.value?.querySelector('[role="toolbar"]'),
    rootEl.value?.querySelector('[data-canvas-chrome]')
  ]
})

function onBodyPress(ev: MouseEvent): void {
  onBodyMouseDownCapture(ev)
  arrows.onPress(ev)
}

const { onPaste, onDragOver, onDrop } = useCanvasImages({
  graph,
  bodyEl,
  ready: () => state.value.status === 'ready',
  filePath,
  boardDir: () => dirname(filePath.value),
  images,
  takenIds,
  toCell,
  selectOnly,
  onFailed: () => ui.pushToast({ kind: 'danger', title: t('diagramPane.imageFailed') })
})

useCanvasScroll({ graph, rootEl, bodyEl, hostEl })

/** The board's images folder as a clipboard names it; main says it when the board opens. */
let assetsId = ''

const PASTE_REFUSED: Record<CanvasPasteRefusal, string> = {
  broken: 'diagramPane.clipboard.broken',
  full: 'diagramPane.clipboard.full',
  images: 'diagramPane.clipboard.tooManyImages',
  image: 'diagramPane.clipboard.image'
}

const clipboard = useCanvasClipboard({
  graph,
  rootEl,
  hostEl,
  renaming: () => rename.value !== null || iconPicker.value !== null || boxText.holdsFocus(),
  filePath: () => filePath.value,
  assets: () => assetsId,
  draft: (stack) =>
    state.value.status === 'ready' && doc.value
      ? (currentDraft(doc.value, new Date().toISOString(), stack) as CanvasDocument)
      : null,
  // Ids of the file too: a Save reads what a cell does not say from the element of its id.
  takenIds: () => {
    const taken = takenIds()
    for (const element of [...(doc.value?.nodes ?? []), ...(doc.value?.edges ?? [])]) {
      taken.add(element.id)
    }
    return taken
  },
  images,
  boardDir: () => dirname(filePath.value),
  toCell,
  toEdgeCell: (edge) => toX6Edge(edge, palette),
  selectOnly,
  holdUnsaved,
  onRefused: (reason) => ui.pushToast({ kind: 'danger', title: t(PASTE_REFUSED[reason]) }),
  onLeftOut: (n) =>
    ui.pushToast({ kind: 'warning', title: t('diagramPane.clipboard.leftOut', { n }) })
})

useCanvasKeys({
  graph,
  bodyEl,
  toolState,
  setToolState,
  // The icon popover keeps the board's keys to itself, as a field does.
  renaming: () => rename.value !== null || iconPicker.value !== null,
  escape: boxText.escape,
  save: () => void save(),
  undo: onUndo,
  redo: onRedo,
  duplicate: clipboard.duplicate,
  remove: deleteSelection,
  write: arrows.writeSelected,
  arrowDrag: arrows.inFlight,
  gestures: {
    inFlight: () => gestures.inFlight() || arrows.inFlight(),
    cancelGesture: () => {
      cancelGesture()
      arrows.cancel()
    },
    holdSpace: gestures.holdSpace
  }
})

// ── Properties panel (T536 U3, design.md §6 "Properties panel") ───────────
/**
 * Bumped on every `data` write and every undo/redo. The graph is not reactive,
 * so this is what makes the panel re-read the selected nodes' styles — after a
 * pick, and after an undo puts an old one back.
 */
const styleRevision = ref(0)
/** Collapsed form only: whether the `palette` button has opened the panel. */
const panelOpen = ref(false)
/** The pane is too narrow for the panel beside a usable board. */
const panelCollapsed = ref(false)
/** Measured top offset, in px from the top of the body. */
const panelTop = ref(stylePanelTop(0, false, 0))
const panelRoom = ref<number | undefined>(undefined)

/** What a cell is in the selection maths: its node kind, or {@link EDGE_STYLE_KIND} for an arrow. */
function cellKind(cell: Cell): string {
  return cell.isNode() ? nodeKind(cell) : EDGE_STYLE_KIND
}

function cellProps(cell: Cell): Record<string, unknown> | undefined {
  const props = (cell.getData() as { props?: unknown } | undefined)?.props
  return typeof props === 'object' && props !== null && !Array.isArray(props)
    ? (props as Record<string, unknown>)
    : undefined
}

/** The selected cells, nodes AND arrows (T536 U5): what the style groups act on. */
const panelCells = computed<Cell[]>(() => {
  void styleRevision.value
  const g = graph.value
  if (!g) return []
  return selectedIds.value.map((id) => g.getCellById(id)).filter((c): c is Cell => c !== null)
})
/** The selected NODES only: Layers acts on nodes, never on an arrow (T536 U4) or a frame. */
const panelNodes = computed<Node[]>(() =>
  panelCells.value.filter((c): c is Node => c.isNode() && !isCanvasFrame(c))
)
const { content, iconPicker, toggleIcons, closeIcons, placeIcons, chooseIcon, openSubtitle } =
  useCanvasContent({
    graph,
    cells: panelCells,
    nodeKind,
    endVisit: commitRename,
    focusBoard: focusBody,
    writeSubtitle: (id) => startRename(id, 'sub')
  })
/** What EVERY selected cell takes, per key (U3 Review Focus 4, U5 Review Focus 3). */
const panelOptions = computed<StyleOptions>(() =>
  sharedStyleOptions(panelCells.value.map(cellKind))
)
const panelKeys = computed<CanvasStyleKey[]>(
  () => Object.keys(panelOptions.value) as CanvasStyleKey[]
)
/** Every selected cell is an arrow: the panel draws line glyphs for its tones. */
const panelEdgeOnly = computed<boolean>(
  () => panelCells.value.length > 0 && panelCells.value.every((c) => c.isEdge())
)
const panelStyleValues = computed(() =>
  panelValues(
    panelCells.value.map((c) => ({
      kind: cellKind(c),
      props: cellProps(c),
      // An icon sits beside the text or above it by the box's height.
      ...(c.isNode() ? { height: c.getSize().height } : {}),
      routed: (c.getData() as { router?: unknown }).router !== undefined,
      shaped: c.isEdge() ? shownLine(cellProps(c)) : undefined
    }))
  )
)
/**
 * The CHOSEN tool, not the effective one: holding Space is a temporary Hand, and
 * the panel stays put through it. It shows for a selection with a shared style
 * key (an arrow alone has two) or a node (the Layers group, T536 U4, takes every
 * kind, even one with no shared style key).
 */
const panelVisible = computed<boolean>(
  () =>
    state.value.status === 'ready' &&
    toolState.value.tool === 'select' &&
    (panelKeys.value.length > 0 || panelNodes.value.length > 0)
)

watch(
  () => selectedIds.value.length,
  (n) => {
    if (n === 0) panelOpen.value = false
  }
)
watch(panelVisible, async (visible) => {
  if (!visible) return
  await nextTick()
  measureStylePanel()
})

/** The arrow's buttons in the panel; empty unless one arrow is selected alone. */
const panelActions = computed(() => arrowActions(panelCells.value))

function applyAction(id: CanvasAction['id']): void {
  runArrowAction(panelCells.value, id)
  // A button that did its job turns disabled and drops the focus out of the pane, and with
  // it every board shortcut, undo first.
  void nextTick(focusBody)
}

/** The properties panel's history batch: one pick, one undo step. */
const STYLE_BATCH = 'style'

/**
 * A panel pick. Each cell keeps only the patch keys AND values its kind takes
 * (an arrow takes no `accent` tone and no `strokeWidth`), so a mixed selection
 * never writes `corners` onto an ellipse or anything onto a mockup card; a cell
 * whose props would come out unchanged is skipped. Whatever does change is
 * written in ONE history batch: one pick, one undo step, however many cells it
 * styled. The attrs follow through `cell:change:data`. A reset removes the props
 * from the cell data, so a Save writes none.
 */
function applyStylePatch(patch: CanvasStylePatch): void {
  const g = graph.value
  if (!g) return
  const writes: [Cell, Record<string, unknown>][] = []
  for (const cell of panelCells.value) {
    const allowed = styleOptionsFor(cellKind(cell))
    const own: CanvasStylePatch = {}
    for (const key of Object.keys(patch) as CanvasStyleKey[]) {
      const value = patch[key]
      // `null` removes the key: always fine for a key the cell takes.
      const options = allowed[key]
      if (options === undefined) continue
      if (value === null || value === undefined || options.includes(value)) own[key] = value
    }
    if (Object.keys(own).length === 0) continue
    const current = cell.getData() as Record<string, unknown>
    const props = cellProps(cell)
    const next = mergeCanvasStyle(props, own)
    let data: Record<string, unknown> = { ...current }
    if (!ObjectExt.isEqual(next, props)) {
      if (next === undefined) delete data.props
      else data.props = next
    }
    // "Automatic" is more than a style: it gives back the arrow Harnu would draw.
    if (own.line === 'auto') data = automaticArrow(data)
    else data = lineChosen(data, own.line)
    if (ObjectExt.isEqual(data, current)) continue
    writes.push([cell, data])
  }
  if (writes.length === 0) return
  g.startBatch(STYLE_BATCH)
  try {
    for (const [cell, data] of writes) cell.setData(data, { overwrite: true })
  } finally {
    g.stopBatch(STYLE_BATCH)
  }
}

/** The Layers group's history batch: one move, one undo step. */
const LAYER_BATCH = 'layer'

/**
 * A Layers move (T536 U4). The new order is computed on node ids by the pure
 * `reorderStack` and written back as dense ranks 1..n — never X6's `toFront` /
 * `toBack`, which rank against the edges too (see `canvas-layers.ts`). Only the
 * nodes whose z actually changes are written, in ONE history batch, so a move is
 * one undo step and a move that changes nothing writes nothing: no undo step, no
 * dirty dot. Edges keep z 0 and are never touched.
 */
function applyLayerMove(move: LayerMove): void {
  const g = graph.value
  if (!g) return
  const nodes = g.getNodes().filter((n) => !isCanvasFrame(n))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const live = nodes.map((n) => ({ id: n.id, z: n.getZIndex() ?? 0 }))
  const stack: StackNode[] = liveStackOrder(live).map((id) => {
    const node = byId.get(id)!
    const { x, y, width, height } = node.getBBox()
    return { id, z: node.getZIndex() ?? 0, bbox: { x, y, width, height } }
  })
  const order = reorderStack(stack, new Set(panelNodes.value.map((n) => n.id)), move)
  if (order === null) return
  const ranks = stackRanks(order)
  const writes = order.filter((id) => byId.get(id)!.getZIndex() !== ranks.get(id))
  if (writes.length === 0) return
  g.startBatch(LAYER_BATCH)
  try {
    for (const id of writes) byId.get(id)!.setZIndex(ranks.get(id)!)
  } finally {
    g.stopBatch(LAYER_BATCH)
  }
}

function onPanelToggle(): void {
  panelOpen.value = !panelOpen.value
}

// ── Undo, redo, zoom ──────────────────────────────────────────────────────
function onUndo(): void {
  arrows.cancel()
  // An open field ends first, so its visit is the step taken back.
  commitRename()
  boxText.takeBack(() => graph.value?.undo())
  refreshHistoryFlags()
}
function onRedo(): void {
  arrows.cancel()
  commitRename()
  boxText.takeBack(() => graph.value?.redo())
  refreshHistoryFlags()
}

function syncZoom(): void {
  const g = graph.value
  if (g) zoomPct.value = Math.round(g.zoom() * 100)
}

/**
 * Draw the current document. `fit` is opt-in and NOT the default: fitting on
 * every render would move the view under an operator who is reading it, which
 * is exactly what AC U2-8 and spec §7.3 case A forbid. It runs on first open
 * and on an explicit Fit press — never on a theme switch or a silent reload.
 */
async function draw(source: CanvasDocument, fit = false): Promise<void> {
  const g = ensureGraph()
  if (!g) return
  // A render recreates every cell view. An Eraser stroke's dimming dies with
  // the old views while its marked ids survive, so its release would delete
  // cells the operator sees undimmed: it ends here. Every other gesture
  // survives — a reload keeps the viewport (`fit=false`), so a draw, an arrow
  // or a pan in flight is still valid across an agent's write or the echo of
  // a Save.
  cancelErase()
  endPlaceTextBatch()
  // Ghosts were placed around the shapes that were there.
  nextStep.discard()
  // A render REPLACES every cell, so it must never reach dirty tracking or the
  // undo stack: rebuilding the board is the pane's own bookkeeping, not an edit
  // the operator made and could take back.
  withoutTracking(() => {
    g.disableHistory()
    renderCanvasDocument(g, source, palette, images.value)
    g.enableHistory()
  })
  if (fit) {
    await fitBelowToolbar(g)
  }
  syncZoom()
  syncNodeCount()
  refreshHistoryFlags()
}

/**
 * Fit, clear of the toolbar and its hint line: 40px below their lowest edge, read from the screen
 * (`design.md` §6 "Fit to view"). The toolbar is placed first — on a narrow pane it drops to a
 * row of its own, and a fit measured before that would put the top node under it.
 *
 * A pane that is not shown has no size to fit into, so the fit waits for the first one it gets
 * (the body's ResizeObserver) and then runs once.
 */
async function fitBelowToolbar(g: Graph): Promise<void> {
  await nextTick()
  measureToolbar()
  await nextTick()
  const box = bodyEl.value
  fitPending = !!box && (box.clientWidth === 0 || box.clientHeight === 0)
  if (fitPending) return
  const bar = toolbarEl.value
  fitCanvas(g, bar ? bar.offsetTop + bar.offsetHeight : 0)
}

/**
 * The document as the graph currently holds it — the operator's WORKING state
 * (§7.1), including everything they have not saved. `base` supplies `meta`, the
 * preserved unknown top-level keys, and the edge labels the document rather
 * than X6 is the author of.
 */
function currentDraft(
  base: CanvasDocument,
  nowIso?: string,
  stack: CanvasStackMode = 'save'
): CanvasDocumentDraft {
  // An arrow being dragged is a preview, not the document.
  arrows.cancel()
  const g = graph.value
  const cells = g ? ((g.toJSON() as { cells?: unknown[] }).cells ?? []) : []
  const at = nowIso ?? base.meta.updatedAt ?? ''
  return buildCanvasDocumentFromCells(cells, base, at, stack, clipboard.copies)
}

async function load(path: string, fit: boolean): Promise<void> {
  if (!path) {
    state.value = { status: 'error', code: 'invalid-path' }
    return
  }
  state.value = { status: 'loading' }
  const res = await window.api.canvasRead(path)
  if (!res.ok) {
    state.value = { status: 'error', code: res.code }
    doc.value = null
    return
  }
  // The board a field was open on is being replaced: nothing of it is written.
  dropRename()
  boxText.discard()
  doc.value = res.doc
  assetsId = res.assets
  images.value = await resolveImages(res.doc, dirname(res.path))
  // Until the draw, the file's own count: a board with shapes never reads as empty.
  nodeCount.value = res.doc.nodes.length
  state.value = { status: 'ready' }
  // The host is `v-show`n rather than `v-if`d, so it already has layout — but
  // wait a tick anyway so a first mount measures a laid-out container.
  await nextTick()
  await draw(res.doc, fit)
  boxText.reloaded()
  // The board on screen is now exactly the file on disk: no unsaved edits, and
  // an undo history that would otherwise describe a document that no longer
  // exists (§7.3 case A).
  dirty.value = false
  staleOnDisk.value = false
  dismissUnsavedToast()
  graph.value?.cleanHistory()
  refreshHistoryFlags()
}

// ── Theme (spec §6.4, AC U2-4) ────────────────────────────────────────────
/**
 * Re-resolve the palette and repaint on a theme switch — chrome through
 * `applyCanvasPalette`, cells through a re-render, since a cell's colour is an
 * SVG attribute rather than a CSS class. Deliberately does NOT re-read the file
 * and does NOT fit: the operator changed a colour, not the document, and moving
 * their viewport for it would be a bug. `nextTick` first, so `data-theme` is on
 * `<html>` and `getComputedStyle` reflects the new palette — the same ordering
 * `TerminalPane`'s theme watch relies on.
 */
watch(
  () => theme.current,
  async () => {
    await nextTick()
    const g = graph.value
    if (!g) return
    palette = readCanvasPalette()
    applyCanvasPalette(g, palette)
    const base = doc.value
    if (!base) return
    // Redraw from the WORKING state, not from `doc` — `doc` is the last thing
    // read from disk, and re-rendering it here would silently throw away every
    // unsaved edit the operator has made. `dirty` is untouched: recolouring is
    // not an edit.
    commitRename()
    const wasDirty = dirty.value
    // The redraw replaces every cell, which empties the selection and closes any
    // resize handles — and would close the properties panel under the operator.
    // Put them back: same ids.
    const kept = g.getSelectedCells().map((c) => c.id)
    const handles = openCanvasResizeHandleId(g)
    // The emptied selection would fold the opened panel shut (the length watch);
    // remember it and put it back after the re-select.
    const wasPanelOpen = panelOpen.value
    // `'live'`: every node keeps its exact z, so the undo stack — which records z
    // values, not an order — still describes the board after the redraw (T536 U4).
    // That holds only while the live node z are distinct and > 0 (else renderStackZ
    // re-ranks them), which they are: a load gives 1..n or the file's distinct
    // positive values, a new node takes max + 1, and undo is LIFO.
    await draw(currentDraft(base, undefined, 'live') as CanvasDocument, false)
    dirty.value = wasDirty
    reselect(g, kept)
    panelOpen.value = wasPanelOpen
    if (handles !== null) showCanvasResizeHandles(g, handles)
  }
)

// ── The file changed on disk (spec §7.3 case A) ───────────────────────────
/**
 * Spec §7.3, the two cases a watcher event can land in:
 *
 *  - **A — clean.** Reload silently and keep the viewport (`fit=false`): the
 *    operator may be reading the board while the agent draws on it, and moving
 *    the camera under them is the failure this rule exists to prevent.
 *  - **B — dirty.** Do NOT reload. Raise the stale banner and let the operator
 *    choose. Clobbering unsaved work because a file moved is never the answer;
 *    the banner is also what makes a later Save (case C, last-write-wins) an
 *    informed choice rather than a silent loss.
 */
let unsubscribeCanvasChanged: (() => void) | undefined
/** Set on unmount, so an open still waiting on the watch does not go on to load. */
let unmounted = false
/** This mounted pane's identity for `canvas:write` / `canvas:changed` (BUG-209): two
 *  panes can hold the same file, so the echo of a Save is told apart per pane. */
const writerId = `diagram-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
async function handleCanvasChanged(payload: { path: string; writerId?: string }): Promise<void> {
  if (payload.path !== filePath.value) return
  // The echo of this pane's own Save — it already holds exactly what it wrote.
  if (payload.writerId === writerId) return
  nextStep.discard()
  if (unsaved.value) {
    staleOnDisk.value = true
    return
  }
  await load(filePath.value, false)
}

onMounted(async () => {
  unsubscribeCanvasChanged = window.api.onCanvasChanged(handleCanvasChanged)
  // Read only once the watch is live (BUG-210): a write between the read and the
  // watch going live would produce no event, and the next Save would revert it.
  // A watch that cannot start must not keep the board from showing.
  try {
    await window.api.canvasWatchStart(filePath.value, writerId)
  } catch {
    // Read anyway: the pane works, it just won't hear outside changes.
  }
  // The wait can be long; a pane closed meanwhile has nothing left to build into.
  if (unmounted) return
  await load(filePath.value, true)
  // Follow the pane as the operator drags the inter-pane divider or maximizes.
  // X6 reads its container's size only at construction and then PINS an inline
  // width/height on it, so the parent — not the container — is what still
  // tracks the layout and is therefore what we observe.
  const box = bodyEl.value
  if (box && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      const g = graph.value
      const sized = box.clientWidth > 0 && box.clientHeight > 0
      if (g && sized) g.resize(box.clientWidth, box.clientHeight)
      measureToolbar()
      if (g && sized && fitPending) void fitBelowToolbar(g).then(syncZoom)
    })
    resizeObserver.observe(box)
  }
  await nextTick()
  measureToolbar()
})

onBeforeUnmount(() => {
  unmounted = true
  unsubscribeCanvasChanged?.()
  void window.api.canvasWatchStop(filePath.value, writerId)
  resizeObserver?.disconnect()
  resizeObserver = null
  graph.value?.dispose()
  graph.value = null
})

// The store may swap the pane's file (an `open_file` re-targeting the same pane
// id, or a dedup hit). Re-point the watch and reload, fitting the new document.
watch(
  () => filePath.value,
  (next, prev) => {
    if (!next || next === prev) return
    // Re-targeting throws the current board away, so it goes through the same
    // discard guard as Reload and Close.
    withDiscardGuard(async () => {
      if (prev) await window.api.canvasWatchStop(prev, writerId)
      await window.api.canvasWatchStart(next, writerId)
      await load(next, true)
    })
  }
)

// ── The discard guard (spec §7.1, `MarkdownPane`'s convention) ────────────
/**
 * Run `proceed` unless there are unsaved edits — then surface a non-blocking
 * "unsaved changes" toast whose action discards and proceeds. The SAME idiom
 * `MarkdownPane` uses, deliberately: a blocking `window.confirm` freezes the
 * renderer, and a second dialect of "are you sure" in the same helper stack is
 * worse than either. Reused by Reload, the stale banner, a file re-target and
 * Close (AC U3-8).
 */
let unsavedToastId: string | null = null
function withDiscardGuard(proceed: () => void): void {
  if (!unsaved.value) {
    proceed()
    return
  }
  // ONE toast, replaced rather than stacked. It never auto-dismisses
  // (`timeoutMs: 0`), so a second Close press — the natural reaction to a
  // click that visibly did nothing — would otherwise leave two identical
  // permanent warnings on screen, and a few more after that. Observed in the
  // real app during verification.
  if (unsavedToastId) ui.dismissToast(unsavedToastId)
  unsavedToastId = ui.pushToast({
    kind: 'warning',
    title: t('diagramPane.unsaved.title'),
    timeoutMs: 0,
    action: {
      label: t('diagramPane.unsaved.discard'),
      handler: () => {
        unsavedToastId = null
        proceed()
      }
    }
  })
}

/** Retire the standing "unsaved edits" warning — the pane is clean, so the
 *  question it was asking has been answered. */
function dismissUnsavedToast(): void {
  if (!unsavedToastId) return
  ui.dismissToast(unsavedToastId)
  unsavedToastId = null
}

// ── Save (spec §7.2) ──────────────────────────────────────────────────────
/**
 * The six ordered steps of §7.2, three of which are NOT here on purpose.
 *
 * 1. serialize the graph → `currentDraft`;
 * 2. normalize every label → `buildCanvasDocumentFromCells` (both attribute
 *    paths were written at rename time, and the normalizer reads them back);
 * 3-4. assert `origin` and validate against §4.3/§4.7 → **main's validator**,
 *    the only thing allowed to decide a payload is a document. The pane does
 *    not pre-validate: a second copy of the rules here could only ever drift
 *    from the one that actually gates the bytes;
 * 5. write atomically → U1's confined writer;
 * 6. `meta.updatedAt` + clear the dirty state → here, on success only.
 *
 * A refusal aborts with a localized toast and **leaves the pane dirty** — the
 * operator's work is still in front of them, and the file is untouched
 * (U1 writes nothing when validation fails).
 */
async function save(): Promise<void> {
  // A text still being typed, of a box or of an arrow, is kept as `Enter` keeps it.
  commitRename()
  // A paste or duplicate asked for a moment ago is part of what is saved.
  await clipboard.pending()
  const base = doc.value
  if (state.value.status !== 'ready' || !base || !dirty.value || saving.value) return
  saving.value = true
  const draft = currentDraft(base, new Date().toISOString())
  const res = await window.api.canvasWrite(filePath.value, draft, writerId)
  saving.value = false
  if (res.ok) {
    doc.value = draft as CanvasDocument
    if (graph.value) setCanvasFileOrder(graph.value, doc.value)
    dirty.value = false
    staleOnDisk.value = false
    dismissUnsavedToast()
    ui.pushToast({ kind: 'success', title: t('diagramPane.saved'), timeoutMs: 2500 })
  } else {
    ui.pushToast({ kind: 'danger', title: t(errorKey(res.code)) })
  }
}

provide(CANVAS_POPOVER_SAVE, () => void save())

const { exporting, exportBoard } = useCanvasExport({
  endVisit: commitRename,
  draft: () =>
    state.value.status === 'ready' && doc.value
      ? (currentDraft(doc.value, undefined, 'live') as CanvasDocument)
      : null,
  filePath: () => filePath.value,
  dirname,
  basename
})

// ── Toolbar placement (design.md §6 "Diagram pane → Toolbar") ────────────
const clusterEl = ref<HTMLElement | null>(null)
const toolbarEl = ref<HTMLElement | null>(null)
/** The pane is too narrow for bar and zoom cluster on one row. */
const toolbarOwnRow = ref(false)

/**
 * Measured on the body's existing ResizeObserver: the bar is centred, and drops
 * to its own row under the zoom cluster once its left edge would come within
 * 8px of the cluster. The BAR is measured, not the hint under it, so the hint
 * appearing or hiding never flips the row.
 */
function measureToolbar(): void {
  try {
    const box = bodyEl.value
    const cluster = clusterEl.value
    const bar = toolbarEl.value?.querySelector<HTMLElement>('[role="toolbar"]')
    if (!box || !cluster || !bar) return
    toolbarOwnRow.value = toolbarNeedsOwnRow(
      box.clientWidth,
      bar.offsetWidth,
      cluster.offsetLeft + cluster.offsetWidth
    )
  } finally {
    // AFTER the row write, on every path: the `nextTick` inside then chains behind
    // the re-render that write queued, so the panel measures the toolbar where it
    // now sits rather than where it was (it would overlap a freshly own-row bar).
    measureStylePanel()
  }
}
watch(
  () => state.value.status,
  async (status) => {
    if (status !== 'ready') return
    await nextTick()
    measureToolbar()
  }
)

/**
 * The properties panel's slot (design.md §6): collapsed below 384px of pane, and
 * 8px under the zoom cluster — or under the toolbar once it has its own row. The
 * width is read now; the top after a tick. Callers that change `toolbarOwnRow`
 * must call this AFTER that write (see `measureToolbar`): Vue's `nextTick` then
 * resolves after the re-render the write queued, so the toolbar's offsets are
 * its new ones. A body with no layout (0 wide) collapses nothing: there is no
 * width to judge by.
 */
function measureStylePanel(): void {
  const box = bodyEl.value
  if (box && box.clientWidth > 0) panelCollapsed.value = stylePanelCollapsed(box.clientWidth)
  void nextTick(() => {
    const cluster = clusterEl.value
    if (!cluster) return
    const bar = toolbarEl.value
    panelTop.value = stylePanelTop(
      cluster.offsetTop + cluster.offsetHeight,
      toolbarOwnRow.value,
      bar ? bar.offsetTop + bar.offsetHeight : 0
    )
    // The panel ends 12px above the pane's bottom and scrolls past that.
    const height = box?.clientHeight ?? 0
    panelRoom.value = height > 0 ? Math.max(0, height - panelTop.value - 12) : undefined
    // After the panel has moved: the icon popover stands beside its button.
    void nextTick(placeIcons)
  })
}

// ── Keyboard ──────────────────────────────────────────────────────────────
function focusBody(): void {
  bodyEl.value?.focus()
}

// ── Header actions ────────────────────────────────────────────────────────
function reload(): void {
  // Re-reads WITHOUT fitting: a manual refresh must not move the viewport
  // either — the operator asked for fresh data, not a new camera.
  withDiscardGuard(() => void load(filePath.value, false))
}

/** The stale banner's Reload — the same guard, and it clears the banner. */
function reloadFromStaleBanner(): void {
  withDiscardGuard(() => {
    staleOnDisk.value = false
    void load(filePath.value, false)
  })
}
async function onFit(): Promise<void> {
  const g = graph.value
  if (!g) return
  await fitBelowToolbar(g)
  syncZoom()
}
function onZoom(factor: number): void {
  const g = graph.value
  if (!g) return
  zoomCanvasBy(g, factor)
  syncZoom()
}

function onClose(): void {
  // AC U3-8: a dirty pane never closes on the first click — the discard toast
  // does, and only its action actually removes the pane.
  commitRename()
  withDiscardGuard(() => helpers.removeHelper(props.worktreePath, props.pane.id))
}

// T486 U5b — a region of the pane focus ring: F6 focuses its canvas body (where its own keys live), `pane.close`
// runs the header X's close (the discard guard holds). The root draws the design.md §6
// "Pane focus" outline while focus is inside.
useFocusRegion(props.pane.id, rootEl, {
  focus: () => focusBody(),
  close: onClose
})
</script>

<template>
  <div
    ref="rootEl"
    data-testid="diagram-pane"
    class="relative flex h-full w-full flex-col overflow-hidden bg-bg group/pane no-default-ring"
    :data-focus-region="pane.id"
    :aria-label="$t('diagramPane.label')"
  >
    <header
      class="flex h-6 shrink-0 items-center gap-1.5 border-b border-border bg-surface px-2 text-[11px] text-text-2 transition-colors group-focus-within/pane:text-text"
    >
      <!-- Stale-on-disk banner (§7.3 case B): replaces the filename row when the
           file changed on disk while the pane has unsaved edits. Identical
           treatment to the Markdown pane's — one banner idiom, not two. -->
      <template v-if="staleOnDisk">
        <span
          data-testid="diagram-stale-banner"
          class="anim-fade-in flex min-w-0 flex-1 items-center gap-1.5 rounded bg-warning/10 px-1 text-warning"
        >
          <span class="truncate">{{ $t('diagramPane.changedOnDisk.title') }}</span>
          <button
            class="shrink-0 underline underline-offset-2 hover:no-underline"
            @mousedown.stop
            @click="reloadFromStaleBanner"
          >
            {{ $t('diagramPane.changedOnDisk.reload') }}
          </button>
        </span>
      </template>
      <template v-else>
        <Shapes :size="12" :stroke-width="1.6" class="shrink-0 text-text-3" />
        <span class="min-w-0 flex-1 truncate" :title="filePath">{{ fileName }}</span>
      </template>
      <!-- Dirty dot (design.md §6): an accent bullet, only with unsaved edits. -->
      <span
        v-if="unsaved"
        data-testid="diagram-dirty-dot"
        class="shrink-0 text-accent"
        style="font-size: 14px; line-height: 1"
        :title="$t('diagramPane.unsaved.title')"
        :aria-label="$t('diagramPane.unsaved.title')"
        >•</span
      >
      <button
        class="flex shrink-0 items-center justify-center rounded transition"
        :class="
          canUndo
            ? 'text-text-3 hover:bg-surface-2 hover:text-text'
            : 'cursor-default text-text-disabled hover:bg-transparent'
        "
        style="width: 18px; height: 18px"
        :disabled="!canUndo"
        data-testid="diagram-undo"
        :title="$t('diagramPane.undo')"
        :aria-label="$t('diagramPane.undo')"
        @mousedown.stop
        @click="onUndo"
      >
        <Undo2 :size="12" :stroke-width="1.5" />
      </button>
      <button
        class="flex shrink-0 items-center justify-center rounded transition"
        :class="
          canRedo
            ? 'text-text-3 hover:bg-surface-2 hover:text-text'
            : 'cursor-default text-text-disabled hover:bg-transparent'
        "
        style="width: 18px; height: 18px"
        :disabled="!canRedo"
        data-testid="diagram-redo"
        :title="$t('diagramPane.redo')"
        :aria-label="$t('diagramPane.redo')"
        @mousedown.stop
        @click="onRedo"
      >
        <Redo2 :size="12" :stroke-width="1.5" />
      </button>
      <button
        class="flex shrink-0 items-center justify-center rounded transition"
        :class="
          unsaved
            ? 'text-accent hover:bg-surface-2'
            : 'cursor-default text-text-disabled hover:bg-transparent'
        "
        style="width: 18px; height: 18px"
        :disabled="!unsaved"
        data-testid="diagram-save"
        :title="$t('diagramPane.save')"
        :aria-label="$t('diagramPane.save')"
        @mousedown.stop
        @click="save"
      >
        <Save :size="12" :stroke-width="1.5" />
      </button>
      <CanvasExportMenu
        :disabled="state.status !== 'ready' || nodeCount === 0"
        :busy="exporting"
        @select="exportBoard"
      />
      <button
        class="flex shrink-0 items-center justify-center rounded text-text-3 transition hover:bg-surface-2 hover:text-text"
        style="width: 18px; height: 18px"
        :title="$t('diagramPane.reload')"
        :aria-label="$t('diagramPane.reload')"
        @mousedown.stop
        @click="reload"
      >
        <RotateCcw :size="12" :stroke-width="1.5" />
      </button>
    </header>

    <!-- Body. The X6 host is always in the DOM (v-show, not v-if) so the graph
         keeps its container — and therefore its viewport — across a loading or
         empty state. Overlays sit above it rather than replacing it. -->
    <div
      ref="bodyEl"
      data-canvas-viewport
      tabindex="0"
      class="no-default-ring relative min-h-0 flex-1 overflow-hidden outline-none"
      :style="{ cursor: bodyCursor }"
      :data-canvas-cursor="arrowCursor"
      @mousedown.capture="onBodyPress"
      @mousemove="arrows.onHover"
      @mouseleave="arrows.onLeave"
      @click.capture="arrows.onClickCapture"
      @dblclick.capture="arrows.onDoubleClickCapture"
      @mouseup.capture="arrows.onRelease"
      @pointerdown="focusBody"
      @paste="onPaste"
      @dragover="onDragOver"
      @drop="onDrop"
    >
      <!-- X6 writes its own inline `width`/`height` onto its container, which
           then stops tracking the layout. So the host is absolutely positioned
           (it never drives its parent's size) and the RESIZE OBSERVER watches
           the PARENT — observing the container itself is a deadlock: X6 pins
           it, so it never changes, so the observer never fires. -->
      <div
        v-show="state.status !== 'error'"
        ref="hostEl"
        data-testid="diagram-canvas-host"
        class="absolute inset-0"
      ></div>

      <div
        v-if="state.status === 'loading'"
        class="absolute inset-0 grid place-items-center text-text-3"
        style="font-size: 12px"
      >
        {{ $t('diagramPane.loading') }}
      </div>
      <div
        v-else-if="state.status === 'error'"
        class="absolute inset-0 grid place-items-center px-6 text-center text-text-3"
        style="font-size: 12px"
      >
        {{ errorMessage }}
      </div>
      <!-- An empty document is a board, not a failure: the grid stays visible
           underneath so the pane reads as "nothing drawn yet". -->
      <div
        v-else-if="isEmpty"
        class="pointer-events-none absolute inset-0 grid place-items-center text-text-4"
        style="font-size: 12px"
      >
        {{ $t('diagramPane.empty') }} {{ $t('diagramPane.emptyHint') }}
      </div>

      <!-- The in-flight draw. A plain outline in `--accent-line` over the board:
           it is a preview of a node that does not exist yet, so it must not look
           like one that does. -->
      <div
        v-if="drawPreviewStyle"
        data-testid="diagram-draw-preview"
        class="pointer-events-none absolute rounded border border-dashed border-accent-line bg-accent-soft"
        :style="drawPreviewStyle"
      ></div>

      <!-- The dots of the selected arrow and what a dragged end is aimed at. -->
      <CanvasArrowOverlay :data="arrowOverlay" :ghosts="nextStep.ghosts.value" />

      <!-- Inline rename. Positioned over the node itself rather than in a
           dialog: renaming a box is a one-word edit, and moving the operator's
           eyes off the board for it is more disruptive than the edit is. -->
      <input
        v-if="rename"
        ref="renameEl"
        v-model="rename.value"
        v-bind="renameLook"
        data-testid="diagram-rename-input"
        :placeholder="
          rename.field === 'sub' ? $t('diagramPane.content.subtitlePlaceholder') : undefined
        "
        :aria-label="
          $t(
            rename.arrow
              ? 'diagramPane.arrowText'
              : rename.field === 'sub'
                ? 'diagramPane.content.subtitleField'
                : 'diagramPane.rename'
          )
        "
        @pointerdown.stop
        @mousedown.stop
        @dblclick.stop
        @keydown.tab.prevent="tabRename($event.shiftKey)"
        @keydown.enter.prevent="commitRename"
        @keydown.esc.prevent="cancelRename"
        @blur="commitRename"
      />

      <!-- Floating control cluster: absolute to the VIEWPORT, so it neither
           pans nor scales — the anatomy PrStackCanvas established (design.md §6). -->
      <div
        v-if="state.status === 'ready'"
        ref="clusterEl"
        class="absolute left-3 top-3 inline-flex items-center gap-0.5 rounded border border-border bg-surface p-1 shadow-pop"
        @pointerdown.stop
        @mousedown.stop
      >
        <button
          class="grid h-[26px] w-[26px] place-items-center rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
          :title="$t('diagramPane.fit')"
          :aria-label="$t('diagramPane.fit')"
          @click="onFit"
        >
          <Scan :size="13" />
        </button>
        <button
          class="grid h-[26px] w-[26px] place-items-center rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
          :title="$t('diagramPane.zoomOut')"
          :aria-label="$t('diagramPane.zoomOut')"
          @click="onZoom(1 / 1.2)"
        >
          <Minus :size="13" />
        </button>
        <span
          data-testid="diagram-zoom"
          class="grid h-[26px] min-w-[34px] place-items-center text-[11px] tabular-nums text-text-4"
        >
          {{ zoomPct }}%
        </span>
        <button
          class="grid h-[26px] w-[26px] place-items-center rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
          :title="$t('diagramPane.zoomIn')"
          :aria-label="$t('diagramPane.zoomIn')"
          @click="onZoom(1.2)"
        >
          <Plus :size="13" />
        </button>
      </div>

      <!-- Tool bar: top-centre of the VIEWPORT (neither pans nor zooms), or its
           own row under the zoom cluster when the pane is too narrow for both
           (design.md §6). 56px = the cluster's 12px inset + 36px height + 8px.
           Capped at the pane minus its 12px left inset, so the full bar fits down
           to ≈237px; below that its buttons wrap onto more rows instead of
           clipping (design.md §6 "Narrow panes"). -->
      <div
        v-if="state.status === 'ready'"
        ref="toolbarEl"
        class="absolute max-w-[calc(100%-var(--spacing)*3)]"
        :class="toolbarOwnRow ? 'left-3 top-14' : 'left-1/2 top-3 -translate-x-1/2'"
      >
        <CanvasToolbar
          :tool="toolState.tool"
          :locked="toolState.locked"
          :used="usedTools"
          @select="onToolbarSelect"
          @toggle-lock="onToolbarToggleLock"
        />
      </div>

      <!-- Properties panel (T536 U3): left edge of the VIEWPORT, under the zoom
           cluster (or the toolbar, when it has its own row). Shown only in the
           chosen Select tool, for a selection that holds a node or an arrow: the
           style groups it shares, then Layers for the nodes (T536 U4, U5). -->
      <div v-if="panelVisible" class="absolute left-3" :style="{ top: `${panelTop}px` }">
        <CanvasPropertiesPanel
          :keys="panelKeys"
          :options="panelOptions"
          :edge-only="panelEdgeOnly"
          :values="panelStyleValues"
          :collapsed="panelCollapsed"
          :open="panelOpen"
          :layers="panelNodes.length > 0"
          :actions="panelActions"
          @action="applyAction"
          :content="content"
          :icons-open="iconPicker !== null"
          :max-height="panelRoom"
          :text-open="boxText.openId.value === content?.id"
          @text="(button: HTMLElement) => boxText.toggle(content!.id!, button)"
          @icons="toggleIcons"
          @subtitle="openSubtitle"
          @change="applyStylePatch"
          @layer="applyLayerMove"
          @toggle="onPanelToggle"
        />
      </div>

      <CanvasIconPicker
        v-if="panelVisible && iconPicker"
        :icons="CANVAS_ICON_PATHS"
        :current="content?.icon"
        :anchor="iconPicker"
        @choose="chooseIcon"
        @close="closeIcons"
      />
    </div>
    <CanvasTextSheet
      v-if="boxText.view.value"
      :key="boxText.view.value.id"
      :view="boxText.view.value"
      :field="boxText.field.value"
      @fold="boxText.fold"
      @edit="boxText.edit"
      @write="boxText.writeBelow"
      @type="boxText.type"
      @keep="boxText.keepHere"
      @leave="boxText.keep"
    />
  </div>
</template>
