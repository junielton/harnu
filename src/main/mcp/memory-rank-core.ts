/**
 * T624 S-2 — how `memory_query` ranks its answer, pure (ADR-0001: no `fs`, no clock): which pages
 * lead, which pages one link away join them, and which lines of each are returned.
 *
 * The matcher is an input: it finds the lines of a page, weighs it and says how much of the query
 * it lacks, and the ranking does not know how a line matched. `memory-words-core` is the matcher
 * `memory_query` uses; {@link substringMatcher}, the query as one string, is one of its ways.
 */

import {
  grepMemory,
  MEMORY_QUERY_MAX_MATCHES,
  parseProvenanceLine,
  READ_TITLE_MAX_CHARS,
  splitFrontmatter,
  type MemoryFile,
  type MemoryMatch
} from './memory-core'
import { neighbours, type LinkIndex, type PageEntry } from './memory-links-core'
import { isCalendarDate } from './memory-pages-core'

export const QUERY_LIMIT_DEFAULT = 10
export const QUERY_LIMIT_MAX = 20
/** The pages, first in lexical order, whose links are followed. */
const SEEDS_MAX = 10
const NEIGHBOURS_PER_SEED_MAX = 5
const NEIGHBOURS_MAX = 20
/** The most seeds a page added by a link names. */
const FROM_MAX = 3
/** The share of `limit` that pages added by a link may take while a page with a hit is left out. */
const LINK_SHARE = 0.5
/** Reciprocal rank fusion's constant. */
export const RRF_K = 60

/** A maintained page weighs more than a record of one session. It orders and never filters. */
const TIERS: Readonly<Record<string, number>> = {
  decisions: 1,
  decision: 1,
  gotcha: 1,
  rule: 1,
  concept: 1,
  'global-rule': 1,
  'global-gotcha': 1,
  hot: 0.9,
  card: 0.8,
  learning: 0.7,
  session: 0.6,
  archive: 0.5
}
const OTHER_TIER = 0.6

/** The standing of a page whose best passage lacks a word of the query. */
const REST = 1

/**
 * The most that kind, links and "ended" together move a page among those that lack a word: none of
 * them puts a page before one whose word weight is more than this many times its own.
 */
const REST_BOUND = 1.25

/**
 * What a page's word weight is multiplied by among the pages that lack a word: from 1, an ended
 * archive file that no link reaches, to {@link REST_BOUND}, a current decision that a link reaches.
 * Half of the way is that the page still holds, a quarter its links, a quarter its kind. A cold page
 * (S-11) gets none of the way, so it passes a fresh one through its words alone.
 */
const restFactor = (kind: string, linked: boolean, ended: boolean, cold: boolean): number =>
  cold
    ? 1
    : REST_BOUND **
      ((ended ? 0 : 0.5) + (linked ? 0.25 : 0) + ((TIERS[kind] ?? OTHER_TIER) - TIERS.archive) / 2)

/** A page added by a link, one of whose seeds lacks words, stands after every page with a hit. */
const LINK_LAST = Number.MAX_SAFE_INTEGER
/**
 * The standing of a page with no word of the query, above every match group of one with words:
 * one a link added from a full match, and every other.
 */
const LINKED = 2
const WORDLESS = 3

/** A digest of more than this many days ago is cold. */
const COLD_DAYS = 90

/** The most matching lines one page gives. */
export const MEMORY_QUERY_PAGE_MATCHES = 8

/** How many words of the query the page's best passage lacks; 0 lacks none. */
const lacks = (found: Found): number => found.lacks ?? 0

/** Whether the query stands on the page as written, or its best passage lacks none of its words. */
export const isFullMatch = (found: Found): boolean => !!found.asWritten || !lacks(found)

/**
 * Which pages come before which, whatever their kind and score: first those with the query as
 * written, so a page limit never drops one of a few for a page without it, and among them those
 * where it stands as whole words; then by {@link lacks}.
 */
const group = (found: Found): number =>
  found.asWritten ? (found.asWritten === 'whole' ? -2 : -1) : lacks(found)

/**
 * The group a page is ranked in. A page whose title or path is the query comes first of all, then
 * those with the query as written ({@link group}), then those that lack no word of it, then the
 * rest: among those the words are weighed, a rare word above a common one and a long page for its
 * length, and how many words a passage holds no longer decides. Within a group, a decision that
 * holds comes before an ended one.
 */
