import { EditorSelection, countColumn, findColumn, type SelectionRange } from '@codemirror/state'
import { keymap, type Command } from '@codemirror/view'
import {
  copyLineDown,
  copyLineUp,
  defaultKeymap,
  deleteLine,
  historyKeymap,
  indentLess,
  indentMore,
  moveLineDown,
  moveLineUp,
  simplifySelection
} from '@codemirror/commands'
import { SearchCursor, searchKeymap } from '@codemirror/search'
import type { Extension } from '@codemirror/state'

/**
 * VS Code keymap for the file pane's editor (design.md §6 "Markdown pane" → "Editor keymap").
 *
 * CodeMirror's own `defaultKeymap` already covers most of VS Code's editing keys (Alt+Up/Down
 * moves a line, Shift+Alt+Up/Down copies it, Ctrl+Shift+K deletes it); `searchKeymap` brings
 * Ctrl+F / Ctrl+D / Ctrl+Shift+L. The one VS Code feature CodeMirror does not ship is
 * "add cursor above/below", implemented here against the document model (no layout needed).
 */

/** Add a cursor on the adjacent line for every range, at the same column (clamped to that line). */
function addCursorVertically(forward: boolean): Command {
  return ({ state, dispatch }) => {
    const { doc, selection } = state
    const tabSize = state.tabSize
    const ranges = [...selection.ranges]
    let added = false
    for (const range of selection.ranges) {
      const line = doc.lineAt(range.head)
      const target = line.number + (forward ? 1 : -1)
      if (target < 1 || target > doc.lines) continue
      const next = doc.line(target)
      const column = countColumn(line.text, tabSize, range.head - line.from)
      const offset = findColumn(next.text, column, tabSize)
      ranges.push(EditorSelection.cursor(next.from + offset))
      added = true
    }
    if (!added) return true // at the document edge: consume the key, change nothing
    dispatch(
      state.update({
        selection: EditorSelection.create(ranges, ranges.length - 1),
        scrollIntoView: true,
        userEvent: 'select'
      })
    )
    return true
  }
}

export const addCursorBelow: Command = addCursorVertically(true)
export const addCursorAbove: Command = addCursorVertically(false)

/**
 * Ctrl+Shift+L: select every occurrence of the selected text (VS Code). CodeMirror's own
 * `selectSelectionMatches` refuses once there are several cursors, which is exactly the state
 * after Ctrl+D, so this variant works from the main selection. An empty selection uses the word
 * under the cursor and matches whole words only.
 */
export const selectAllOccurrences: Command = ({ state, dispatch }) => {
  const main = state.selection.main
  const word = main.empty ? state.wordAt(main.head) : null
  const from = word ? word.from : main.from
  const to = word ? word.to : main.to
  if (from === to) return true
  const needle = state.sliceDoc(from, to)
  const ranges: SelectionRange[] = []
  let mainIndex = 0
  for (const cur = new SearchCursor(state.doc, needle); !cur.next().done;) {
    const { from: start, to: end } = cur.value
    if (word) {
      const around = state.wordAt(start)
      if (!around || around.from !== start || around.to !== end) continue
    }
    if (start === from) mainIndex = ranges.length
    ranges.push(EditorSelection.range(start, end))
  }
  dispatch(
    state.update({
      selection: EditorSelection.create(ranges, mainIndex),
      userEvent: 'select.search.matches'
    })
  )
  return true
}

/** Esc collapses several cursors to one; with a single cursor it falls through (pane keys). */
const collapseCursors: Command = (view) => {
  if (view.state.selection.ranges.length < 2) return false
  return simplifySelection(view)
}

/**
 * Binding table. Order matters: the first handler that returns `true` wins. The addCursor
 * bindings come before the defaults so `Ctrl+Shift+Up/Down` never reach `selectLine*`.
 */
export function vscodeKeymap(): Extension {
  return keymap.of([
    { key: 'Ctrl-Shift-ArrowDown', run: addCursorBelow, preventDefault: true },
    { key: 'Ctrl-Shift-ArrowUp', run: addCursorAbove, preventDefault: true },
    {
      key: 'Ctrl-Alt-ArrowDown',
      mac: 'Mod-Alt-ArrowDown',
      run: addCursorBelow,
      preventDefault: true
    },
    { key: 'Ctrl-Alt-ArrowUp', mac: 'Mod-Alt-ArrowUp', run: addCursorAbove, preventDefault: true },
    { key: 'Alt-ArrowUp', run: moveLineUp },
    { key: 'Alt-ArrowDown', run: moveLineDown },
    { key: 'Shift-Alt-ArrowUp', run: copyLineUp },
    { key: 'Shift-Alt-ArrowDown', run: copyLineDown },
    { key: 'Mod-Shift-k', run: deleteLine },
    { key: 'Tab', run: indentMore },
    { key: 'Shift-Tab', run: indentLess },
    { key: 'Mod-Shift-l', run: selectAllOccurrences, preventDefault: true },
    { key: 'Escape', run: collapseCursors },
    ...searchKeymap,
    ...historyKeymap,
    ...defaultKeymap
  ])
}
