/**
 * Memory chapter 6, search spec S-4 — `memory_query` with `also`, pure (ADR-0001: no `fs`, no
 * clock): which further phrasings count, and how the ranked list of each and of the query become
 * one answer. Every list is made as a query's is, over the same read of the memory.
 */

import {
  afterSuccessors,
  budgetMatches,
  isFullMatch,
  replacing,
  RRF_K,
  type RankedAnswer,
  type RankedList,
  type RankedPage
} from './memory-rank-core'

export const ALSO_MAX = 5
export const ALSO_MAX_CHARS = 200
/** The most full matches of the query that lead the merged pages. */
const LEADS_MAX = 3

/** Case and accents folded: two phrasings equal so are one. */
const folded = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]+/g, '')
    .toLowerCase()

export type AlsoRead = { ok: true; also: string[] } | { ok: false; detail: string }

/** The phrasings of `also` that are searched: no blank, no repeat, none that is the query. */
export function readAlso(query: string, also: unknown = []): AlsoRead {
  if (!Array.isArray(also) || !also.every((each) => typeof each === 'string')) {
    return { ok: false, detail: '`also` is a list of strings: send the phrasings as one.' }
  }
  const seen = new Set([folded(query.trim())])
  const kept: string[] = []
  for (const phrasing of also.map((each: string) => each.trim())) {
    const key = folded(phrasing)
    if (!phrasing || seen.has(key)) continue
    seen.add(key)
    kept.push(phrasing)
  }
  if (kept.length > ALSO_MAX) {
    return {
      ok: false,
      detail: `\`also\` takes at most ${ALSO_MAX} phrasings and got ${kept.length}: send the ${ALSO_MAX} that differ most.`
    }
  }
  const long = kept.find((phrasing) => phrasing.length > ALSO_MAX_CHARS)
  if (long) {
    return {
      ok: false,
      detail: `A phrasing of \`also\` has at most ${ALSO_MAX_CHARS} characters and one has ${long.length}: shorten it to its key words.`
    }
  }
  return { ok: true, also: kept }
}

/** A page some list holds: its row in each such list, in the lists' order. */
interface Held {
  in: { list: RankedList; row: RankedPage }[]
  ranks: number[]
}

/** Reciprocal rank fusion, summed from the best rank on, so equal ranks give equal sums. */
const fused = (ranks: number[]): number =>
  [...ranks].sort((a, b) => a - b).reduce((sum, rank) => sum + 1 / (RRF_K + rank), 0)

/**
 * One answer from the list of the query and those of its phrasings. The query's full matches lead,
 * at most {@link LEADS_MAX}; every other page follows by the best place any list gives it, so the
 * first page of each list stays near the top, and among equals by its ranks in all of them. A row's
 * fields are those of the first list that holds the page, its `missing` the words of the query.
 */
export function mergeRanked(
  lists: readonly RankedList[],
  limit: number,
  /** The words of the query nowhere on a page. */
  missingOf: (page: string) => string[],
  /** The page that replaced a page's decision: no page comes before the one that replaced it. */
  successorOf?: (page: string) => string | undefined
): RankedAnswer {
  const [own] = lists
  // In the order the lists first name a page, which is how a tie is settled.
  const held = new Map<string, Held>()
  for (const list of lists) {
    list.pages.forEach((row, at) => {
      let page = held.get(row.page)
      if (!page) held.set(row.page, (page = { in: [], ranks: [] }))
      page.in.push({ list, row })
      page.ranks.push(at + 1)
    })
  }
  const leads = own.pages
    .filter(
      // A title or path the query names leads, whatever words the page holds.
      (row) => row.via === 'hit' && (own.claim(row.page) < 0 || isFullMatch(own.hitOf(row.page)!))
    )
    .slice(0, LEADS_MAX)
    .map((row) => row.page)
  const sums = new Map([...held].map(([page, { ranks }]) => [page, fused(ranks)]))
  const best = new Map([...held].map(([page, { ranks }]) => [page, Math.min(...ranks)]))
  const rest = [...held.keys()]
    .filter((page) => !leads.includes(page))
    .sort((a, b) => best.get(a)! - best.get(b)! || sums.get(b)! - sums.get(a)!)
  const chosen = afterSuccessors(
    [...leads, ...rest],
    (page) => page,
    replacing(own.claim, successorOf)
  )
    .slice(0, limit)
    .map((page) => held.get(page)!)

  const whole = chosen.some((page) => page.in.some(({ row }) => row.via === 'hit' && !row.missing))
  const rows = chosen.map((page) => {
    const { missing: _, ...first } = page.in[0].row
    const hit = own.hitOf(first.page)
    const missing = hit ? (hit.missing ?? []) : missingOf(first.page)
    // Each list's best line, then each list's second, none twice.
    const each = page.in.map(({ list, row }) => list.linesOf(row))
    const lines = new Map<number, (typeof each)[number][number]>()
    for (let at = 0; at < Math.max(...each.map((of) => of.length)); at++) {
      for (const of of each) if (of[at] && !lines.has(of[at].line)) lines.set(of[at].line, of[at])
    }
    return {
      page: { ...first, ...(missing.length ? { missing } : {}) },
      lines: [...lines.values()],
      short: whole && page.in.every(({ row }) => row.via === 'link' || !!row.missing)
    }
  })
  const matches = budgetMatches(rows)

  // A line some list found is left out: its page is, or the budget cut it.
  const shown = new Map(rows.map(({ page }) => [page.page, new Set<number>()]))
  for (const match of matches) shown.get(match.page)!.add(match.line)
  const truncated = lists.some((list) => {
    for (const hit of list.hits) {
      const lines = shown.get(hit.page)
      if (!lines || hit.lines.some((line) => !lines.has(line))) return true
    }
    return false
  })

  return { pages: rows.map((row) => row.page), matches, truncated }
}
