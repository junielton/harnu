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

const BACKSLASH = 92

// ---- Folding --------------------------------------------------------------------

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

/** A typed array that holds `length`, the one given when it already does. */
const roomFor = <T extends Int32Array | Uint32Array>(array: T, length: number): T =>
  array.length >= length
    ? array
    : (new (array.constructor as new (n: number) => T)(length * 2) as T)

/**
 * Folds one text after another into the same memory: lower case, accents gone. A full log is a
 * hundred chunks, so nothing is made anew for each.
 */
export function folder(): (text: Buffer) => { view: Buffer; shifts: Int32Array; shifted: number } {
  let out = Buffer.alloc(0)
  let out32 = new Uint32Array(0)
  /** Where each two-byte character that may fold starts. */
  let leads = new Int32Array(1024)
  /** After each byte that is gone: where the view goes on, and how many bytes are gone by then. */
  let shifts = new Int32Array(1024)

  return (text) => {
    if (out.length < text.length) {
      const memory = new ArrayBuffer((text.length * 2 + 3) & ~3)
      out = Buffer.from(memory)
      out32 = new Uint32Array(memory)
    }
    let found = 0
    const one = (i: number): void => {
      const byte = text[i]
      out[i] = byte >= 65 && byte <= 90 ? byte + 32 : byte
      if (byte < 0xc3 || byte >= 0xe0) return
      if (found === leads.length) {
        const more = new Int32Array(found * 2)
        more.set(leads)
        leads = more
      }
      leads[found++] = i
    }
    // Four bytes at once where all are ASCII, which most of a log is.
    const words = text.byteOffset % 4 ? 0 : text.length >>> 2
    const text32 = new Uint32Array(text.buffer, words ? text.byteOffset : 0, words)
    for (let w = 0; w < words; w++) {
      const four = text32[w]
      if (four & 0x80808080) {
        for (let i = w * 4; i < w * 4 + 4; i++) one(i)
      } else {
        // A byte from `A` to `Z` gets its 0x20 bit.
        out32[w] = four | (((four + 0x3f3f3f3f) & ~(four + 0x25252525) & 0x80808080) >>> 2)
      }
    }
    for (let i = words * 4; i < text.length; i++) one(i)

    shifts = roomFor(shifts, found * 2)
    let shifted = 0
    let kept = 0
    let done = 0
    let gone = 0
    for (let n = 0; n < found; n++) {
      const at = leads[n]
      // Damaged bytes: without a second byte of its own, a first one is left as it is.
      const to =
        (text[at + 1] & 0xc0) === 0x80 && FOLDED[((text[at] & 31) << 6) | (text[at + 1] & 63)]
      if (!to) continue
      out.copyWithin(kept, done, at)
      kept += at - done
      for (const byte of to) out[kept++] = byte
      done = at + 2
      if (to.length === 2) continue
      gone += 2 - to.length
      shifts[shifted++] = kept
      shifts[shifted++] = gone
    }
    out.copyWithin(kept, done, text.length)
    return { view: out.subarray(0, kept + text.length - done), shifts, shifted: shifted >> 1 }
  }
}

// ---- Where a word stands --------------------------------------------------------

const LETTER_OR_DIGIT = /^[\p{L}\p{M}\p{N}]/u

const plain = (byte: number): boolean =>
  (byte >= 97 && byte <= 122) || (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90)

/** How many bytes the character at `at` takes: no more than follow it as its own. */
export function sizeAt(view: Buffer, at: number): number {
  const first = view[at]
  const most = first < 0xc0 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4
  let size = 1
  while (size < most && (view[at + size] & 0xc0) === 0x80) size++
  return size
}

/** Whether the character that starts at `at` is part of a word. */
export function wordAt(view: Buffer, at: number): boolean {
  const byte = view[at]
  return byte < 0x80 ? plain(byte) : LETTER_OR_DIGIT.test(view.toString('utf8', at, at + 4))
}

