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
import { formKeys, formStarts } from './word-forms-core'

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

/** What a form of a word counts beside the word itself, which counts 1. */
const FORM_COUNTS = 0.8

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
  /** The word with its capitals, when it stands alone somewhere: no part of an identifier. */
  alone: (string | undefined)[]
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
  alone?: string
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
  return cut.map(({ key, parts }) =>
    cut.length === 1 ? { key, shown: written, parts, alone: run } : { key, shown: key, parts }
  )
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
      if (runs.length > 1) delete word.alone
      const known = words.get(word.key)
      if (!known) words.set(word.key, word)
      else {
        // `github GitHub`: the capitals of either spelling give the parts.
        known.parts ??= word.parts
        known.alone ??= word.alone
      }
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
    alone: keys.map((key) => words.get(key)!.alone),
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
 * - where a capital stood that upper-casing gives back: the byte of each, or one bit for each byte
 *   of the text, whichever takes less;
 * - the other characters lower-casing changed: the byte and the character, four bytes each;
 * - for each line, where its text starts and the place of its first word;
 * - the identifiers joined by signs, accents folded, one per line, when folding changes them: else
 *   they are looked for in the text itself;
 * - for each word, accents folded: `FF word FE places`, the places as differences, the words in the
 *   order of their bytes.
 *
 * `FF` and `FE` stand in no UTF-8 text and in no place, so an `FF` is where an entry opens, from
 * anywhere in one, and a word is found by halving.
 */
export interface KeptPage {
  data: Buffer
  /** Where the text ends, then the capitals, the other characters, the lines and the identifiers. */
  textEnd: number
  capsEnd: number
  otherEnd: number
  linesEnd: number
  joinedEnd: number
  /** The bytes of one number in a list of capitals and in the lines. */
  wide: 2 | 4
  /** The capitals are one bit for each byte of the text. */
  capBits: boolean
  /** The page's characters once folded, for BM25's length. */
  length: number
  /** The identifiers are kept apart, as folding changes them. */
  refolded: boolean
}

/** What a kept page takes beside its bytes: the objects that name them, as measured. */
const PAGE_OBJECTS = 340

/** The bytes one kept page takes. */
export function keptBytes(kept: KeptPage): number {
  return kept.data.length + PAGE_OBJECTS
}

const WORD_OPENS = 0xff
const WORD_CLOSES = 0xfe
/** A place is written in base 126, so no byte of it reaches {@link WORD_CLOSES}. */
const PLACE_BASE = 126
const NEWLINE = 10

/**
 * A kept page's signature: which three-byte pieces its words have, as a set of bits. A word with a
 * piece the set lacks is not among them, and is not looked for.
 */
const SIGNATURE_BYTES = 512
/** A shorter text is cheap to look through, and a signature would be much beside it. */
const SIGNED_FROM = 4096
const signatureBytes = (textEnd: number): number => (textEnd < SIGNED_FROM ? 0 : SIGNATURE_BYTES)

/** The bit of the piece ending at `at`: the top twelve bits of a product, one of 4096. */
const pieceBit = (bytes: Buffer, at: number): number =>
  Math.imul((bytes[at - 2] << 16) | (bytes[at - 1] << 8) | bytes[at], 0x9e3779b1) >>> 20

/** The bit of each piece of `bytes`; none for fewer than three bytes, which are always looked for. */
function piecesOf(bytes: Buffer): number[] {
  const out: number[] = []
  for (let at = 2; at < bytes.length; at++) out.push(pieceBit(bytes, at))
  return out
}

const wordsStart = (kept: KeptPage): number => kept.joinedEnd + signatureBytes(kept.textEnd)

/** Where a word's entry opens in a kept page, or -1. `sought` is the word between its two marks. */
function entryAt(kept: KeptPage, sought: Buffer): number {
  const { data } = kept
  // `low` is always where an entry opens, or where they end.
  for (let low = wordsStart(kept), high = data.length; low < high;) {
    let at = (low + high) >> 1
    while (data[at] !== WORD_OPENS) at--
    let same = 1
    while (same < sought.length && data[at + same] === sought[same]) same++
    if (same === sought.length) return at
    if (sought[same] < data[at + same]) high = at
    else {
      for (low = at + same; low < high && data[low] !== WORD_OPENS;) low++
    }
  }
  return -1
}
const RETURN = 13
/** Code units from here up do not sort as their bytes do. */
const HIGH = /[\ud800-\uffff]/

/**
 * The words as their bytes sort with the closing mark, a prefix after what goes on from it. Sorted
 * as strings, which is several times as fast, unless a word holds a {@link HIGH} unit.
 */
function inByteOrder(words: string[]): string[] {
  if (words.some((word) => HIGH.test(word))) {
    return words.sort((a, b) => compareClosed(wordBytes(a), wordBytes(b)))
  }
  return words
    .map((word) => `${word}\uFFFF`)
    .sort()
    .map((key) => key.slice(0, -1))
}

/** `Buffer.compare` of two words, each with its closing mark, which sorts after every byte of one. */
function compareClosed(a: Buffer, b: Buffer): number {
  const shared = a.compare(b, 0, Math.min(a.length, b.length), 0, Math.min(a.length, b.length))
  return shared || b.length - a.length
}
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

