// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import { EditorView } from '@codemirror/view'
import MarkdownPane, {
  __resetMarkdownDraftCacheForTests
} from '../src/renderer/src/components/MarkdownPane.vue'
import { i18n } from '@renderer/i18n'
import { __resetUnsavedDraftsForTests } from '../src/renderer/src/lib/unsaved-drafts'

// jsdom has no layout engine: CodeMirror's measure pass reads Range rects, so give it empty ones.
Range.prototype.getClientRects = (): DOMRectList =>
  ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = (): DOMRect => new DOMRect()

/**
 * Code-editor S-3 (AC-19, AC-20): view mode of a non-prose file is the same CodeMirror surface as
 * edit mode, read-only, instead of a plain `<pre>`. Markdown (prose and lesson) keeps its renderer.
 */
const SOURCE = 'const a = { b: 1 }\nconst c = [a]\n'
const markdownRead = vi.fn(async (p: string) => ({
  ok: true as const,
  path: p,
  content: SOURCE
}))

beforeEach(() => {
  __resetMarkdownDraftCacheForTests()
  __resetUnsavedDraftsForTests()
  markdownRead.mockClear()
  const api = {
    markdownRead,
    markdownWrite: vi.fn(),
    helpersGet: vi.fn(async () => null),
    helpersSet: vi.fn()
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t: Record<string, unknown>, k: string) {
      return k in t ? t[k] : () => () => {}
    }
  })
  setActivePinia(createPinia())
})

function mountPane(filePath: string) {
  return mount(MarkdownPane, {
    props: {
      pane: { id: 'h-cv', type: 'markdown' as const, cwd: '/wt', ratio: 1, filePath },
      worktreePath: '/wt'
    },
    global: { plugins: [i18n] }
  })
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await flushPromises()
    await nextTick()
  }
}

function cmView(w: ReturnType<typeof mountPane>): EditorView {
  const view = EditorView.findFromDOM(w.get('.cm-editor').element as HTMLElement)
  if (!view) throw new Error('no CodeMirror view in the pane')
  return view
}

describe('MarkdownPane — highlighted view mode for code files', () => {
  it('view mode of a code file mounts the editor read-only, with no plain <pre> left', async () => {
    for (const filePath of ['/wt/main.ts', '/wt/App.vue', '/wt/index.php', '/wt/data.json']) {
      __resetMarkdownDraftCacheForTests()
      const w = mountPane(filePath)
      await settle()
      expect(w.find('.cm-editor').exists(), filePath).toBe(true)
      expect(w.find('.plain-text-view').exists(), filePath).toBe(false)
      expect(w.find('pre').exists(), filePath).toBe(false)
      const view = cmView(w)
      expect(view.state.readOnly, filePath).toBe(true)
      expect(view.state.doc.toString(), filePath).toBe(SOURCE)
      // Line numbers (spec D-2) and the text is still selectable: no user-select override.
      expect(w.find('.cm-lineNumbers').exists(), filePath).toBe(true)
      w.unmount()
    }
  })

  it('a read-only view refuses typing but keeps its text copyable', async () => {
    const w = mountPane('/wt/main.ts')
    await settle()
    const view = cmView(w)
    // The state facet CodeMirror's own input commands consult before changing the document.
    expect(view.state.readOnly).toBe(true)
    expect(view.contentDOM.getAttribute('aria-readonly')).toBe('true')
    // Selection is a plain state change: select-all still works for Ctrl+C.
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      SOURCE
    )
  })

  it('a non-prose text file without a language (.txt) is also the read-only editor, wrapped', async () => {
    const w = mountPane('/wt/notes.txt')
    await settle()
    expect(w.find('.plain-text-view').exists()).toBe(false)
    expect(cmView(w).state.readOnly).toBe(true)
    expect(w.find('.cm-lineWrapping').exists()).toBe(true)
    expect(w.find('.cm-lineNumbers').exists()).toBe(false)
  })

  it('switching to edit keeps the same editor and unlocks it', async () => {
    const w = mountPane('/wt/main.ts')
    await settle()
    const before = cmView(w)
    await w.get('button[aria-label="Edit"]').trigger('click')
    await settle()
    const after = cmView(w)
    expect(after).toBe(before)
    expect(after.state.readOnly).toBe(false)
    expect(w.find('.cm-lineNumbers').exists()).toBe(true)
    await w.get('button[aria-label="Preview"]').trigger('click')
    await settle()
    expect(cmView(w).state.readOnly).toBe(true)
  })

  it('Markdown view mode keeps rendering prose, with no editor', async () => {
    const w = mountPane('/wt/doc.md')
    await settle()
    expect(w.find('.cm-editor').exists()).toBe(false)
    expect(w.find('.md-prose').exists()).toBe(true)
  })
})
