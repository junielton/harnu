/**
 * The text of a box on the board (canvas links S-2, `design.md` §6 "Opening a text", "The text
 * sheet", "Writing a part"): which text is open, what is being written, and the one undo step a
 * kept part writes. `CanvasTextSheet.vue` draws it.
 *
 * Whether a text is open belongs to the pane. Opening, scrolling and folding write nothing on the
 * board: only {@link useCanvasSheet}'s `keep` does, and only when the words changed.
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef
} from 'vue'
import { ObjectExt, type Graph, type Node, type NodeView } from '@antv/x6'
import {
  hasBoxRow,
  partRoom,
  rowFits,
  ROW_HEIGHT,
  shownParts,
  textEntries,
  textFull,
  textIsForeign,
  writeOperatorPart,
  type TextPart
} from '../../../shared/canvas-box-extras'
import { grownBoxSize } from '../components/canvas/canvas-box-content'
import {
  hideCanvasResizeHandles,
  openCanvasResizeHandleId,
  showCanvasResizeHandles
} from '../components/canvas/canvas-graph'
import {
  contentOfNode,
  labelOfNode,
  propsOfData,
  withProps
} from '../components/canvas/canvas-box-node'
import { onTextButton, setRowState, type RowState } from '../components/canvas/canvas-row'
import type { AreaRect } from '../components/canvas/canvas-sheet-place'

const TEXT_BATCH = 'box-text'
/** A press that moves this far on screen is a drag of the box, not a press on the button. */
const PRESS_SLOP = 4

/** What the sheet shows. The places are in the pixels of the board area. */
export interface SheetView {
  id: string
  name: string
  entries: { at: number; part: TextPart }[]
  full: boolean
  /** A part can be written on: no content from a newer Harnu is among them. */
  editable: boolean
  box: AreaRect
  area: { width: number; height: number }
  /** Where the board area starts in the pane. */
  origin: { left: number; top: number }
}

/** The part being written: its place in the list, or `null` for a new one. */
export interface SheetField {
  at: number | null
  value: string
  max: number
  /** Which opening of a field this is: a new one takes the keyboard. */
  visit: number
}

export interface CanvasSheet {
  openId: Ref<string | null>
  view: ComputedRef<SheetView | null>
  field: Ref<SheetField | null>
  /** A part is being written: the pane is not saved, even before it changes. */
  pending: ComputedRef<boolean>
  /** The panel's "Text": open this box's text, or fold it. */
  toggle: (id: string, from: HTMLElement) => void
  fold: () => void
  edit: (at: number) => void
  writeBelow: () => void
  type: (value: string) => void
  /** Keep what is being written. Gives the place of the part kept, or `null`. */
  keep: () => number | null
  /** `Ctrl+Enter`: keep, and leave the keyboard on the part kept. */
  keepHere: () => void
  /** Throw away what is being written. */
  discard: () => void
  /** Undo or redo: a text it takes away is folded. */
  takeBack: (change: () => void) => void
  /** The pane's `Esc`, before its own ladder. Gives whether the sheet took it. */
  escape: () => boolean
  /** The board was read again. */
  reloaded: () => void
  /** Is the keyboard in the sheet? The board's clipboard then stays out of it. */
  holdsFocus: () => boolean
}

