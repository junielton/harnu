import { Compartment, EditorState, type Extension } from '@codemirror/state'
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  rectangularSelection
} from '@codemirror/view'
import { history } from '@codemirror/commands'
import { highlightSelectionMatches, search } from '@codemirror/search'
import { indentUnit } from '@codemirror/language'
import { vscodeKeymap } from './keymap'
import { codeEditorTheme } from './theme'

export { addCursorAbove, addCursorBelow, selectAllOccurrences, vscodeKeymap } from './keymap'
export { codeEditorTheme } from './theme'
export { shouldWrap } from './wrap'

/** Reconfigurable soft-wrap slot, shared by every editor view (a Compartment is per-state). */
const wrapCompartment = new Compartment()

export interface CodeEditorOptions {
  /** Soft-wrap long lines (prose files). */
  wrap: boolean
  /** Search panel strings, already localized (CodeMirror phrase key → text). */
  phrases?: Record<string, string>
  /** Accessible name of the editing surface. */
  ariaLabel?: string
}

/**
 * Everything the file pane's editor needs, in one list: VS Code keymap, multiple cursors
 * (Alt+click, Alt+drag rectangle), search/replace, undo history and the token theme.
 * Plain text only for now; languages arrive in a later slice.
 */
export function codeEditorExtensions(options: CodeEditorOptions): Extension[] {
  const attributes: Record<string, string> = { spellcheck: 'false' }
  if (options.ariaLabel) attributes['aria-label'] = options.ariaLabel
  return [
    EditorState.allowMultipleSelections.of(true),
    EditorState.tabSize.of(2),
    indentUnit.of('  '),
    EditorState.phrases.of(options.phrases ?? {}),
    history(),
    drawSelection(),
    dropCursor(),
    // Alt+drag draws a rectangle; Alt+click (VS Code) or Ctrl+click (CodeMirror) adds a cursor.
    rectangularSelection(),
    crosshairCursor(),
    EditorView.clickAddsSelectionRange.of(
      (event) => event.altKey || event.ctrlKey || event.metaKey
    ),
    search({ top: true }),
    highlightSelectionMatches(),
    vscodeKeymap(),
    codeEditorTheme,
    EditorView.contentAttributes.of(attributes),
    wrapCompartment.of(options.wrap ? EditorView.lineWrapping : [])
  ]
}

/** Switch soft-wrap on a live view (the pane re-targets a file without remounting). */
export function setWrap(view: EditorView, wrap: boolean): void {
  view.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) })
}