const uppers = new Map<number, number>()
/** The one character `point` upper-cases to, or `point` when there is no such one. */
function upperOf(point: number): number {
  let upper = uppers.get(point)
  if (upper === undefined) {
    const raised = String.fromCodePoint(point).toUpperCase()
    const first = raised.codePointAt(0)!
    upper = raised === String.fromCodePoint(first) ? first : point
    uppers.set(point, upper)
  }
  return upper
}

/** Where the written text differs from its lower case: `caps` upper-casing undoes, `other` not. */
function capitalsOf(content: string, lower: string): { caps: number[]; other: number[] } {
  const caps: number[] = []
  const other: number[] = []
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
    // `İ` alone lower-cases into two characters, one unit more than it was.
    const lowered = point === 0x130 ? 2 : units
    const low = lower.codePointAt(j)!
    let size = utf8Size(low)
    if (lowered !== units) {
      size += utf8Size(lower.codePointAt(j + 1)!)
      other.push(byte, point)
    } else if (point >= 0xd800 && point <= 0xdfff) {
      // Half a pair has no UTF-8 of its own.
      other.push(byte, point)
    } else if (low !== point) {
      if (upperOf(low) === point && size === utf8Size(point)) caps.push(byte)
      else other.push(byte, point)
    }
    i += units
    j += lowered
    byte += size
  }
  return { caps, other }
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
  const { caps, other } = capitalsOf(content, written)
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
  // In the order of their bytes with the closing mark, which is how they are looked for.
  for (const word of inByteOrder([...words.keys()])) {
    const name = wordBytes(word)
    const values = words.get(word)!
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
  const capBits = Math.ceil(textEnd / 8) < caps.length * wide
  const capsEnd = textEnd + (capBits ? Math.ceil(textEnd / 8) : caps.length * wide)
  const otherEnd = capsEnd + other.length * 4
  const linesEnd = otherEnd + lineFirst.length * 2 * wide
  const joinedEnd = linesEnd + joined.length
  const namesAt = joinedEnd + signatureBytes(textEnd)
  const data = Buffer.allocUnsafeSlow(namesAt + namesSize + words.size + entries.length)
  text.copy(data, 0)
  if (capBits) {
    data.fill(0, textEnd, capsEnd)
    for (const at of caps) data[textEnd + (at >> 3)] |= 1 << (at & 7)
  } else caps.forEach((at, i) => data.writeUIntLE(at, textEnd + i * wide, wide))
  other.forEach((value, i) => data.writeUInt32LE(value, capsEnd + i * 4))
  lineFirst.forEach((place, i) => {
    data.writeUIntLE(lineStarts[i], otherEnd + i * 2 * wide, wide)
    data.writeUIntLE(place, otherEnd + (i * 2 + 1) * wide, wide)
  })
  joined.copy(data, linesEnd)
  data.fill(0, joinedEnd, namesAt)
  if (namesAt > joinedEnd) {
    for (const name of names) {
      for (let end = 2; end < name.length; end++) {
        const bit = pieceBit(name, end)
        data[joinedEnd + (bit >> 3)] |= 1 << (bit & 7)
      }
    }
  }
  let at = namesAt
  let entry = 0
  for (const name of names) {
    data[at++] = WORD_OPENS
    at += name.copy(data, at)
    data[at++] = WORD_CLOSES
    for (; entries[entry] >= 0; entry++) data[at++] = entries[entry]
    entry++
  }
  const length = cased.length
  const ends = { textEnd, capsEnd, otherEnd, linesEnd, joinedEnd }
  return { data, ...ends, wide, capBits, length, refolded }
}

/** The bytes a word is looked for by. */
const soughtAs = (word: string): Buffer =>
  Buffer.concat([Buffer.of(WORD_OPENS), wordBytes(word), Buffer.of(WORD_CLOSES)])

/** The values of one word of a kept page, as {@link wordsOf} gives them. */
function valuesOf(
  kept: KeptPage,
  sought: Buffer,
  /** Where the word's entry opens, for a caller that looked it up. */
  at = entryAt(kept, sought)
): number[] {
  return at < 0 ? [] : placesAt(kept, at + sought.length, [])
}

/** The places written from `at` to the next entry, added to `values`. */
function placesAt({ data }: KeptPage, at: number, values: number[]): number[] {
  let value = 0
  while (at < data.length && data[at] !== WORD_OPENS) {
    let gap = 0
    let scale = 1
    for (; data[at] >= 128; at++, scale *= PLACE_BASE) gap += (data[at] - 128) * scale
    value += gap + data[at++] * scale
    values.push(value)
  }
  return values
}

/**
 * Every word of a kept page that starts as `sought` does (the opening mark and the start): where
 * its bytes stand, `from` to `to`, and a number made of them. Its places follow the mark at `to`.
 */
function wordsFrom(
  kept: KeptPage,
  sought: Buffer,
  on: (from: number, to: number, hash: number) => void
): void {
  const { data } = kept
  const starts = (at: number): number => {
    let same = 1
    while (same < sought.length && data[at + same] === sought[same]) same++
    return same
  }
  let low = wordsStart(kept)
  // The first entry that does not sort before the start; a word shorter than it sorts after.
  for (let high = data.length; low < high;) {
    let at = (low + high) >> 1
    while (data[at] !== WORD_OPENS) at--
    const same = starts(at)
    if (same === sought.length || sought[same] < data[at + same]) high = at
    else {
      for (low = at + same; low < high && data[low] !== WORD_OPENS;) low++
    }
  }
  while (low < data.length && starts(low) === sought.length) {
    // By hand: a word is short, and a search of the buffer costs more than a few steps.
    let end = low + 1
    let hash = 0
    for (; data[end] !== WORD_CLOSES; end++) hash = (Math.imul(hash, 31) + data[end]) | 0
    on(low + 1, end, hash)
    for (low = end + 1; low < data.length && data[low] !== WORD_OPENS;) low++
  }
}

