/**
 * The pure half of the artifact store: reading a record or an index back, the order of the index, and
 * what a page, a stylesheet or a board names. No file system here.
 */
import { ARTIFACT_ID_RE, type ArtifactRecord } from '../../shared/artifacts'
import { isDeniedPagePath } from '../browser/page-url'

export const INDEX_VERSION = 1

const KINDS = ['doc', 'page', 'canvas', 'walk', 'image']

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isStrOrNull = (v: unknown): boolean => v === null || typeof v === 'string'

/** A record read from disk, or `null` when a field the store or the list relies on is wrong. */
export function parseRecord(x: unknown): ArtifactRecord | null {
  if (!isObj(x) || !isStr(x.id) || !ARTIFACT_ID_RE.test(x.id)) return null
  if (!KINDS.includes(x.kind as string) || !isStr(x.title) || !isStr(x.via)) return null
  if (x.source !== null) {
    if (!isObj(x.source) || !isStr(x.source.worktree) || !isStr(x.source.path)) return null
  }
  if (!isStrOrNull(x.snapshot) || !isStrOrNull(x.sessionId) || !isStrOrNull(x.sessionName)) {
    return null
  }
  // A snapshot path is joined to the store directory: it must stay inside its own directory.
  if (isStr(x.snapshot) && !isOwnSnapshot(x.id, x.snapshot)) return null
  if (x.walk !== undefined && (!isObj(x.walk) || !isStr(x.walk.walkId))) return null
  if (!isObj(x.worktree) || !isStr(x.worktree.path) || !isStr(x.worktree.branch)) return null
  if (!isStr(x.createdAt) || !isStr(x.updatedAt) || typeof x.rev !== 'number') return null
  if (!isStrOrNull(x.seenAt) || !isStrOrNull(x.sourceMtime) || typeof x.bytes !== 'number') {
    return null
  }
  return x as unknown as ArtifactRecord
}

function isOwnSnapshot(id: string, snapshot: string): boolean {
  const parts = snapshot.split('/')
  return parts[0] === id && parts[1] === 'files' && parts.length > 2 && !parts.includes('..')
}

export type ParsedIndex =
  { state: 'ok'; records: ArtifactRecord[] } | { state: 'newer' } | { state: 'broken' }

export function parseIndex(body: string): ParsedIndex {
  let x: unknown
  try {
    x = JSON.parse(body)
  } catch {
    return { state: 'broken' }
  }
  if (!isObj(x) || typeof x.version !== 'number') return { state: 'broken' }
  if (x.version > INDEX_VERSION) return { state: 'newer' }
  if (!Array.isArray(x.artifacts)) return { state: 'broken' }
  const records = x.artifacts.map(parseRecord).filter((r): r is ArtifactRecord => r !== null)
  return { state: 'ok', records }
}

export const serialiseIndex = (records: readonly ArtifactRecord[]): string =>
  JSON.stringify({ version: INDEX_VERSION, artifacts: records }, null, 2) + '\n'

/** Newest first. */
export const byNewest = (a: ArtifactRecord, b: ArtifactRecord): number =>
  b.updatedAt.localeCompare(a.updatedAt)

/* ---- Titles ---------------------------------------------------------------------------------- */

const MAX_TITLE = 200

const clip = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE)

/* Every parser below reads a file's text in the main process, so each is linear in its input: `indexOf`,
 * and patterns that are one literal or one character class, never one that can backtrack over a run. */

const SPACES = /\s*/y

/** Where the sticky `pattern` stops matching from `at`. */
function skip(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at
  return pattern.test(text) ? pattern.lastIndex : at
}

/** The first `# ` heading of a Markdown text, outside code fences. */
export function docTitle(text: string): string {
  let fenced = false
  for (const line of text.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced
    if (fenced || line[0] !== '#' || !/\s/.test(line.charAt(1))) continue
    const body = line.slice(1).trim()
    if (!body) continue
    let end = body.length
    while (end > 0 && body[end - 1] === '#') end--
    // A heading that is closing marks alone is its own title.
    return clip(body.slice(0, end)) || '#'
  }
  return ''
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }
const unescapeHtml = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name]!)

/** The text of the first `<title>` element that holds only text. */
export function pageTitle(html: string): string {
  const open = /<title/gi
  while (open.exec(html)) {
    const tagEnd = html.indexOf('>', open.lastIndex)
    const next = tagEnd < 0 ? -1 : html.indexOf('<', tagEnd + 1)
    if (next < 0) break
    if (/^<\/title>/i.test(html.slice(next, next + 8))) {
      return clip(unescapeHtml(html.slice(tagEnd + 1, next)))
    }
    // Every `<title` up to `tagEnd` shares that tag end, and fails as this one did.
    open.lastIndex = tagEnd + 1
  }
  return ''
}

/* ---- What a file names ------------------------------------------------------------------------ */

/** `text` without each stretch from `open` to `close`. One left open stays as written. */
function withoutComments(text: string, open: string, close: string): string {
  let out = ''
  let at = 0
  for (;;) {
    const start = text.indexOf(open, at)
    const end = start < 0 ? -1 : text.indexOf(close, start + open.length)
    if (end < 0) return out + text.slice(at)
    out += text.slice(at, start)
    at = end + close.length
  }
}

