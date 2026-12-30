/**
 * Past sessions, ranked (search spec S-5), pure (ADR-0001: no `fs`, no clock): which words each
 * line of a run of JSON lines holds, how much each word weighs, which records a query answers and in
 * what order, and how the lists of several phrasings become one. The command log and the prompt
 * index are both read this way.
 *
 * A query does not ask for every word. A record is answered when it holds them all; when it holds
 * half of them and not only common ones; or when the ones it holds carry most of the query's weight,
 * because they are rare. A word weighs by how rare it is among the records searched.
 */

import { RRF_K } from './memory-rank-core'

/** The most records of one ranked list of commands, before the digest switch is asked. */
export const RANKED_MAX = 64
/** Half the words are answered from this share of the weight of the words some record holds. */
const FLOOR_SHARE = 0.15
/** Fewer words are answered from this share of the weight of all the words of the query. */
const RARE_SHARE = 0.5
/** A word this long is also found at the start of a longer one: `install` in `installed`. */
export const PREFIX_FROM = 4
/** The most full matches of the query that lead the merged answer, as pages have it. */
const LEADS_MAX = 3

const NEWLINE = 10
const BACKSLASH = 92

// ---- Folding --------------------------------------------------------------------

const LOWER = Uint8Array.from({ length: 256 }, (_, c) => (c >= 65 && c <= 90 ? c + 32 : c))

/** For each two-byte character from U+00C0: the bytes it folds to, or null when it stays. */
const FOLDED: (Buffer | null)[] = []
for (let point = 0xc0; point < 0x800; point++) {
  const char = String.fromCharCode(point)
  const to = char
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]+/g, '')
    .normalize('NFC')
    .toLowerCase()
  const bytes = Buffer.from(to)
  FOLDED[point] = to === char || bytes.length > 2 ? null : bytes
}

interface Folded {
  /** Lower case, accents gone. */
  view: Buffer
  /** Where the byte at `at` of {@link view} stands in the text as written. */
  written: (at: number) => number
}

function folded(text: Buffer): Folded {
  const out = Buffer.allocUnsafe(text.length)
  /** After each byte that is gone: where the view goes on, and how many bytes are gone by then. */
  const shifts: number[] = []
  let length = 0
  let gone = 0
  for (let i = 0; i < text.length; i++) {
    const byte = text[i]
    if (byte >= 0xc3 && byte < 0xe0 && i + 1 < text.length) {
      const to = FOLDED[((byte & 31) << 6) | (text[i + 1] & 63)]
      if (to) {
        for (const each of to) out[length++] = each
        if (to.length < 2) {
          gone += 2 - to.length
          shifts.push(length, gone)
        }
        i++
        continue
      }
    }
    out[length++] = LOWER[byte]
  }
  const written = (at: number): number => {
    let low = 0
    let high = shifts.length >> 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (shifts[middle * 2] <= at) low = middle + 1
      else high = middle
    }
    return low ? at + shifts[low * 2 - 1] : at
  }
  return { view: out.subarray(0, length), written }
}

// ---- Where a word stands --------------------------------------------------------

const LETTER_OR_DIGIT = /^[\p{L}\p{M}\p{N}]/u

const plain = (byte: number): boolean =>
  (byte >= 97 && byte <= 122) || (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90)

/** Whether the character that starts at `at` is part of a word. */
function wordAt(view: Buffer, at: number): boolean {
  const byte = view[at]
  return byte < 0x80 ? plain(byte) : LETTER_OR_DIGIT.test(view.toString('utf8', at, at + 4))
}

/** Whether a word goes on up to `at`. An escape of JSON ends one. */
function wordBefore(view: Buffer, at: number): boolean {
  if (at === 0) return false
  if (view[at - 2] === BACKSLASH && 'bfnrt'.includes(String.fromCharCode(view[at - 1]))) {
    return false
  }
  if (view[at - 6] === BACKSLASH && view[at - 5] === 117) return false
  let start = at - 1
  while (start > 0 && (view[start] & 0xc0) === 0x80) start--
  return wordAt(view, start)
}

const upper = (byte: number): boolean => byte >= 65 && byte <= 90
const lower = (byte: number): boolean => byte >= 97 && byte <= 122

