import { computed, nextTick, onBeforeUnmount, ref, type Ref, type ShallowRef } from 'vue'
import { ObjectExt, type Cell, type Edge, type Graph, type Node } from '@antv/x6'
import { MAX_ARROW_LABEL_CHARS, mergeCanvasPath, readCanvasPath } from '../../../main/canvas-path'
import { isCanvasFrame } from '../components/canvas/canvas-graph'
import { CANVAS_DERIVED_CHANGE, type X6CellSpec } from '../components/canvas/canvas-cells'
import {
  fieldRect,
  grownBoxSize,
  withBoxSubtitle,
  type BoxField,
  type FieldRect
} from '../components/canvas/canvas-box-content'
import {
  contentOfNode,
  labelOfNode,
  propsOfData,
  withProps
} from '../components/canvas/canvas-box-node'
import {
  boxLayout,
  FRAME_NAME_INSET,
  FRAME_NAME_X,
  FRAME_NAME_Y,
  LABEL_LINE_HEIGHT,
  PILL_FONT_SIZE,
  PILL_HEIGHT,
  PILL_PADDING,
  SUB_FONT_SIZE
} from '../components/canvas/canvas-text'
import { measureWith } from '../components/canvas/canvas-label'
import { routeCanvasNow } from '../components/canvas/canvas-routing'
import { EDGE_STYLE_KIND, readCanvasStyle } from '../components/canvas/canvas-style'
import { operatorNode, placedRect } from '../components/canvas/canvas-edit'
import { blankIntent, type CanvasTool } from '../components/canvas/canvas-tools'
import type { CanvasNode } from '../../../main/canvas-core'

/**
 * Writing on the canvas pane (design.md §6, "Diagram pane"): the inline rename, the two fields of a
 * box, writing on an arrow, and placing a new node, which opens the rename. They are one job: one
 * input, one way to keep or throw away a text, and a placed text is only finished once its name is
 * written.
 *
 * **A box's visit** (canvas shapes S-1) runs from the first of its fields opened until none is
 * open. Nothing is written while it runs: the box only *draws* what is held, with changes that
 * neither dirty the board nor enter its history, and {@link CanvasRename.commitRename} is the one
 * place it ends, writing everything as one undo step.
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
  /** The font the board's texts are drawn and measured in. */
  fontFamily: () => string
}

export interface CanvasRenameState {
  id: string
  value: string
  field: BoxField
  /** The value the field opened with: what Esc goes back to. */
  from: string
  left: number
  top: number
  width: number
  height: number
  align: FieldRect['align']
  /** On screen: the subtitle follows the zoom, a name does not. */
  fontSize: number
  /** Present when the text is an arrow's: the input is then its pill, centred on left/top. */
  arrow?: { tone: string; zoom: number }
}

/** A box's visit: what the file has, and what the two fields hold. */
interface Visit {
  id: string
  label: string
  data: Record<string, unknown>
  name: string
  sub: string
  openedSub: boolean
  /** The box has no line for the subtitle, so its field sits under it until the visit ends. */
  below: boolean | null
}

/** Holds the empty subtitle's line open while its field is over it. */
const EMPTY_LINE = '\u00a0'
const NAME_FONT_SIZE = 12
const DERIVED = { [CANVAS_DERIVED_CHANGE]: true }

/** Set on the arrow being written on: its own label is then not drawn under the input. */
const WRITING = 'data-canvas-writing'
/** How far, as a share of the line, the router may move a first text before its place is kept. */
const TYPED_AT_SLACK = 0.02

const NODE_LOOK =
  'absolute rounded border border-accent-line bg-surface px-1 outline-none placeholder:text-text-4'
// `no-default-ring`: the app's focus ring would square the corners, and the border is the ring.
const PILL_LOOK = 'no-default-ring absolute rounded-full border bg-bg text-center outline-none'
const PILL_TONE: Record<string, string> = {
  default: 'border-accent text-accent',
  green: 'border-green text-green',
  amber: 'border-warning text-warning',
  red: 'border-red text-red',
  blue: 'border-blue text-blue',
  purple: 'border-purple text-purple',
  muted: 'border-text-3 text-text-3'
}

