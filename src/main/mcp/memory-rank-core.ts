/**
 * T624 S-2 — how `memory_query` ranks its answer, pure (ADR-0001: no `fs`, no clock): which pages
 * lead, which pages one link away join them, and which lines of each are returned.
 *
 * The matcher is an input: {@link substringMatcher} finds the lines of a page and weighs it, and
 * nothing else here knows how a line matched.
 */

import type { MemoryFile, MemoryMatch } from './memory-core'
import type { LinkIndex } from './memory-links-core'

export const QUERY_LIMIT_DEFAULT = 10
export const QUERY_LIMIT_MAX = 20

/** What the matcher found on one page. */
export interface Found {
  /** Orders the pages before tiers and links: the higher, the earlier. */
  weight: number
  /** Every matching line, 1-indexed. */
  lines: number[]
  /** The first of those lines with their text, no more than an answer can hold. */
  matches: MemoryMatch[]
}

export interface PageHits extends Found {
  page: string
  kind: string
  title: string
}

export type PageMatcher = (file: MemoryFile) => Found | null

export interface RankedPage {
  page: string
  title: string
  kind: string
  scope: 'repo'
  via: 'hit' | 'link'
  from?: string[]
  hits: number
  score: number
}

export interface RankedMatch extends MemoryMatch {
  via: 'hit' | 'link'
  from?: string[]
  scope: 'repo'
}

export interface RankInput {
  hits: readonly PageHits[]
  /** Null when there is none to read: no page is added by a link. */
  index: LinkIndex | null
  /** The content of a searched page, or undefined for one that is not searched. */
  contentOf: (page: string) => string | undefined
  graph: boolean
  limit?: number
}

export interface RankedAnswer {
  pages: RankedPage[]
  matches: RankedMatch[]
  truncated: boolean
}

export function substringMatcher(_query: string): PageMatcher {
  return () => null
}

export function rankMemoryQuery(_input: RankInput): RankedAnswer {
  return { pages: [], matches: [], truncated: false }
}