/** Whether a part of a name in camel case starts at `at` of the text as written. */
const partAt = (text: Buffer, at: number): boolean =>
  upper(text[at]) && (!upper(text[at - 1]) || lower(text[at + 1]))

/**
 * The part of a line that is searched: from `from` up to `to`, without the `skip` bytes at `gap`.
 * Null when the line is not searched.
 */
export type Within = (
  view: Buffer,
  start: number,
  end: number
) => { from: number; gap: number; skip: number; to: number } | null

/**
 * Which of `words` (folded, as a query's are) each line of `chunk` holds. `chunk` is whole lines,
 * each ending in a line break. `found` hears every line that holds some: its number in the chunk,
 * where it stands, and one bit a word. Answers how many lines there are.
 */
export function lineScanner(
  words: readonly string[]
): (
  chunk: Buffer,
  found: (line: number, start: number, end: number, mask: Uint32Array) => void,
  within?: Within
) => number {
  const needles = words.map((word) => Buffer.from(word))
  const prefix = words.map((word) => Array.from(word).length >= PREFIX_FROM)
  const width = Math.max(1, Math.ceil(words.length / 32))

  return (chunk, found, within) => {
    const { view, written } = folded(chunk)
    const starts = [0]
    for (let at = view.indexOf(NEWLINE); at >= 0; at = view.indexOf(NEWLINE, at + 1)) {
      starts.push(at + 1)
    }
    const lines = starts.length - 1
    const masks = new Uint32Array(lines * width)
    const regions = new Array<ReturnType<Within> | undefined>(within ? lines : 0)

    for (let word = 0; word < needles.length; word++) {
      const needle = needles[word]
      if (!needle.length) continue
      const slot = word >> 5
      const bit = 1 << (word & 31)
      let line = 0
      let at = view.indexOf(needle)
      while (at >= 0) {
        // Far lines are jumped to, near ones walked.
        if (starts[line + 1] <= at) {
          let step = 1
          while (line + step < lines && starts[line + step] <= at) step *= 2
          let low = line + (step >> 1)
          let high = Math.min(lines - 1, line + step)
          while (low < high) {
            const middle = (low + high + 1) >> 1
            if (starts[middle] <= at) low = middle
            else high = middle - 1
          }
          line = low
        }
        const end = at + needle.length
        let holds =
          (!wordBefore(view, at) || partAt(chunk, written(at))) &&
          (prefix[word] || end >= view.length || !wordAt(view, end) || partAt(chunk, written(end)))
        if (holds && within) {
          let region = regions[line]
          if (region === undefined) {
            region = regions[line] = within(view, starts[line], starts[line + 1] - 1)
          }
          holds =
            !!region &&
            at >= region.from &&
            at < region.to &&
            (at < region.gap || at >= region.gap + region.skip)
        }
        if (!holds) {
          at = view.indexOf(needle, at + 1)
          continue
        }
        masks[line * width + slot] |= bit
        if (line + 1 >= lines) break
        at = view.indexOf(needle, starts[line + 1])
      }
    }

    for (let line = 0; line < lines; line++) {
      const mask = masks.subarray(line * width, (line + 1) * width)
      if (mask.some((bits) => bits !== 0)) {
        found(line, written(starts[line]), written(starts[line + 1] - 1), mask)
      }
    }
    return lines
  }
}

export const holdsWord = (mask: ArrayLike<number>, word: number, from = 0): boolean =>
  (mask[from + (word >> 5)] & (1 << (word & 31))) !== 0

// ---- Which records answer -------------------------------------------------------

export interface Ranked<T> {
  record: T
  /** It holds every word of the query that made the list. */
  full: boolean
}

export interface Ranking<T> {
  /** Every record searched counts, also one that holds no word. */
  count: (records: number) => void
  /** One record that holds some word: its bits, its time, and what stands for it. */
  add: (mask: ArrayLike<number>, at: number, record: T) => void
  /** The list of each query, best first, at most `most`; the newest of equals first. */
  lists: () => Ranked<T>[][]
}

