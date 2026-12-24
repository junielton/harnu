/**
 * T624 S-1 — the memory link index, pure: the types of `.index/links.json` and the four decisions
 * about it (parse, resolve, build, neighbours).
 */

export interface LinkRef {
  raw: string
  line: number
  section: number
}

export interface PageEntry {
  mtimeMs: number
  size: number
  kind: string
  title: string
  links: LinkRef[]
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
  schema: 1
  builtAt: string
  pages: Record<string, PageEntry>
  edges: LinkEdge[]
  unresolved: UnresolvedLink[]
}

export interface PageSource {
  page: string
  content: string
  mtimeMs: number
  size: number
}

export function parseLinks(_content: string): LinkRef[] {
  return []
}

export function buildLinkIndex(_sources: readonly PageSource[], now: number): LinkIndex {
  return { schema: 1, builtAt: new Date(now).toISOString(), pages: {}, edges: [], unresolved: [] }
}

export function neighbours(
  _index: LinkIndex,
  _page: string,
  _opts?: { lines?: readonly number[] }
): string[] {
  return []
}