/** `b`, `f`, `n`, `r`, `t`: what may follow the backslash of an escape of JSON. */
const escaped = (byte: number): boolean =>
  byte === 98 || byte === 102 || byte === 110 || byte === 114 || byte === 116

/** Whether a word goes on up to `at`. An escape of JSON ends one. */
export function wordBefore(view: Buffer, at: number): boolean {
  if (at === 0) return false
  let start = at - 1
  if (view[start] >= 0x80) {
    while (start > 0 && (view[start] & 0xc0) === 0x80) start--
    // A stray byte of no character, as damage leaves, ends a word.
    return start + sizeAt(view, start) === at && wordAt(view, start)
  }
  if (!plain(view[start])) return false
  if (view[at - 2] === BACKSLASH && escaped(view[start])) return false
  // `\uXXXX`
  return !(view[at - 6] === BACKSLASH && view[at - 5] === 117)
}

const upper = (byte: number): boolean => byte >= 65 && byte <= 90
const lower = (byte: number): boolean => byte >= 97 && byte <= 122

/** Whether a part of a name in camel case starts at `at` of the text as written. */
export const partAt = (text: Buffer, at: number): boolean =>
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
 * where it stands, and one bit a word, to be read before it returns. Answers how many lines there
 * are.
 */
export function lineScanner(
  words: readonly string[]
): (
  chunk: Buffer,
  found: (line: number, start: number, end: number, mask: Uint32Array) => void,
  within?: Within
) => number {
  const needles = words.map((word) => Buffer.from(word).toString('latin1'))
  const prefix = words.map((word) => Array.from(word).length >= PREFIX_FROM)
  const width = Math.max(1, Math.ceil(words.length / 32))
  const fold = folder()
  let starts = new Int32Array(4096)
  let masks = new Uint32Array(4096)
  /** Of each line asked: from, gap, skip, to; `from` is -1 until asked and -2 when not searched. */
  let regions = new Int32Array(0)
  const mask = new Uint32Array(width)
  /** The folding of the chunk at hand. */
  let last: ReturnType<ReturnType<typeof folder>>

  return (chunk, found, within) => {
    const { view, shifts, shifted } = (last = fold(chunk))
    // One char a byte: a string is searched many times faster than a buffer, hit after hit.
    const text = view.toString('latin1')
    let lines = 0
    starts[0] = 0
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
      if (lines + 1 === starts.length) {
        const more = new Int32Array(starts.length * 2)
        more.set(starts)
        starts = more
      }
      starts[++lines] = at + 1
    }
    masks = roomFor(masks, lines * width)
    masks.fill(0, 0, lines * width)
    if (within) {
      regions = roomFor(regions, lines * 4)
      regions.fill(-1, 0, lines * 4)
    }
    /** Where the byte at `at` of the view stands in the text as written, given how many shifts. */
    const written = (at: number, passed: number): number =>
      passed ? at + shifts[passed * 2 - 1] : at

    for (let word = 0; word < needles.length; word++) {
      const needle = needles[word]
      if (!needle.length) continue
      const slot = word >> 5
      const bit = 1 << (word & 31)
      const whole = !prefix[word]
      let line = 0
      /** The shifts before the hit at hand: hits only go forward. */
      let passed = 0
      let at = text.indexOf(needle)
      while (at >= 0) {
        while (passed < shifted && shifts[passed * 2] <= at) passed++
        const end = at + needle.length
        // Most hits of a short word are inside another: they are left first.
        if (
          (wordBefore(view, at) && !partAt(chunk, written(at, passed))) ||
          (whole && end < view.length && wordAt(view, end) && !endsPart(chunk, view, end, passed))
        ) {
          at = text.indexOf(needle, at + 1)
          continue
        }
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
        if (within) {
          const r = line * 4
          if (regions[r] === -1) {
            const region = within(view, starts[line], starts[line + 1] - 1)
            regions[r] = region ? region.from : -2
            if (region) {
              regions[r + 1] = region.gap
              regions[r + 2] = region.skip
              regions[r + 3] = region.to
            }
          }
          const from = regions[r]
          const gap = regions[r + 1]
          if (
            from === -2 ||
            at < from ||
            at >= regions[r + 3] ||
            (at >= gap && at < gap + regions[r + 2])
          ) {
            at = text.indexOf(needle, at + 1)
            continue
          }
        }
        masks[line * width + slot] |= bit
        if (line + 1 >= lines) break
        at = text.indexOf(needle, starts[line + 1])
      }
    }

    let passed = 0
    const whereWritten = (at: number): number => {
      while (passed < shifted && shifts[passed * 2] <= at) passed++
      return written(at, passed)
    }
    for (let line = 0; line < lines; line++) {
      let held = 0
      for (let slot = 0; slot < width; slot++) held |= mask[slot] = masks[line * width + slot]
      if (held) {
        found(line, whereWritten(starts[line]), whereWritten(starts[line + 1] - 1), mask)
      }
    }
    return lines
  }

  /** Whether a part in camel case starts at `end`, which `passed` shifts or more precede. */
  function endsPart(chunk: Buffer, view: Buffer, end: number, passed: number): boolean {
    if (end >= view.length) return true
    const { shifts, shifted } = last
    let k = passed
    while (k < shifted && shifts[k * 2] <= end) k++
    return partAt(chunk, k ? end + shifts[k * 2 - 1] : end)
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
  /**
   * The list of each query, best first, at most `most`; the newest of equals first. A record that
   * is not `seen` is as if never added: it takes no place and weighs on no word.
   */
  lists: (pause: () => Promise<unknown>, seen?: (record: T) => boolean) => Promise<Ranked<T>[][]>
}

