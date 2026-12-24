/**
 * U4 S-5 — `memory_query` finds by words, pure (ADR-0001: no `fs`, no clock): what a word is,
 * which words of a query count, which pages and lines hold them, and how much each page weighs.
 * `memory-rank-core` orders what this finds.
 *
 * A word is a run of Unicode letters and digits, lower case, accents folded. An identifier is
 * found whole and in parts. The query as written (the old rule) stays as one way to match, so
 * nothing the old search found is lost.
 */

import {
  elideLine,
  type MemoryFile,
  type MemoryMatch,
  MEMORY_QUERY_MAX_MATCHES
} from './memory-core'
import { substringMatcher, type Found } from './memory-rank-core'

/** The most words of a query that count. One bit each in a line's mask. */
export const QUERY_WORDS_MAX = 32

/**
 * From this many words on, one shared word is noise: a page holding only some of them needs two,
 * or the one the memory has when it has no more.
 */
const TWO_WORDS_FROM = 4

/** BM25. */
const K1 = 1.2
const B = 0.75
/** A word of the title counts this many times more than one of the body. */
const TITLE_EXTRA = 4

/** Very common words of English and Portuguese, accents folded. */
const COMMON = new Set(
  // English
  (
    'a about after again all also am an and any are aren as at be been before being but by can ' +
    'cannot could couldn did didn do does doesn don down during each every for from had hadn has ' +
    'hasn have haven he her here his how i if in into is isn it its just may me might more most ' +
    'much must my no not of on once one only or other our out over shall she should shouldn so ' +
    'some such than that the their them then there these they this those through to too under up ' +
    'us very was wasn we were weren what when where whether which while who whom whose why will ' +
    'with won would wouldn you your ' +
    // Portuguese
    'ai ali ao aos aquela aquele aquilo aqui as ate cada com como da das de depois do dos e ela ' +
    'elas ele eles em entre era essa esse esta estao estar estava este eu foi foram ha isso isto ' +
    'ja la lhe mais mas menos meu minha muita muito na nao nas no nos nossa nosso num numa o os ' +
    'ou para pela pelas pelo pelos por porque pouco pq pra qual quais quando que quem sao se sem ' +
    'ser seu seus sim so sobre sua suas tambem te tem temos ter tinha toda todas todo todos um ' +
    'uma umas uns voce voces'
  ).split(' ')
)

const NOT_ASCII = /[^\x00-\x7f]+/g
const MARKS = /\p{M}+/gu
const folded = new Map<string, string>()

