import type { Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'

/** How long after the last key the cursor starts blinking again. */
const RESUME_MS = 500
const TYPING = 'data-cm-typing'

/**
 * BUG-372. `drawSelection` restarts the cursor blink on every selection change by swapping the CSS
 * animation name. Blink keeps each replaced animation until the next frame, so when keys arrive
 * faster than frames every key costs more than the one before, until no frame is drawn and the
 * window stops answering. The animation is therefore off while keys arrive: the cursor stays
 * solid, which is also how a restarting blink looks, and blinks again after a pause.
 */
export const steadyCursorWhileTyping: Extension = [
  ViewPlugin.fromClass(
    class {
      private timer: ReturnType<typeof setTimeout> | undefined

      constructor(private readonly view: EditorView) {}

      update(update: ViewUpdate): void {
        // The same condition `drawSelection` restarts the blink on.
        if (!update.transactions.some((tr) => tr.selection)) return
        const dom = this.view.dom
        if (!dom.hasAttribute(TYPING)) dom.setAttribute(TYPING, '')
        clearTimeout(this.timer)
        this.timer = setTimeout(() => dom.removeAttribute(TYPING), RESUME_MS)
      }

      destroy(): void {
        clearTimeout(this.timer)
      }
    }
  ),
  EditorView.theme({ [`&[${TYPING}] .cm-cursorLayer`]: { animation: 'none !important' } })
]
