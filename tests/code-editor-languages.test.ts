// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { foldable } from '@codemirror/language'
import {
  codeEditorExtensions,
  isCodeFile,
  languageForPath,
  loadLanguage
} from '../src/renderer/src/lib/code-editor'

// jsdom has no layout engine: CodeMirror's measure pass reads Range rects, so give it empty ones.
Range.prototype.getClientRects = (): DOMRectList =>
  ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList
Range.prototype.getBoundingClientRect = (): DOMRect => new DOMRect()

let view: EditorView | null = null
afterEach(() => {
  view?.destroy()
  view = null
})

describe('code editor languages (code-editor S-2)', () => {
  it('maps extensions to languages', () => {
    const table: Record<string, string | null> = {
      '/wt/README.md': 'markdown',
      '/wt/NOTES.MARKDOWN': 'markdown',
      '/wt/app.js': 'javascript',
      '/wt/app.mjs': 'javascript',
      '/wt/app.cjs': 'javascript',
      '/wt/App.jsx': 'jsx',
      '/wt/app.ts': 'typescript',
      '/wt/app.mts': 'typescript',
      '/wt/App.tsx': 'tsx',
      '/wt/App.vue': 'vue',
      '/wt/index.php': 'php',
      '/wt/data.json': 'json',
      '/wt/tsconfig.jsonc': 'json',
      '/wt/site.css': 'css',
      '/wt/site.scss': 'scss',
      '/wt/index.html': 'html',
      '/wt/index.htm': 'html',
      '/wt/tool.py': 'python',
      '/wt/query.sql': 'sql',
      '/wt/ci.yml': 'yaml',
      '/wt/ci.yaml': 'yaml',
      '/wt/main.rs': 'rust',
      // Unknown or missing extensions are plain text, never an error.
      '/wt/Makefile': null,
      '/wt/notes.txt': null,
      '/wt/archive.tar.gz': null,
      '/wt/.env': null,
      '/wt/dir.vue/readme': null,
      '': null
    }
    for (const [path, id] of Object.entries(table)) {
      expect(languageForPath(path), path).toBe(id)
    }
  })

  it('is case-insensitive and ignores directory dots', () => {
    expect(languageForPath('/w.t/Main.RS')).toBe('rust')
    expect(languageForPath('C:\\work\\App.VUE')).toBe('vue')
  })

  it('loads each known language lazily and gives plain text nothing to load', async () => {
    expect(await loadLanguage('/wt/Makefile')).toBeNull()
    for (const path of [
      '/wt/a.md',
      '/wt/a.js',
      '/wt/a.jsx',
      '/wt/a.ts',
      '/wt/a.tsx',
      '/wt/a.vue',
      '/wt/a.php',
      '/wt/a.json',
      '/wt/a.css',
      '/wt/a.scss',
      '/wt/a.html',
      '/wt/a.py',
      '/wt/a.sql',
      '/wt/a.yml',
      '/wt/a.rs'
    ]) {
      expect(await loadLanguage(path), path).not.toBeNull()
    }
  })

  it('tells code files from prose', () => {
    for (const p of ['/wt/a.ts', '/wt/a.vue', '/wt/Makefile', '/wt/.env', '/wt/data.json']) {
      expect(isCodeFile(p), p).toBe(true)
    }
    for (const p of ['/wt/a.md', '/wt/a.markdown', '/wt/a.txt', '/wt/A.MD']) {
      expect(isCodeFile(p), p).toBe(false)
    }
  })

  it('code files fold and auto-close', async () => {
    const language = await loadLanguage('/wt/a.ts')
    const code = EditorState.create({
      doc: 'function f() {\n  return 1\n}\n',
      extensions: [codeEditorExtensions({ wrap: false, filePath: '/wt/a.ts' }), language ?? []]
    })
    // Folding: the body of the function folds from the end of line 1 to before the closing brace.
    const line1 = code.doc.line(1)
    expect(foldable(code, line1.from, line1.to)).not.toBeNull()

    // Auto-close: typing "(" , a quote or "{" inserts the pair with the caret between.
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: '',
        extensions: [codeEditorExtensions({ wrap: false, filePath: '/wt/a.ts' }), language ?? []]
      })
    })
    const type = (text: string): void => {
      const { from, to } = view!.state.selection.main
      const handled = view!.state.facet(EditorView.inputHandler).some((h) => {
        return h(view!, from, to, text, () =>
          view!.state.update({
            changes: { from, to, insert: text },
            selection: { anchor: from + text.length }
          })
        )
      })
      if (!handled)
        view!.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length }
        })
    }
    type('(')
    expect(view.state.doc.toString()).toBe('()')
    expect(view.state.selection.main.head).toBe(1)
    type('"')
    expect(view.state.doc.toString()).toBe('("")')
    type('"') // typing the closing quote steps over it
    expect(view.state.doc.toString()).toBe('("")')
    expect(view.state.selection.main.head).toBe(3)
  })

  it('auto-closes tags in markup languages', async () => {
    const language = await loadLanguage('/wt/a.html')
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: '<div',
        selection: { anchor: 4 },
        extensions: [codeEditorExtensions({ wrap: false, filePath: '/wt/a.html' }), language ?? []]
      })
    })
    const { from, to } = view.state.selection.main
    const handled = view.state.facet(EditorView.inputHandler).some((h) => {
      return h(view!, from, to, '>', () =>
        view!.state.update({ changes: { from, to, insert: '>' }, selection: { anchor: from + 1 } })
      )
    })
    expect(handled).toBe(true)
    expect(view.state.doc.toString()).toBe('<div></div>')
  })

  it('prose files get no gutter, folding or auto-close; code files get line numbers', () => {
    const gutters = (path: string): boolean => {
      const parent = document.createElement('div')
      document.body.appendChild(parent)
      view?.destroy()
      view = new EditorView({
        parent,
        state: EditorState.create({
          doc: 'one\ntwo\n',
          extensions: codeEditorExtensions({ wrap: false, filePath: path })
        })
      })
      return view.dom.querySelector('.cm-lineNumbers') !== null
    }
    expect(gutters('/wt/notes.md')).toBe(false)
    expect(gutters('/wt/notes.txt')).toBe(false)
    expect(gutters('/wt/a.ts')).toBe(true)
    expect(gutters('/wt/Makefile')).toBe(true)
  })

  it('plain text keeps every editing key working', async () => {
    expect(await loadLanguage('/wt/Makefile')).toBeNull()
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: 'a\nb\n',
        extensions: codeEditorExtensions({ wrap: false, filePath: '/wt/Makefile' })
      })
    })
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, shiftKey: true, bubbles: true })
    )
    // Ctrl+Shift+K deletes the line (S-1 keymap) with no language loaded.
    expect(view.state.doc.toString()).toBe('b\n')
  })
})

