// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { codeEditorExtensions } from '../src/renderer/src/lib/code-editor'

// jsdom has no layout engine: CodeMirror's measure pass reads Range rects, so give it empty ones.
Range.prototype.getClientRects = (): DOMRectList =>
  ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = (): DOMRect => new DOMRect()

/**
 * Keymap contract for the VS Code-style editor core (code-editor S-1). Keys are driven
 * through real `keydown` events on the content DOM, so the test exercises the keymap the
 * pane ships (not the commands in isolation). `Mod` is Ctrl here: jsdom reports no Mac.
 */
let view: EditorView | null = null
afterEach(() => {
  view?.destroy()
  view = null
})

function mountEditor(doc: string, anchor = 0, head = anchor): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: codeEditorExtensions({ wrap: false })
    })
  })
  return view
}

const KEY_CODES: Record<string, number> = {
  ArrowUp: 38,
  ArrowDown: 40,
  Escape: 27,
  Tab: 9,
  d: 68,
  l: 76,
  k: 75
}

function press(
  v: EditorView,
  key: string,
  mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}
): void {
  const keyCode = KEY_CODES[key.toLowerCase()] ?? KEY_CODES[key] ?? 0
  v.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: mods.shift && key.length === 1 ? key.toUpperCase() : key,
      keyCode,
      ctrlKey: !!mods.ctrl,
      altKey: !!mods.alt,
      shiftKey: !!mods.shift,
      bubbles: true,
      cancelable: true
    })
  )
}

const heads = (v: EditorView): number[] => v.state.selection.ranges.map((r) => r.head)

describe('code editor keymap — multiple cursors', () => {
  it('adds a cursor below and above', () => {
    const v = mountEditor('abc\ndef\nghi', 5) // caret on line 2, column 1
    press(v, 'ArrowDown', { ctrl: true, shift: true })
    expect(heads(v).sort((a, b) => a - b)).toEqual([5, 9]) // line 2 + line 3, same column
    press(v, 'ArrowUp', { ctrl: true, shift: true })
    // From the {l2,l3} pair, "above" adds line 1 and keeps the others.
    expect(heads(v).sort((a, b) => a - b)).toEqual([1, 5, 9])

    // Ctrl+Alt+Down / Up do the same.
    const w = mountEditor('abc\ndef\nghi', 5)
    press(w, 'ArrowDown', { ctrl: true, alt: true })
    expect(heads(w).sort((a, b) => a - b)).toEqual([5, 9])
    press(w, 'ArrowUp', { ctrl: true, alt: true })
    expect(heads(w).sort((a, b) => a - b)).toEqual([1, 5, 9])
  })

  it('keeps the column on a shorter line by clamping to its end', () => {
    const v = mountEditor('abcdef\nxy\nabcdef', 4)
    press(v, 'ArrowDown', { ctrl: true, shift: true })
    expect(heads(v).sort((a, b) => a - b)).toEqual([4, 9]) // "xy" ends at offset 9
  })

  it('types at every cursor', () => {
    const v = mountEditor('a\nb\nc', 0)
    press(v, 'ArrowDown', { ctrl: true, shift: true })
    press(v, 'ArrowDown', { ctrl: true, shift: true })
    expect(v.state.selection.ranges).toHaveLength(3)
    v.dispatch(v.state.replaceSelection('-'))
    expect(v.state.doc.toString()).toBe('-a\n-b\n-c')
    // Esc collapses back to a single cursor.
    press(v, 'Escape')
    expect(v.state.selection.ranges).toHaveLength(1)
  })

  it('select next and all occurrences', () => {
    const v = mountEditor('foo bar foo baz foo', 0, 3) // "foo" selected
    press(v, 'd', { ctrl: true })
    expect(v.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [0, 3],
      [8, 11]
    ])
    press(v, 'l', { ctrl: true, shift: true })
    expect(v.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [0, 3],
      [8, 11],
      [16, 19]
    ])
  })
})

describe('code editor keymap — line operations', () => {
  it('line operations', () => {
    // Alt+Down moves the line down, Alt+Up moves it back.
    let v = mountEditor('one\ntwo\nthree', 1)
    press(v, 'ArrowDown', { alt: true })
    expect(v.state.doc.toString()).toBe('two\none\nthree')
    press(v, 'ArrowUp', { alt: true })
    expect(v.state.doc.toString()).toBe('one\ntwo\nthree')

    // Shift+Alt+Down copies the line down.
    v.destroy()
    v = mountEditor('one\ntwo', 1)
    press(v, 'ArrowDown', { alt: true, shift: true })
    expect(v.state.doc.toString()).toBe('one\none\ntwo')

    // Shift+Alt+Up copies the line up.
    v.destroy()
    v = mountEditor('one\ntwo', 5)
    press(v, 'ArrowUp', { alt: true, shift: true })
    expect(v.state.doc.toString()).toBe('one\ntwo\ntwo')

    // Ctrl+Shift+K deletes the line.
    v.destroy()
    v = mountEditor('one\ntwo\nthree', 5)
    press(v, 'k', { ctrl: true, shift: true })
    expect(v.state.doc.toString()).toBe('one\nthree')

    // Tab indents (one unit), Shift+Tab outdents.
    v.destroy()
    v = mountEditor('one', 0)
    press(v, 'Tab')
    expect(v.state.doc.toString()).toBe('  one')
    press(v, 'Tab', { shift: true })
    expect(v.state.doc.toString()).toBe('one')
  })
})
