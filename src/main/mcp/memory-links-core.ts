/**
 * T624 S-1 — the memory link index, pure (ADR-0001: no `fs`, no clock): the shape of
 * `<memoryDir>/.index/links.json` and the decisions about it — reading the `[[wiki-links]]` of a
 * page, resolving them to page ids, building the index and reading a page's neighbours.
 *
 * The index is derived and rebuildable; the markdown is the truth (ADR-0024 (a)).
 */

import { splitFrontmatter } from './memory-core'
import { typedPageKind } from './memory-pages-core'

/** The `schema` of the file this module writes; another one is rebuilt. */
export const LINK_INDEX_SCHEMA = 1

/** One `[[…]]` as it is written in a page. */
export interface LinkRef {
  /** What is between the brackets (a table's `\|` read as `|`). */
  raw: string
  /** 1-indexed from the first line of the file. */
  line: number
  /** The heading block the line sits in: 0 before the first heading. */
  section: number
}

/** What the index keeps of one page. */
export interface PageEntry {
  mtimeMs: number
  size: number
  kind: string
  title: string
  links: LinkRef[]
  /** The line of each heading that starts a section, so any line can be put in one. */
  headings: number[]
}

export interface LinkEdge {
  from: string
  to: string
  line: number
  section: number
}

export interface UnresolvedLink {
  from: string
  target: string
  line: number
  reason: 'missing' | 'ambiguous'
  candidates: string[]
}

export interface LinkIndex {
  schema: typeof LINK_INDEX_SCHEMA
  builtAt: string
  pages: Record<string, PageEntry>
  edges: LinkEdge[]
  unresolved: UnresolvedLink[]
}

/** A page as read from disk. */
export interface PageSource {
  page: string
  content: string
  mtimeMs: number
  size: number
}

/** The derived catalog and the central-mode backlink: never nodes, never parsed. */
const NOT_NODES = new Set(['index', 'where'])

/** Whether a page takes part in the graph. A dot name is a hidden file: no click would open it. */
export const isGraphPage = (page: string): boolean =>
  !NOT_NODES.has(page) && !page.split('/').some((segment) => segment.startsWith('.'))

// ---- Parsing ----------------------------------------------------------------

/** Code-unit order: the same on every machine, unlike a locale compare. */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

// The `s` flag lets the info string hold a lone CR or a line separator. Without it `.` stops there
// and the run before it is tried at every length: seconds for a long one.
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/s
/** A fence opened on a list line: one or more markers, each with one to four spaces after it. */
const LIST_FENCE = /^([ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]{1,4})+)(`{3,}|~{3,})(.*)$/s
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/
const HEADING = /^#{1,6} /
/** A line numbered other than 1: CommonMark reads it as text under a paragraph. */
const NOT_ONE = /^[ \t]*(?!1[.)])\d/
/** A first character that opens no other block, so under a blank line it starts a paragraph. */
const PARAGRAPH = /^[^\s\d#>|`~*+_=<-]/
const WIKI_LINK = /\[\[([^[\]]*)\]\]/g

/**
 * The line with its inline code blanked, keeping every position: a run of N backticks is closed by
 * the next run of exactly N on the same line, and a run nothing closes is text.
 */
function maskCodeSpans(line: string): string {
  if (!line.includes('`')) return line
  const out = line.split('')
  const runAt = (from: number): number => {
    let end = from
    while (line[end] === '`') end++
    return end - from
  }
  for (let i = 0; i < line.length;) {
    // An escaped character outside a span opens nothing.
    if (line[i] === '\\') {
      i += 2
      continue
    }
    if (line[i] !== '`') {
      i++
      continue
    }
    const size = runAt(i)
    let close = -1
    for (let j = line.indexOf('`', i + size); j !== -1;) {
      const other = runAt(j)
      if (other === size) {
        close = j
        break
      }
      j = line.indexOf('`', j + other)
    }
    if (close === -1) {
      i += size
      continue
    }
    out.fill(' ', i, close + size)
    i = close + size
  }
  return out.join('')
}