/** What an arrow's text is once written: spaces alone are no text. */
const arrowTextOf = (value: string): string => (value.trim() === '' ? '' : value)

const labelDistance = (edge: Edge): number | undefined =>
  (edge.getLabelAt(0)?.position as { distance?: number } | undefined)?.distance

/**
 * Put `value` on an arrow, as one undo step. A text of spaces removes the label and its stored
 * place. A first label goes where it was typed: at its stored place if it has one, else, when the
 * router would put it elsewhere, the middle of the line is stored.
 */
function writeArrowText(g: Graph, edge: Edge, value: string): void {
  const data = { ...(edge.getData() as Record<string, unknown>) }
  const had = typeof data.label === 'string' && data.label !== ''
  const text = arrowTextOf(value)
  if (text === (typeof data.label === 'string' ? data.label : '')) return
  if (text === '') {
    delete data.label
    const props = mergeCanvasPath(data.props as Record<string, unknown> | undefined, {
      labelAt: null
    })
    if (props === undefined) delete data.props
    else data.props = props
  } else data.label = text

  g.startBatch('arrow-text')
  try {
    edge.setData(data, { overwrite: true })
    const placed = (data.props as { path?: { labelAt?: unknown } } | undefined)?.path?.labelAt
    if (text !== '' && !had && data.router === undefined && placed === undefined) {
      routeCanvasNow(g)
      if (Math.abs((labelDistance(edge) ?? 0.5) - 0.5) > TYPED_AT_SLACK) {
        const props = data.props as Record<string, unknown> | undefined
        edge.setData(
          { ...data, props: mergeCanvasPath(props, { labelAt: 0.5 }) },
          {
            overwrite: true
          }
        )
      }
    }
  } finally {
    g.stopBatch('arrow-text')
  }
}

export interface CanvasRename {
  /** The rename in progress, positioned over its node; `null` when none. */
  rename: Ref<CanvasRenameState | null>
  /** Is something written or held that the board does not have? */
  pending: Readonly<Ref<boolean>>
  startRename: (nodeId: string, field?: BoxField) => void
  /** Write on an arrow, where its label is, or at the middle of its line without one. */
  startArrowText: (edgeId: string) => void
  /** What the input looks like and where it is. */
  renameLook: Ref<Record<string, unknown>>
  /** Keep what is written and held, and close. */
  commitRename: () => void
  /** Drop the open field's text, keep what is held, and close. */
  cancelRename: () => void
  /** Tab and Shift+Tab: move between a box's two fields, else do what Enter does. */
  tabRename: (back: boolean) => void
  /** The field a double-click at this client point opens. */
  fieldAt: (nodeId: string, clientX: number, clientY: number) => BoxField
  /** Put the open field back on its node after a zoom, a pan or a resize. */
  reposition: () => void
  /** Forget the visit without writing: the board it was on is gone. */
  dropRename: () => void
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
  const VISIT_BATCH = 'visit'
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
  let visit: Visit | null = null

  function nodeOf(id: string): Node | null {
    const cell = graph.value?.getCellById(id)
    return cell && cell.isNode() ? cell : null
  }

  /** Draw the box with what the visit holds; neither an edit nor an undo step. */
  function preview(node: Node, field: BoxField): void {
    if (!visit) return
    const sub = field === 'sub' && visit.sub.trim() === '' ? EMPTY_LINE : visit.sub
    // A line of spaces only removes a subtitle: the empty one is added past that rule.
    const props =
      sub === EMPTY_LINE
        ? { ...propsOfData(visit.data), subtitle: EMPTY_LINE }
        : withBoxSubtitle(propsOfData(visit.data), sub)
    draw(node, visit.name, withProps(visit.data, visit.openedSub ? props : propsOfData(visit.data)))
  }

  function draw(node: Node, label: string, data: Record<string, unknown>): void {
    node.setAttrs({ text: { text: label }, label: { text: label } }, DERIVED)
    node.setData(data, { overwrite: true, ...DERIVED })
  }

