import { onBeforeUnmount, onMounted, type Ref, type ShallowRef } from 'vue'
import type { Graph } from '@antv/x6'
import {
  isOverBoard,
  selectionCorner,
  wheelDistance,
  type SelectionCorner
} from '../components/canvas/canvas-scroll'

/**
 * The canvas pane's wheel (design.md §6, "Diagram pane"): a plain scroll moves the board, and
 * `ctrl`/`meta` + scroll stays X6's zoom. A drag under way hears that the board moved from one
 * place, `boardMoved`, as a pointer move where the pointer already is; no drag reads the wheel.
 */
export interface CanvasScrollOptions {
  graph: ShallowRef<Graph | null>
  /** The whole pane: where the wheel is listened for. */
  rootEl: Ref<HTMLElement | null>
  /** The pane under its header: its height is a page. */
  bodyEl: Ref<HTMLElement | null>
  /** The graph's host: the board. */
  hostEl: Ref<HTMLElement | null>
}

/** The pointer moves a scroll makes, so that what must not act on them can tell. */
const scrollMoves = new WeakSet<Event>()

/** Is this pointer move the board moving under a pointer that did not? */
export function isScrollMove(ev: Event): boolean {
  return scrollMoves.has(ev)
}

/** A press on the board that has not been released. */
interface Held {
  buttons: number
  x: number
  y: number
}

/** X6 stops a release on its way up, so the press is followed on the way down. */
const CAPTURE = { capture: true } as const
const WHEEL = { passive: false } as const

export function useCanvasScroll(options: CanvasScrollOptions): void {
  const { graph, rootEl, bodyEl, hostEl } = options

  let held: Held | null = null
  let wired: { graph: Graph; corner: SelectionCorner } | null = null

  /** The board moved under a press: every drag hears it here. */
  function boardMoved(): void {
    const host = hostEl.value
    if (!host || !held) return
    wired?.corner.follow()
    const move = new MouseEvent('mousemove', {
      bubbles: true,
      cancelable: true,
      clientX: held.x,
      clientY: held.y,
      buttons: held.buttons
    })
    scrollMoves.add(move)
    const under = document.elementFromPoint?.(held.x, held.y) ?? host
    under.dispatchEvent(move)
  }

  function wire(g: Graph): SelectionCorner {
    if (wired?.graph !== g) {
      wired = { graph: g, corner: selectionCorner(g) }
      // A zoom moves the board under a drag too.
      g.on('scale', boardMoved)
    }
    return wired.corner
  }

  function onPress(ev: MouseEvent): void {
    const g = graph.value
    if (!g || !isOverBoard(ev.target, hostEl.value)) return
    wire(g).forget()
    held = {
      buttons: ev.buttons || (ev.button === 2 ? 2 : 1),
      x: ev.clientX,
      y: ev.clientY
    }
    window.addEventListener('mousemove', onMove, CAPTURE)
    window.addEventListener('mouseup', onRelease, CAPTURE)
    window.addEventListener('blur', letGo)
  }

  function onMove(ev: MouseEvent): void {
    // No button held: the release landed somewhere the pane never heard about.
    if (ev.buttons === 0) return letGo()
    held = { buttons: ev.buttons, x: ev.clientX, y: ev.clientY }
  }

  function onRelease(ev: MouseEvent): void {
    if (ev.buttons === 0) letGo()
  }

  function letGo(): void {
    held = null
    window.removeEventListener('mousemove', onMove, CAPTURE)
    window.removeEventListener('mouseup', onRelease, CAPTURE)
    window.removeEventListener('blur', letGo)
  }

  function onWheel(ev: WheelEvent): void {
    const g = graph.value
    const host = hostEl.value
    const body = bodyEl.value
    if (!g || !host || !body) return
    const onBoard = isOverBoard(ev.target, host)
    // While something is dragged, the whole pane counts as the board.
    if (!onBoard && !held) return
    if (ev.ctrlKey || ev.metaKey) {
      // X6 zooms what lands on the board; from the rest of the pane it is handed over.
      if (!onBoard) {
        ev.preventDefault()
        host.dispatchEvent(new WheelEvent('wheel', ev))
      }
      return
    }
    ev.preventDefault()
    const by = wheelDistance(ev, body.clientHeight)
    g.translateBy(-by.x, -by.y)
    boardMoved()
  }

  let pane: HTMLElement | null = null
  onMounted(() => {
    pane = rootEl.value
    pane?.addEventListener('wheel', onWheel, WHEEL)
    pane?.addEventListener('mousedown', onPress, CAPTURE)
  })
  onBeforeUnmount(() => {
    pane?.removeEventListener('wheel', onWheel)
    pane?.removeEventListener('mousedown', onPress, CAPTURE)
    letGo()
  })
}
