import type { Graph } from '@antv/x6'

/**
 * Scrolling the canvas board (design.md §6, "Diagram pane"): how far a wheel event asks the
 * board to go, what counts as "over the board", and the one thing X6 keeps in screen pixels
 * that a moving board has to take along. The listeners are in `useCanvasScroll.ts`.
 */

/** What of a `WheelEvent` the distance is read from. */
export interface WheelMove {
  deltaX: number
  deltaY: number
  deltaMode: number
  shiftKey: boolean
}

/** A line, on screen, for a device that reports lines. */
const LINE_PX = 16

/**
 * How far one wheel event asks the board to go, in screen pixels: pixels as reported, a line as
 * 16, a page as the height of the pane. Shift turns a wheel that only goes up and down sideways.
 */
export function wheelDistance(wheel: WheelMove, paneHeight: number): { x: number; y: number } {
  const unit =
    wheel.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? LINE_PX
      : wheel.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? paneHeight
        : 1
  const sideways = wheel.shiftKey && wheel.deltaX === 0
  return {
    x: (sideways ? wheel.deltaY : wheel.deltaX) * unit,
    y: sideways ? 0 : wheel.deltaY * unit
  }
}

/**
 * Is this the board, or something drawn in it? Whatever floats on it (the toolbar, the zoom
 * buttons, the panel, a popover, an open field) lies beside the graph's host, not inside it.
 */
export function isOverBoard(target: EventTarget | null, board: Element | null): boolean {
  return !!board && target instanceof Node && board.contains(target)
}

// ── X6's selection box ──────────────────────────────────────────────────────

/** Where X6 keeps the first corner of a box being pulled, in screen pixels. */
interface Selecting {
  clientX: number
  clientY: number
  offsetX: number
  offsetY: number
}
interface SelectionInternals {
  container: HTMLElement
  startSelecting: (e: unknown) => void
  getEventData: (e: unknown) => Selecting
}

export interface SelectionCorner {
  /** A new press: the last box's corner is nobody's now. */
  forget: () => void
  /** The board moved: put the corner back on the board point the box started from. */
  follow: () => void
}

/** The private parts of X6's selection plugin, or nothing when any one of them is missing. */
function selectionInternals(graph: Graph): SelectionInternals | undefined {
  const plugin = graph.getPlugin('selection') as
    { selectionImpl?: Partial<SelectionInternals> } | undefined
  const impl = plugin?.selectionImpl
  const whole =
    typeof impl?.startSelecting === 'function' &&
    typeof impl.getEventData === 'function' &&
    !!impl.container
  return whole ? (impl as SelectionInternals) : undefined
}

/**
 * X6 keeps a selection box's first corner in screen pixels, in the data of its own events, and
 * offers no way to move it. This reads that data as the box starts; an X6 without any part of
 * it reports none, and the corner then stays where it was on screen. Wire it once per graph.
 */
export function selectionCorner(graph: Graph): SelectionCorner {
  const impl = selectionInternals(graph)
  let held: { data: Selecting; at: { x: number; y: number } } | null = null
  if (impl) {
    const start = impl.startSelecting.bind(impl)
    impl.startSelecting = (e) => {
      start(e)
      const data = impl.getEventData(e)
      held = { data, at: graph.clientToLocal(data.clientX, data.clientY) }
    }
  }
  return {
    forget: () => {
      held = null
    },
    follow: () => {
      if (!impl || !held) return
      const { data, at } = held
      const now = graph.localToClient(at.x, at.y)
      data.offsetX += now.x - data.clientX
      data.offsetY += now.y - data.clientY
      data.clientX = now.x
      data.clientY = now.y
      impl.container.style.left = `${data.offsetX}px`
      impl.container.style.top = `${data.offsetY}px`
    }
  }
}