  /** Where the field sits now, over the node as it is drawn now. */
  function place(node: Node, field: BoxField): Omit<CanvasRenameState, 'id' | 'value' | 'from'> {
    const g = graph.value!
    const host = bodyEl.value!.getBoundingClientRect()
    const own = node.getBBox()
    // A frame's name is renamed where it is written, not over the whole frame.
    const bbox = isCanvasFrame(node)
      ? {
          x: own.x + FRAME_NAME_X / 2,
          y: own.y,
          width: own.width - FRAME_NAME_INSET / 2,
          height: 2 * FRAME_NAME_Y
        }
      : own
    const tl = g.localToClient(bbox.x, bbox.y)
    const br = g.localToClient(bbox.x + bbox.width, bbox.y + bbox.height)
    const left = tl.x - host.left
    const top = tl.y - host.top
    const whole = {
      field,
      left,
      top,
      width: Math.max(48, br.x - tl.x),
      height: Math.max(20, br.y - tl.y),
      align: 'center' as const,
      fontSize: NAME_FONT_SIZE
    }
    if (!visit) return whole
    const data = node.getData() as Record<string, unknown>
    const content = contentOfNode(node, labelOfNode(node), propsOfData(data))
    // A plain box's name is written over the whole box, as before.
    if (field === 'name' && !content.icon && content.subtitle === '') return whole
    const layout = boxLayout({ ...content, ...node.getSize() })
    if (field === 'sub') visit.below ??= layout.sub === null
    const zoom = g.zoom()
    const rect = fieldRect(
      field,
      layout,
      { left, top, height: bbox.height },
      zoom,
      content.fontSize,
      visit.below === true
    )
    return {
      field,
      ...rect,
      fontSize: field === 'sub' ? SUB_FONT_SIZE * zoom : NAME_FONT_SIZE
    }
  }

  function openField(node: Node, field: BoxField): void {
    if (visit) {
      if (field === 'sub') visit.openedSub = true
      preview(node, field)
    }
    const value = visit ? visit[field] : labelOfNode(node)
    rename.value = { id: node.id, value, from: value, ...place(node, field) }
    focusInput()
  }

  function focusInput(): void {
    void nextTick(() => {
      renameEl.value?.focus()
      renameEl.value?.select()
    })
  }

  let writingOn: Element | null = null
  function showLabel(): void {
    writingOn?.removeAttribute(WRITING)
    writingOn = null
  }

  /** Where an arrow's text is on the pane: on its line, or at the middle without a place. */
  function textPoint(g: Graph, edge: Edge): { left: number; top: number } | null {
    const view = g.findViewByCell(edge)
    if (!view?.isEdgeView() || !bodyEl.value) return null
    const { props } = edge.getData() as { props?: unknown }
    const at = view.getPointAtRatio(labelDistance(edge) ?? readCanvasPath(props).labelAt ?? 0.5)
    if (!at) return null
    const client = g.localToClient(at.x, at.y)
    const host = bodyEl.value.getBoundingClientRect()
    return { left: client.x - host.left, top: client.y - host.top }
  }

  function startArrowText(edgeId: string): void {
    const g = graph.value
    const box = bodyEl.value
    if (!g || !box || rename.value) return
    const edge = g.getCellById(edgeId)
    if (!edge?.isEdge()) return
    const view = g.findViewByCell(edge)
    if (!view?.isEdgeView()) return
    const data = edge.getData() as { label?: unknown; props?: unknown }
    const at = textPoint(g, edge)
    if (!at) return
    writingOn = view.container
    writingOn.setAttribute(WRITING, '')
    const value = typeof data.label === 'string' ? data.label : ''
    rename.value = {
      id: edgeId,
      value,
      from: value,
      field: 'name',
      ...at,
      width: PILL_HEIGHT,
      height: PILL_HEIGHT,
      align: 'center',
      fontSize: PILL_FONT_SIZE,
      arrow: {
        tone: String(readCanvasStyle(data.props, EDGE_STYLE_KIND).tone ?? 'default'),
        zoom: g.zoom()
      }
    }
    focusInput()
  }