const pageGroup = (found: Found, exact: boolean, ended: boolean): number =>
  exact ? -3 : (found.asWritten ? group(found) : Math.min(lacks(found), 1)) + (ended ? 0.5 : 0)

/** Whether the query is the page's title, or its path with or without `.md`. */
function isExact(query: string | undefined, { page, title }: PageHits): boolean {
  const wanted = query?.trim().toLowerCase()
  if (!wanted) return false
  return title.trim().toLowerCase() === wanted || page.toLowerCase() === wanted.replace(/\.md$/, '')
}

/**
 * `items` in their order, but the successors of an item that stand below it come up directly before
 * it, the one that holds first. Nothing else moves, so a limit cuts no item for its successor's
 * place. In a chain that closes on itself nothing moves.
 */
export function afterSuccessors<T>(
  items: readonly T[],
  pageOf: (item: T) => string,
  successorOf: (page: string) => string | undefined
): T[] {
  // Most lists hold no replaced page, and keep their order.
  if (items.every((item) => successorOf(pageOf(item)) === undefined)) return [...items]
  const at = new Map(items.map((item) => [pageOf(item), item]))
  const placed = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    if (placed.has(pageOf(item))) continue
    const chain = [item]
    const seen = new Set([pageOf(item)])
    let next = successorOf(pageOf(item))
    while (next !== undefined && at.has(next) && !placed.has(next)) {
      if (seen.has(next)) {
        chain.splice(0, chain.length - 1)
        break
      }
      seen.add(next)
      chain.unshift(at.get(next)!)
      next = successorOf(next)
    }
    for (const each of chain) {
      out.push(each)
      placed.add(pageOf(each))
    }
  }
  return out
}

/** The earliest day whose digests are not cold on `today` (`YYYY-MM-DD`). */
export const coldBefore = (today: string): string =>
  new Date(Date.parse(`${today}T00:00:00Z`) - COLD_DAYS * 86_400_000).toISOString().slice(0, 10)

/**
 * The day a session digest is of: the one the page's last stamp says, else the one in its name.
 * Undefined for a page that is no digest (a weekly rollup is none) and for one without either.
 * `text` is the page's, as a string or as its UTF-8 bytes.
 */
export function digestDay(page: string, text: string | Buffer): string | undefined {
  const name = /^(?:sessions|archive)\/(?!rollup-)(\d{4}-\d{2}-\d{2})?/.exec(page)
  if (!name) return undefined
  const at = text.lastIndexOf('\n> provenance:')
  if (at >= 0) {
    const stamp = typeof text === 'string' ? text.slice(at) : text.toString('utf8', at)
    const said = parseProvenanceLine(stamp).at?.slice(0, 10)
    if (said && isCalendarDate(said)) return said
  }
  return name[1] && isCalendarDate(name[1]) ? name[1] : undefined
}

/**
 * S-11: `items` with the cold ones behind. In a match group (below {@link REST}) the fresh pages
 * below a cold one come up to stand before it, as a successor does: no page of another group gets
 * ahead of the cold one, and in one list a limit cuts it only for a page of its own group. A cold
 * page a link added (from {@link LINKED}) is no match, and goes down behind the fresh ones added as
 * it was. Pages that lack a word do not move: {@link restFactor} has weighed their age. A page that
 * `stays` comes up past no cold one.
 */
function coldLast<T>(
  items: readonly T[],
  groupOf: (item: T) => number,
  cold: (item: T) => boolean,
  stays: (item: T) => boolean
): readonly T[] {
  // Asked once each: a memory can hold thousands of cold pages.
  const late = items.map(cold)
  if (!late.includes(true)) return items
  const groups = items.map(groupOf)
  /** Where a standing's pages move to: before its first cold match, or after its last fresh link. */
  const anchor = new Map<number, number>()
  groups.forEach((group, at) => {
    if (group === REST) return
    if (group >= LINKED ? !late[at] : late[at] && !anchor.has(group)) anchor.set(group, at)
  })
  const moves = (at: number): boolean => {
    const to = anchor.get(groups[at])
    if (to === undefined) return false
    return groups[at] >= LINKED ? late[at] && at < to : !late[at] && at > to && !stays(items[at])
  }
  const moved = new Map<number, T[]>()
  items.forEach((item, at) => {
    if (!moves(at)) return
    const others = moved.get(groups[at])
    if (others) others.push(item)
    else moved.set(groups[at], [item])
  })
  // A memory can be cold all over, and then nothing moves.
  if (!moved.size) return items
  const out: T[] = []
  items.forEach((item, at) => {
    if (moves(at)) return
    const others = anchor.get(groups[at]) === at ? (moved.get(groups[at]) ?? []) : []
    const after = groups[at] >= LINKED
    if (after) out.push(item)
    for (const other of others) out.push(other)
    if (!after) out.push(item)
  })
  return out
}

