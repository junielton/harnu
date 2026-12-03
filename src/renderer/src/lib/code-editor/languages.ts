import type { Extension } from '@codemirror/state'
import { shouldWrap } from './wrap'

/**
 * Language picked from a file's extension (design.md §6 "Markdown pane" → "Languages").
 * `jsx` / `tsx` are ids of their own because the JS grammar needs a flag for them; every id maps
 * to exactly one dynamic import below, so each language is its own chunk and nothing but the
 * pure table ships in the editor's initial code.
 */
export type LanguageId =
  | 'markdown'
  | 'javascript'
  | 'jsx'
  | 'typescript'
  | 'tsx'
  | 'vue'
  | 'php'
  | 'json'
  | 'css'
  | 'scss'
  | 'html'
  | 'python'
  | 'sql'
  | 'yaml'
  | 'rust'

/** Lower-case extension (no dot) → language. An extension that is not here is plain text. */
const BY_EXTENSION: Readonly<Record<string, LanguageId>> = {
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  vue: 'vue',
  php: 'php',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'scss',
  html: 'html',
  htm: 'html',
  py: 'python',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  rs: 'rust'
}

/** The language of a file path, or `null` for plain text (unknown or missing extension). */
export function languageForPath(filePath: string): LanguageId | null {
  const name = filePath.slice(Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  // A leading dot alone (`.env`, `.gitignore`) is a name, not an extension.
  if (dot <= 0) return null
  return BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null
}

/**
 * A "code file" gets line numbers, folding and auto-close (spec D-2, AC-18); prose does not.
 * It is the same split as the wrap policy (spec D-1): Markdown and plain text are prose,
 * everything else, including extensionless files and unknown extensions, is code.
 */
export function isCodeFile(filePath: string): boolean {
  return !shouldWrap(filePath)
}

/** One loader per language; the dynamic `import()` is what makes it a separate chunk. */
const LOADERS: Readonly<Record<LanguageId, () => Promise<Extension>>> = {
  markdown: async () => (await import('@codemirror/lang-markdown')).markdown(),
  javascript: async () => (await import('@codemirror/lang-javascript')).javascript(),
  jsx: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }),
  typescript: async () =>
    (await import('@codemirror/lang-javascript')).javascript({ typescript: true }),
  tsx: async () =>
    (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true }),
  vue: async () => (await import('@codemirror/lang-vue')).vue(),
  php: async () => (await import('@codemirror/lang-php')).php(),
  json: async () => (await import('@codemirror/lang-json')).json(),
  css: async () => (await import('@codemirror/lang-css')).css(),
  scss: async () => (await import('@codemirror/lang-sass')).sass({ indented: false }),
  html: async () => (await import('@codemirror/lang-html')).html(),
  python: async () => (await import('@codemirror/lang-python')).python(),
  sql: async () => (await import('@codemirror/lang-sql')).sql(),
  yaml: async () => (await import('@codemirror/lang-yaml')).yaml(),
  rust: async () => (await import('@codemirror/lang-rust')).rust()
}

/**
 * Load what a file needs beyond the core editor, the first time one of that language opens (the
 * module cache makes every later open instant): its language and, for a code language, bracket
 * and quote auto-close. Auto-close sits behind the same dynamic step so `@codemirror/autocomplete`
 * stays out of the initial chunk; prose (Markdown) and plain text never load it. Plain text
 * resolves to `null`: nothing to load.
 */
export async function loadLanguage(filePath: string): Promise<Extension | null> {
  const id = languageForPath(filePath)
  if (!id) return null
  const language = await LOADERS[id]()
  if (!isCodeFile(filePath)) return language
  return [language, (await import('./auto-close')).autoClose]
}