  const renameLook = computed<Record<string, unknown>>(() => {
    const r = rename.value
    if (!r) return {}
    const place = { left: `${r.left}px`, top: `${r.top}px`, height: `${r.height}px` }
    if (!r.arrow) {
      return {
        class: [NODE_LOOK, r.field === 'sub' ? 'text-text-3' : 'text-text'],
        style: {
          ...place,
          width: `${r.width}px`,
          textAlign: r.align,
          fontSize: `${r.fontSize}px`
        }
      }
    }
    // As wide as the pill it becomes, so it grows while typing.
    const width = measureWith(r.fontSize, options.fontFamily())(r.value) + PILL_PADDING
    return {
      class: `${PILL_LOOK} ${PILL_TONE[r.arrow.tone] ?? PILL_TONE.default}`,
      maxlength: MAX_ARROW_LABEL_CHARS,
      style: {
        ...place,
        width: `${Math.max(PILL_HEIGHT, width)}px`,
        fontSize: `${r.fontSize}px`,
        transform: `translate(-50%, -50%) scale(${r.arrow.zoom})`
      }
    }
  })

  function startRename(nodeId: string, field: BoxField = 'name'): void {
    // Another field still open ends first, keeping the focus where it is.
    if (rename.value) finish(true, false)
    const node = nodeOf(nodeId)
    if (!node || !bodyEl.value) return
    if (nodeKind(node) === 'box') {
      const data = ObjectExt.cloneDeep(node.getData() as Record<string, unknown>)
      const label = labelOfNode(node)
      const sub = propsOfData(data)?.subtitle
      visit = {
        id: nodeId,
        label,
        data,
        name: label,
        sub: typeof sub === 'string' ? sub : '',
        openedSub: false,
        below: null
      }
    }
    openField(node, visit ? field : 'name')
  }

  function tabRename(back: boolean): void {
    const r = rename.value
    const node = r && nodeOf(r.id)
    const next: BoxField | null =
      visit && r && (r.field === 'name' ? (back ? null : 'sub') : back ? 'name' : null)
    if (!r || !node || !visit || next === null) {
      commitRename()
      return
    }
    visit[r.field] = r.value
    openField(node, next)
  }

  /** What the visit would write, over what the board had. */
  function outcome(held: Visit): { name: boolean; props: Record<string, unknown> | undefined } {
    const before = propsOfData(held.data)
    return {
      name: held.name !== held.label,
      props: held.openedSub ? withBoxSubtitle(before, held.sub) : before
    }
  }

  const pending = computed<boolean>(() => {
    const r = rename.value
    if (!r) return false
    if (r.arrow) return arrowTextOf(r.value) !== r.from
    if (!visit) return r.value !== r.from
    const out = outcome({ ...visit, [r.field]: r.value })
    return out.name || !ObjectExt.isEqual(out.props, propsOfData(visit.data))
  })

  /**
   * Write the visit, as one undo step, or nothing at all. The box first goes back to what the
   * file has, so the history records the change from there. It grows to fit only when the visit
   * opened the subtitle's field, changed something and left a subtitle.
   */
  function writeVisit(held: Visit): void {
    const g = graph.value
    const node = nodeOf(held.id)
    if (!g || !node) return
    draw(node, held.label, held.data)
    const out = outcome(held)
    const changedProps = !ObjectExt.isEqual(out.props, propsOfData(held.data))
    if (!out.name && !changedProps) return
    g.startBatch(VISIT_BATCH)
    try {
      if (out.name) node.attr({ text: { text: held.name }, label: { text: held.name } })
      if (changedProps) node.setData(withProps(held.data, out.props), { overwrite: true })
      const sub = out.props?.subtitle
      if (held.openedSub && typeof sub === 'string' && sub.trim() !== '') {
        const size = node.getSize()
        const grown = grownBoxSize(contentOfNode(node, held.name, out.props), size)
        if (!ObjectExt.isEqual(grown, size)) node.resize(grown.width, grown.height)
      }
    } finally {
      g.stopBatch(VISIT_BATCH)
    }
  }

