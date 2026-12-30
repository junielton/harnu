import { Compartment, EditorState, type Extension } from '@codemirror/state'
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  keymap,
  lineNumbers,
  rectangularSelection
} from '@codemirror/view'
import { history } from '@codemirror/commands'
import { highlightSelectionMatches, search } from '@codemirror/search'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit
} from '@codemirror/language'
import { vscodeKeymap } from './keymap'
import { codeEditorTheme } from './theme'
import { codeHighlighting } from './highlight'
import { steadyCursorWhileTyping } from './typing-blink'
import { isCodeFile, loadLanguage } from './languages'

export { addCursorAbove, addCursorBelow, selectAllOccurrences, vscodeKeymap } from './keymap'
export { codeEditorTheme } from './theme'
export { codeHighlightStyle, codeHighlighting } from './highlight'
export { isCodeFile, languageForPath, loadLanguage, type LanguageId } from './languages'
export { shouldWrap } from './wrap'

/** Reconfigurable soft-wrap slot, shared by every editor view (a Compartment is per-state). */
const wrapCompartment = new Compartment()
/** Line numbers, folding and auto-close: on for code files only (spec D-2, AC-18). */
const codeFileCompartment = new Compartment()
/** The file's language, loaded lazily after the view exists (AC-14). */
const languageCompartment = new Compartment()
/** Read-only (the pane's view mode of a code file, AC-19); toggled live when the pane enters edit. */
const readOnlyCompartment = new Compartment()

export interface CodeEditorOptions {
  /** Soft-wrap long lines (prose files). */
  wrap: boolean
  /** Search panel strings, already localized (CodeMirror phrase key → text). */
  phrases?: Record<string, string>
  /** Accessible name of the editing surface. */
  ariaLabel?: string
  /** Show the file without letting the keyboard change it (selection, copy and search still work). */
  readOnly?: boolean
  /**
   * The file being edited. A code file (anything but Markdown or plain text) gets line numbers,
   * folding and auto-close; without a path the editor is plain text, as in the core slice.
   * The language itself is loaded afterwards with `setFilePath`.
   */
  filePath?: string
}

/**
 * What only code files get: line numbers, fold gutter and bracket matching. Bracket/quote
 * auto-close arrives with the language (`languages.ts`), so its package stays out of this chunk.
 */
function codeFileExtensions(filePath: string | undefined): Extension {
  if (!filePath || !isCodeFile(filePath)) return []
  return [
    lineNumbers(),
    foldGutter({ openText: '▾', closedText: '▸' }),
    bracketMatching(),
    indentOnInput(),
    keymap.of(foldKeymap)
  ]
}

/**
 * Everything the file pane's editor needs, in one list: VS Code keymap, multiple cursors
 * (Alt+click, Alt+drag rectangle), search/replace, undo history and the token theme.
 * Languages arrive through `setFilePath` (one dynamic chunk each); until then, or for an unknown
 * extension, the file is plain text with every editing key working.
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
    steadyCursorWhileTyping,
    dropCursor(),
    // Alt+drag draws a rectangle; Alt+click (VS Code) or Ctrl+click (CodeMirror) adds a cursor.
    rectangularSelection(),
    crosshairCursor(),
    EditorView.clickAddsSelectionRange.of(
      (event) => event.altKey || event.ctrlKey || event.metaKey
    ),
    search({ top: true }),
    highlightSelectionMatches(),
    codeFileCompartment.of(codeFileExtensions(options.filePath)),
    vscodeKeymap(),
    codeEditorTheme,
    codeHighlighting,
    languageCompartment.of([]),
    readOnlyCompartment.of(EditorState.readOnly.of(options.readOnly === true)),
    EditorView.contentAttributes.of(attributes),
    wrapCompartment.of(options.wrap ? EditorView.lineWrapping : [])
  ]
}

/** Switch soft-wrap on a live view (the pane re-targets a file without remounting). */
export function setWrap(view: EditorView, wrap: boolean): void {
  view.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) })
}

/** Lock or unlock a live view (the pane flips between its view and edit modes without remounting). */
export function setReadOnly(view: EditorView, readOnly: boolean): void {
  view.dispatch({ effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(readOnly)) })
}

/** The file each view is currently showing, so a slow language load never lands on a newer file. */
const requested = new WeakMap<EditorView, string>()

/**
 * Point a live view at a file: code-file chrome (line numbers, folding, auto-close) switches
 * immediately, the previous language is dropped, and the new language is imported lazily (the
 * first file of a language fetches its chunk; later ones are instant). A load that finishes after
 * the view moved on, or was destroyed, is discarded.
 */
export async function setFilePath(view: EditorView, filePath: string): Promise<void> {
  requested.set(view, filePath)
  view.dispatch({
    effects: [
      codeFileCompartment.reconfigure(codeFileExtensions(filePath)),
      languageCompartment.reconfigure([])
    ]
  })
  let language: Extension | null = null
  try {
    language = await loadLanguage(filePath)
  } catch {
    // A chunk that fails to load leaves the file as plain text; editing is unaffected.
  }
  if (!language || requested.get(view) !== filePath) return
  view.dispatch({ effects: languageCompartment.reconfigure(language) })
}

/** Destroy a view and cancel any language load still in flight for it. */
export function destroyEditor(view: EditorView): void {
  requested.delete(view)
  view.destroy()
}
