/**
 * A press on a button in a box's row (design.md §6 "Diagram pane → The row of a box"): the text
 * button and the link chips. The button is part of the box's drawing, so a press on it has to be
 * told from a drag of the box.
 */
import type { Graph } from '@antv/x6'
import {
  hideCanvasResizeHandles,
  openCanvasResizeHandleId,
  showCanvasResizeHandles
} from '../components/canvas/canvas-graph'

/** A press that moves this far on screen is a drag of the box, not a press on the button. */
const PRESS_SLOP = 4

/** The id of the box that `target` is drawn in. */
export const cellIdOf = (target: EventTarget | null): string | null =>
  (target instanceof Element ? target.closest('.x6-node')?.getAttribute('data-cell-id') : null) ??
  null

/**
 * Take `ev`, a press on a row button. Until the pointer has gone {@link PRESS_SLOP}px nothing of
 * the board may move, so the moves are held back from X6 and from the Hand's pan; past it, both
 * take the press as any other. A release before that runs `act`, and selects nothing.
 */
export function pressRowButton(
  ev: MouseEvent,
  graph: Graph,
  keepSelection: () => void,
  act: () => void
): void {
  const handles = openCanvasResizeHandleId(graph)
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
    keepSelection()
    // X6 answers this release with resize handles on the pressed box: put back what was there.
    setTimeout(() => {
      hideCanvasResizeHandles(graph)
      if (handles !== null) showCanvasResizeHandles(graph, handles)
    })
    // The second press of a double-click must not undo what the first did.
    if (ev.detail <= 1) act()
  }
  window.addEventListener('mousemove', move, true)
  window.addEventListener('mouseup', up, true)
}