  /**
   * The one end of a visit and of a rename: Enter, Tab, a press elsewhere, Save, an export,
   * undo, closing the pane, and Esc (`keep` false). `refocus` hands the focus back to the board.
   */
  function finish(keep: boolean, refocus: boolean): void {
    const r = rename.value
    const held = visit
    rename.value = null
    visit = null
    // The input is about to leave the DOM, taking focus to `<body>` with it —
    // and every board shortcut is gated on the focus being INSIDE this pane, so
    // without this the operator would have to click the board again before
    // Delete or undo did anything.
    if (refocus) void nextTick(focusBody)
    showLabel()
    try {
      if (!r) return
      if (r.arrow) {
        if (keep) applyArrowText(r)
      } else if (held) writeVisit({ ...held, [r.field]: keep ? r.value : r.from })
      else if (keep) applyRename(r)
      else discardRename(r)
    } finally {
      endPlaceTextBatch()
    }
  }

  function commitRename(): void {
    if (rename.value) finish(true, true)
  }

  function cancelRename(): void {
    if (rename.value) finish(false, true)
  }

  function applyArrowText(r: CanvasRenameState): void {
    const g = graph.value
    const edge = g?.getCellById(r.id)
    if (g && edge?.isEdge()) writeArrowText(g, edge, r.value)
  }

  /**
   * Commit the rename to BOTH X6 attribute paths in ONE `attr` call (§4.5, spike
   * trap 3). Both, because a reader that picks the path we did not write reports
   * the name the node had before the rename; one call, because two would cost the
   * operator two presses of undo to take back one rename.
   */
  function applyRename(r: CanvasRenameState): void {
    const g = graph.value
    const cell = nodeOf(r.id)
    if (!g || !cell) return
    // A text node IS its label: committed empty, it would be an invisible node
    // nobody can find again, so it goes (spec §5). A framed shape stays,
    // unlabelled.
    if (nodeKind(cell) === 'text' && r.value.trim() === '') {
      g.removeCell(cell)
      return
    }
    cell.attr({ text: { text: r.value }, label: { text: r.value } })
  }

  /** Esc on a text that was never given a label (a fresh placement) leaves nothing behind. */
  function discardRename(r: CanvasRenameState): void {
    const g = graph.value
    const cell = nodeOf(r.id)
    if (g && cell && nodeKind(cell) === 'text' && labelOfNode(cell).trim() === '')
      g.removeCell(cell)
  }

  function fieldAt(nodeId: string, clientX: number, clientY: number): BoxField {
    const g = graph.value
    const node = nodeOf(nodeId)
    if (!g || !node || nodeKind(node) !== 'box') return 'name'
    const data = node.getData() as Record<string, unknown>
    const content = contentOfNode(node, labelOfNode(node), propsOfData(data))
    const { sub, area } = boxLayout({ ...content, ...node.getSize() })
    if (!sub) return 'name'
    const at = g.clientToLocal(clientX, clientY)
    const { x, y } = node.getPosition()
    const half = (SUB_FONT_SIZE * LABEL_LINE_HEIGHT) / 2
    const onLine = Math.abs(at.y - y - sub.y) <= half
    return onLine && at.x >= x + area.x && at.x <= x + area.x + area.width ? 'sub' : 'name'
  }

  function reposition(): void {
    const r = rename.value
    if (!r || !bodyEl.value) return
    const g = graph.value
    if (r.arrow && g) {
      const edge = g.getCellById(r.id)
      const at = edge?.isEdge() ? textPoint(g, edge) : null
      if (at) Object.assign(r, at, { arrow: { ...r.arrow, zoom: g.zoom() } })
      return
    }
    const node = nodeOf(r.id)
    if (node) Object.assign(r, place(node, r.field))
  }

  function dropRename(): void {
    showLabel()
    rename.value = null
    visit = null
  }

  // Registered before the pane's own unmount hook, so the graph is still there.
  onBeforeUnmount(endPlaceTextBatch)

  return {
    rename,
    pending,
    startRename,
    startArrowText,
    renameLook,
    commitRename,
    cancelRename,
    tabRename,
    fieldAt,
    reposition,
    dropRename,
    createNode,
    placeTextOnDoubleClick,
    endPlaceTextBatch
  }
}
