import { onBeforeUnmount, onMounted, type Ref, type ShallowRef } from 'vue'
import type { Graph } from '@antv/x6'
import type { CanvasDocument, CanvasEdge, CanvasNode } from '../../../main/canvas-core'
import type { CanvasPasteRefusal, CanvasPasteRequest } from '../../../main/canvas-paste'
import {
  CANVAS_CLIPBOARD_TYPE,
  clipboardEntry,
  namesOf,
  takeShapes,
  type TakenShapes
} from '../components/canvas/canvas-clipboard'
import type { ResolvedImages, X6CellSpec } from '../components/canvas/canvas-cells'
import { DUPLICATE_OFFSET } from '../components/canvas/canvas-edit'
import { isCanvasFrame } from '../components/canvas/canvas-graph'
import { resolveImages } from '../components/canvas/canvas-images'
import { isOverBoard } from '../components/canvas/canvas-scroll'

/**
 * Copy, cut, paste and duplicate on a board (design.md §6, "Diagram pane"). The first three
 * answer the browser's own clipboard events, so the clipboard is the system's. They are heard
 * on the document, ahead of the pane's image paste: shapes on the clipboard win over a picture.
 */
export interface CanvasClipboardOptions {
  graph: ShallowRef<Graph | null>
  rootEl: Ref<HTMLElement | null>
  /** The graph's host: the board. */
  hostEl: Ref<HTMLElement | null>
  /** Whether a field or popover of the pane has the keys. */
  renaming: () => boolean
  filePath: () => string
  /** The board's images folder as the clipboard names it. */
  assets: () => string
  /** The board as the pane holds it: as Save would write it, or with the live stacking order. */
  draft: (stack: 'save' | 'live') => CanvasDocument | null
  /** Every id a new element must not take. */
  takenIds: () => Set<string>
  images: Ref<ResolvedImages>
  boardDir: () => string
  toCell: (node: CanvasNode) => X6CellSpec
  toEdgeCell: (edge: CanvasEdge) => X6CellSpec
  selectOnly: (g: Graph, ids: readonly string[]) => void
  onRefused: (reason: CanvasPasteRefusal) => void
  onLeftOut: (count: number) => void
}

/** Pasting again in the same place moves this far, right and down. */
const STEP = 24
/** How near, on screen, a paste is to the first one of its run to count as the same place. */
const SAME_PLACE = 8

interface Point {
  x: number
  y: number
}

/** Pastes of one copy in one place: where the first landed, and how many followed. */
interface Run {
  entry: string
  first: Point
  count: number
}

const isTextField = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement && (el.matches('input, textarea, select') || el.isContentEditable)

