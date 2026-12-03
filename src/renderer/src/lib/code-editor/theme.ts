import { EditorView } from '@codemirror/view'

/**
 * Editor chrome built ONLY from `themes.css` tokens (design.md §6 "Markdown pane" → "Editor
 * surface"). Every colour is a `var(--color-*)` read by the browser at paint time, so a theme
 * switch recolours the live editor without rebuilding it. No raw colours, no new tokens.
 */
export const codeEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--color-bg)',
    color: 'var(--color-text-2)',
    fontFamily: 'var(--font-mono)',
    fontSize: '12px'
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.6',
    overflow: 'auto'
  },
  '.cm-content': {
    padding: '14px 16px',
    caretColor: 'var(--color-accent)',
    tabSize: '2'
  },
  '.cm-line': { padding: '0' },
  // Gutter (code files only): line numbers and the fold marker share the editor surface, with no
  // divider; the active line's number lifts to body text.
  '.cm-gutters': {
    backgroundColor: 'var(--color-bg)',
    color: 'var(--color-text-4)',
    border: 'none',
    fontFamily: 'var(--font-mono)'
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 14px', minWidth: '32px' },
  '.cm-foldGutter .cm-gutterElement': { padding: '0 4px', cursor: 'pointer' },
  '.cm-foldGutter .cm-gutterElement:hover': { color: 'var(--color-text)' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--color-surface-2)',
    color: 'var(--color-text-3)',
    border: '1px solid var(--color-border-2)',
    borderRadius: 'var(--radius-sm)',
    padding: '0 4px'
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--color-accent-soft)',
    outline: '1px solid var(--color-accent-line)'
  },
  '&.cm-focused .cm-nonmatchingBracket': {
    backgroundColor: 'var(--color-red-soft)',
    outline: '1px solid var(--color-red-line)'
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-accent)' },
  '.cm-cursor-secondary': { borderLeftColor: 'var(--color-accent)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    { backgroundColor: 'var(--color-accent-line)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--color-accent-soft)' },
  '.cm-searchMatch': {
    backgroundColor: 'var(--color-warning-soft)',
    outline: '1px solid var(--color-warning-line)'
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--color-warning-line)'
  },
  '.cm-panels': {
    backgroundColor: 'var(--color-surface)',
    color: 'var(--color-text-2)',
    fontFamily: 'inherit'
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--color-border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--color-border)' },
  '.cm-panel.cm-search': {
    padding: '6px 28px 6px 8px',
    fontSize: '11px',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px 6px'
  },
  '.cm-panel.cm-search br': { display: 'none' },
  '.cm-panel.cm-search label': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    color: 'var(--color-text-3)'
  },
  '.cm-panel.cm-search input[type=checkbox]': { accentColor: 'var(--color-accent)' },
  '.cm-panel.cm-search .cm-textfield': {
    backgroundColor: 'var(--color-bg)',
    color: 'var(--color-text)',
    border: '1px solid var(--color-border-2)',
    borderRadius: 'var(--radius-sm)',
    padding: '2px 6px',
    fontFamily: 'var(--font-mono)',
    fontSize: '11px',
    outline: 'none'
  },
  '.cm-panel.cm-search .cm-textfield:focus': { borderColor: 'var(--color-accent-line)' },
  '.cm-panel.cm-search .cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--color-surface-2)',
    color: 'var(--color-text-2)',
    border: '1px solid var(--color-border-2)',
    borderRadius: 'var(--radius-sm)',
    padding: '2px 8px',
    fontSize: '11px'
  },
  '.cm-panel.cm-search .cm-button:hover': { color: 'var(--color-text)' },
  '.cm-panel.cm-search [name=close]': {
    position: 'absolute',
    top: '4px',
    right: '6px',
    background: 'transparent',
    border: '0',
    color: 'var(--color-text-3)',
    cursor: 'pointer',
    fontSize: '14px',
    lineHeight: '1'
  },
  '.cm-panel.cm-search [name=close]:hover': { color: 'var(--color-text)' }
})
