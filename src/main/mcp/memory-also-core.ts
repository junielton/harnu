/**
 * Memory chapter 6, search spec S-4 — `memory_query` with `also`, pure (ADR-0001: no `fs`, no
 * clock): which further phrasings count, and how the ranked list of each and of the query become
 * one answer. Every list is made as a query's is, over the same read of the memory.
 */

import {
  afterSuccessors,
  budgetMatches,
  coldLast,
  isFullMatch,
  LINKED,
  replacing,
  REST,
  RRF_K,
  type RankedAnswer,
  type RankedList,
  type RankedPage
} from './memory-rank-core'

export const ALSO_MAX = 5
export const ALSO_MAX_CHARS = 200
/** Takes the match groups of a phrasing below every one of the query's, and each stretch apart. */
const PHRASED = 10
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
  // Counted composed: a decomposed accented letter is one character, not two.
  const length = (phrasing: string): number => phrasing.normalize('NFC').length
  const long = kept.find((phrasing) => length(phrasing) > ALSO_MAX_CHARS)
  if (long) {
    return {
      ok: false,
      detail: `A phrasing of \`also\` has at most ${ALSO_MAX_CHARS} characters and one has ${length(long)}: shorten it to its key words.`
    }
  }
  return { ok: true, also: kept }
}

/** A page of the merge: its row in each list that holds it, in the lists' order. */
interface Held {
  in: { list: RankedList; row: RankedPage }[]
  ranks: number[]
}

/** Reciprocal rank fusion, summed from the best rank on, so equal ranks give equal sums. */
const fused = (ranks: number[]): number =>
  [...ranks].sort((a, b) => a - b).reduce((sum, rank) => sum + 1 / (RRF_K + rank), 0)

/**
 * One answer from the list of the query and those of its phrasings, each made without the successor
 * step: that is taken once, here, so it moves no page but a successor. The query's full matches lead,
 * at most {@link LEADS_MAX} and never every place of a `limit` above 1 while that would cut a
 * phrasing's best page; every other page follows by the best place any list gives it, so the first page of
 * each list stays near the top, and among equals by its ranks in all of them. The only page with
 * every word of the query takes the last place when nothing else gave it one, or the place after its
 * successor when that is listed. A row's fields are
 * those of the first list that holds the page, its `missing` the words of the query.
 */
