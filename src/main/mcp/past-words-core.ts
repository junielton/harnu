/**
 * The words of past sessions, looked up instead of read (search spec S-5), pure (ADR-0001). A
 * piece is a run of whole lines: its words once, sorted, folded and split exactly as
 * {@link lineScanner} finds them, and for each word the lines that hold it. Looking a query up
 * fills the same mask per line the scanner fills, so the ranking cannot tell the two apart.
 *
 * The scanner asks two things of a word of a query: a word of the line is this one, or, from
 * {@link PREFIX_FROM} letters, starts with it. A sorted list answers both.
 *
 * A piece is one buffer. Each word in byte order: how many bytes it shares with the one before (none
 * at each {@link BLOCK}th, where a search may start), how many follow, those bytes, then how many
 * lines hold it and the lines, as gaps or as one bit a line, whichever is shorter.
 */

import { folder, partAt, PREFIX_FROM, wordAt, wordBefore, type Within } from './command-search-core'

export interface Piece {
  /** How many lines. */
  lines: number
  data: Buffer
  /** Where each {@link BLOCK}th word starts in `data`. */
  blocks: Uint32Array
}

/** The most bytes of a word that are kept: a longer word of a query is left to the scanner. */
export const WORD_MAX = 32
/** The most lines of one piece: a line's number is two bytes while it is made. */
export const PIECE_LINES = 1 << 16
const BLOCK = 16

export const pieceBytes = (piece: Piece): number => piece.data.byteLength + piece.blocks.byteLength

/** Whether pieces can say which lines hold each of these words. */
export const canLookUp = (needles: readonly Buffer[]): boolean =>
  needles.every((needle) => needle.length <= WORD_MAX)

const BACKSLASH = 92

const PLAIN = new Uint8Array(128)
for (const char of 'abcdefghijklmnopqrstuvwxyz0123456789') PLAIN[char.charCodeAt(0)] = 1

/** How many bytes the character that starts with `byte` takes. */
const sizeOf = (byte: number): number => (byte < 0xc0 ? 1 : byte < 0xe0 ? 2 : byte < 0xf0 ? 3 : 4)

/** Whether `text` from `from` to `to` is shorter than a word that is found at a word's start. */
function short(view: Buffer, from: number, to: number): boolean {
  let chars = 0
  for (let at = from; at < to; at += sizeOf(view[at])) if (++chars >= PREFIX_FROM) return false
  return true
}

/**
 * Makes pieces, one after another, in the same working memory. `chunk` is whole lines, each ending
 * in a line break, at most {@link PIECE_LINES} of them.
 */
export function pieceMaker(within?: Within): (chunk: Buffer) => Piece {
  const fold = folder()
  let out = Buffer.allocUnsafe(1 << 18)
  let pairWord = new Uint32Array(1 << 16)
  let pairLine = new Uint16Array(1 << 16)

  return (chunk) => {
    const { view, shifts, shifted } = fold(chunk)
    const text = view.toString('latin1')
    const numbers = new Map<string, number>()
    const found: string[] = []
    /** The line that last held each word, so it is listed once. */
    const last: number[] = []
    const counts: number[] = []
    let pairs = 0
    let lines = 0
    let passed = 0
    /** Where the byte at `at` of the view stands in the chunk; asked going forward only. */
    const written = (at: number): number => {
      while (passed < shifted && shifts[passed * 2] <= at) passed++
      return passed ? at + shifts[passed * 2 - 1] : at
    }
    const put = (from: number, to: number): void => {
      const word = text.substring(from, Math.min(to, from + WORD_MAX))
      let number = numbers.get(word)
      if (number === undefined) {
        numbers.set(word, (number = found.length))
        found.push(word)
        last.push(-1)
        counts.push(0)
      }
      if (last[number] === lines) return
      last[number] = lines
      counts[number]++
      if (pairs === pairWord.length) {
        const words = new Uint32Array(pairs * 2)
        words.set(pairWord)
        pairWord = words
        const at = new Uint16Array(pairs * 2)
        at.set(pairLine)
        pairLine = at
      }
      pairWord[pairs] = number
      pairLine[pairs++] = lines
    }
    /** Every word of the view from `from` up to `to`, which is no part of a word. */
    const read = (from: number, to: number): void => {
      /** Where the words of the run at hand start, and where a part in camel case does. */
      const begins: number[] = []
      const parts: number[] = []
      let at = from
      while (at < to) {
        const byte = view[at]
        if (byte < 128 ? !PLAIN[byte] : !wordAt(view, at)) {
          at += sizeOf(byte)
          continue
        }
        let end = at
        begins.length = 0
        parts.length = 0
        while (end < to) {
          const next = view[end]
          if (next < 128 ? !PLAIN[next] : !wordAt(view, end)) break
          const where = written(end)
          const part = chunk[where] >= 65 && chunk[where] <= 90 && partAt(chunk, where)
          if (part) parts.push(end)
          // Inside a run, only an escape of JSON ends a word before this one.
          if (
            end === at ||
            part ||
            ((view[end - 2] === BACKSLASH || view[end - 6] === BACKSLASH) && !wordBefore(view, end))
          ) {
            begins.push(end)
          }
          end += sizeOf(next)
        }
        for (const begin of begins) {
          put(begin, end)
          // A short word is also found up to where a part in camel case starts.
          for (const part of parts) {
            if (part > begin && short(view, begin, part)) put(begin, part)
          }
        }
        at = end
      }
    }

    for (let start = 0; start < view.length; lines++) {
      let end = text.indexOf('\n', start)
      if (end < 0) end = view.length
      const region = within ? within(view, start, end) : { from: start, gap: end, skip: 0, to: end }
      if (region) {
        read(region.from, region.gap)
        read(region.gap + region.skip, region.to)
      }
      start = end + 1
    }

    const order = Array.from(found.keys()).sort((a, b) => (found[a] < found[b] ? -1 : 1))
    /** The lines of each word, together: where each word's start. */
    const from = new Uint32Array(found.length + 1)
    for (let number = 0; number < found.length; number++) {
      from[number + 1] = from[number] + counts[number]
    }
    const listed = new Uint16Array(pairs)
    const next = from.slice(0, found.length)
    for (let pair = 0; pair < pairs; pair++) listed[next[pairWord[pair]]++] = pairLine[pair]

    const bitmap = (lines + 7) >> 3
    const blocks = new Uint32Array(Math.ceil(found.length / BLOCK))
    let length = 0
    const byte = (value: number): void => {
      out[length++] = value
    }
    const number = (value: number): void => {
      while (value >= 128) {
        byte((value & 127) | 128)
        value >>>= 7
      }
      byte(value)
    }
    let previous = ''
    for (let i = 0; i < order.length; i++) {
      const word = found[order[i]]
      const count = counts[order[i]]
      const first = from[order[i]]
      const most = WORD_MAX + 16 + Math.min(count * 3, bitmap)
      if (length + most > out.length) {
        const wider = Buffer.allocUnsafe(out.length * 2 + most)
        out.copy(wider, 0, 0, length)
        out = wider
      }
      let shared = 0
      if (i % BLOCK) {
        while (shared < word.length && word.charCodeAt(shared) === previous.charCodeAt(shared)) {
          shared++
        }
      } else blocks[i / BLOCK] = length
      previous = word
      number(shared)
      number(word.length - shared)
      for (let at = shared; at < word.length; at++) byte(word.charCodeAt(at))
      let gaps = 0
      for (let at = first, last = -1; at < first + count; last = listed[at++]) {
        const gap = listed[at] - last
        gaps += gap < 128 ? 1 : gap < 16384 ? 2 : 3
      }
      const dense = gaps > bitmap
      number(count * 2 + (dense ? 1 : 0))
      if (dense) {
        out.fill(0, length, length + bitmap)
        for (let at = first; at < first + count; at++) {
          out[length + (listed[at] >> 3)] |= 1 << (listed[at] & 7)
        }
        length += bitmap
      } else {
        for (let at = first, last = -1; at < first + count; last = listed[at++]) {
          number(listed[at] - last)
        }
      }
    }
    const data = Buffer.allocUnsafeSlow(length)
    out.copy(data, 0, 0, length)
    return { lines, data, blocks }
  }
}