/**
 * The successor that comes up before a page: the one that replaced its decision, when both are hits,
 * unless the page holds the query as written, or is named by it, and the successor less so. A
 * replaced page with nothing of the query hands on to the one that replaced it.
 */
export const replacing =
  (
    claim: (page: string) => number,
    isHit: (page: string) => boolean,
    successorOf?: (page: string) => string | undefined
  ) =>
  (page: string): string | undefined => {
    let successor = successorOf?.(page)
    const seen = new Set([page])
    while (successor !== undefined && !isHit(successor) && !seen.has(successor)) {
      seen.add(successor)
      successor = successorOf!(successor)
    }
    return successor !== undefined &&
      successor !== page &&
      isHit(page) &&
      isHit(successor) &&
      claim(successor) <= claim(page)
      ? successor
      : undefined
  }

/** Which of two found things comes first, before anything about their kind. */
export const compareFound = (a: Found, b: Found): number =>
  group(a) - group(b) || b.weight - a.weight

/** What the matcher found on one page. */
export interface Found {
  /** Orders the pages before tiers and links: the higher, the earlier. */
  weight: number
  /** Every matching line, 1-indexed. */
  lines: number[]
  /** The best of those lines with their text, no more than an answer can hold. */
  matches: MemoryMatch[]
  /**
   * The query stands on a line as written: the page comes before every page without it. `whole`:
   * somewhere with no letter or digit at either side; `inside`: only inside other words.
   */
  asWritten?: 'whole' | 'inside'
  /** The words of the query nowhere on the page, when there are some. */
  missing?: string[]
  /** How many words of the query the page's best passage lacks; 0 when not said. */
  lacks?: number
  /** A word of the query stands on the page only as another form of it. */
  byForm?: boolean
  /** How many different words of the query the page holds as typed, where forms are asked for. */
  typed?: number
  /** The lines whose sections' links are followed; every matching line when not said. */
  linkLines?: number[]
}

export interface PageHits extends Found {
  page: string
  kind: string
  title: string
}

export type PageMatcher = (file: MemoryFile) => Found | null

/** Which memory a page is in: the repository's own, or the global layer. */
export type PageScope = 'repo' | 'global'

const scopeOf = (page: string): PageScope => (page.startsWith('global/') ? 'global' : 'repo')

export interface RankedPage {
  page: string
  title: string
  kind: string
  scope: PageScope
  via: 'hit' | 'link'
  /** For a page a link added: the seeds that reached it. */
  from?: string[]
  hits: number
  score: number
  /** The words of the query the page lacks; absent when it lacks none. */
  missing?: string[]
}

export interface RankedMatch extends MemoryMatch {
  via: 'hit' | 'link'
  from?: string[]
  scope: PageScope
}

export interface RankInput {
  hits: readonly PageHits[]
  /** Null when there is none to read: no page is added by a link. */
  index: LinkIndex | null
  /** The content of a searched page, or undefined for one that is not searched. */
  contentOf: (page: string) => string | undefined
  /** Whether a page is searched, for a caller to whom its content costs more than this answer. */
  searched?: (page: string) => boolean
  graph: boolean
  limit?: number
  /** The words of the query nowhere on a page, for one a link added. */
  missingOf?: (page: string) => string[]
  /** The query, for a page whose title or path it is. */
  query?: string
  /** Whether a page holds a decision that no longer holds: replaced or expired. */
  ended?: (page: string) => boolean
  /** The page that replaced a page's decision. */
  successorOf?: (page: string) => string | undefined
  /** Whether a page is cold: an old digest or an expired typed page. */
  cold?: (page: string) => boolean
}

