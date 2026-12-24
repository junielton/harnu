/**
 * U4 S-5 — `memory_query` finds by words, pure (ADR-0001: no `fs`, no clock): what a word is,
 * which words of a query count, which pages and lines hold them, and how much each page weighs.
 * `memory-rank-core` orders what this finds.
 *
 * A word is a run of Unicode letters and digits, lower case, accents folded. A word written in one
 * run with capitals (`keepPages`) is one word of a query, held by a line with it or with its parts
 * in a row; a page that writes it also has each part. An identifier joined by signs counts by its
 * parts. The query as written (the old rule) stays as one way to match, so
 * nothing the old search found is lost.
 */

import { elideLine, type MemoryFile, type MemoryMatch } from './memory-core'
import { substringMatcher, type Found, MEMORY_QUERY_PAGE_MATCHES } from './memory-rank-core'
import { COMMON_WORDS } from './memory-common-words'

/** Pages read or weighed in one stretch before the caller may give its process back. */
export const PAGES_PER_PAUSE = 64

/**
 * The most words of a query that count, one bit each in a line's mask, and the most identifiers
 * written whole that weigh: each one is looked for on every page.
 */
export const QUERY_WORDS_MAX = 32

/**
 * From this many words on, one shared word is noise: a page holding only some of them needs two.
 * When no page has two, the pages with one are listed.
 */
const TWO_WORDS_FROM = 4

/** A passage is at most this many lines in a row, under one heading. */
const PASSAGE_LINES = 8

/** BM25. */
const K1 = 1.2
const B = 0.75
/** A word of the title counts this many times more than one of the body. */
const TITLE_EXTRA = 4

/** Signs memory notes are full of that neither form nor folding changes: not worth a look. */
export const SIGNS_AS_THEY_ARE = '·–—‘’“”•←↑→↓⇒✓✗'
const NOT_ASCII = new RegExp(`[^\\p{ASCII}${SIGNS_AS_THEY_ARE}]+`, 'gu')
/** The accents of Latin, Greek and Cyrillic. Other marks (a voicing mark, a vowel sign) stay. */
const ACCENTS = /[\u0300-\u036f]+/g
const folded = new Map<string, string>()