export function useCanvasSheet(options: {
  graph: ShallowRef<Graph | null>
  rootEl: Ref<HTMLElement | null>
  bodyEl: Ref<HTMLElement | null>
  hostEl: Ref<HTMLElement | null>
  /** The tool in use: the button works in Select and Hand. */
  tool: () => string
  /** What the row's button says. */
  words: () => RowState['words']
  /** End an open name or label first, keeping it. */
  endVisit: () => void
  /** The press on the button is not a selection. */
  keepSelection: () => void
  focusBoard: () => void
  /** Is something being drawn or dragged? Esc then cancels that first. */
  inFlight: () => boolean
}): CanvasSheet {
  const { graph, rootEl, bodyEl, hostEl } = options

  const openId = ref<string | null>(null)
  const field = ref<SheetField | null>(null)
  const pending = computed(() => field.value !== null)
  /** The graph is not reactive: this makes the sheet read its box again. */
  const revision = ref(0)
  /** Counts the fields opened, so that a late keep never ends the one that replaced its own. */
  let visits = 0
  /** The part under a press that kept a field, for the second press of a double-click. */
  let underFirstPress: number | null = null
  let takeDoubleClick = false
  /** Ends the wait for the release of a press in the sheet. */
  let stopWaiting: (() => void) | null = null
  /** What had the keyboard when the panel opened the sheet. */
  const opener = shallowRef<HTMLElement | null>(null)

  function openNode(): Node | null {
    const cell = openId.value === null ? null : graph.value?.getCellById(openId.value)
    return cell?.isNode() ? cell : null
  }
  const propsNow = (node: Node): Record<string, unknown> | undefined => propsOfData(node.getData())
  const partCount = (): number => {
    const node = openNode()
    return node ? shownParts(propsNow(node)?.text).length : 0
  }

  const view = computed<SheetView | null>(() => {
    void revision.value
    const node = openNode()
    const g = graph.value
    const host = hostEl.value
    const body = bodyEl.value
    if (!g || !node || !host || !body) return null
    const box = g.localToGraph(node.getBBox())
    const props = propsNow(node)
    return {
      id: node.id,
      name: labelOfNode(node),
      entries: textEntries(props),
      full: textFull(props),
      editable: !textIsForeign(props),
      box: { left: box.x, top: box.y, width: box.width, height: box.height },
      area: { width: host.clientWidth, height: host.clientHeight },
      origin: { left: body.offsetLeft, top: body.offsetTop }
    }
  })

  const inSheet = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    !!rootEl.value?.contains(target) &&
    target.closest('[data-canvas-sheet]') !== null

  const holdsFocus = (): boolean => inSheet(document.activeElement)

  /** Put the keyboard on this once it is drawn. */
  function focusOn(selector: string): void {
    void nextTick(() => rootEl.value?.querySelector<HTMLElement>(selector)?.focus())
  }

  // ── Writing ───────────────────────────────────────────────────────────────

  /**
   * A box that gains its first text by hand grows when its content and the row do not fit, and a
   * box that already had a row grows when it is narrower than the row then needs.
   */
  function grow(node: Node, props: Record<string, unknown>, hadRow: boolean): void {
    const size = node.getSize()
    const content = contentOfNode(node, labelOfNode(node), props)
    if (hadRow && size.width >= (content.row ?? 0)) return
    const grown = grownBoxSize(content, size)
    if (!ObjectExt.isEqual(grown, size)) node.resize(grown.width, grown.height)
  }

  /** Keep what is being written: where the part kept stands, and which one went. */
  function commit(): { kept: number | null; removed: number | null } {
    const nothing = { kept: null, removed: null }
    const written = field.value
    if (!written) return nothing
    field.value = null
    const g = graph.value
    const node = openNode()
    if (!g || !node) return nothing
    const data = node.getData() as Record<string, unknown>
    const props = propsOfData(data)
    const next = writeOperatorPart(props, written.at, written.value)
    if (next === props) return { kept: written.at, removed: null }
    const gains = shownParts(props?.text).length === 0 && shownParts(next?.text).length > 0
    g.startBatch(TEXT_BATCH)
    try {
      node.setData(withProps(data, next), { overwrite: true })
      if (gains && next) grow(node, next, hasBoxRow(props))
    } finally {
      g.stopBatch(TEXT_BATCH)
    }
    if (written.value.trim() === '') return { kept: null, removed: written.at }
    return { kept: written.at ?? textEntries(next).at(-1)?.at ?? null, removed: null }
  }

  const keep = (): number | null => commit().kept

  /** Where the part at `at` stands once the one at `removed` is gone. */
  const moved = (at: number, removed: number | null): number =>
    removed !== null && removed < at ? at - 1 : at

  const partAt = (at: number | null): string =>
    at === null ? '[data-testid="canvas-text-write"]' : `[data-canvas-part="${at}"]`

  function keepHere(): void {
    focusOn(partAt(keep()))
  }

  function discard(): void {
    field.value = null
  }

  function edit(chosen: number): void {
    const at = moved(chosen, commit().removed)
    const node = openNode()
    if (!node || textIsForeign(propsNow(node))) return
    const entry = textEntries(propsNow(node)).find((e) => e.at === at)
    if (!entry) return
    const max = partRoom(propsNow(node), at)
    field.value = { at, value: entry.part.body, max, visit: ++visits }
  }

  function writeBelow(): void {
    keep()
    const node = openNode()
    if (!node || textIsForeign(propsNow(node)) || textFull(propsNow(node))) return
    const max = partRoom(propsNow(node), null)
    field.value = { at: null, value: '', max, visit: ++visits }
  }

  function type(value: string): void {
    if (field.value) field.value = { ...field.value, value }
  }

  // ── Opening and folding ───────────────────────────────────────────────────

  function open(id: string): void {
    options.endVisit()
    keep()
    openId.value = id
  }

  /** Fold, and give the keyboard back to where the text was opened from if it was in the sheet. */
  function close(): void {
    const held = holdsFocus()
    field.value = null
    openId.value = null
    if (!held) return
    if (opener.value?.isConnected) opener.value.focus()
    else options.focusBoard()
  }

  function fold(): void {
    keep()
    close()
  }

  function toggle(id: string, from: HTMLElement): void {
    if (openId.value === id) return fold()
    open(id)
    opener.value = from
    if (partCount() === 0) writeBelow()
    // The field takes the keyboard itself when it appears.
    if (!field.value) focusOn('[data-testid="canvas-text-fold"]')
  }

  function takeBack(change: () => void): void {
    const had = partCount() > 0
    change()
    if (openId.value !== null && (!openNode() || (had && partCount() === 0))) close()
    revision.value++
  }

  function reloaded(): void {
    if (openId.value !== null && partCount() === 0) close()
    revision.value++
  }

  // ── The button in the row ─────────────────────────────────────────────────

  const cellId = (target: EventTarget | null): string | null =>
    (target instanceof Element ? target.closest('.x6-node')?.getAttribute('data-cell-id') : null) ??
    null

  /**
   * A press and release on a box's text button opens it. Until the pointer has gone
   * {@link PRESS_SLOP}px nothing of the board may move, so the moves are held back from X6 and
   * from the Hand's pan; past it, both take the press as any other.
   */
  function onPress(ev: MouseEvent): void {
    if (ev.button !== 0 || !onTextButton(ev.target)) return
    if (options.tool() !== 'select' && options.tool() !== 'hand') return
    const id = cellId(ev.target)
    const g = graph.value
    if (id === null || !g) return
    const handles = openCanvasResizeHandleId(g)
    let dragged = false
    const far = (e: MouseEvent): boolean =>
      Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) >= PRESS_SLOP
    const move = (e: MouseEvent): void => {
      dragged ||= far(e)
      if (!dragged) e.stopImmediatePropagation()
    }
    const up = (e: MouseEvent): void => {
      window.removeEventListener('mousemove', move, true)
      window.removeEventListener('mouseup', up, true)
      if (dragged || far(e)) return
      options.keepSelection()
      // X6 answers this release with resize handles on the pressed box: put back what was there.
      setTimeout(() => {
        hideCanvasResizeHandles(g)
        if (handles !== null) showCanvasResizeHandles(g, handles)
      })
      // The second press of a double-click must not fold what the first opened.
      if (ev.detail > 1) return
      opener.value = null
      if (openId.value === id) fold()
      else open(id)
    }
    window.addEventListener('mousemove', move, true)
    window.addEventListener('mouseup', up, true)
  }

  /** A double-click on the row never opens the box's name. */
  function onDoubleClick(ev: MouseEvent): void {
    const g = graph.value
    const id = cellId(ev.target)
    const node = g && id !== null ? g.getCellById(id) : null
    if (!g || !node?.isNode() || !hasBoxRow(propsNow(node))) return
    if (!rowFits(node.getSize().height)) return
    const at = g.clientToLocal(ev.clientX, ev.clientY)
    if (at.y >= node.getBBox().y + node.getSize().height - ROW_HEIGHT) ev.stopPropagation()
  }

  // ── Keys and presses elsewhere ────────────────────────────────────────────

  /** Before the pane's Esc ladder: throw away what is being written, else fold. */
  function escape(): boolean {
    if (field.value) {
      const at = field.value.at
      const held = holdsFocus()
      discard()
      if (held) focusOn(partAt(at))
    } else if (openId.value !== null && !options.inFlight()) close()
    else return false
    return true
  }

  /** A scrollbar is the strip of an element that scrolls, outside the box of its content. */
  const onScrollbar = (el: HTMLElement, ev: MouseEvent): boolean =>
    (el.scrollHeight > el.clientHeight && ev.offsetX >= el.clientWidth) ||
    (el.scrollWidth > el.clientWidth && ev.offsetY >= el.clientHeight)

  /**
   * A press anywhere but in the field keeps it. One in the sheet keeps on its release: keeping
   * redraws the sheet, and what was pressed would move from under the pointer.
   */
  function onPointerDown(ev: PointerEvent): void {
    const target = ev.target
    if (!field.value) return
    if (!inSheet(target)) return void keep()
    const el = target as HTMLElement
    // Dragging a scrollbar of the sheet only scrolls it.
    if (onScrollbar(el, ev)) return
    const part = el.closest('[data-canvas-part]')?.getAttribute('data-canvas-part')
    if (!el.closest('textarea')) keepOnRelease(part == null ? null : Number(part))
  }

  function keepOnRelease(part: number | null): void {
    const visit = visits
    const released = (): void => {
      stopWaiting?.()
      // After the click of this release: what was pressed may have kept the field itself.
      setTimeout(() => {
        if (visit !== visits || !field.value) return
        const { removed } = commit()
        if (part !== null) underFirstPress = moved(part, removed)
      })
    }
    stopWaiting?.()
    window.addEventListener('pointerup', released, true)
    window.addEventListener('pointercancel', released, true)
    stopWaiting = (): void => {
      window.removeEventListener('pointerup', released, true)
      window.removeEventListener('pointercancel', released, true)
      stopWaiting = null
    }
  }

  /**
   * The second press of a double-click is for the part under the first, wherever keeping the
   * field has put it.
   */
  function onMouseDown(ev: MouseEvent): void {
    const at = underFirstPress
    underFirstPress = null
    // A `dblclick` that never came is not waited for past the next press.
    takeDoubleClick = false
    // And the keyboard stays in the field, with its cursor, while a scrollbar is dragged.
    const el = ev.target as HTMLElement
    if (field.value && inSheet(el) && onScrollbar(el, ev)) return ev.preventDefault()
    if (ev.button !== 0 || ev.detail !== 2 || at === null) return
    ev.preventDefault()
    ev.stopPropagation()
    takeDoubleClick = true
    edit(at)
  }

  /** Its `dblclick` is spent: not on what now stands under the pointer. */
  function onSecondClick(ev: MouseEvent): void {
    if (!takeDoubleClick) return
    takeDoubleClick = false
    ev.stopPropagation()
  }

  // ── The board under it ────────────────────────────────────────────────────

  const redrawRows = (g: Graph): void => {
    for (const node of g.getNodes()) {
      if (!hasBoxRow(propsNow(node))) continue
      const view = g.findViewByCell(node) as NodeView | null
      view?.update()
    }
  }

  watch(
    graph,
    (g) => {
      if (!g) return
      setRowState(g, () => ({ words: options.words(), open: openId.value }))
      const again = (): void => void (openId.value !== null && revision.value++)
      for (const event of ['scale', 'translate', 'resize', 'node:change:*']) g.on(event, again)
      // A redraw removes and adds every cell at once: only a box that stays gone folds its text.
      g.on('cell:removed', () =>
        queueMicrotask(() => {
          if (openId.value !== null && !openNode()) close()
        })
      )
      g.on('cell:added', again)
    },
    { immediate: true, flush: 'sync' }
  )
  watch([openId, () => options.words().open], () => {
    if (graph.value) redrawRows(graph.value)
    revision.value++
  })

  let body: HTMLElement | null = null
  onMounted(() => {
    body = bodyEl.value
    body?.addEventListener('mousedown', onPress, true)
    body?.addEventListener('dblclick', onDoubleClick, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('dblclick', onSecondClick, true)
  })
  onBeforeUnmount(() => {
    body?.removeEventListener('mousedown', onPress, true)
    body?.removeEventListener('dblclick', onDoubleClick, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('mousedown', onMouseDown, true)
    document.removeEventListener('dblclick', onSecondClick, true)
    stopWaiting?.()
  })

  return {
    openId,
    view,
    field,
    pending,
    toggle,
    fold,
    edit,
    writeBelow,
    type,
    keep,
    keepHere,
    discard,
    escape,
    takeBack,
    reloaded,
    holdsFocus
  }
}