/** The column a run of blanks or a list prefix ends at, a tab going to the next stop of four. */
function columnOf(text: string): number {
  let column = 0
  for (const char of text) column += char === '\t' ? 4 - (column % 4) : 1
  return column
}

interface Fence {
  mark: string
  size: number
  /** The column of the list item's text for a fence opened on a list line, else 0. */
  indent: number
}

/** The fence a line opens, if any. */
function fenceOpened(line: string): Fence | null {
  const plain = FENCE_OPEN.exec(line)
  const listed = plain ? null : LIST_FENCE.exec(line)
  const run = plain?.[1] ?? listed?.[2]
  const info = plain?.[2] ?? listed?.[3]
  // A backtick fence's info string holds no backtick: else it is inline code.
  if (!run || (run[0] === '`' && info?.includes('`'))) return null
  return { mark: run[0], size: run.length, indent: listed ? columnOf(listed[1]) : 0 }
}

/** The name a written link points at: no alias, no heading, no `.md`. */
const targetOf = (raw: string): string =>
  raw.split('|')[0].split('#')[0].trim().replace(/\.md$/i, '')

interface ParsedText {
  links: LinkRef[]
  headings: number[]
  /** The text of the first `# ` heading. */
  firstHeading: string
}

function scan(content: string): ParsedText {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/)
  // The leading `---` block is YAML: links count there, headings and fences do not.
  const close =
    lines[0]?.trimEnd() === '---' ? lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---') : -1

  const links: LinkRef[] = []
  const headings: number[] = []
  let firstHeading = ''
  let fence: Fence | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (i > close) {
      if (fence) {
        const indent = columnOf(/^[ \t]*/.exec(line)![0])
        // A list item's fence ends where the item does: at a line not indented into its text.
        if (indent >= fence.indent || !line.trim()) {
          const end = FENCE_CLOSE.exec(line)?.[1]
          const closes = end && end[0] === fence.mark && end.length >= fence.size
          if (closes && indent - fence.indent <= 3) fence = null
          continue
        }
        fence = null
      }
      fence = fenceOpened(line)
      // Told apart only under a paragraph of one line, where no list can still be open.
      const above = lines[i - 2] ?? ''
      if (fence && NOT_ONE.test(line) && PARAGRAPH.test(lines[i - 1] ?? '')) {
        if (!above.trim() || HEADING.test(above)) fence = null
      }
      if (fence) continue
      if (HEADING.test(line)) {
        headings.push(i + 1)
        if (!firstHeading && line.startsWith('# ')) firstHeading = line.slice(2).trim()
      }
    }
    if (!line.includes('[[')) continue
    for (const match of maskCodeSpans(line).matchAll(WIKI_LINK)) {
      const start = match.index + 2
      const raw = line.slice(start, start + match[1].length).replaceAll('\\|', '|')
      if (targetOf(raw)) links.push({ raw, line: i + 1, section: headings.length })
    }
  }
  return { links, headings, firstHeading }
}

/** The wiki-links of a page, outside its code, in the order they are written. */
export function parseLinks(content: string): LinkRef[] {
  return scan(content).links
}

// ---- Pages ------------------------------------------------------------------

/** The `kind:` values a page's frontmatter may set over its directory's. */
const DECLARED_KINDS = new Set(['decision', 'gotcha', 'rule', 'concept'])

const DIRECTORY_KINDS: Record<string, string> = {
  roadmap: 'card',
  sessions: 'session',
  archive: 'archive',
  learning: 'learning'
}

