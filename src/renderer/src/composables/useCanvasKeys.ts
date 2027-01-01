import { onBeforeUnmount, onMounted, type Ref, type ShallowRef } from 'vue'
import type { Graph } from '@antv/x6'
import {
  escapeOutcome,
  selectTool,
  toggleLock,
  toolForKey,
  type ToolState
} from '../components/canvas/canvas-tools'
import type { CanvasGestures } from './useCanvasGestures'

/**
 * The window keys of the canvas pane: the shortcuts, the tool letters and the Esc ladder. It adds
 * its two listeners when the pane mounts and removes them when the pane goes away. Several panes
 * can be open at once, so every key is gated on the focus being inside this one.
 */
export interface CanvasKeysOptions {
  graph: ShallowRef<Graph | null>
  bodyEl: Ref<HTMLElement | null>
  toolState: Ref<ToolState>
  setToolState: (next: ToolState) => void
  /** Is a name being written? Its input then owns the keyboard. */
  renaming: () => boolean
  /** Something open over the board that takes `Esc` first; says whether it did. */
  escape?: () => boolean
  save: () => void
  undo: () => void
  redo: () => void
  duplicate: () => void
  remove: () => void
  /** Enter: write on what is selected; says whether something was opened. */
  write: () => boolean
  /** Is an arrow or its text pressed or being dragged, or a new arrow drawn? */
  arrowDrag: () => boolean
  gestures: Pick<CanvasGestures, 'inFlight' | 'cancelGesture' | 'holdSpace'>
}

const CLIPBOARD_KEYS = ['c', 'x', 'v', 'd']
const EDIT_KEYS = ['Enter', 'Delete', 'Backspace']

/** Copy, cut, paste or duplicate, by a letter or by the Insert key. */
function isClipboardKey(ev: KeyboardEvent): boolean {
  const mod = ev.metaKey || ev.ctrlKey
  if (ev.key === 'Insert') return mod || ev.shiftKey
  return mod && CLIPBOARD_KEYS.includes(ev.key.toLowerCase())
}

export function useCanvasKeys(options: CanvasKeysOptions): void {
  const { graph, bodyEl, toolState, setToolState, gestures } = options

  /** Does the focus sit inside THIS pane? Several panes can be open at once, so
   *  a shortcut must never reach the one the operator is not looking at. */
  function hasFocus(): boolean {
    const root = bodyEl.value?.closest('[data-testid="diagram-pane"]')
    return !!root && root.contains(document.activeElement)
  }

  const onChrome = (): boolean =>
    !!(document.activeElement as HTMLElement | null)?.closest(
      '[role="toolbar"], [data-canvas-chrome]'
    )

  function onWindowKeydown(ev: KeyboardEvent): void {
    if (!hasFocus()) return
    // Already handled on its way here — the rename input's own Enter/Esc
    // (`.prevent`). Without this an Esc that cancels a rename would ALSO run
    // `escapeOutcome` below and drop a locked tool back to Select.
    if (ev.defaultPrevented) return
    const mod = ev.metaKey || ev.ctrlKey
    // Copy, cut, paste and duplicate read the board, which drops an arrow drag, and Enter,
    // Delete and Backspace would write on or remove the arrow in hand: all are dead until the
    // release. Cancelling the key also keeps the browser from raising its events.
    if ((isClipboardKey(ev) || EDIT_KEYS.includes(ev.key)) && options.arrowDrag()) {
      ev.preventDefault()
      return
    }
    if (mod && (ev.key === 's' || ev.key === 'S')) {
      ev.preventDefault()
      options.save()
      return
    }
    // While renaming, the input owns the keyboard — Enter/Escape are handled on
    // the field itself and everything else is ordinary typing.
    if (options.renaming()) return
    if (mod && (ev.key === 'z' || ev.key === 'Z')) {
      ev.preventDefault()
      if (ev.shiftKey) options.redo()
      else options.undo()
      return
    }
    if (mod && (ev.key === 'y' || ev.key === 'Y')) {
      ev.preventDefault()
      options.redo()
      return
    }
    if (mod && (ev.key === 'd' || ev.key === 'D')) {
      ev.preventDefault()
      options.duplicate()
      return
    }
    if (mod && (ev.key === 'a' || ev.key === 'A')) {
      ev.preventDefault()
      const g = graph.value
      if (g) g.select(g.getCells())
      return
    }
    if (ev.key === 'Delete' || ev.key === 'Backspace') {
      ev.preventDefault()
      options.remove()
      return
    }
    if (ev.key === 'Enter' && !mod) {
      // Enter on a focused toolbar or properties-panel button presses that button.
      if (!onChrome() && options.write()) ev.preventDefault()
      return
    }
    // Space held = a temporary Hand from any tool (spec §4.3). Below the rename
    // early return, so typing a space into a label never pans.
    if (ev.key === ' ') {
      // Space on a focused toolbar or properties-panel button activates that
      // button, as a keyboard user expects — it never pans.
      if (onChrome()) return
      ev.preventDefault()
      gestures.holdSpace()
      return
    }
    if (ev.key === 'Escape') {
      // Normally consumed by `onEscCapture` first; reached only by an Esc that
      // starts at the window (nothing left to peel then — this is a no-op).
      peelEsc()
      return
    }
    const pick = toolForKey(ev)
    if (!pick) return
    ev.preventDefault()
    // Ignored while Space is held: switching then would make the release
    // "restore" a tool the operator never chose to return to.
    if (toolState.value.spaceHeld) return
    setToolState(pick === 'lock' ? toggleLock(toolState.value) : selectTool(toolState.value, pick))
  }

  /**
   * One step of the Esc ladder (spec §4.3): cancel a gesture in flight, else leave
   * a drawing tool for Select, else clear the selection. Returns whether it did
   * anything — `false` means the pane had nothing to peel.
   */
  function peelEsc(): boolean {
    const outcome = escapeOutcome(toolState.value, gestures.inFlight())
    if (outcome === 'cancel-gesture') gestures.cancelGesture()
    else if (outcome === 'to-select') setToolState(selectTool(toolState.value, 'select'))
    else {
      const g = graph.value
      if (!g || g.getSelectedCells().length === 0) return false
      // The panel goes with the selection: the keyboard must not go with it.
      bodyEl.value?.focus({ preventScroll: true })
      g.cleanSelection()
    }
    return true
  }

  /**
   * Esc peels this pane — in the document CAPTURE phase, and stopped, so a Roadmap
   * or Review takeover behind this pane stays open until the pane has nothing left
   * to peel (T486 §6.1). Document, not window: a dialog or menu opened later listens
   * in window capture and stops Esc, so it keeps its Esc instead of sharing it with
   * this pane. With nothing to peel the key passes on to `view.closeTakeover`.
   */
  function onEscCapture(ev: KeyboardEvent): void {
    if (ev.key !== 'Escape' || !hasFocus() || options.renaming()) return
    if (options.escape?.()) {
      ev.preventDefault()
      ev.stopPropagation()
    } else if (peelEsc()) ev.stopPropagation()
  }

  onMounted(() => {
    window.addEventListener('keydown', onWindowKeydown)
    document.addEventListener('keydown', onEscCapture, true)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onWindowKeydown)
    document.removeEventListener('keydown', onEscCapture, true)
  })
}