/**
 * `words` is how many there are, and each query is the numbers of its words among them. `most` cuts
 * each list: a caller that filters or groups what is listed gives none.
 */
export function ranking<T>(
  words: number,
  queries: readonly (readonly number[])[],
  most = Infinity
): Ranking<T> {
  const width = Math.max(1, Math.ceil(words / 32))
  const df = new Array<number>(words).fill(0)
  const masks: number[] = []
  const times: number[] = []
  const records: T[] = []
  let total = 0

  const listOf = (query: readonly number[], idf: readonly number[]): Ranked<T>[] => {
    let all = 0
    let present = 0
    for (const word of query) {
      all += idf[word]
      if (df[word]) present += idf[word]
    }
    interface Scored {
      at: number
      score: number
      full: boolean
      i: number
    }
    /** Negative when `a` comes first; of two equal in score and time, the later record does. */
    const order = (a: Scored, b: Scored): number => b.score - a.score || b.at - a.at || b.i - a.i
    const best: Scored[] = []
    for (let i = records.length - 1; i >= 0; i--) {
      let held = 0
      let score = 0
      for (const word of query) {
        if (!holdsWord(masks, word, i * width)) continue
        held++
        score += idf[word]
      }
      if (!held) continue
      const full = held === query.length
      const answers =
        full ||
        (held * 2 >= query.length && score >= FLOOR_SHARE * present) ||
        score >= RARE_SHARE * all
      if (!answers) continue
      const scored = { at: times[i], score, full, i }
      // Cut as it goes: a full log has a hundred thousand records, and the cut is small.
      if (most !== Infinity) {
        let place = best.length
        while (place && order(best[place - 1], scored) > 0) place--
        if (place >= most) continue
        best.splice(place, 0, scored)
        if (best.length > most) best.pop()
      } else best.push(scored)
    }
    if (most === Infinity) best.sort(order)
    return best.map(({ i, full }) => ({ record: records[i], full }))
  }

  return {
    count: (more) => {
      total += more
    },
    add: (mask, at, record) => {
      for (let word = 0; word < words; word++) if (holdsWord(mask, word)) df[word]++
      for (let slot = 0; slot < width; slot++) masks.push(mask[slot])
      times.push(at)
      records.push(record)
    },
    lists: () => {
      const idf = df.map((held) => Math.log(1 + (total - held + 0.5) / (held + 0.5)))
      return queries.map((query) => listOf(query, idf))
    }
  }
}

/**
 * One answer from the list of the query and those of its other phrasings, by the rule pages are
 * merged by: the query's full matches lead, at most {@link LEADS_MAX}, and every other follows by
 * its ranks in all the lists. An equal sum goes to the one a list named first.
 */
export function mergeLists<T>(
  lists: readonly (readonly T[])[],
  keyOf: (item: T) => unknown,
  isFull: (item: T) => boolean
): T[] {
  const held = new Map<unknown, { item: T; ranks: number[] }>()
  for (const list of lists) {
    list.forEach((item, i) => {
      const key = keyOf(item)
      let known = held.get(key)
      if (!known) held.set(key, (known = { item, ranks: [] }))
      known.ranks.push(i + 1)
    })
  }
  const leads = (lists[0] ?? []).filter(isFull).slice(0, LEADS_MAX).map(keyOf)
  const sum = (ranks: number[]): number =>
    [...ranks].sort((a, b) => a - b).reduce((all, rank) => all + 1 / (RRF_K + rank), 0)
  const rest = [...held.keys()]
    .filter((key) => !leads.includes(key))
    .sort((a, b) => sum(held.get(b)!.ranks) - sum(held.get(a)!.ranks))
  return [...leads, ...rest].map((key) => held.get(key)!.item)
}

/** The words of every query, each once, and each query as the numbers of its words among them. */
export function unionOf(queries: readonly (readonly string[])[]): {
  words: string[]
  queries: number[][]
} {
  const words: string[] = []
  const numbers = new Map<string, number>()
  const out = queries.map((query) =>
    query.map((word) => {
      let number = numbers.get(word)
      if (number === undefined) {
        numbers.set(word, (number = words.length))
        words.push(word)
      }
      return number
    })
  )
  return { words, queries: out }
}