function kindOfId(page: string): string {
  const slash = page.indexOf('/')
  if (slash === -1) return page === 'hot' || page === 'decisions' ? page : 'other'
  const dir = page.slice(0, slash)
  if (dir === 'pages') return typedPageKind(page.slice(slash + 1)) ?? 'other'
  if (dir === 'global') return page.startsWith('global/rules/') ? 'global-rule' : 'global-gotcha'
  return DIRECTORY_KINDS[dir] ?? 'other'
}

/** A top-level frontmatter value, unquoted. A block scalar reads as none. */
function frontmatterValue(frontmatter: string, key: string): string {
  const found = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(frontmatter)?.[1].trim() ?? ''
  if (/^[>|][+-]?$/.test(found)) return ''
  if (found.length > 1 && found.startsWith('"') && found.endsWith('"')) {
    try {
      return String(JSON.parse(found))
    } catch {
      return found.slice(1, -1)
    }
  }
  if (found.length > 1 && found.startsWith("'") && found.endsWith("'")) {
    return found.slice(1, -1).replace(/''/g, "'")
  }
  return found
}

/** What the index keeps of one page read from disk. */
export function parsePage(source: PageSource): PageEntry {
  const { links, headings, firstHeading } = scan(source.content)
  const { frontmatter } = splitFrontmatter(source.content.replace(/^\uFEFF/, ''))
  const declared = frontmatterValue(frontmatter, 'kind')
  return {
    mtimeMs: source.mtimeMs,
    size: source.size,
    // A global page's kind is its folder's: `global-rule`, `global-gotcha`.
    kind:
      DECLARED_KINDS.has(declared) && !source.page.startsWith('global/')
        ? declared
        : kindOfId(source.page),
    title: frontmatterValue(frontmatter, 'title') || firstHeading || source.page,
    links,
    headings
  }
}

// ---- Resolution -------------------------------------------------------------

/** The directories a link may name before a page's file name. */
const PAGE_DIRECTORIES = new Set([...Object.keys(DIRECTORY_KINDS), 'pages'])
const CARD_ID = /^(T\d+|BUG-\d+)$/

const stemOf = (page: string): string => page.slice(page.lastIndexOf('/') + 1)

/** The pages a target may name, rule by rule: the first rule that finds any decides. */
function resolver(
  pages: readonly string[],
  globalPages: readonly string[]
): (target: string) => string[] {
  const ids = new Set(pages)
  const globals = new Set(globalPages)
  const stems = new Map<string, string[]>()
  const cards = new Map<string, string[]>()
  const add = (map: Map<string, string[]>, key: string, page: string): void => {
    const found = map.get(key)
    if (found) found.push(page)
    else map.set(key, [page])
  }
  for (const page of pages) {
    const stem = stemOf(page)
    add(stems, stem.toLowerCase(), page)
    const card = page.startsWith('roadmap/') ? /^(T\d+|BUG-\d+)(?=-|$)/.exec(stem)?.[1] : undefined
    if (card) add(cards, card, page)
  }

  return (target) => {
    // The global layer has its own page list, and a link to it names the page exactly.
    if (target.startsWith('global/')) return globals.has(target) ? [target] : []
    if (ids.has(target)) return [target]
    const slash = target.indexOf('/')
    const inMemory = slash === -1 || PAGE_DIRECTORIES.has(target.slice(0, slash))
    // A page moved since the link was written (a digest into `archive/`) keeps its file name.
    const byStem = inMemory ? stems.get(stemOf(target).toLowerCase()) : undefined
    if (byStem) return byStem
    return (CARD_ID.test(target) && cards.get(target)) || []
  }
}