/**
 * `words` is how many there are, and each query is the numbers of its words among them. `most` cuts
 * each list: a caller that filters or groups what is listed gives none. `latestFirst` says the
 * records are added from the latest to the earliest, so that of two equals the one added first wins.
 */
export function ranking<T>(
  words: number,
  queries: readonly (readonly number[])[],
  most = Infinity,
  latestFirst = false
): Ranking<T> {
  const width = Math.max(1, Math.ceil(words / 32))
  const df = new Array<number>(words).fill(0)
  const masks: number[] = []
  const times: number[] = []
  const records: T[] = []
  let total = 0

  const listOf = (
    query: readonly number[],
    idf: readonly number[],
    hidden: ReadonlySet<number>
  ): Ranked<T>[] => {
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
    const order = (a: Scored, b: Scored): number =>
      b.score - a.score || b.at - a.at || (latestFirst ? a.i - b.i : b.i - a.i)
    const best: Scored[] = []
    // From the latest: most records then fall past the cut at its last place.
    for (let n = 0; n < records.length; n++) {
      const i = latestFirst ? n : records.length - 1 - n
      if (hidden.has(i)) continue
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
    lists: async (pause, seen) => {
      const holding = [...df]
      const hidden = new Set<number>()
      if (seen) {
        for (let i = 0; i < records.length; i++) {
          if (seen(records[i])) continue
          hidden.add(i)
          for (let word = 0; word < words; word++) {
            if (holdsWord(masks, word, i * width)) holding[word]--
          }
        }
      }
      const idf = holding.map((held) => Math.log(1 + (total - held + 0.5) / (held + 0.5)))
      const out: Ranked<T>[][] = []
      for (const query of queries) {
        await pause()
        out.push(listOf(query, idf, hidden))
      }
      return out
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
  // The sum of each, once: a list of thousands is compared far more often than that.
  const sums = new Map([...held].map(([key, { ranks }]) => [key, sum(ranks)]))
  const rest = [...held.keys()]
    .filter((key) => !leads.includes(key))
    .sort((a, b) => sums.get(b)! - sums.get(a)!)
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