export function mergeRanked(
  lists: readonly RankedList[],
  limit: number,
  /** The words of the query nowhere on a page. */
  missingOf: (page: string) => string[],
  /** The page that replaced a page's decision: it comes up to stand before that page. */
  successorOf?: (page: string) => string | undefined
): RankedAnswer {
  const [own] = lists
  const successor = replacing(
    own.claim,
    (page) => lists.some((list) => list.hitOf(page) !== undefined),
    successorOf
  )
  // In the order the lists first name a page, which is how a tie is settled.
  const held = new Map<string, Held>()
  for (const list of lists) {
    list.pages.forEach((row) => {
      let page = held.get(row.page)
      if (!page) held.set(row.page, (page = { in: [], ranks: [] }))
      page.in.push({ list, row })
      // The place before the cold rule: that rule is applied once, to the merged pages.
      page.ranks.push(list.placeOf(row.page))
    })
  }
  // A page below every list can be held too, with no rank of its own.
  const hold = (page: string): void => {
    if (held.has(page)) return
    const found = lists.filter((list) => list.hitOf(page) !== undefined)
    held.set(page, { in: found.map((list) => ({ list, row: list.rowOf(page) })), ranks: [] })
  }
  // A successor below every list only comes up. The walk takes what it adds, so a chain comes whole.
  for (const [page] of held) {
    const next = successor(page)
    if (next !== undefined) hold(next)
  }
  const full = new Set(
    own.pages
      .filter(
        // A title or path the query names leads, whatever words the page holds.
        (row) => row.via === 'hit' && (own.claim(row.page) < 0 || isFullMatch(own.hitOf(row.page)!))
      )
      .map((row) => row.page)
      // As the query ranks them before the cold rule, which is applied once, to the merged pages.
      .sort((a, b) => own.placeOf(a) - own.placeOf(b))
  )
  const sums = new Map([...held].map(([page, { ranks }]) => [page, fused(ranks)]))
  const best = new Map([...held].map(([page, { ranks }]) => [page, Math.min(...ranks)]))
  const sorted = [...held.keys()].sort(
    (a, b) => best.get(a)! - best.get(b)! || sums.get(b)! - sums.get(a)!
  )
  const up = (pages: string[]): string[] => afterSuccessors(pages, (page) => page, successor)
  // The first full matches lead, with what comes up before them: a pair counts as two of them.
  const stepped = up([...full, ...sorted.filter((page) => !full.has(page))])
  let end = 0
  for (let at = 0; at < stepped.length && end < LEADS_MAX; at++) {
    if (full.has(stepped[at])) end = at + 1
  }
  let first = stepped.slice(0, end)
  let brought: string | undefined
  // The leads leave one place to a phrasing's best page when the limit would cut it. At a limit of 1
  // the first page stands alone.
  if (limit > 1 && first.length >= limit) {
    const shown = new Set(first.slice(0, limit))
    const opens = new Set(lists.slice(1).map((list) => list.pages[0]?.page))
    brought = sorted.find((page) => opens.has(page) && !shown.has(page))
    if (brought !== undefined) first = [...first.slice(0, limit - 1), brought]
  }
  const merged = [...first, ...sorted.filter((page) => !first.includes(page))]
  // A page the query does not find is grouped by the phrasing that holds it best, and only with
  // those that stand with it: no page of the query in between but a cold full match, so that a
  // phrasing's coldness pushes no other page of the query down.
  const stretch = new Map<string, number>()
  let passed = 0
  for (const page of merged) {
    if (!own.hitOf(page)) stretch.set(page, passed)
    else if (!own.cold(page) || own.standing(page) === REST) passed++
  }
  const standing = (page: string): number => {
    if (own.hitOf(page)) return own.standing(page)
    const best = Math.min(...lists.map((list) => list.standing(page)))
    if (best >= LINKED || best === REST) return best
    return best - PHRASED * (stretch.get(page)! + 1)
  }
  // Cold pages behind those of their group, so a fresh full match leads before a cold one.
  const placed = coldLast(merged, standing, own.cold)
  let ordered = up([...placed]).slice(0, limit)
  // Fresh matches that came up do not take the place left to a phrasing.
  if (brought !== undefined && !ordered.includes(brought)) {
    ordered = [...ordered.slice(0, limit - 1), brought]
  }
  // The leading pages, as the cold rule left them.
  const leading = new Set(placed.slice(0, first.length))
  if (brought !== undefined) leading.add(brought)

  // The only page with all the words of the query has a place, never in a leading page's or in the
  // one left to a phrasing. It goes right after what replaced it, which stays where it is: only a
  // successor that the limit cut comes along, directly before it.
  const complete = own.hits.filter((hit) => !hit.missing?.length)
  const only = complete.length === 1 ? complete[0].page : undefined
  if (only !== undefined && limit > 1 && !ordered.includes(only)) {
    const next = successor(only)
    const block = next === undefined ? [only] : [next, only]
    block.forEach(hold)
    const at = next === undefined ? -1 : ordered.indexOf(next)
    let given: string[]
    if (at >= 0 && at < limit - 1) {
      given = [...ordered.slice(0, at + 1), only, ...ordered.slice(at + 1)]
    } else {
      const others = ordered.filter((page) => !block.includes(page))
      const before = others.slice(0, limit - block.length)
      given = [...before, ...block, ...others.slice(before.length)]
    }
    if (given.slice(limit).every((page) => !leading.has(page))) {
      ordered = given.slice(0, limit)
    }
  }
  const chosen = ordered.map((page) => held.get(page)!)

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