/** Below zero when `word` (its first `length` bytes) comes before `needle`; zero when it starts with it. */
function compare(word: Buffer, from: number, length: number, needle: Buffer): number {
  const common = Math.min(length, needle.length)
  for (let at = 0; at < common; at++) {
    const by = word[from + at] - needle[at]
    if (by) return by
  }
  return length < needle.length ? -1 : 0
}

/** The word at hand while a piece is read. */
const read = Buffer.alloc(WORD_MAX)

/**
 * Sets, for each of `needles` (words of queries, folded) a line of the piece holds, the word's bit
 * in that line's mask; `masks` has `width` numbers a line, all zero. The needles are ones
 * {@link canLookUp} takes.
 */
export function lookUp(
  piece: Piece,
  needles: readonly Buffer[],
  masks: Uint32Array,
  width: number
): void {
  const { data, blocks, lines } = piece
  const bitmap = (lines + 7) >> 3
  let at = 0
  const number = (): number => {
    let value = 0
    let shift = 0
    let byte = data[at++]
    while (byte >= 128) {
      value |= (byte & 127) << shift
      shift += 7
      byte = data[at++]
    }
    return value | (byte << shift)
  }
  for (let word = 0; word < needles.length; word++) {
    const needle = needles[word]
    if (!needle.length) continue
    const prefix = Array.from(needle.toString('utf8')).length >= PREFIX_FROM
    const slot = word >> 5
    const bit = 1 << (word & 31)
    // The last block whose first word comes before the needle: the ones that match follow it.
    let low = 0
    let high = blocks.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      // At a block's first word nothing is shared: one zero byte, then how long it is.
      at = blocks[middle] + 1
      const length = number()
      if (compare(data, at, length, needle) < 0) low = middle
      else high = middle - 1
    }
    at = blocks[low] ?? data.length
    while (at < data.length) {
      const shared = number()
      const rest = number()
      data.copy(read, shared, at, at + rest)
      at += rest
      const order = compare(read, 0, shared + rest, needle)
      // A longer word that starts with a short one is not that word; the word itself comes first.
      if (order > 0 || (order === 0 && !prefix && shared + rest !== needle.length)) break
      const coded = number()
      const count = coded >> 1
      if (coded & 1) {
        if (order === 0) {
          for (let byte = 0; byte < bitmap; byte++) {
            for (let bits = data[at + byte], line = byte * 8; bits; bits >>= 1, line++) {
              if (bits & 1) masks[line * width + slot] |= bit
            }
          }
        }
        at += bitmap
      } else {
        for (let k = 0, line = -1; k < count; k++) {
          line += number()
          if (order === 0) masks[line * width + slot] |= bit
        }
      }
    }
  }
}
