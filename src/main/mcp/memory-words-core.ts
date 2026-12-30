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
 *
 * A page is cut into words once, into a {@link KeptPage}: a search looks words up in it.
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
 * parts (`whole` false) and then itself (`whole` true). `line` hears every line break, `run`
 * every run of letters and digits.
 */
function scanWords(
  cased: string,
  lower: string,
  on: (start: number, end: number, whole: boolean) => void,
  line?: () => void,
  run?: (start: number, end: number) => void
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
      run?.(start, i)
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

const JOINER = /[-_./\\:]/
/** Signs that join the parts of an identifier, then any mark the next part starts with. */
const BETWEEN = /[-_./\\:]+\p{M}*/uy

/** Whether nothing but joining signs stands from `from` to `to`. */
function joinsAt(text: string, from: number, to: number): boolean {
  // Most gaps are a space: no regex for them.
  if (!JOINER.test(text[from])) return false
  if (to === from + 1) return true
  BETWEEN.lastIndex = from
  return BETWEEN.test(text) && BETWEEN.lastIndex === to
}

/** Fed every run of `text` in order, gives the identifiers joined by signs. */
function joiner(text: string): { run: (start: number, end: number) => void; all: () => string[] } {
  const found: string[] = []
  // The identifier at hand: where it starts, where its last run ends, and whether it has two.
  let from = 0
  let to = -1
  let runs = 0
  const close = (): void => {
    if (runs > 1) found.push(text.slice(from, to))
  }
  return {
    run: (start, end) => {
      if (to >= 0 && joinsAt(text, to, start)) runs++
      else {
        close()
        from = start
        runs = 1
      }
      to = end
    },
    all: () => {
      close()
      runs = 0
      return found
    }
  }
}

/** The identifiers joined by signs of a text no folding changes. */
function joinedIn(text: string): string[] {
  const joined = joiner(text)
  scanWords(text, text, () => {}, undefined, joined.run)
  return joined.all()
}

/**
 * The words of `cased` and where each stands. A value is the word's place among the page's words and
 * parts, times two, plus one for a word written whole over its parts (it takes the last one's place).
 * `lineFirst` is the first place of each line, `joined` the identifiers joined by signs. With
 * `starts`, only the words that start so are collected, and no identifier is: all that one query
 * asks of a page read once.
 */
function wordsOf(
  cased: string,
  lower: string,
  starts?: ReadonlySet<number>
): { words: Map<string, number[]>; lineFirst: number[]; places: number; joined: string[] } {
  const words = new Map<string, number[]>()
  const lineFirst = [0]
  let places = 0
  const joined = joiner(lower)
  scanWords(
    cased,
    lower,
    (start, end, whole) => {
      const value = whole ? (places - 1) * 2 + 1 : places++ * 2
      if (starts && !starts.has(lower.charCodeAt(start))) return
      const word = lower.slice(start, end)
      const values = words.get(word)
      if (values) values.push(value)
      else words.set(word, [value])
    },
    () => lineFirst.push(places),
    starts ? undefined : joined.run
  )
  return { words, lineFirst, places, joined: joined.all() }
}

/**
 * One page cut into words: all a search needs of it. {@link data} holds, one after the other:
 *
 * - the page as written, lower case, UTF-8;
 * - where an ASCII capital stood;
 * - for each line, where its text starts and the place of its first word;
 * - the identifiers joined by signs, accents folded, one per line, when folding changes them: else
 *   they are looked for in the text itself;
 * - for each word, accents folded: `FF word FE places`, the places as differences.
 *
 * `FF` and `FE` stand in no UTF-8 text and in no place, so a word is found by one native search.
 */
export interface KeptPage {
  data: Buffer
  /** Where the text ends, then the capitals, the lines and the identifiers. */
  textEnd: number
  capsEnd: number
  linesEnd: number
  joinedEnd: number
  /** The bytes of one number in the capitals and the lines. */
  wide: 2 | 4
  /** The page's characters once folded, for BM25's length. */
  length: number
  /** The identifiers are kept apart, as folding changes them. */
  refolded: boolean
  /** The other characters lower-casing changed: their byte, its length there, and as written. */
  odd?: [at: number, size: number, written: string][]
}

/** The bytes one kept page takes, without what an object costs. */
export function keptBytes(kept: KeptPage): number {
  return kept.data.length + (kept.odd?.length ?? 0) * 32
}

const WORD_OPENS = 0xff
const WORD_CLOSES = 0xfe
/** A place is written in base 126, so no byte of it reaches {@link WORD_CLOSES}. */
const PLACE_BASE = 126
const NEWLINE = 10
const RETURN = 13
/**
 * A written-whole identifier the kept ones hold as the page does: no other sign, and no part that
 * starts with a mark.
 */
const ONLY_JOINED = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[-_./\\:]+[\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*$/u

/**
 * A word in UTF-8, but half a pair as its own three bytes: the split of a capital written as a pair
 * gives such words, and UTF-8 would make them all one.
 */
function wordBytes(word: string): Buffer {
  if (!/\p{Cs}/u.test(word)) return Buffer.from(word)
  return Buffer.concat(
    Array.from(word, (char) => {
      const point = char.codePointAt(0)!
      return point < 0xd800 || point > 0xdfff
        ? Buffer.from(char)
        : Buffer.of(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 63), 0x80 | (point & 63))
    })
  )
}

const utf8Size = (point: number): number =>
  point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4

/** Where the written text differs from its lower case. */
function capitalsOf(content: string, lower: string): { caps: number[]; odd: KeptPage['odd'] } {
  const caps: number[] = []
  const odd: NonNullable<KeptPage['odd']> = []
  for (let i = 0, j = 0, byte = 0; i < content.length;) {
    const code = content.charCodeAt(i)
    if (code < 0x80) {
      if (code >= 65 && code <= 90) caps.push(byte)
      i++
      j++
      byte++
      continue
    }
    const point = content.codePointAt(i)!
    const units = point > 0xffff ? 2 : 1
    // `İ` alone lower-cases into one unit more than it was.
    const lowered = point === 0x130 ? 2 : units
    let size = 0
    for (let at = j; at < j + lowered;) {
      const low = lower.codePointAt(at)!
      size += utf8Size(low)
      at += low > 0xffff ? 2 : 1
    }
    // Half a pair has no UTF-8 of its own, so it is kept as it was.
    if ((point >= 0xd800 && point <= 0xdfff) || !lower.startsWith(content.slice(i, i + units), j)) {
      odd.push([byte, size, content.slice(i, i + units)])
    }
    i += units
    j += lowered
    byte += size
  }
  return { caps, odd: odd.length ? odd : undefined }
}

/** `content` cut into words, to be kept and searched as often as asked. */
export function cutPage(content: string): KeptPage {
  const cased = fold(content)
  return cut(content, cased, cased.toLowerCase())
}

/** {@link cutPage} of a page already folded. */
function cut(content: string, cased: string, lower: string): KeptPage {
  const { words, lineFirst, places, joined: identifiers } = wordsOf(cased, lower)
  // A page folding leaves as it is was lower-cased already.
  const written = cased === content ? lower : content.toLowerCase()
  const text = Buffer.from(written)
  const { caps, odd } = capitalsOf(content, written)
  const kin = identifiers.join('\n')
  const refolded = lower !== written && kin !== joinedIn(written).join('\n')
  const joined = Buffer.from(refolded ? kin : '')
  const lineStarts = [0]
  for (let at = text.indexOf(NEWLINE); at >= 0; at = text.indexOf(NEWLINE, at + 1)) {
    lineStarts.push(at + 1)
  }

  const entries: number[] = []
  const names: Buffer[] = []
  let namesSize = 0
  for (const [word, values] of words) {
    const name = wordBytes(word)
    names.push(name)
    namesSize += name.length
    let last = 0
    for (const value of values) {
      let gap = value - last
      last = value
      for (; gap >= 128; gap = Math.floor(gap / PLACE_BASE)) entries.push(128 + (gap % PLACE_BASE))
      entries.push(gap)
    }
    // Where this word's places end.
    entries.push(-1)
  }

  const wide = text.length < 0x10000 && places < 0x10000 ? 2 : 4
  const textEnd = text.length
  const capsEnd = textEnd + caps.length * wide
  const linesEnd = capsEnd + lineFirst.length * 2 * wide
  const joinedEnd = linesEnd + joined.length
  const data = Buffer.allocUnsafeSlow(joinedEnd + namesSize + words.size + entries.length)
  text.copy(data, 0)
  caps.forEach((at, i) => data.writeUIntLE(at, textEnd + i * wide, wide))
  lineFirst.forEach((place, i) => {
    data.writeUIntLE(lineStarts[i], capsEnd + i * 2 * wide, wide)
    data.writeUIntLE(place, capsEnd + (i * 2 + 1) * wide, wide)
  })
  joined.copy(data, linesEnd)
  let at = joinedEnd
  let entry = 0
  for (const name of names) {
    data[at++] = WORD_OPENS
    at += name.copy(data, at)
    data[at++] = WORD_CLOSES
    for (; entries[entry] >= 0; entry++) data[at++] = entries[entry]
    entry++
  }
  const length = cased.length
  return { data, textEnd, capsEnd, linesEnd, joinedEnd, wide, length, refolded, odd }
}

/** The bytes a word is looked for by. */
const soughtAs = (word: string): Buffer =>
  Buffer.concat([Buffer.of(WORD_OPENS), wordBytes(word), Buffer.of(WORD_CLOSES)])

/** The values of one word of a kept page, as {@link wordsOf} gives them. */
function valuesOf(kept: KeptPage, sought: Buffer): number[] {
  const { data } = kept
  const values: number[] = []
  let at = data.indexOf(sought, kept.joinedEnd)
  if (at < 0) return values
  let value = 0
  for (at += sought.length; at < data.length && data[at] !== WORD_OPENS;) {
    let gap = 0
    let scale = 1
    for (; data[at] >= 128; at++, scale *= PLACE_BASE) gap += (data[at] - 128) * scale
    value += gap + data[at++] * scale
    values.push(value)
  }
  return values
}

const linesIn = (kept: KeptPage): number => (kept.linesEnd - kept.capsEnd) / (2 * kept.wide)

/** Where the text of line `i` (from 0) starts, or with `field` 1 the place of its first word. */
function lineAt(kept: KeptPage, i: number, field: 0 | 1): number {
  // By hand, as `readUIntLE` is most of a search's time.
  const { data, wide } = kept
  const at = kept.capsEnd + (i * 2 + field) * wide
  const low = data[at] | (data[at + 1] << 8)
  return wide === 2 ? low : low + data[at + 2] * 0x10000 + data[at + 3] * 0x1000000
}

/** The last line (from 0) whose text starts, or first word stands, at or before `value`. */
function lineOf(kept: KeptPage, value: number, field: 0 | 1): number {
  let from = 0
  for (let to = linesIn(kept) - 1; from < to;) {
    const middle = (from + to + 1) >> 1
    if (lineAt(kept, middle, field) <= value) from = middle
    else to = middle - 1
  }
  return from
}

/** The text bytes of line `line` (from 1), as `split(/\r?\n/)` cuts it. */
function lineRange(kept: KeptPage, line: number): [number, number] {
  const from = lineAt(kept, line - 1, 0)
  if (line === linesIn(kept)) return [from, kept.textEnd]
  let to = lineAt(kept, line, 0) - 1
  if (to > from && kept.data[to - 1] === RETURN) to--
  return [from, to]
}

/** The text bytes `from` to `to`, as written. */
function written(kept: KeptPage, from: number, to: number): string {
  const bytes = Buffer.from(kept.data.subarray(from, to))
  const capAt = (i: number): number => kept.data.readUIntLE(kept.textEnd + i * kept.wide, kept.wide)
  const caps = (kept.capsEnd - kept.textEnd) / kept.wide
  let first = 0
  for (let end = caps; first < end;) {
    const middle = (first + end) >> 1
    if (capAt(middle) < from) first = middle + 1
    else end = middle
  }
  for (let i = first; i < caps && capAt(i) < to; i++) bytes[capAt(i) - from] -= 32
  if (!kept.odd) return bytes.toString()
  let out = ''
  let done = 0
  for (const [at, size, as] of kept.odd) {
    if (at < from || at >= to) continue
    out += bytes.toString('utf8', done, at - from) + as
    done = at - from + size
  }
  return out + bytes.toString('utf8', done)
}

/** The page as written. */
export function pageText(kept: KeptPage): string {
  return written(kept, 0, kept.textEnd)
}

/** The last line (from 0) whose first place is at or before `place`. */
function lineAmong(lineFirst: readonly number[], place: number): number {
  let from = 0
  for (let to = lineFirst.length - 1; from < to;) {
    const middle = (from + to + 1) >> 1
    if (lineFirst[middle] <= place) from = middle
    else to = middle - 1
  }
  return from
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

/** What is counted of one page. */
interface Counted {
  page: string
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

/** What one page holds of the query. */
interface Scan extends Counted {
  /** The page as written, and its line `line` (from 1). */
  text: () => string
  line: (line: number) => string
  /** What the page says of itself, when the reader gave it. */
  outline?: Outline
}

export interface PageFound extends Found {
  page: string
}

export interface WordSearch {
  /** Look at one page. Every page searched must pass here or `readKept`: BM25 counts them all. */
  read: (file: MemoryFile) => void
  /** `read` for a page already cut. `outline` is what the page says of itself, when at hand. */
  readKept: (page: string, kept: KeptPage, outline?: Outline) => void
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
  /** The words looked for: those of the query, then the other parts of its capitalized ones. */
  const sought = [...new Set([...keys, ...parts.flatMap((of) => of ?? [])])]
  const bytes = sought.map(soughtAs)
  // A word of a live page is collected only when a sought word starts as it does.
  const starts = new Set(sought.map((word) => word.charCodeAt(0)))
  // The words written with capitals, which a line also holds by their parts in a row.
  const split = parts.flatMap((of, at) =>
    of ? [{ at, of: of.map((part) => sought.indexOf(part)) }] : []
  )
  const substring = substringMatcher(query)
  const needle = query.trim().toLowerCase()
  const needleBytes = Buffer.from(needle)
  // No line holds a line break, and half a pair or a replacement mark is not looked up by bytes.
  const needleAs = /\n/.test(needle) ? 'never' : /[\p{Cs}\uFFFD]/u.test(needle) ? 'text' : 'bytes'
  const wholeBytes = wholes.map((whole) => Buffer.from(whole))
  const scans: Scan[] = []
  /** Which words each of those pages holds. */
  const heldBy = new Map<string, number>()
  const missingIn = (held: number): string[] => shown.filter((_, at) => !(held & (1 << at)))
  const df = new Array<number>(keys.length + wholes.length).fill(0)
  let pages = 0
  let totalLength = 0
  /** The words each line holds, for the page or title at hand: all zero between two. */
  let masks = new Int32Array(256)

  /**
   * Count the words of the query into `count`, and give each line that holds some its mask.
   * `values` are those of one sought word, `lineAtPlace` the line (from 0) of a place.
   */
  const tally = (
    values: (word: number) => number[],
    lineAtPlace: (place: number) => number,
    lineCount: number,
    count: number[]
  ): Map<number, number> => {
    if (lineCount > masks.length) masks = new Int32Array(lineCount)
    for (let at = 0; at < keys.length; at++) {
      for (const value of values(at)) {
        count[at]++
        masks[lineAtPlace(value >> 1)] |= 1 << at
      }
    }
    // Parts in a row on one line. Once a line, however often they stand there, and not again when
    // it also writes the word joined.
    for (const { at, of } of split) {
      const places = of.map(
        (word) => new Set(values(word).flatMap((value) => (value & 1 ? [] : [value >> 1])))
      )
      for (const end of places[places.length - 1]) {
        const start = end - of.length + 1
        if (start < 0 || !places.every((set, i) => set.has(start + i))) continue
        const line = lineAtPlace(end)
        if (lineAtPlace(start) !== line || masks[line] & (1 << at)) continue
        count[at]++
        masks[line] |= 1 << at
      }
    }
    const lines = new Map<number, number>()
    for (let i = 0; i < lineCount; i++) {
      if (!masks[i]) continue
      lines.set(i + 1, masks[i])
      masks[i] = 0
    }
    return lines
  }

  /** The lines where the query stands as written. */
  const asWrittenIn = (page: string, kept: KeptPage): number[] => {
    if (!needle || needleAs === 'never') return []
    if (needleAs === 'text') return substring({ page, content: pageText(kept) })?.lines ?? []
    const lines: number[] = []
    let at = kept.data.indexOf(needleBytes)
    while (at >= 0 && at + needleBytes.length <= kept.textEnd) {
      const line = lineOf(kept, at, 0)
      lines.push(line + 1)
      if (line + 1 === linesIn(kept)) break
      at = kept.data.indexOf(needleBytes, lineAt(kept, line + 1, 0))
    }
    return lines
  }

  /** How often each identifier written whole stands in the page. */
  const countWholes = (kept: KeptPage, count: number[]): void => {
    const { data } = kept
    wholes.forEach((whole, at) => {
      // Folding can give an identifier a sign that joins nothing, and a mark can start a part of
      // one: then the page is folded again.
      if (!ONLY_JOINED.test(whole)) {
        count[keys.length + at] = countWhole(fold(pageText(kept)).toLowerCase(), whole)
        return
      }
      const from = kept.refolded ? kept.linesEnd : 0
      const to = kept.refolded ? kept.joinedEnd : kept.textEnd
      const bytes = wholeBytes[at]
      // Only the lines that hold it are decoded: it never crosses one.
      let found = data.indexOf(bytes, from)
      while (found >= 0 && found + bytes.length <= to) {
        const start = Math.max(from, data.lastIndexOf(NEWLINE, found) + 1)
        const next = data.indexOf(NEWLINE, found)
        const end = next < 0 || next > to ? to : next
        count[keys.length + at] += countWhole(data.toString('utf8', start, end), whole)
        found = data.indexOf(bytes, end)
      }
    })
  }

  const blank = (page: string, length: number, asWritten: number[]): Counted => ({
    page,
    length,
    count: new Array<number>(df.length).fill(0),
    held: 0,
    lines: new Map<number, number>(),
    asWritten
  })

  // A page read once: nothing of it is kept for the next query.
  const read = (file: MemoryFile): void => {
    const cased = fold(file.content)
    const lower = cased.toLowerCase()
    let split: string[] | undefined
    const scan: Scan = {
      ...blank(file.page, cased.length, substring(file)?.lines ?? []),
      text: () => file.content,
      line: (line) => (split ??= file.content.split(/\r?\n/))[line - 1]
    }
    // A page that holds no word of the query, even inside a longer one, is not cut into words.
    const holds = (text: string): boolean => lower.includes(text)
    if (sought.some(holds) || wholes.some(holds)) {
      const { words, lineFirst } = wordsOf(cased, lower, starts)
      scan.lines = tally(
        (word) => words.get(sought[word]) ?? [],
        (place) => lineAmong(lineFirst, place),
        lineFirst.length,
        scan.count
      )
      wholes.forEach((whole, at) => {
        scan.count[keys.length + at] = countWhole(lower, whole)
      })
    }
    count(scan)
  }

  const readKept = (page: string, kept: KeptPage, outline?: Outline): void => {
    const scan: Scan = {
      ...blank(page, kept.length, asWrittenIn(page, kept)),
      text: () => pageText(kept),
      line: (line) => written(kept, ...lineRange(kept, line)),
      outline
    }
    scan.lines = tally(
      (word) => valuesOf(kept, bytes[word]),
      (place) => lineOf(kept, place, 1),
      linesIn(kept),
      scan.count
    )
    countWholes(kept, scan.count)
    count(scan)
  }

  /** Every page weighs in the word statistics, and those with something of the query are kept. */
  const count = (scan: Scan): void => {
    for (const mask of scan.lines.values()) scan.held |= mask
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
    const holds = (text: string): boolean => lower.includes(text)
    // Most titles hold nothing of the query, and every hit page weighs one.
    if (sought.some(holds) || wholes.some(holds)) {
      const { words, lineFirst } = wordsOf(cased, lower, starts)
      tally(
        (word) => words.get(sought[word]) ?? [],
        (place) => lineAmong(lineFirst, place),
        lineFirst.length,
        inTitle
      )
      wholes.forEach((whole, at) => {
        inTitle[keys.length + at] = countWhole(lower, whole)
      })
    }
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

  /** How many words each line of a page holds: all of them where the query stands as written. */
  const heldOn = (scan: Scan): ((line: number) => number) => {
    const stands = new Set(scan.asWritten)
    return (line) => (stands.has(line) ? keys.length : bits(scan.lines.get(line) ?? 0))
  }

  /** The best of a page's `lines` with their text. */
  const quote = (scan: Scan, lines: readonly number[]): MemoryMatch[] => {
    const stands = new Set(scan.asWritten)
    const holds = heldOn(scan)
    return [...lines]
      .sort((a, b) => Number(stands.has(b)) - Number(stands.has(a)) || holds(b) - holds(a) || a - b)
      .slice(0, MEMORY_QUERY_PAGE_MATCHES)
      .map((line) => ({ page: scan.page, line, text: elideLine(scan.line(line).trim()) }))
  }

  const found: WordSearch['found'] = async (entryOf, pause) => {
    const need = keys.length >= TWO_WORDS_FROM ? 2 : 1
    // A page with the query as written holds every word, however its words are cut.
    const enough = scans.filter((scan) => scan.asWritten.length > 0 || bits(scan.held) >= need)
    const weighed = (scan: Scan): PageFound => {
      const asWritten = scan.asWritten.length > 0
      const missing = asWritten ? [] : missingIn(scan.held)
      // The lines that hold a word, in order, and those the query stands on.
      const lines = [...scan.lines.keys()]
      if (asWritten) {
        for (const line of scan.asWritten) if (!scan.lines.has(line)) lines.push(line)
        lines.sort((a, b) => a - b)
      }
      const holds = heldOn(scan)
      let most = 0
      for (const line of lines) most = Math.max(most, holds(line))

      const whole = scan.asWritten.some(
        (line) => countWhole(scan.line(line).toLowerCase(), needle) > 0
      )
      const { title, headings } = scan.outline ?? entryOf(scan.page, scan.text())
      const lacks = asWritten ? 0 : keys.length - bestPassage(scan.lines, headings)

      // Quoting a page is most of its work, and an answer shows a few: the lines are built when
      // first read, so copy a hit with `Object.assign`, never a spread.
      let matches: MemoryMatch[] | undefined
      return {
        page: scan.page,
        weight: weigh(scan, title),
        lines,
        get matches() {
          return (matches ??= quote(scan, lines))
        },
        ...(asWritten ? { asWritten: whole ? 'whole' : 'inside' } : {}),
        ...(missing.length ? { missing } : {}),
        ...(lacks ? { lacks } : {}),
        linkLines: lines.filter((line) => holds(line) === most)
      }
    }
    const pages: PageFound[] = []
    for (const scan of enough.length ? enough : scans) {
      if (pages.length && pages.length % PAGES_PER_PAUSE === 0) await pause()
      pages.push(weighed(scan))
    }
    return pages
  }

  return { read, readKept, found, missingOf: (page) => missingIn(heldBy.get(page) ?? 0) }
}