/** Every stored link of every page, resolved against the pages there are now. */
export function resolveLinks(
  pages: Record<string, PageEntry>,
  globalPages: readonly string[] = []
): Pick<LinkIndex, 'edges' | 'unresolved'> {
  const ids = Object.keys(pages).sort(byText)
  const candidatesFor = resolver(ids, globalPages)
  const edges: LinkEdge[] = []
  const unresolved: UnresolvedLink[] = []

  for (const from of ids) {
    for (const link of pages[from].links) {
      const target = targetOf(link.raw)
      if (NOT_NODES.has(target.toLowerCase())) continue
      const candidates = candidatesFor(target)
      if (candidates.length === 1) {
        const [to] = candidates
        if (to !== from) edges.push({ from, to, line: link.line, section: link.section })
        continue
      }
      unresolved.push({
        from,
        target,
        line: link.line,
        reason: candidates.length ? 'ambiguous' : 'missing',
        candidates: [...candidates].sort(byText)
      })
    }
  }

  edges.sort((a, b) => byText(a.from, b.from) || a.line - b.line || byText(a.to, b.to))
  unresolved.sort((a, b) => byText(a.from, b.from) || a.line - b.line || byText(a.target, b.target))
  return { edges, unresolved }
}

// ---- The index --------------------------------------------------------------

/** The index over pages already parsed: keys sorted, links resolved. */
export function assembleIndex(
  entries: ReadonlyMap<string, PageEntry>,
  builtAt: string,
  globalPages: readonly string[] = []
): LinkIndex {
  // `fromEntries` makes a page named `__proto__` a key; assigning it would set the prototype.
  const pages: Record<string, PageEntry> = Object.fromEntries(
    [...entries.keys()].sort(byText).map((id) => [id, entries.get(id)!])
  )
  return { schema: LINK_INDEX_SCHEMA, builtAt, pages, ...resolveLinks(pages, globalPages) }
}

/** A full build from page contents; `now` stamps `builtAt`. */
export function buildLinkIndex(sources: readonly PageSource[], now: number): LinkIndex {
  const entries = new Map<string, PageEntry>()
  for (const source of sources) {
    if (isGraphPage(source.page)) entries.set(source.page, parsePage(source))
  }
  return assembleIndex(entries, new Date(now).toISOString())
}

// ---- The file ---------------------------------------------------------------

/** The bytes of `links.json`: the same for the same index. */
export const renderLinkIndex = (index: LinkIndex): string => `${JSON.stringify(index, null, 2)}\n`

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isLink = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.raw === 'string' &&
  typeof value.line === 'number' &&
  typeof value.section === 'number'

const isEntry = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.mtimeMs === 'number' &&
  typeof value.size === 'number' &&
  typeof value.kind === 'string' &&
  typeof value.title === 'string' &&
  Array.isArray(value.links) &&
  value.links.every(isLink) &&
  Array.isArray(value.headings) &&
  value.headings.every((line) => typeof line === 'number')

/** A stored index, or null when the text is not one this module can build on. */
export function parseLinkIndex(text: string): LinkIndex | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  const usable =
    isRecord(value) &&
    value.schema === LINK_INDEX_SCHEMA &&
    typeof value.builtAt === 'string' &&
    isRecord(value.pages) &&
    Object.values(value.pages).every(isEntry) &&
    Array.isArray(value.edges) &&
    Array.isArray(value.unresolved)
  return usable ? (value as unknown as LinkIndex) : null
}

// ---- Neighbours -------------------------------------------------------------

/** The section a line sits in: how many headings stand at or above it. */
const sectionOf = (headings: readonly number[], line: number): number =>
  headings.filter((at) => at <= line).length

/**
 * One hop around a page, sorted: what it links to from the sections holding `lines` (every section
 * without `lines`), and every page that links to it, wherever in that page.
 */
export function neighbours(
  index: LinkIndex,
  page: string,
  opts: { lines?: readonly number[] } = {}
): string[] {
  const headings = index.pages[page]?.headings ?? []
  const sections = opts.lines && new Set(opts.lines.map((line) => sectionOf(headings, line)))
  const out = new Set<string>()
  for (const edge of index.edges) {
    if (edge.from === page && (!sections || sections.has(edge.section))) out.add(edge.to)
    if (edge.to === page) out.add(edge.from)
  }
  return [...out].sort(byText)
}