/**
 * AC-17: syntax colours are tokens, declared in design.md §9 and defined for every theme, and the
 * highlight style reads only those tokens (no raw colour in the editor code).
 */
const SYNTAX_TOKENS = [
  'comment',
  'keyword',
  'string',
  'constant',
  'function',
  'type',
  'property',
  'tag',
  'attribute'
].map((n) => `--color-syntax-${n}`)

const root = join(__dirname, '..')
const THEMES_CSS = readFileSync(join(root, 'src/renderer/src/styles/themes.css'), 'utf8')
const DESIGN_MD = readFileSync(join(root, 'design.md'), 'utf8')

function themeBlocks(css: string): string[] {
  const starts = [...css.matchAll(/(?:^:root|^:root\[data-theme='[^']+'\])\s*\{/gm)]
  return starts.map((m, i) =>
    css.slice(
      m.index as number,
      i + 1 < starts.length ? (starts[i + 1].index as number) : css.length
    )
  )
}

describe('code editor syntax tokens (code-editor S-2)', () => {
  it('every theme defines every syntax token', () => {
    const blocks = themeBlocks(THEMES_CSS)
    expect(blocks).toHaveLength(13)
    for (const token of SYNTAX_TOKENS) {
      for (const block of blocks) expect(block, token).toContain(`${token}:`)
    }
  })

  it('design.md §9 declares every syntax token', () => {
    const section = DESIGN_MD.slice(DESIGN_MD.indexOf('## 9. Tokens (CSS)'))
    for (const token of SYNTAX_TOKENS) expect(section, token).toContain(token)
  })

  it('the highlight style only reads syntax tokens and the red token', () => {
    const source = readFileSync(join(root, 'src/renderer/src/lib/code-editor/highlight.ts'), 'utf8')
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
    for (const used of source.matchAll(/color\('([a-z]+)'\)/g)) {
      expect(SYNTAX_TOKENS, used[1]).toContain(`--color-syntax-${used[1]}`)
    }
  })
})

/**
 * Delta 1: bracket auto-close (`@codemirror/autocomplete`) rides with the lazily loaded code
 * language, so the initial chunk does not carry it. Prose and plain text never load it.
 */
describe('auto-close is loaded with the code language (code-editor S-2 delta 1)', () => {
  const typeParen = (extensions: unknown[]): string => {
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    view?.destroy()
    view = new EditorView({
      parent,
      state: EditorState.create({ doc: '', extensions: extensions as never })
    })
    const v = view
    const handled = v.state
      .facet(EditorView.inputHandler)
      .some((h) =>
        h(v, 0, 0, '(', () =>
          v.state.update({ changes: { from: 0, insert: '(' }, selection: { anchor: 1 } })
        )
      )
    if (!handled) v.dispatch({ changes: { from: 0, insert: '(' }, selection: { anchor: 1 } })
    return v.state.doc.toString()
  }

  it('the core editor alone does not auto-close, even for a code file', () => {
    expect(typeParen([codeEditorExtensions({ wrap: false, filePath: '/wt/a.ts' })])).toBe('(')
  })

  it('a code language brings auto-close with it', async () => {
    for (const p of ['/wt/a.ts', '/wt/a.css', '/wt/a.rs', '/wt/a.py']) {
      const language = await loadLanguage(p)
      expect(typeParen([codeEditorExtensions({ wrap: false, filePath: p }), language]), p).toBe(
        '()'
      )
    }
  })

  it('prose languages and unknown extensions never auto-close', async () => {
    const md = await loadLanguage('/wt/a.md')
    expect(md).not.toBeNull()
    expect(typeParen([codeEditorExtensions({ wrap: false, filePath: '/wt/a.md' }), md])).toBe('(')
    expect(await loadLanguage('/wt/Makefile')).toBeNull()
  })

  it('the editor entry point has no static import of the autocomplete package', () => {
    const src = readFileSync(join(root, 'src/renderer/src/lib/code-editor/index.ts'), 'utf8')
    expect(src).not.toMatch(/from '@codemirror\/autocomplete'/)
  })
})
