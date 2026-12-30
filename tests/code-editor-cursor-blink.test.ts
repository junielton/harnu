// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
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
 * BUG-372. CodeMirror restarts the cursor blink on every keystroke by swapping the animation
 * name. While keys outpace frames, Blink keeps every replaced animation until the next frame,
 * so each key costs more than the one before and the window stops answering. The animation
 * therefore stays off while keys arrive, and comes back after a pause.
 */
let view: EditorView | null = null
afterEach(() => {
  view?.destroy()
  view = null
  vi.useRealTimers()
})

function mountEditor(): EditorView {
  vi.useFakeTimers()
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  view = new EditorView({
    parent,
    state: EditorState.create({ doc: '', extensions: codeEditorExtensions({ wrap: true }) })
  })
  return view
}

function type(editor: EditorView, text: string): void {
  const at = editor.state.selection.main.head
  editor.dispatch({
    changes: { from: at, insert: text },
    selection: { anchor: at + text.length },
    userEvent: 'input.type'
  })
}

/** True when a shipped style rule switches the cursor layer's animation off right now. */
function blinkIsOff(editor: EditorView): boolean {
  const layer = editor.dom.querySelector('.cm-cursorLayer')!
  return [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules])
    .some((rule) => {
      const { selectorText, style } = rule as CSSStyleRule
      if (!selectorText || !style) return false
      return (
        style.getPropertyValue('animation') === 'none' &&
        style.getPropertyPriority('animation') === 'important' &&
        layer.matches(selectorText)
      )
    })
}

describe('cursor blink while typing', () => {
  it('leaves the blink running in an editor nobody typed in', () => {
    expect(blinkIsOff(mountEditor())).toBe(false)
  })

  it('keeps the blink off while keys keep arriving', () => {
    const editor = mountEditor()
    for (const key of 'harnu') {
      type(editor, key)
      expect(blinkIsOff(editor)).toBe(true)
      vi.advanceTimersByTime(200)
    }
  })

  it('brings the blink back after a pause', () => {
    const editor = mountEditor()
    type(editor, 'a')
    vi.advanceTimersByTime(1000)
    expect(blinkIsOff(editor)).toBe(false)
  })

  it('leaves no timer behind when the editor is destroyed mid-typing', () => {
    const editor = mountEditor()
    type(editor, 'a')
    editor.destroy()
    view = null
    expect(vi.getTimerCount()).toBe(0)
  })
})