/** Accents folded and both Unicode forms made one; the case stays, for the parts of `keepPages`. */
function fold(text: string): string {
  return text.replace(NOT_ASCII, (run) => {
    let known = folded.get(run)
    if (known === undefined) {
      known = run.normalize('NFKD').replace(MARKS, '')
      if (run.length <= 8 && folded.size < 10_000) folded.set(run, known)
    }
    return known
  })
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u
/** 0 not asked yet, 1 part of a word, 2 not part of one. */
const charClass = new Uint8Array(65_536)

function inWord(code: number): boolean {
  let known = charClass[code]
  if (!known) {
    // Half of a pair (an astral letter or a sign) stays inside its word.
    const half = code >= 0xd800 && code <= 0xdfff
    known = half || LETTER_OR_DIGIT.test(String.fromCharCode(code)) ? 1 : 2
    charClass[code] = known
  }
  return known === 1
}

/**
 * Every word of `text` in order: `on(start, end, whole)`. A run written in camel case gives its
 * parts (`whole` false) and then itself (`whole` true). `line` hears every line break.
 */
function scanWords(
  cased: string,
  lower: string,
  on: (start: number, end: number, whole: boolean) => void,
  line?: () => void
): void {
  const upper = (i: number): boolean => cased.charCodeAt(i) !== lower.charCodeAt(i)
  let start = -1
  for (let i = 0; i <= lower.length; i++) {
    const code = i < lower.length ? lower.charCodeAt(i) : 0
    if (i < lower.length && inWord(code)) {
      if (start < 0) start = i
      continue
    }
    if (start >= 0) {
      let part = start
      for (let j = start + 1; j < i; j++) {
        // `keepPages` splits before P, `HTMLParser` before Pa.
        if (upper(j) && (!upper(j - 1) || (j + 1 < i && !upper(j + 1)))) {
          on(part, j, false)
          part = j
        }
      }
      on(part, i, false)
      if (part !== start) on(start, i, true)
      start = -1
    }
    if (code === 10) line?.()
  }
}

interface QueryWords {
  /** The words that count, folded, each once. */
  keys: string[]
  /** The same words as the query wrote them, lower case. */
  shown: string[]
  /** Identifiers written whole (`electron-vite`, `keeppages`): they weigh, and are not counted. */
  wholes: string[]
}

const IDENTIFIER = /[\p{L}\p{M}\p{N}]+(?:[-_./\\:]+[\p{L}\p{M}\p{N}]+)*/gu
const JOINERS = /[-_./\\:]+/
const CONTRACTION = /(?<=\p{L})['’](?:s|t|re|ve|ll|d|m)(?!\p{L})/giu

export function queryWords(query: string): QueryWords {
  const words = new Map<string, string>()
  const wholes = new Set<string>()
  for (const [chunk] of query.normalize('NFC').replace(CONTRACTION, '').matchAll(IDENTIFIER)) {
    const parts: string[] = []
    for (const run of chunk.split(JOINERS)) {
      const cased = run.normalize('NFC')
      scanWords(cased, cased.toLowerCase(), (start, end, whole) => {
        if (whole) wholes.add(fold(cased).toLowerCase())
        else parts.push(cased.slice(start, end))
      })
    }
    if (parts.length > 1 && JOINERS.test(chunk)) wholes.add(fold(chunk).toLowerCase())
    for (const part of parts) {
      // A lone letter inside an identifier (`e.g`) is no word of its own.
      if (parts.length > 1 && /^\p{L}$/u.test(part)) continue
      const key = fold(part).toLowerCase()
      if (key && !words.has(key)) words.set(key, part.toLowerCase())
    }
  }
  const all = [...words.keys()]
  const counted = all.filter((key) => !COMMON.has(key))
  const keys = (counted.length ? counted : all).slice(0, QUERY_WORDS_MAX)
  return { keys, shown: keys.map((key) => words.get(key)!), wholes: [...wholes] }
}

/** How many times `whole` stands in `text` with no letter or digit at either side. */
function countWhole(text: string, whole: string): number {
  let count = 0
  for (let at = text.indexOf(whole); at >= 0; at = text.indexOf(whole, at + 1)) {
    const end = at + whole.length
    if (at > 0 && inWord(text.charCodeAt(at - 1))) continue
    if (end < text.length && inWord(text.charCodeAt(end))) continue
    count++
  }
  return count
}

function bits(mask: number): number {
  let count = 0
  for (let rest = mask; rest; rest &= rest - 1) count++
  return count
}

/** What one page holds of the query. */
interface Scan {
  page: string
  content: string
  /** The page's words, for BM25's length. */
  length: number
  /** Occurrences of each word, then of each identifier written whole. */
  count: number[]
  /** Which words the page holds. */
  held: number
  /** The words each line holds, for the lines that hold one. */
  lines: Map<number, number>
  /** The lines where the query stands as written. */
  asWritten: number[]
}

export interface PageFound extends Found {
  page: string
}

export interface WordSearch {
  /** The words that count, as the query wrote them. */
  words: string[]
  /** Look at one page. Every page searched must pass here: BM25 counts them all. */
  read: (file: MemoryFile) => void
  /** The pages that hold something of the query, once every page has been read. */
  found: (titleOf: (page: string, content: string) => string) => PageFound[]
}

export function wordSearch(query: string): WordSearch {
  const { keys, shown, wholes } = queryWords(query)
  const terms = new Map(keys.map((key, at) => [key, at]))
  // A word of the page is cut out and looked up only when a query word starts as it does.
  const starts = new Set(keys.map((key) => key.charCodeAt(0)))
  const substring = substringMatcher(query)
  const scans: Scan[] = []
  const df = new Array<number>(keys.length + wholes.length).fill(0)
  let pages = 0
  let totalLength = 0

  const read = (file: MemoryFile): void => {
    const cased = fold(file.content)
    const lower = cased.toLowerCase()
    const scan: Scan = {
      page: file.page,
      content: file.content,
      length: 0,
      count: new Array<number>(df.length).fill(0),
      held: 0,
      lines: new Map(),
      asWritten: substring(file)?.lines ?? []
    }
    let line = 1
    scanWords(
      cased,
      lower,
      (start, end, whole) => {
        if (!whole) scan.length++
        if (!starts.has(lower.charCodeAt(start))) return
        const at = terms.get(lower.slice(start, end))
        if (at === undefined) return
        scan.count[at]++
        scan.held |= 1 << at
        scan.lines.set(line, (scan.lines.get(line) ?? 0) | (1 << at))
      },
      () => line++
    )
    wholes.forEach((whole, at) => {
      scan.count[keys.length + at] = countWhole(lower, whole)
    })
    pages++
    totalLength += scan.length
    scan.count.forEach((count, at) => {
      if (count) df[at]++
    })
    if (scan.held || scan.asWritten.length) scans.push(scan)
  }

  const weigh = (scan: Scan, title: string): number => {
    const inTitle = new Array<number>(df.length).fill(0)
    const cased = fold(title)
    const lower = cased.toLowerCase()
    scanWords(cased, lower, (start, end) => {
      const at = terms.get(lower.slice(start, end))
      if (at !== undefined) inTitle[at]++
    })
    wholes.forEach((whole, at) => {
      inTitle[keys.length + at] = countWhole(lower, whole)
    })
    const norm = K1 * (1 - B + (B * scan.length) / (totalLength / pages || 1))
    let weight = 0
    scan.count.forEach((count, at) => {
      if (!count) return
      const tf = count + TITLE_EXTRA * inTitle[at]
      const idf = Math.log(1 + (pages - df[at] + 0.5) / (df[at] + 0.5))
      weight += (idf * tf * (K1 + 1)) / (tf + norm)
    })
    return weight
  }

  const found = (titleOf: (page: string, content: string) => string): PageFound[] => {
    // The words this memory has at all: a word nobody holds sets no page apart.
    const known = keys.filter((_, at) => df[at] > 0).length
    const need = keys.length >= TWO_WORDS_FROM ? Math.min(2, known) : 1
    // A page with the query as written holds every word, however its words are cut.
    const enough = (scan: Scan): boolean => scan.asWritten.length > 0 || bits(scan.held) >= need
    return scans.filter(enough).map((scan) => {
      const asWritten = new Set(scan.asWritten)
      const missing = asWritten.size ? [] : shown.filter((_, at) => !(scan.held & (1 << at)))
      // A line with the query as written holds every word.
      const holds = new Map<number, number>()
      for (const [line, mask] of scan.lines) holds.set(line, bits(mask))
      for (const line of asWritten) holds.set(line, keys.length)
      const lines = [...holds.keys()].sort((a, b) => a - b)
      const most = lines.reduce((max, line) => Math.max(max, holds.get(line)!), 0)

      const text = scan.content.split(/\r?\n/)
      const matches: MemoryMatch[] = [...lines]
        .sort((a, b) => holds.get(b)! - holds.get(a)! || a - b)
        .slice(0, MEMORY_QUERY_MAX_MATCHES)
        .map((line) => ({ page: scan.page, line, text: elideLine(text[line - 1].trim()) }))

      return {
        page: scan.page,
        weight: weigh(scan, titleOf(scan.page, scan.content)),
        lines,
        matches,
        asWritten: asWritten.size > 0,
        ...(missing.length
          ? { missing, group: bits(scan.held) * 2 >= known ? 1 : 2 }
          : { group: 0 }),
        linkLines: lines.filter((line) => holds.get(line) === most)
      }
    })
  }

  return { read, found, words: shown }
}