export interface RankedAnswer {
  pages: RankedPage[]
  matches: RankedMatch[]
  truncated: boolean
}

/** `memory_query`'s matching rule: the lines of a page that hold the query, and how many. */
export function substringMatcher(query: string): PageMatcher {
  return (file) => {
    const { matches } = grepMemory([file], query, Infinity)
    if (matches.length === 0) return null
    return {
      weight: matches.length,
      lines: matches.map((m) => m.line),
      matches: matches.slice(0, MEMORY_QUERY_MAX_MATCHES)
    }
  }
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

interface Linked {
  /** 1-based place among the pages reached by a link. */
  rank: number
  from: string[]
}

/** The pages one link away from the seeds, in the order their links rank them. */
function linkedPages(
  lexical: readonly PageHits[],
  index: LinkIndex,
  searched: (page: string) => boolean
): Map<string, Linked> {
  const reached = new Map<string, { best: number; from: string[] }>()
  lexical.slice(0, SEEDS_MAX).forEach((seed, at) => {
    neighbours(index, seed.page, { lines: seed.linkLines ?? seed.lines })
      .filter(searched)
      .slice(0, NEIGHBOURS_PER_SEED_MAX)
      .forEach((page) => {
        const known = reached.get(page)
        if (known) known.from.push(seed.page)
        else reached.set(page, { best: at + 1, from: [seed.page] })
      })
  })
  const ordered = [...reached].sort(
    ([pageA, a], [pageB, b]) =>
      a.best - b.best || b.from.length - a.from.length || byText(pageA, pageB)
  )
  return new Map(
    ordered
      .slice(0, NEIGHBOURS_MAX)
      .map(([page, { from }], at) => [page, { rank: at + 1, from: from.slice(0, FROM_MAX) }])
  )
}

/** A heading can be a paragraph: a listed title is cut as `memory_read`'s card rows are. */
function clipTitle(title: string): string {
  const chars = Array.from(title)
  return chars.length <= READ_TITLE_MAX_CHARS
    ? title
    : chars.slice(0, READ_TITLE_MAX_CHARS - 1).join('') + '…'
}

/**
 * The one line that stands for a page a link added: its first `# ` heading, among the headings the
 * link parser found (a comment in a code fence is not one); else its frontmatter title, at the line
 * that holds it; else the first line of its body that is not blank.
 */
function titleMatch(page: string, content: string, entry: PageEntry): MemoryMatch {
  const text = content.replace(/^\uFEFF/, '')
  const lines = text.split(/\r?\n/)
  // A line matches itself, so the matcher trims and cuts it as it does a hit.
  const at = (line: number): MemoryMatch => ({
    page,
    line,
    text: grepMemory([{ page, content: lines[line - 1] }], lines[line - 1]).matches[0]?.text ?? ''
  })

  const heading = entry.headings.find((line) => lines[line - 1]?.startsWith('# '))
  if (heading) return at(heading)

  const { frontmatter, body } = splitFrontmatter(text)
  const titled = frontmatter.split('\n').findIndex((line) => line.startsWith('title:'))
  // A title that is only the page id is no title of its own.
  if (titled >= 0 && entry.title !== page) {
    return { page, line: titled + 1, text: clipTitle(entry.title) }
  }

  const bodyLines = body.split(/\r?\n/)
  const first = bodyLines.findIndex((line) => line.trim())
  return first >= 0 ? at(lines.length - bodyLines.length + first + 1) : { page, line: 1, text: '' }
}

/**
 * The first `limit` of the ranked pages. While a page with a hit would be left out, the pages a link
 * added take at most {@link LINK_SHARE} of the places (rounded down), so linked pages never hide the
 * words. The scores and the order stay: this only picks which pages are kept.
 */
function keepPages<T extends Pick<RankedPage, 'via'>>(
  ranked: readonly T[],
  hits: number,
  limit: number
): T[] {
  let linkRoom = limit - Math.min(hits, limit - Math.floor(limit * LINK_SHARE))
  return ranked.filter((page) => page.via === 'hit' || linkRoom-- > 0).slice(0, limit)
}

/** A page in its place, before its row is made. */
interface Placed {
  page: string
  via: RankedPage['via']
  from?: string[]
  group: number
  /** What orders it in its group; `score` is this, rounded. */
  key: number
  score: number
}

/** The pages of one query in order, and what their rows of matches are cut from. */
export interface RankedList {
  pages: RankedPage[]
  /** The row of a page with a hit or a link, listed or not. */
  rowOf: (page: string) => RankedPage
  /** What the matcher found: every page with a hit, listed or not, in word-match order. */
  hits: readonly PageHits[]
  hitOf: (page: string) => PageHits | undefined
  /**
   * What a page holds of the query that no other rule moves: less than 0 when it is its title or
   * path, or stands on it as written, and the lower the more so.
   */
  claim: (page: string) => number
  /** The lines a listed page can show, best first, before any budget. */
  linesOf: (page: RankedPage) => readonly MemoryMatch[]
}

/** A page of the answer and the lines it can show. */
export interface MatchRow {
  page: RankedPage
  lines: readonly MemoryMatch[]
  /** The page gives one line only. */
  short: boolean
}

/**
 * The matches of the rows, under one budget: every row keeps its first line, so none is listed
 * without a match; the rest of the room goes to the rows in order, up to the most a page gives.
 */
export function budgetMatches(rows: readonly MatchRow[]): RankedMatch[] {
  let spare = MEMORY_QUERY_MAX_MATCHES - rows.length
  const matches: RankedMatch[] = []
  for (const { page, lines, short } of rows) {
    const { via, from, scope } = page
    const wanted = Math.min(lines.length, MEMORY_QUERY_PAGE_MATCHES) - 1
    const extra = short ? 0 : Math.min(spare, wanted)
    spare -= extra
    for (const line of lines.slice(0, 1 + extra)) {
      matches.push({ ...line, via, ...(from ? { from } : {}), scope })
    }
  }
  return matches
}

/**
 * A page that owes a word to a form stands, among those that lack a word, under every page that
 * holds more of the words as typed: its key is brought just below the lowest of theirs, after kind
 * and links have had their say. The pages so brought down keep their order.
 */
function underTyped(rows: readonly { row: Placed; hits: Found }[]): void {
  if (!rows.some(({ hits }) => hits.byForm)) return
  const levels = new Map<number, { row: Placed; hits: Found }[]>()
  for (const each of rows) {
    const typed = each.hits.typed ?? 0
    const level = levels.get(typed)
    if (level) level.push(each)
    else levels.set(typed, [each])
  }
  let lowest = Infinity
  for (const typed of [...levels.keys()].sort((a, b) => b - a)) {
    for (const { row, hits } of levels.get(typed)!) {
      if (!hits.byForm || row.key < lowest) continue
      row.key = lowest * (1 - 1e-9 / (1 + row.key))
      row.score = Number(row.key.toFixed(4))
    }
    for (const { row } of levels.get(typed)!) lowest = Math.min(lowest, row.key)
  }
}

export function rankList(input: RankInput): RankedList {
  const exact = new Set(input.hits.filter((h) => isExact(input.query, h)).map((h) => h.page))
  // A page's group is asked once, not at every comparison.
  const keyed = input.hits.map((hits) => ({
    hits,
    group: pageGroup(hits, exact.has(hits.page), !!input.ended?.(hits.page))
  }))
  keyed.sort(
    (a, b) => a.group - b.group || b.hits.weight - a.hits.weight || byText(a.hits.page, b.hits.page)
  )
  const lexical = keyed.map(({ hits }) => hits)
  const found = new Map(lexical.map((hits, at) => [hits.page, { hits, rank: at + 1 }]))
  const linked =
    input.graph && input.index
      ? linkedPages(
          lexical,
          input.index,
          input.searched ?? ((page) => input.contentOf(page) !== undefined)
        )
      : new Map<string, Linked>()

  const score = (page: string, kind: string): number => {
    const lex = found.get(page)?.rank
    const link = linked.get(page)?.rank
    const sum = (lex ? 1 / (RRF_K + lex) : 0) + (link ? 1 / (RRF_K + link) : 0)
    return Number(((TIERS[kind] ?? OTHER_TIER) * sum).toFixed(4))
  }

  // What orders the pages. A row is made only for a page the answer keeps.
  const weighed: { row: Placed; hits: Found }[] = []
  const all: Placed[] = keyed.map(({ hits, group }) => {
    const { page, kind } = hits
    // Pages that lack a word hold anything from one word of the query to all of them.
    if (exact.has(page) || hits.asWritten || !lacks(hits)) {
      const fused = score(page, kind)
      return { page, via: 'hit', group, key: fused, score: fused }
    }
    const key =
      hits.weight * restFactor(kind, linked.has(page), !!input.ended?.(page), !!input.cold?.(page))
    const row: Placed = { page, via: 'hit', group: 1, key, score: Number(key.toFixed(4)) }
    weighed.push({ row, hits })
    return row
  })
  underTyped(weighed)
  const claim = (page: string): number => {
    const hits = found.get(page)?.hits
    if (!hits) return 0
    return exact.has(page) ? -3 : hits.asWritten ? group(hits) : 0
  }
  for (const [page, { from }] of linked) {
    const entry = input.index?.pages[page]
    if (found.has(page) || !entry) continue
    // A page with only some of the words brings no neighbour in ahead of a page with words, even
    // one that a page with them all reaches too.
    const group = from.some((seed) => lacks(found.get(seed)!.hits)) ? LINK_LAST : 0
    const fused = score(page, entry.kind)
    all.push({ page, via: 'link', from, group, key: fused, score: fused })
  }
  all.sort((a, b) => a.group - b.group || b.key - a.key || byText(a.page, b.page))
  const successor = replacing(claim, (page) => found.has(page), input.successorOf)
  // An ended decision is half a step down its group, and still of it.
  const standingOf = ({ via, group }: Placed): number =>
    via === 'hit' ? Math.floor(group) : group === 0 ? LINKED : WORDLESS
  // A replaced page whose successor matches less would bring it up past a cold one.
  const drags = (row: Placed): boolean => {
    const seen = new Set([row.page])
    for (let next = successor(row.page); next && !seen.has(next); next = successor(next)) {
      seen.add(next)
      if (standingOf(all.find((other) => other.page === next)!) > standingOf(row)) return true
    }
    return false
  }
  const placed = coldLast(all, standingOf, (row) => !!input.cold?.(row.page), drags)
  // After the cold ones sank: a replaced page follows its successor wherever that went.
  const ordered = afterSuccessors(placed, (row) => row.page, successor)

  const rowOf = ({ page, via, from, score }: Placed): RankedPage => {
    if (via === 'hit') {
      const { title, kind, lines, missing } = found.get(page)!.hits
      return {
        page,
        title: clipTitle(title),
        kind,
        scope: scopeOf(page),
        via,
        hits: lines.length,
        score,
        ...(missing ? { missing } : {})
      }
    }
    const { title, kind } = input.index!.pages[page]
    const missing = input.missingOf?.(page) ?? []
    return {
      page,
      title: clipTitle(title),
      kind,
      scope: scopeOf(page),
      via,
      from,
      hits: 0,
      score,
      ...(missing.length ? { missing } : {})
    }
  }
  const pages = keepPages(ordered, lexical.length, input.limit ?? QUERY_LIMIT_DEFAULT).map(rowOf)

  return {
    pages,
    rowOf: (page) => rowOf(all.find((row) => row.page === page)!),
    hits: lexical,
    hitOf: (page) => found.get(page)?.hits,
    claim,
    linesOf: ({ page, via }) =>
      via === 'link'
        ? [titleMatch(page, input.contentOf(page) ?? '', input.index!.pages[page])]
        : found.get(page)!.hits.matches
  }
}

export function rankMemoryQuery(input: RankInput): RankedAnswer {
  const { pages, hits, linesOf } = rankList(input)
  // While a page holds every word, a page with only some gets one line. This asks the whole page,
  // not its best passage: a long page with every word spread out keeps its lines, which is where
  // the answer often is.
  const whole = pages.some((page) => page.via === 'hit' && !page.missing)
  const matches = budgetMatches(
    pages.map((page) => ({ page, lines: linesOf(page), short: whole && !!page.missing }))
  )
  const returned = matches.filter((match) => match.via === 'hit').length
  let total = 0
  for (const found of hits) total += found.lines.length

  return { pages, matches, truncated: returned < total }
}