export function useCanvasClipboard(options: CanvasClipboardOptions): {
  duplicate: () => void
  /** Settles when every paste and duplicate asked for is on the board. */
  pending: () => Promise<void>
} {
  const { graph, rootEl, hostEl, images } = options

  let pointer: Point | null = null
  let run: Run | null = null
  let queue: Promise<void> = Promise.resolve()

  /** One at a time, so the next one sees what the last one added. */
  function enqueue(job: () => Promise<void>): void {
    queue = queue.then(job).catch((err) => {
      console.error('[canvas] clipboard', err)
      options.onRefused('broken')
    })
  }

  /** Do the keys act on this board now? */
  function acts(ev: Event): boolean {
    const active = document.activeElement
    return (
      !!graph.value &&
      !!rootEl.value?.contains(active) &&
      !options.renaming() &&
      !isTextField(active) &&
      !isTextField(ev.target)
    )
  }

  const selectedIds = (g: Graph): Set<string> => new Set(g.getSelectedCells().map((c) => c.id))

  // ── Copy and cut ──────────────────────────────────────────────────────────

  /** Put the selection on the clipboard; returns what went, or nothing. */
  function put(ev: ClipboardEvent): TakenShapes | null {
    const g = graph.value
    if (!ev.clipboardData || !acts(ev) || !g) return null
    const selected = selectedIds(g)
    const board = selected.size > 0 ? options.draft('live') : null
    if (!board) return null
    const taken = takeShapes(board, selected, images.value)
    if (taken.leftOut > 0) options.onLeftOut(taken.leftOut)
    // With nothing to take, the clipboard keeps what it had.
    if (taken.nodes.length === 0) return null
    ev.preventDefault()
    ev.stopPropagation()
    ev.clipboardData.setData(
      CANVAS_CLIPBOARD_TYPE,
      clipboardEntry(taken, images.value, crypto.randomUUID(), options.assets())
    )
    const names = namesOf(taken.nodes)
    if (names) ev.clipboardData.setData('text/plain', names)
    return taken
  }

  function onCopy(ev: ClipboardEvent): void {
    put(ev)
  }

  function onCut(ev: ClipboardEvent): void {
    const taken = put(ev)
    const g = graph.value
    if (!taken || !g) return
    // Their arrows go with them, those to shapes that stay included; one undo step.
    g.removeCells(
      taken.nodes
        .map((n) => g.getCellById(n.id))
        .filter((cell) => cell !== null && cell !== undefined)
    )
  }

  // ── Paste and duplicate ───────────────────────────────────────────────────

  /** Where on screen a paste goes: under the pointer, or in the middle of the board. */
  function target(): Point {
    const host = hostEl.value!
    if (pointer && isOverBoard(document.elementFromPoint?.(pointer.x, pointer.y) ?? host, host)) {
      return pointer
    }
    const box = host.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }

  /** Ask for the copies and add what comes back, as one undo step, selected and on top. */
  async function add(request: (board: CanvasDocument) => CanvasPasteRequest): Promise<boolean> {
    const g = graph.value
    const path = options.filePath()
    const board = options.draft('save')
    if (!g || !board) return false
    // Plain data: what Save would write is what crosses to the main process.
    const result = await window.api.canvasPaste(JSON.parse(JSON.stringify(request(board))))
    // The pane shows another board by now, or none.
    if (graph.value !== g || options.filePath() !== path) return false
    if (!result.ok) {
      options.onRefused(result.reason)
      return false
    }
    const drawn = await resolveImages(
      { ...board, nodes: result.nodes, edges: [] },
      options.boardDir()
    )
    images.value = { ...images.value, ...drawn }
    const top = Math.max(
      0,
      ...g
        .getNodes()
        .filter((n) => !isCanvasFrame(n))
        .map((n) => n.getZIndex() ?? 1)
    )
    g.startBatch('harnu-paste')
    result.nodes.forEach((node, i) => g.addNode(options.toCell({ ...node, zIndex: top + i + 1 })))
    for (const edge of result.edges) g.addEdge(options.toEdgeCell(edge))
    g.stopBatch('harnu-paste')
    options.selectOnly(
      g,
      [...result.nodes, ...result.edges].map((cell) => cell.id)
    )
    return true
  }

  function paste(entry: string, at: Point): void {
    enqueue(async () => {
      const g = graph.value
      if (!g) return
      const here = g.clientToLocal(at.x, at.y)
      const first = run?.entry === entry ? g.localToClient(run.first.x, run.first.y) : null
      const same = first !== null && Math.hypot(first.x - at.x, first.y - at.y) <= SAME_PLACE
      const current = same ? run! : { entry, first: { x: here.x, y: here.y }, count: 0 }
      const moved = current.count * STEP
      const added = await add((board) => ({
        kind: 'paste',
        path: options.filePath(),
        board,
        taken: [...options.takenIds()],
        entry,
        at: { x: current.first.x + moved, y: current.first.y + moved }
      }))
      if (!added) return
      current.count += 1
      run = current
    })
  }

  function onPaste(ev: ClipboardEvent): void {
    const entry = ev.clipboardData?.getData?.(CANVAS_CLIPBOARD_TYPE)
    // A picture or a text from elsewhere is left to whoever takes those.
    if (!entry || !acts(ev)) return
    ev.preventDefault()
    ev.stopPropagation()
    paste(entry, target())
  }

  function duplicate(): void {
    const g = graph.value
    const board = g ? options.draft('live') : null
    if (!g || !board) return
    const selected = selectedIds(g)
    const { nodes, edges } = takeShapes(board, selected, images.value, true)
    if (nodes.length === 0) return
    enqueue(async () => {
      await add((saved) => ({
        kind: 'duplicate',
        board: saved,
        taken: [...options.takenIds()],
        nodes,
        edges,
        by: { x: DUPLICATE_OFFSET, y: DUPLICATE_OFFSET }
      }))
    })
  }

  // ── Listeners ─────────────────────────────────────────────────────────────

  function onPointerMove(ev: PointerEvent): void {
    pointer = { x: ev.clientX, y: ev.clientY }
  }
  /** The pointer left the window. */
  function onPointerOut(ev: PointerEvent): void {
    if (ev.relatedTarget === null) pointer = null
  }

  onMounted(() => {
    document.addEventListener('copy', onCopy, true)
    document.addEventListener('cut', onCut, true)
    document.addEventListener('paste', onPaste, true)
    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerout', onPointerOut, true)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('copy', onCopy, true)
    document.removeEventListener('cut', onCut, true)
    document.removeEventListener('paste', onPaste, true)
    window.removeEventListener('pointermove', onPointerMove, true)
    window.removeEventListener('pointerout', onPointerOut, true)
  })

  return { duplicate, pending: () => queue }
}