/** Accents folded and both Unicode forms made one; the case stays, for the parts of `keepPages`. */
function fold(text: string): string {
  return text.replace(NOT_ASCII, (run) => {
    let known = folded.get(run)
    if (known === undefined) {
      known = run.normalize('NFKD').replace(ACCENTS, '').normalize('NFC')
      if (run.length <= 8 && folded.size < 10_000) folded.set(run, known)
    }
    return known
  })
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u
const MARK = /\p{M}/u
/** What a character is to a word: a letter or digit, a mark on the one before it, or neither. */
const BASE = 1
const ON_A_BASE = 2
const APART = 3
/** By code unit; 0 is not asked yet. */
const classes = new Uint8Array(65_536)

function classify(char: string): number {
  return LETTER_OR_DIGIT.test(char) ? BASE : MARK.test(char) ? ON_A_BASE : APART
}

/** The most marks one letter holds. No writing stacks as many; past it, a mark is no word's. */
const MARKS_MAX = 30

/** By code point, so a pair is one character: an astral letter is a letter, an emoji is not. */
function classOf(point: number): number {
  if (point > 0xffff) return classify(String.fromCodePoint(point))
  return (classes[point] ||= classify(String.fromCharCode(point)))
}

/**
 * Whether the character ending at `end` is part of a word: a mark is what it sits on. The walk back
 * over marks is bounded, or a long run of them is walked once per match.
 */
function wordBefore(text: string, end: number): boolean {
  for (let i = end - 1, marks = 0; i >= 0 && marks <= MARKS_MAX; i--, marks++) {
    let point = text.charCodeAt(i)
    if (point >= 0xdc00 && point <= 0xdfff && i > 0 && text.codePointAt(i - 1)! > 0xffff) {
      point = text.codePointAt(--i)!
    }
    const kind = classOf(point)
    if (kind !== ON_A_BASE) return kind === BASE
  }
  return false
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
    let code = i < lower.length ? lower.charCodeAt(i) : 0
    let width = 1
    if (code >= 0xd800 && code <= 0xdbff) {
      code = lower.codePointAt(i)!
      if (code > 0xffff) width = 2
    }
    const kind = i < lower.length ? classOf(code) : APART
    // A mark goes on with a word and never starts one.
    if (kind === BASE || (kind === ON_A_BASE && start >= 0)) {
      if (start < 0) start = i
      i += width - 1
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
    i += width - 1
  }
}

interface QueryWords {
  /** The words that count, folded, each once. */
  keys: string[]
  /** The same words as the query wrote them, lower case. */
  shown: string[]
  /** For a word written in one run with capitals, its parts: a line with them in a row holds it. */
  parts: (string[] | undefined)[]
  /** Identifiers written whole (`electron-vite`, `keeppages`): they weigh, and are not counted. */
  wholes: string[]
}

const IDENTIFIER = /[\p{L}\p{M}\p{N}]+(?:[-_./\\:]+[\p{L}\p{M}\p{N}]+)*/gu
const JOINERS = /[-_./\\:]+/
const CONTRACTION = /(?<=\p{L})['’](?:s|t|re|ve|ll|d|m)(?!\p{L})/giu

interface Word {
  key: string
  shown: string
  parts?: string[]
}

/** The words of one run of letters and digits: one, however capitals cut it. */
function runWords(run: string): Word[] {
  const cased = fold(run)
  const lower = cased.toLowerCase()
  const cut: { at: number; key: string; parts?: string[] }[] = []
  scanWords(cased, lower, (start, end, whole) => {
    const key = lower.slice(start, end)
    if (!whole) return void cut.push({ at: start, key })
    const first = cut.findIndex((word) => word.at >= start)
    const parts = cut.splice(first).map((word) => word.key)
    cut.push({ at: start, key, parts })
  })
  // As the query wrote it, accents and all; a run the folding cut in two shows its folded pieces.
  const written = run.replaceAll('İ', 'i').toLowerCase()
  return cut.map(({ key, parts }) => ({ key, shown: cut.length === 1 ? written : key, parts }))
}

/** `asking`: words that also do not count, unless no other word of the query does. */
export function queryWords(query: string, asking?: ReadonlySet<string>): QueryWords {
  const words = new Map<string, Word>()
  const wholes = new Set<string>()
  for (const [chunk] of query.normalize('NFC').replace(CONTRACTION, '').matchAll(IDENTIFIER)) {
    const runs = chunk.split(JOINERS).flatMap(runWords)
    if (runs.length > 1 && JOINERS.test(chunk)) wholes.add(fold(chunk).toLowerCase())
    for (const word of runs) {
      // A lone letter inside an identifier (`e.g`) is no word of its own.
      if (runs.length > 1 && /^\p{L}$/u.test(word.key)) continue
      const known = words.get(word.key)
      if (!known) words.set(word.key, word)
      // `github GitHub`: the capitals of either spelling give the parts.
      else known.parts ??= word.parts
    }
  }
  const all = [...words.keys()]
  let counted = all.filter((key) => !COMMON_WORDS.has(key))
  if (asking) {
    const about = counted.filter((key) => !asking.has(key))
    if (about.length) counted = about
  }
  const keys = (counted.length ? counted : all).slice(0, QUERY_WORDS_MAX)
  return {
    keys,
    shown: keys.map((key) => words.get(key)!.shown),
    parts: keys.map((key) => words.get(key)!.parts),
    wholes: [...wholes].slice(0, QUERY_WORDS_MAX)
  }
}

/** How many times `whole` stands in `text` with no letter or digit at either side. */
function countWhole(text: string, whole: string): number {
  let count = 0
  for (let at = text.indexOf(whole); at >= 0; at = text.indexOf(whole, at + 1)) {
    const end = at + whole.length
    if (wordBefore(text, at)) continue
    if (end < text.length && classOf(text.codePointAt(end)!) !== APART) continue
    count++
  }
  return count
}

function bits(mask: number): number {
  let count = 0
  for (let rest = mask; rest; rest &= rest - 1) count++
  return count
}

/** The most words one passage holds. `lines` is in line order, `headings` too. */
function bestPassage(lines: Map<number, number>, headings: readonly number[]): number {
  const held = [...lines]
  let best = 0
  let next = 0
  for (let i = 0; i < held.length; i++) {
    const [first] = held[i]
    while (next < headings.length && headings[next] <= first) next++
    const end = Math.min(first + PASSAGE_LINES, headings[next] ?? Infinity)
    let mask = 0
    for (let j = i; j < held.length && held[j][0] < end; j++) mask |= held[j][1]
    best = Math.max(best, bits(mask))
  }
  return best
}

/** What one page holds of the query. */
interface Scan {
  page: string
  content: string
  /** The page's characters, for BM25's length. */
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
  /** Look at one page. Every page searched must pass here: BM25 counts them all. */
  read: (file: MemoryFile) => void
  /**
   * The pages that hold something of the query, once every page has been read. `pause` is awaited
   * after every {@link PAGES_PER_PAUSE} of them, so a caller can give its process back.
   */
  found: (
    entryOf: (page: string, content: string) => Outline,
    pause: () => Promise<unknown>
  ) => Promise<PageFound[]>
  /** The words of the query nowhere on a searched page, as the query wrote them. */
  missingOf: (page: string) => string[]
}

/** What a page says of itself: its title, and the line of each heading that starts a section. */
export interface Outline {
  title: string
  headings: readonly number[]
}

export function wordSearch(query: string, asking?: ReadonlySet<string>): WordSearch {
  const { keys, shown, parts, wholes } = queryWords(query, asking)
  const terms = new Map(keys.map((key, at) => [key, at]))
  // The words written with capitals, which a line also holds by their parts in a row.
  const split = parts.flatMap((of, at) => (of ? [{ at, of }] : []))
  const pieces = split.flatMap(({ of }) => of)
  const longest = split.reduce((most, { of }) => Math.max(most, of.length), 0)
  // A word of the page is cut out and looked up only when a query word or part starts as it does.
  const starts = new Set([...keys, ...pieces].map((word) => word.charCodeAt(0)))
  const substring = substringMatcher(query)
  const needle = query.trim().toLowerCase()
  const scans: Scan[] = []
  /** Which words each of those pages holds. */
  const heldBy = new Map<string, number>()
  const missingIn = (held: number): string[] => shown.filter((_, at) => !(held & (1 << at)))
  const df = new Array<number>(keys.length + wholes.length).fill(0)
  let pages = 0
  let totalLength = 0

  /** Count the words of `text` into `count`, and give each line that holds some its mask. */
  const tally = (
    cased: string,
    lower: string,
    count: number[],
    lines: Map<number, number>
  ): void => {
    let line = 1
    /** The last words of this line, as many as the longest run of parts. */
    const recent: string[] = []
    /** The split words whose parts stood in a row on this line. */
    let inRow = 0
    const hold = (at: number): void => {
      count[at]++
      lines.set(line, (lines.get(line) ?? 0) | (1 << at))
    }
    // Once a line, however often its parts stand there, and not again when it also writes it joined.
    const close = (): void => {
      for (const { at } of split) {
        if (inRow & (1 << at) && !((lines.get(line) ?? 0) & (1 << at))) hold(at)
      }
      inRow = 0
    }
    const follow = (word: string): void => {
      recent.push(word)
      if (recent.length > longest) recent.shift()
      for (const { at, of } of split) {
        const from = recent.length - of.length
        if (from >= 0 && word === of[of.length - 1] && of.every((p, i) => recent[from + i] === p)) {
          inRow |= 1 << at
        }
      }
    }
    scanWords(
      cased,
      lower,
      (start, end, whole) => {
        // A word that starts as no part does still ends a row.
        if (!starts.has(lower.charCodeAt(start))) {
          if (!whole) recent.length = 0
          return
        }
        const word = lower.slice(start, end)
        if (longest && !whole) follow(word)
        const at = terms.get(word)
        if (at !== undefined) hold(at)
      },
      () => {
        if (inRow) close()
        recent.length = 0
        line++
      }
    )
    if (inRow) close()
  }

  const read = (file: MemoryFile): void => {
    const cased = fold(file.content)
    const lower = cased.toLowerCase()
    const scan: Scan = {
      page: file.page,
      content: file.content,
      length: cased.length,
      count: new Array<number>(df.length).fill(0),
      held: 0,
      lines: new Map(),
      asWritten: substring(file)?.lines ?? []
    }
    // A page that holds no word of the query, even inside a longer one, is not cut into words.
    const holds = (word: string): boolean => lower.includes(word)
    const has = (word: string, at: number): boolean => holds(word) || !!parts[at]?.every(holds)
    if (!keys.some(has) && !wholes.some(holds)) {
      count(scan)
      return
    }
    tally(cased, lower, scan.count, scan.lines)
    for (const mask of scan.lines.values()) scan.held |= mask
    wholes.forEach((whole, at) => {
      scan.count[keys.length + at] = countWhole(lower, whole)
    })
    count(scan)
  }

  /** Every page weighs in the word statistics, and those with something of the query are kept. */
  const count = (scan: Scan): void => {
    pages++
    totalLength += scan.length
    scan.count.forEach((count, at) => {
      if (count) df[at]++
    })
    if (scan.held || scan.asWritten.length) {
      scans.push(scan)
      heldBy.set(scan.page, scan.held)
    }
  }

  const weigh = (scan: Scan, title: string): number => {
    const inTitle = new Array<number>(df.length).fill(0)
    const cased = fold(title)
    const lower = cased.toLowerCase()
    tally(cased, lower, inTitle, new Map())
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

  const found: WordSearch['found'] = async (entryOf, pause) => {
    const need = keys.length >= TWO_WORDS_FROM ? 2 : 1
    // A page with the query as written holds every word, however its words are cut.
    const enough = scans.filter((scan) => scan.asWritten.length > 0 || bits(scan.held) >= need)
    const weighed = (scan: Scan): PageFound => {
      const asWritten = new Set(scan.asWritten)
      const missing = asWritten.size ? [] : missingIn(scan.held)
      // A line with the query as written holds every word.
      const holds = new Map<number, number>()
      for (const [line, mask] of scan.lines) holds.set(line, bits(mask))
      for (const line of asWritten) holds.set(line, keys.length)
      const lines = [...holds.keys()].sort((a, b) => a - b)
      const most = lines.reduce((max, line) => Math.max(max, holds.get(line)!), 0)

      const text = scan.content.split(/\r?\n/)
      const whole = scan.asWritten.some(
        (line) => countWhole(text[line - 1].toLowerCase(), needle) > 0
      )
      const matches: MemoryMatch[] = [...lines]
        .sort(
          (a, b) =>
            Number(asWritten.has(b)) - Number(asWritten.has(a)) ||
            holds.get(b)! - holds.get(a)! ||
            a - b
        )
        .slice(0, MEMORY_QUERY_PAGE_MATCHES)
        .map((line) => ({ page: scan.page, line, text: elideLine(text[line - 1].trim()) }))

      const { title, headings } = entryOf(scan.page, scan.content)
      const lacks = asWritten.size ? 0 : keys.length - bestPassage(scan.lines, headings)

      return {
        page: scan.page,
        weight: weigh(scan, title),
        lines,
        matches,
        ...(asWritten.size ? { asWritten: whole ? 'whole' : 'inside' } : {}),
        ...(missing.length ? { missing } : {}),
        ...(lacks ? { lacks } : {}),
        linkLines: lines.filter((line) => holds.get(line) === most)
      }
    }
    const pages: PageFound[] = []
    for (const scan of enough.length ? enough : scans) {
      if (pages.length && pages.length % PAGES_PER_PAUSE === 0) await pause()
      pages.push(weighed(scan))
    }
    return pages
  }

  return { read, found, missingOf: (page) => missingIn(heldBy.get(page) ?? 0) }
}
