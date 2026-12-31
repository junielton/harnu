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

/** The first `# ` heading of a Markdown text, outside code fences. */
export function docTitle(text: string): string {
  let fenced = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    const heading = !fenced && /^#\s+(.+?)\s*#*\s*$/.exec(line)
    if (heading) return clip(heading[1]!)
  }
  return ''
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }
const unescapeHtml = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name]!)

export function pageTitle(html: string): string {
  const m = /<title[^>]*>([^<]*)<\/title>/i.exec(html)
  return m ? clip(unescapeHtml(m[1]!)) : ''
}

/* ---- What a file names ------------------------------------------------------------------------ */

const ATTR = /(?<![\w-])(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>`]+))/gi
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]*))\s*\)/gi
const CSS_IMPORT = /@import\s+(?:"([^"]*)"|'([^']*)')/gi

function matches(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((m) => m[1] ?? m[2] ?? m[3] ?? '')
}

/** The addresses a page or a stylesheet names, as written. What a script asks for is not read. */
export function fileRefs(text: string, type: 'html' | 'css'): string[] {
  const css = (s: string): string[] => [...matches(s, CSS_URL), ...matches(s, CSS_IMPORT)]
  if (type === 'css') return css(text.replace(/\/\*[\s\S]*?\*\//g, ''))
  const markup = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, '$1')
  return [...matches(markup, ATTR).map(unescapeHtml), ...css(markup)]
}

/**
 * Where `ref`, written in a file of `fromDir` (segments from the page root), points: segments from the
 * root, or `null` when it is no file of the root (another origin, an anchor, above the root, denied).
 */
export function resolveRef(fromDir: readonly string[], ref: string): string[] | null {
  const bare = ref.trim().split(/[?#]/)[0]!
  if (!bare || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(bare) || bare.endsWith('/')) return null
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
    if (!isStr(src)) continue
    const parts = src.split(/[\\/]+/)
    if (parts[0] === 'assets' && parts.length > 1 && !parts.includes('..')) out.add(parts.join('/'))
  }
  return [...out]
}