const linesIn = (kept: KeptPage): number => (kept.linesEnd - kept.otherEnd) / (2 * kept.wide)

/** Where the text of line `i` (from 0) starts, or with `field` 1 the place of its first word. */
function lineAt(kept: KeptPage, i: number, field: 0 | 1): number {
  // By hand, as `readUIntLE` is most of a search's time.
  const { data, wide } = kept
  const at = kept.otherEnd + (i * 2 + field) * wide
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

/**
 * `lineOf` by the first word, from a line at or before the one sought. A word's places come in
 * order, so the next one is a few lines on: steps that double find it in less than a search of all.
 */
function lineAfter(kept: KeptPage, place: number, from: number): number {
  const last = linesIn(kept) - 1
  let step = 1
  while (from + step <= last && lineAt(kept, from + step, 1) <= place) {
    from += step
    step *= 2
  }
  for (let to = Math.min(last, from + step - 1); from < to;) {
    const middle = (from + to + 1) >> 1
    if (lineAt(kept, middle, 1) <= place) from = middle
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

/** Upper-case the character at `at`: it has as many bytes either way. */
function raise(bytes: Buffer, at: number): void {
  const lead = bytes[at]
  if (lead < 0x80) {
    bytes[at] = lead - 32
    return
  }
  const size = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
  let point = lead & (0x7f >> size)
  for (let i = 1; i < size; i++) point = (point << 6) | (bytes[at + i] & 63)
  let upper = upperOf(point)
  for (let i = size - 1; i > 0; i--, upper >>= 6) bytes[at + i] = 0x80 | (upper & 63)
  bytes[at] = ((0xff00 >> size) & 0xff) | upper
}

/** The first of `count` ascending numbers, read by `at`, that is `value` or more. */
function firstFrom(count: number, at: (i: number) => number, value: number): number {
  let first = 0
  for (let end = count; first < end;) {
    const middle = (first + end) >> 1
    if (at(middle) < value) first = middle + 1
    else end = middle
  }
  return first
}

/** The text bytes `from` to `to`, as written. */
function written(kept: KeptPage, from: number, to: number): string {
  const { data, textEnd, capsEnd, wide } = kept
  const bytes = Buffer.from(data.subarray(from, to))
  if (kept.capBits) {
    for (let at = from; at < to; at++) {
      if (data[textEnd + (at >> 3)] & (1 << (at & 7))) raise(bytes, at - from)
    }
  } else {
    const count = (capsEnd - textEnd) / wide
    const capAt = (i: number): number => data.readUIntLE(textEnd + i * wide, wide)
    for (let i = firstFrom(count, capAt, from); i < count && capAt(i) < to; i++) {
      raise(bytes, capAt(i) - from)
    }
  }
  const others = (kept.otherEnd - capsEnd) / 8
  const otherAt = (i: number): number => data.readUInt32LE(capsEnd + i * 8)
  let i = firstFrom(others, otherAt, from)
  if (i === others || otherAt(i) >= to) return bytes.toString()
  let out = ''
  let done = 0
  for (; i < others && otherAt(i) < to; i++) {
    const at = otherAt(i) - from
    const as = String.fromCodePoint(data.readUInt32LE(capsEnd + i * 8 + 4))
    out += bytes.toString('utf8', done, at) + as
    done = at + Buffer.byteLength(as.toLowerCase())
  }
  return out + bytes.toString('utf8', done)
}

/** The page as written. */
export function pageText(kept: KeptPage): string {
  return written(kept, 0, kept.textEnd)
}

/** A word written with capitals: `at` among the query's words, `of` its parts as sought words. */
interface Split {
  at: number
  of: number[]
  /** The same parts, each once. */
  distinct: number[]
  /** `back[i]`: how many of the first parts still stand in a row when the one after `i` does not. */
  back: Int32Array
}

/**
 * The parts readied to be found in a row in one pass (Knuth-Morris-Pratt), so a query of many
 * repeated parts costs what a page holds of them, not that times their number.
 */
function inARow(at: number, of: number[]): Split {
  const back = new Int32Array(of.length)
  for (let i = 1, run = 0; i < of.length; i++) {
    while (run && of[i] !== of[run]) run = back[run - 1]
    if (of[i] === of[run]) run++
    back[i] = run
  }
  return { at, of, distinct: [...new Set(of)], back }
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

/**
 * The lines of a page that hold a word, in order, and the words each holds. Two arrays, not a map:
 * a search makes these for every page.
 */
interface Lines {
  at: number[]
  mask: number[]
  /** The words each line holds as themselves, when some line holds one only as a form. */
  exact?: number[]
  /** How often the page holds each word as itself, beside `exact`. */
  typed?: number[]
}

/** The most words one passage holds, of the `words` the page holds. `headings` is in line order. */
function bestPassage({ at, mask }: Lines, headings: readonly number[], words: number): number {
  let best = 0
  let next = 0
  for (let i = 0; i < at.length && best < words; i++) {
    const first = at[i]
    while (next < headings.length && headings[next] <= first) next++
    const end = Math.min(first + PASSAGE_LINES, headings[next] ?? Infinity)
    let held = 0
    for (let j = i; j < at.length && at[j] < end; j++) held |= mask[j]
    best = Math.max(best, bits(held))
  }
  return best
}

/** The words the line `line` holds. */
function maskOf({ at, mask }: Lines, line: number): number {
  const i = firstFrom(at.length, (i) => at[i], line)
  return at[i] === line ? mask[i] : 0
}

/** What is counted of one page. */
interface Counted {
  page: string
  /** The page's characters, for BM25's length. */
  length: number
  /** Occurrences of each word, then of each identifier written whole. */
  count: number[]
  /** Which words the page holds, and which of them as themselves. */
  held: number
  heldExact: number
  /** The words each line holds, for the lines that hold one. */
  lines: Lines
  /** The lines where the query stands as written. */
  asWritten: number[]
}

/** What one page holds of the query. */
interface Scan extends Counted {
  /**
   * The page as written, or its kept form: its text is cut from this when asked. No function of the
   * reader's scope is kept, which would keep what that scope folded and lower-cased.
   */
  source: string | KeptPage
  /** What the page says of itself, when the reader gave it. */
  outline?: Outline
}

const textOf = ({ source }: Scan): string =>
  typeof source === 'string' ? source : pageText(source)

/** The page's line `line` (from 1). Made anew for each use: a page's split lines are not kept. */
function linesOf({ source }: Scan): (line: number) => string {
  if (typeof source !== 'string') return (line) => written(source, ...lineRange(source, line))
  let split: string[] | undefined
  return (line) => (split ??= source.split(/\r?\n/))[line - 1]
}

/** What one walk of a page finds of a word that takes forms: its places, and its forms'. */
interface Walked {
  open: -1
  values: number[]
  forms: number[]
}

/** What a word met on a walk is to the word sought, when it is anything. */
const ITSELF = 1
const FORM = 2
/** No place. Nothing is ever added to it, nor to a walk the page's signature rules out. */
const NONE: number[] = []
const NOT_THERE: Walked = { open: -1, values: NONE, forms: NONE }

export interface PageFound extends Found {
  page: string
}

/**
 * What one page was asked, by the word or identifier looked for. The searches that read a page one
 * after the other share it, so a word that stands in several of them is looked up once.
 */
export type Looked = Map<
  string,
  {
    /** Where the word's entry opens, or -1. */
    open: number
    values?: number[]
    forms?: number[]
    whole?: number
  }
>

export interface WordSearch {
  /** Look at one page. Every page searched must pass here or `readKept`: BM25 counts them all. */
  read: (file: MemoryFile) => void
  /**
   * `read` for a page already cut. `outline` is what the page says of itself, when at hand; `seen`
   * is what other searches looked up on this page, and on no other.
   */
  readKept: (page: string, kept: KeptPage, outline?: Outline, seen?: Looked) => void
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

export function wordSearch(
  query: string,
  asking?: ReadonlySet<string>,
  /**
   * Whether a page longer than the average is weighed whole, or by its best passage read as a page
   * of its own, whichever earns more: its length alone never costs it what one passage earns.
   */
  {
    longByPassage = false,
    forms = false
  }: {
    longByPassage?: boolean
    /** Whether a word is also held where another form of it stands. */
    forms?: boolean
  } = {}
): WordSearch {
  const { keys, shown, parts, alone, wholes } = queryWords(query, asking)
  /** For each word of the query that takes forms, where they start and which words they are. */
  const others = keys.map((key, at) => {
    const word = forms ? alone[at] : undefined
    const starts = word === undefined ? [] : formStarts(word)
    if (!starts.length) return undefined
    const own = formKeys(word!)
    const known = new Map<string, boolean>()
    const isForm = (other: string): boolean => {
      let is = known.get(other)
      if (is === undefined) {
        is = other !== key && formKeys(other).some((each) => own.includes(each))
        known.set(other, is)
      }
      return is
    }
    /** The words met on kept pages: a walk makes no text of a word twice. */
    const met = new Map<number, { bytes: Buffer; is: number }>()
    return {
      keys: own,
      /** Where a walk is cached, apart from the words: no word holds a `~`. */
      cached: `~${key}`,
      starts: starts.map((start) => {
        const bytes = wordBytes(start)
        const sought = Buffer.concat([Buffer.of(WORD_OPENS), bytes])
        return { start, sought, pieces: piecesOf(bytes) }
      }),
      isForm,
      /** What the word whose bytes stand there is: the word itself, a form of it, or neither. */
      kindOf: (data: Buffer, from: number, to: number, hash: number): number => {
        const before = met.get(hash)
        if (before && before.bytes.length === to - from) {
          let i = 0
          while (i < to - from && before.bytes[i] === data[from + i]) i++
          if (i === to - from) return before.is
        }
        const word = data.toString('utf8', from, to)
        const is = word === key ? ITSELF : isForm(word) ? FORM : 0
        if (!before) met.set(hash, { bytes: Buffer.from(data.subarray(from, to)), is })
        return is
      }
    }
  })
  /** The word each word of the query is one with: the first of which it is a form. */
  const sameAs = keys.map((key, at) => {
    const own = others[at]?.keys ?? [key]
    return keys.findIndex((other, i) =>
      (others[i]?.keys ?? [other]).some((each) => own.includes(each))
    )
  })
  /** How many words of the query `mask` holds, the forms of one counted once. */
  const different = (mask: number): number => {
    let seen = 0
    for (let at = 0; at < keys.length; at++) if (mask & (1 << at)) seen |= 1 << sameAs[at]
    return bits(seen)
  }
  /** The words looked for: those of the query, then the other parts of its capitalized ones. */
  const sought = [...new Set([...keys, ...parts.flatMap((of) => of ?? [])])]
  const soughtAt = new Map(sought.map((word, i) => [word, i]))
  const bytes = sought.map(soughtAs)
  const pieces = sought.map((word) => piecesOf(wordBytes(word)))
  // A word of a live page is collected only when a sought word starts as it does.
  const starts = new Set([
    ...sought.map((word) => word.charCodeAt(0)),
    ...others.flatMap((of) => of?.starts.map(({ start }) => start.charCodeAt(0)) ?? [])
  ])
  // The words written with capitals, which a line also holds by their parts in a row.
  const split = parts.flatMap((of, at) =>
    of
      ? [
          inARow(
            at,
            of.map((part) => soughtAt.get(part)!)
          )
        ]
      : []
  )
  const substring = substringMatcher(query)
  const needle = query.trim().toLowerCase()
  const needleBytes = Buffer.from(needle)
  // No line holds a line break, and half a pair or a replacement mark is not looked up by bytes.
  const needleAs = /\n/.test(needle) ? 'never' : /[\p{Cs}\uFFFD]/u.test(needle) ? 'text' : 'bytes'
  // A word of the phrase with a space on each side stands as a whole word wherever the phrase does,
  // so the phrase stands only on a line that holds it. Nought when the phrase has no such word.
  const spaced = new Set(needle.split(' ').slice(1, -1))
  const inner = keys.reduce(
    (mask, key, at) => (/^[a-z0-9]+$/.test(key) && spaced.has(key) ? mask | (1 << at) : mask),
    0
  )
  const wholeBytes = wholes.map((whole) => Buffer.from(whole))
  const joinable = wholes.map((whole) => ONLY_JOINED.test(whole))
  const scans: Scan[] = []
  /** Which words each of those pages holds. */
  const heldBy = new Map<string, number>()
  const missingIn = (held: number): string[] => shown.filter((_, at) => !(held & (1 << at)))
  const df = new Array<number>(keys.length + wholes.length).fill(0)
  let pages = 0
  let totalLength = 0
  /** The words each line holds, for the page or title at hand: all zero between two. */
  let masks = new Int32Array(256)
  /** The same for the words a line holds by a form. */
  let formMasks = new Int32Array(256)

  /** The places of the other forms of a word, among words cut from a text. */
  const formsAmong = (words: Map<string, number[]>, at: number): number[] => {
    const of = others[at]!
    const places: number[] = []
    for (const [word, values] of words) {
      if (!of.starts.some(({ start }) => word.startsWith(start)) || !of.isForm(word)) continue
      for (const value of values) places.push(value)
    }
    return places
  }

  /**
   * Parts in a row on one line. Once a line, however often they stand there, and not again when it
   * also writes the word joined.
   */
  const holdInARow = (
    { at, of, distinct, back }: Split,
    values: (word: number) => number[],
    lineAtPlace: (place: number) => number,
    count: number[],
    has: (word: number) => boolean
  ): void => {
    // Seen before any place is read: many words share a part a page may hold thousands of times.
    if (!distinct.every(has)) return
    /** The part that stands at each place. */
    const standing = new Map<number, number>()
    for (const word of distinct) {
      const before = standing.size
      for (const value of values(word)) if (!(value & 1)) standing.set(value >> 1, word)
      // A part the page lacks: no row holds them all.
      if (standing.size === before) return
    }
    let run = 0
    let last = -2
    for (const place of Int32Array.from(standing.keys()).sort()) {
      if (place !== last + 1) run = 0
      last = place
      const word = standing.get(place)!
      while (run && of[run] !== word) run = back[run - 1]
      if (of[run] === word) run++
      if (run < of.length) continue
      run = back[run - 1]
      const line = lineAtPlace(place)
      if (lineAtPlace(place - of.length + 1) !== line || masks[line] & (1 << at)) continue
      count[at]++
      masks[line] |= 1 << at
    }
  }

  /** Whether a text can hold something of the query: a word, all the parts of one, or a whole. */
  const mayHold = (lower: string): boolean => {
    const holds = (text: string): boolean => lower.includes(text)
    return (
      // A word that takes forms starts as one of them does: its starts are asked for in its place,
      // as a page read once is searched whole for each text asked.
      keys.some((key, at) => !others[at] && holds(key)) ||
      others.some((of) => of?.starts.some(({ start }) => holds(start))) ||
      split.some(({ distinct }) => distinct.every((word) => holds(sought[word]))) ||
      wholes.some(holds)
    )
  }

  /**
   * Count the words of the query into `count`, and give each line that holds some its mask.
   * `values` are those of one sought word, `lineAtPlace` the line (from 0) of a place.
   */
  const tally = (
    values: (word: number) => number[],
    lineAtPlace: (place: number) => number,
    lineCount: number,
    count: number[],
    /** The places of the other forms of a word of the query. */
    formsOf: (word: number) => number[],
    /** Whether the page holds a sought word, for a cost below that of its places. */
    has: (word: number) => boolean = (word) => values(word).length > 0
  ): Lines => {
    if (lineCount > masks.length) {
      masks = new Int32Array(lineCount)
      formMasks = new Int32Array(lineCount)
    }
    for (let at = 0; at < keys.length; at++) {
      for (const value of values(at)) {
        count[at]++
        masks[lineAtPlace(value >> 1)] |= 1 << at
      }
    }
    for (const each of split) holdInARow(each, values, lineAtPlace, count, has)
    // The counts before any form is added to them.
    const typed = others.some(Boolean) ? count.slice(0, keys.length) : undefined
    let formed = false
    for (let at = 0; at < keys.length; at++) {
      if (!others[at]) continue
      for (const value of formsOf(at)) {
        formed = true
        count[at] += FORM_COUNTS
        formMasks[lineAtPlace(value >> 1)] |= 1 << at
      }
    }
    const lines: Lines = { at: [], mask: [], ...(formed ? { exact: [], typed } : {}) }
    for (let i = 0; i < lineCount; i++) {
      const mask = masks[i] | formMasks[i]
      if (!mask) continue
      lines.at.push(i + 1)
      lines.mask.push(mask)
      lines.exact?.push(masks[i])
      masks[i] = 0
      formMasks[i] = 0
    }
    return lines
  }

  /** The lines where the query stands as written. */
  const asWrittenIn = (page: string, kept: KeptPage, held: Lines): number[] => {
    if (!needle || needleAs === 'never') return []
    if (needleAs === 'text') return substring({ page, content: pageText(kept) })?.lines ?? []
    const lines: number[] = []
    // The text alone: what the kept page holds after it is not of the page.
    const text = kept.data.subarray(0, kept.textEnd)
    if (inner) {
      return held.at.filter(
        (line, i) =>
          (held.mask[i] & inner) === inner &&
          text.subarray(...lineRange(kept, line)).includes(needleBytes)
      )
    }
    let at = text.indexOf(needleBytes)
    while (at >= 0) {
      const line = lineOf(kept, at, 0)
      lines.push(line + 1)
      if (line + 1 === linesIn(kept)) break
      at = text.indexOf(needleBytes, lineAt(kept, line + 1, 0))
    }
    return lines
  }

  /** How often each identifier written whole stands in the page. */
  const countWholes = (kept: KeptPage, count: number[], seen?: Looked): void => {
    const { data } = kept
    wholes.forEach((whole, at) => {
      // Apart from the words, which an identifier can spell too.
      const key = `=${whole}`
      const known = seen?.get(key)
      if (known) {
        count[keys.length + at] = known.whole!
        return
      }
      const note = (): void => void seen?.set(key, { open: -1, whole: count[keys.length + at] })
      // Folding can give an identifier a sign that joins nothing, and a mark can start a part of
      // one: then the page is folded again.
      if (!joinable[at]) {
        count[keys.length + at] = countWhole(fold(pageText(kept)).toLowerCase(), whole)
        note()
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
      note()
    })
  }

  const blank = (page: string, length: number, asWritten: number[]): Counted => ({
    page,
    length,
    count: new Array<number>(df.length).fill(0),
    held: 0,
    heldExact: 0,
    lines: { at: [], mask: [] },
    asWritten
  })

  // A page read once: nothing of it is kept for the next query.
  const read = (file: MemoryFile): void => {
    const cased = fold(file.content)
    const lower = cased.toLowerCase()
    const scan: Scan = {
      ...blank(file.page, cased.length, substring(file)?.lines ?? []),
      source: file.content
    }
    // A page that holds no word of the query, even inside a longer one, is not cut into words.
    if (mayHold(lower)) {
      const { words, lineFirst } = wordsOf(cased, lower, starts)
      scan.lines = tally(
        (word) => words.get(sought[word]) ?? [],
        (place) => lineAmong(lineFirst, place),
        lineFirst.length,
        scan.count,
        (word) => formsAmong(words, word)
      )
      wholes.forEach((whole, at) => {
        scan.count[keys.length + at] = countWhole(lower, whole)
      })
    }
    count(scan)
  }

  const readKept = (page: string, kept: KeptPage, outline?: Outline, seen?: Looked): void => {
    const scan: Scan = {
      ...blank(page, kept.length, []),
      source: kept,
      outline
    }
    let line = 0
    let before = 0
    // Each word is looked up once, whether it is only asked for or its places are read.
    const opens: number[] = []
    const lacks = (bit: number): boolean =>
      !(kept.data[kept.joinedEnd + (bit >> 3)] & (1 << (bit & 7)))
    const openOf = (word: number): number => {
      if (opens[word] !== undefined) return opens[word]
      let known = seen?.get(sought[word])
      if (!known) {
        const open =
          kept.textEnd >= SIGNED_FROM && pieces[word].some(lacks) ? -1 : entryAt(kept, bytes[word])
        seen?.set(sought[word], (known = { open }))
        return (opens[word] = open)
      }
      return (opens[word] = known.open)
    }
    /**
     * The places of a word that takes forms, and of its forms: one walk finds both, as the word
     * itself starts as its forms do.
     */
    const walked: (Walked | undefined)[] = []
    const walk = (word: number): Walked => {
      let known = walked[word]
      if (known) return known
      const of = others[word]!
      known = seen?.get(of.cached) as Walked | undefined
      if (!known) {
        // A list is made when a place is found: most walks of a page find one kind, or none.
        let values = NONE
        let forms = NONE
        let ruledOut = true
        for (const { sought, pieces } of of.starts) {
          if (kept.textEnd >= SIGNED_FROM && pieces.some(lacks)) continue
          ruledOut = false
          wordsFrom(kept, sought, (from, to, hash) => {
            const kind = of.kindOf(kept.data, from, to, hash)
            if (kind === ITSELF) placesAt(kept, to + 1, values === NONE ? (values = []) : values)
            else if (kind === FORM) placesAt(kept, to + 1, forms === NONE ? (forms = []) : forms)
          })
        }
        known = ruledOut ? NOT_THERE : { open: -1, values, forms }
        seen?.set(of.cached, known)
      }
      return (walked[word] = known)
    }
    const valuesAt = (word: number): number[] => {
      if (others[word]) return walk(word).values
      const open = openOf(word)
      const known = seen?.get(sought[word])
      if (!known) return valuesOf(kept, bytes[word], open)
      return (known.values ??= valuesOf(kept, bytes[word], open))
    }
    scan.lines = tally(
      valuesAt,
      (place) => {
        if (place < before) line = 0
        before = place
        return (line = lineAfter(kept, place, line))
      },
      linesIn(kept),
      scan.count,
      (word) => walk(word).forms,
      (word) => openOf(word) >= 0
    )
    scan.asWritten = asWrittenIn(page, kept, scan.lines)
    countWholes(kept, scan.count, seen)
    count(scan)
  }

  /** Every page weighs in the word statistics, and those with something of the query are kept. */
  const count = (scan: Scan): void => {
    for (const mask of scan.lines.mask) scan.held |= mask
    for (const mask of scan.lines.exact ?? scan.lines.mask) scan.heldExact |= mask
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

  const average = (): number => totalLength / pages || 1
  const normOf = (length: number): number => K1 * (1 - B + (B * length) / average())
  const rarity = (at: number): number => Math.log(1 + (pages - df[at] + 0.5) / (df[at] + 0.5))
  /** What the word `at`, found `count` times, earns in a page of that norm. */
  const earns = (at: number, count: number, norm: number, idf = rarity(at)): number =>
    (idf * count * (K1 + 1)) / (count + norm)

  /**
   * `atLeast`, or what a passage of the page earns read as a page of its own, when one earns more:
   * a word counts once for each line of the passage that holds it.
   */
  const bestAlone = (scan: Scan, headings: readonly number[], atLeast: number): number => {
    const { at, mask, exact } = scan.lines
    const text = linesOf(scan)
    const last = typeof scan.source === 'string' ? Infinity : linesIn(scan.source)
    const count = new Array<number>(keys.length)
    // Several passages share their words' rarity and their lines: each is worked out once.
    const idfs = keys.map((_, word) => rarity(word))
    const lengths = new Map<number, number>()
    const lengthOf = (line: number): number => {
      let length = lengths.get(line)
      if (length === undefined) lengths.set(line, (length = (text(line) ?? '').trimEnd().length))
      return length
    }
    const earned = (norm: number): number => {
      let sum = 0
      for (let word = 0; word < keys.length; word++) {
        if (count[word]) sum += earns(word, count[word], norm, idfs[word])
      }
      return sum
    }
    const none = normOf(0)
    let best = atLeast
    let next = 0
    for (let i = 0; i < at.length; i++) {
      const first = at[i]
      while (next < headings.length && headings[next] <= first) next++
      const end = Math.min(first + PASSAGE_LINES, headings[next] ?? Infinity)
      count.fill(0)
      for (let j = i; j < at.length && at[j] < end; j++) {
        for (let left = mask[j]; left; left &= left - 1) {
          const bit = left & -left
          count[31 - Math.clz32(bit)] += !exact || exact[j] & bit ? 1 : FORM_COUNTS
        }
      }
      // No length earns more than none, so most passages are not measured.
      if (earned(none) <= best) continue
      let length = 0
      for (let line = first; line < end && line <= last; line++) length += lengthOf(line)
      best = Math.max(best, earned(normOf(length)))
    }
    return best
  }

  const weigh = (scan: Scan, title: string, typedOnly = false): number => {
    const inTitle = new Array<number>(df.length).fill(0)
    const cased = fold(title)
    const lower = cased.toLowerCase()
    // Most titles hold nothing of the query, and every hit page weighs one.
    if (mayHold(lower)) {
      const { words, lineFirst } = wordsOf(cased, lower, starts)
      const { typed } = tally(
        (word) => words.get(sought[word]) ?? [],
        (place) => lineAmong(lineFirst, place),
        lineFirst.length,
        inTitle,
        (word) => formsAmong(words, word)
      )
      if (typedOnly) typed?.forEach((count, at) => (inTitle[at] = count))
      wholes.forEach((whole, at) => {
        inTitle[keys.length + at] = countWhole(lower, whole)
      })
    }
    const norm = normOf(scan.length)
    let weight = 0
    scan.count.forEach((count, at) => {
      if (!count) return
      weight += earns(at, count + TITLE_EXTRA * inTitle[at], norm)
    })
    return weight
  }

  /** How many words each line of a page holds: all of them where the query stands as written. */
  const heldOn = (scan: Scan): ((line: number) => number) => {
    const stands = new Set(scan.asWritten)
    return (line) => (stands.has(line) ? keys.length : bits(maskOf(scan.lines, line)))
  }

  /** The best of a page's `lines` with their text. */
  const quote = (scan: Scan, lines: readonly number[]): MemoryMatch[] => {
    const stands = new Set(scan.asWritten)
    const holds = heldOn(scan)
    const textAt = linesOf(scan)
    const { at, exact } = scan.lines
    const themselves = exact
      ? (line: number): number => bits(maskOf({ at, mask: exact }, line))
      : (): number => 0
    return [...lines]
      .sort(
        (a, b) =>
          Number(stands.has(b)) - Number(stands.has(a)) ||
          holds(b) - holds(a) ||
          themselves(b) - themselves(a) ||
          a - b
      )
      .slice(0, MEMORY_QUERY_PAGE_MATCHES)
      .map((line) => ({ page: scan.page, line, text: elideLine(textAt(line).trim()) }))
  }

  /** The lines of a page whose links are followed: those that hold most of the query. */
  const linkLinesOf = (scan: Scan, lines: number[]): number[] => {
    if (scan.asWritten.length > 0) {
      // A line the query stands on holds every word, so no line holds more.
      const holds = heldOn(scan)
      return lines.filter((line) => holds(line) === keys.length)
    }
    let most = 0
    for (const mask of scan.lines.mask) most = Math.max(most, bits(mask))
    return lines.filter((_, i) => bits(scan.lines.mask[i]) === most)
  }

  /**
   * A hit whose `matches` are quoted when first read: quoting is most of a page's work, and an answer
   * shows few pages. A copy made from the hit quotes it, by spread or as a source of `Object.assign`;
   * only the hit as the target of `Object.assign` does not. The getter sees this scope and no more.
   */
  const hitOf = (
    scan: Scan,
    lines: number[],
    weight: number,
    rest: Omit<PageFound, 'page' | 'weight' | 'lines' | 'matches'>
  ): PageFound => {
    let matches: MemoryMatch[] | undefined
    return {
      page: scan.page,
      weight,
      lines,
      get matches() {
        return (matches ??= quote(scan, lines))
      },
      ...rest,
      // Asked of the first few pages only, so the others make no list of their own.
      get linkLines() {
        return linkLinesOf(scan, lines)
      }
    }
  }

  const found: WordSearch['found'] = async (entryOf, pause) => {
    const need = different(2 ** keys.length - 1) >= TWO_WORDS_FROM ? 2 : 1
    // A page with the query as written holds every word, however its words are cut.
    const enough = scans.filter((scan) => scan.asWritten.length > 0 || different(scan.held) >= need)
    const weighed = (scan: Scan): PageFound => {
      const asWritten = scan.asWritten.length > 0
      const missing = asWritten ? [] : missingIn(scan.held)
      // The lines that hold a word, in order.
      let lines = scan.lines.at
      if (asWritten) {
        // Nearly every line the query stands on holds a word of it already.
        const more = scan.asWritten.filter((line) => !maskOf(scan.lines, line))
        if (more.length) lines = [...lines, ...more].sort((a, b) => a - b)
      }

      const textAt = linesOf(scan)
      const whole = scan.asWritten.some(
        (line) => countWhole(textAt(line).toLowerCase(), needle) > 0
      )
      const { title, headings } = scan.outline ?? entryOf(scan.page, textOf(scan))
      // Only the words themselves make a passage lack nothing: a page that has them all only by
      // forms is weighed among the incomplete, where its forms count.
      const { at, mask, exact } = scan.lines
      const lacks = asWritten
        ? 0
        : keys.length - bestPassage({ at, mask: exact ?? mask }, headings, bits(scan.heldExact))
      const weightOf = (of: Scan, typedOnly?: boolean): number => {
        const weight = weigh(of, title, typedOnly)
        return longByPassage && of.length > average() ? bestAlone(of, headings, weight) : weight
      }
      /** A word is held on this page only as a form of it. */
      const byForm = !asWritten && !!(scan.held & ~scan.heldExact)
      // The page as if no form stood on it. Asked only of a page that may be brought down.
      const typedWeight = (): number =>
        weightOf(
          {
            ...scan,
            count: scan.count.map((count, at) => scan.lines.typed?.[at] ?? count),
            lines: { at: scan.lines.at, mask: exact ?? mask }
          },
          true
        )

      return hitOf(scan, lines, weightOf(scan), {
        ...(asWritten ? { asWritten: whole ? 'whole' : 'inside' } : {}),
        ...(missing.length ? { missing } : {}),
        ...(lacks ? { lacks } : {}),
        ...(byForm ? { byForm, typedWeight } : {})
      })
    }
    const pages: PageFound[] = []
    // Forms may add to the pages that reach the two words, never be the reason one is left out.
    const cut = scans.some((s) => s.asWritten.length > 0 || different(s.heldExact) >= need)
    for (const scan of cut ? enough : scans) {
      if (pages.length && pages.length % PAGES_PER_PAUSE === 0) await pause()
      pages.push(weighed(scan))
    }
    return pages
  }

  return { read, readKept, found, missingOf: (page) => missingIn(heldBy.get(page) ?? 0) }
}