/** A page without what its scripts hold; the `<script>` tag itself stays, for its `src`. */
function withoutScripts(html: string): string {
  const open = /<script\b/gi
  const close = /<\/script>/gi
  let out = ''
  let at = 0
  while (open.exec(html)) {
    const tagEnd = html.indexOf('>', open.lastIndex)
    if (tagEnd < 0) break
    close.lastIndex = tagEnd + 1
    if (!close.exec(html)) break
    out += html.slice(at, tagEnd + 1)
    at = close.lastIndex
    open.lastIndex = at
  }
  return out + html.slice(at)
}

const isQuote = (c: string | undefined): c is '"' | "'" => c === '"' || c === "'"

/** The `src` and `href` values. */
function attrRefs(markup: string): string[] {
  const name = /(?<![\w-])(?:src|href)/gi
  const bare = /[^\s"'>`]*/y
  const out: string[] = []
  while (name.exec(markup)) {
    let at = skip(SPACES, markup, name.lastIndex)
    if (markup[at] !== '=') continue
    at = skip(SPACES, markup, at + 1)
    const quote = markup[at]
    if (isQuote(quote)) {
      const end = markup.indexOf(quote, at + 1)
      if (end < 0) continue
      out.push(markup.slice(at + 1, end))
      name.lastIndex = end + 1
    } else {
      const end = skip(bare, markup, at)
      if (end === at) continue
      out.push(markup.slice(at, end))
      name.lastIndex = end
    }
  }
  return out
}

/** The `url(…)` values. */
function urlRefs(css: string): string[] {
  const open = /url\(/gi
  const bare = /[^\s"')]*/y
  const out: string[] = []
  while (open.exec(css)) {
    const start = skip(SPACES, css, open.lastIndex)
    const quote = css[start]
    let value: string
    let after: number
    if (isQuote(quote)) {
      const end = css.indexOf(quote, start + 1)
      if (end < 0) continue
      value = css.slice(start + 1, end)
      after = end + 1
    } else {
      after = skip(bare, css, start)
      value = css.slice(start, after)
    }
    const close = skip(SPACES, css, after)
    if (css[close] === ')') {
      out.push(value)
      open.lastIndex = close + 1
      // Every `url(` inside an unquoted value ends where it did, and fails as this one did.
    } else if (!isQuote(quote)) open.lastIndex = Math.max(open.lastIndex, after)
  }
  return out
}

/** The `@import "…"` values. */
function importRefs(css: string): string[] {
  const open = /@import(?=\s)/gi
  const out: string[] = []
  while (open.exec(css)) {
    const start = skip(SPACES, css, open.lastIndex)
    const quote = css[start]
    if (!isQuote(quote)) continue
    const end = css.indexOf(quote, start + 1)
    if (end < 0) continue
    out.push(css.slice(start + 1, end))
    open.lastIndex = end + 1
  }
  return out
}

/** The addresses a page or a stylesheet names, as written. What a script asks for is not read. */
export function fileRefs(text: string, type: 'html' | 'css'): string[] {
  const css = (s: string): string[] => urlRefs(s).concat(importRefs(s))
  if (type === 'css') return css(withoutComments(text, '/*', '*/'))
  const markup = withoutScripts(withoutComments(text, '<!--', '-->'))
  return attrRefs(markup).map(unescapeHtml).concat(css(markup))
}

/** Past this a reference is no path: three times the longest one, for one written percent-encoded. */
const MAX_REF_LENGTH = 12 * 1024

/**
 * Where `ref`, written in a file of `fromDir` (segments from the page root), points: segments from the
 * root, or `null` when it is no file of the root (another origin, an anchor, above the root, denied).
 */
export function resolveRef(fromDir: readonly string[], ref: string): string[] | null {
  const bare = ref.trim().split(/[?#]/)[0]!
  if (!bare || bare.length > MAX_REF_LENGTH) return null
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(bare) || bare.endsWith('/')) return null
  const out = bare.startsWith('/') ? [] : [...fromDir]
  for (const part of bare.split('/')) {
    let seg = part
    try {
      seg = decodeURIComponent(part)
    } catch {
      // keep the raw text
    }
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.pop() === undefined) return null
    } else if (/[\0/\\]/.test(seg)) return null
    else out.push(seg)
  }
  return out.length > 0 && !isDeniedPagePath(out) ? out : null
}

/** The asset files a board's image nodes name (`assets/<file>`), and nothing outside `assets/`. */
export function boardAssets(body: string): string[] {
  let x: unknown
  try {
    x = JSON.parse(body)
  } catch {
    return []
  }
  if (!isObj(x) || !Array.isArray(x.nodes)) return []
  const out = new Set<string>()
  for (const node of x.nodes) {
    const src = isObj(node) && isObj(node.props) ? node.props.src : undefined
    if (!isStr(src) || src.length > MAX_REF_LENGTH) continue
    const parts = src.split(/[\\/]+/)
    if (parts[0] === 'assets' && parts.length > 1 && !parts.includes('..')) out.add(parts.join('/'))
  }
  return [...out]
}
