/* eslint-disable no-control-regex -- terminal sequences are control characters */
/**
 * Where the escape sequence a stream is inside of began (spec 2026-12-09 typing path, S-5a). A
 * snapshot holds the screen, not the parser, so the bytes of an unfinished sequence follow it.
 * The transitions are those of xterm 6.0.0's `EscapeSequenceParser`.
 */

export type SequenceKind = 'esc' | 'csi' | 'osc' | 'dcs' | 'sos' | 'pm' | 'apc'

export interface SequenceTracker {
  /** Read the next chunk of the stream, whose first byte is at offset `start`. */
  read(chunk: string, start: number): void
  /** The sequence open now and the offset of its introducer, or nothing outside one. */
  open(): { kind: SequenceKind; start: number } | undefined
}

/** What can begin a sequence outside one. */
const INTRODUCER = /[\x1b\x90\x98\x9b\x9d-\x9f]/g
/** What can end a string, or begin another sequence in its place. */
const OSC_END = /[\x07\x18\x1a\x1b\x80-\x9f]/g
const STRING_END = /[\x18\x1a\x1b\x80-\x9f]/g

/** The sequence an introducer of one code begins. */
const C1: Record<number, SequenceKind> = {
  0x1b: 'esc',
  0x90: 'dcs',
  0x98: 'sos',
  0x9b: 'csi',
  0x9d: 'osc',
  0x9e: 'pm',
  0x9f: 'apc'
}
/** The byte after ESC that opens a longer sequence. */
const AFTER_ESC: Record<string, SequenceKind> = {
  '[': 'csi',
  ']': 'osc',
  P: 'dcs',
  X: 'sos',
  '^': 'pm',
  _: 'apc'
}

export function createSequenceTracker(): SequenceTracker {
  let kind: SequenceKind | undefined
  /** ESC followed by an intermediate byte: the next final ends it, whatever it is. */
  let intermediate = false
  let start = 0

  return {
    read(chunk, offset) {
      /** The index in `chunk` of the introducer of the open sequence, when it is in this chunk. */
      let began = -1
      let i = 0
      const begin = (next: SequenceKind, at: number): void => {
        kind = next
        intermediate = false
        began = at
      }
      while (i < chunk.length) {
        if (kind !== 'esc' && kind !== 'csi') {
          // Nothing but these changes the state, so jump to the next one.
          const pattern = kind === undefined ? INTRODUCER : kind === 'osc' ? OSC_END : STRING_END
          pattern.lastIndex = i
          const found = pattern.exec(chunk)
          if (!found) break
          i = found.index
        }
        const code = chunk.charCodeAt(i)
        const introduced = C1[code]
        if (introduced) begin(introduced, i)
        else if (code === 0x18 || code === 0x1a || (code >= 0x80 && code <= 0x9f)) kind = undefined
        else if (kind === 'osc') {
          if (code === 0x07) kind = undefined
        } else if (kind === 'csi') {
          if (code >= 0x40 && code <= 0x7e) kind = undefined
          else if (code > 0x9f) kind = undefined
        } else if (kind === 'esc') {
          if (code < 0x20 || code === 0x7f) {
            // Executed or ignored inside the sequence.
          } else if (code <= 0x2f) intermediate = true
          else if (!intermediate && AFTER_ESC[chunk[i]!]) kind = AFTER_ESC[chunk[i]!]
          else kind = undefined
        }
        i++
      }
      if (kind !== undefined && began >= 0) {
        start = offset + Buffer.byteLength(chunk.slice(0, began), 'utf8')
      }
    },
    open: () => (kind === undefined ? undefined : { kind, start })
  }
}

/** The controls a parser executes in the middle of an ESC or CSI sequence. */
const EXECUTABLE = /[\x00-\x17\x19\x1c-\x1f]/g

/** An open sequence's bytes as a snapshot replays them: the model has already run its controls. */
export function replayable(kind: SequenceKind, bytes: string): string {
  if (kind !== 'esc' && kind !== 'csi') return bytes
  // The introducer itself may be the ESC, which is not one of them.
  return bytes.replace(EXECUTABLE, '')
}

/**
 * Stands for a sequence whose first bytes are gone: it opens one of the same kind that no handler
 * acts on, so the rest of the string is swallowed and nothing of it is printed.
 */
export const INERT_OPENER: Record<SequenceKind, string> = {
  esc: '\x1b%',
  csi: '\x1b[<',
  osc: '\x1b]7777;',
  dcs: '\x1bP!~',
  sos: '\x1bX',
  pm: '\x1b^',
  apc: '\x1b_'
}
