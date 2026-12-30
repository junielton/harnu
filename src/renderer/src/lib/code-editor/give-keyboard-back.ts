import { EditorView } from '@codemirror/view'

/**
 * Give the keyboard back to `el`, which lost it because the page moved it (a tab group that split or folded).
 *
 * A code editor is focused through its own view, which sets the caret and the selection in the same step. A plain
 * `focus()` leaves them at the start of the text, and CodeMirror repairs that only within 200 ms of the focus: in a
 * busy window it takes the start as the new caret (BUG-389).
 */
export function giveKeyboardBack(el: HTMLElement): void {
  // Only the editing surface itself: a field of the editor's search panel is a plain input.
  const editor = el.classList.contains('cm-content') ? EditorView.findFromDOM(el) : null
  if (editor) editor.focus()
  else el.focus({ preventScroll: true })
}
