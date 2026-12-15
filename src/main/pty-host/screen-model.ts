/**
 * The screen of one PTY as the host holds it (spec 2026-12-09 typing path, S-5a): a headless xterm
 * fed the same stream, with the same offsets, as a window's xterm.
 *
 * It is the only answerer of terminal queries: its replies are what the app's xterm with its addons
 * would have sent (`tests/fixtures/terminal-query-replies.json` records them), written to the
 * process by the host. It also answers a reveal: the bytes after an offset, when it still holds
 * them, or else its own state as a stream a terminal can be rebuilt from.
 */
import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'
import { createSequenceTracker, INERT_OPENER, replayable } from './open-sequence'
import type { TerminalLooks } from './protocol'
import { createScreenColors, type ColorEvent } from './screen-colors'

export const SCROLLBACK = 10_000
/** How much of the stream a suffix can come from (D-7). */
export const REVEAL_BUFFER_BYTES = 1024 * 1024
/** Unparsed bytes that pause the process, and the level that frees it. */
export const BACKLOG_HIGH = 4 * 1024 * 1024
export const BACKLOG_LOW = 1024 * 1024
/** What one turn feeds a model at most, so a flooding one does not hold the others up. */
const TURN_BYTES = 64 * 1024

/** The sixel palette the image addon starts with, and the largest it takes. */
const PALETTE_DEFAULT = 256
const PALETTE_MAX = 4096
/** The side of the largest square image the addon takes, from its pixel limit. */
const IMAGE_SIDE_MAX = 4096

export interface ScreenReveal {
  /** `suffix`: the bytes after the offset asked for. `snapshot`: reset, then write `data`. */
  kind: 'suffix' | 'snapshot'
  data: string
  /** The offset `data` brings a terminal to. */
  endSeq: number
  cols: number
  rows: number
}

export interface HostScreen {
  /**
   * Feed a chunk as it was sent, `seq` the offset just after it. A query in it is answered with
   * `reply`, once the chunk is parsed.
   */
  write(data: string, seq: number, reply: (data: string) => void): void
  /** Takes its place after what was written. */
  resize(cols: number, rows: number): void
  looks(looks: TerminalLooks): void
  /**
   * The state at the offset written so far, for a terminal that has applied the stream up to
   * `fromSeq`. A suffix is answered at once; a snapshot once the model has parsed up to it.
   */
  reveal(fromSeq: number | 'none', answer: (reveal: ScreenReveal) => void): void
  dispose(): void
}

/** A model's turn to parse: it feeds its terminal and calls `done` once that is parsed. */
type Turn = (done: () => void) => void

export interface ParseTurns {
  /** `turn` has something to parse. */
  wait(turn: Turn): void
  /** `turn` has nothing left to do, ever. */
  leave(turn: Turn): void
}

/**
 * One model has bytes in its terminal at a time, the rest wait in line. Every xterm parses on a
 * timer of its own, so PTYs that print on the same tick put as many parses ahead of the next read:
 * a key and its echo would wait for all of them. Handing over when a parse ends is enough: the next
 * terminal's timer is a new one, which the loop runs only after it has read what waits on it.
 */
export function createParseTurns(): ParseTurns {
  const waiting = new Set<Turn>()
  let running: Turn | undefined

  const next = (): void => {
    if (running) return
    const [turn] = waiting
    if (!turn) return
    waiting.delete(turn)
    running = turn
    turn(() => release(turn))
  }
  const release = (turn: Turn): void => {
    if (running !== turn) return
    running = undefined
    next()
  }

  return {
    wait(turn) {
      waiting.add(turn)
      next()
    },
    leave(turn) {
      waiting.delete(turn)
      release(turn)
    }
  }
}

export interface HostScreenOptions {
  /** Shared by the models of one host. */
  turns: ParseTurns
  cols: number
  rows: number
  looks?: TerminalLooks
  /** True when the unparsed backlog passes the high mark, false once it drains. */
  onBacklog(paused: boolean): void
}

interface Chunk {
  start: number
  end: number
  data: string
}

interface Attributes {
  isBold(): number
  isDim(): number
  isItalic(): number
  isUnderline(): number
  isBlink(): number
  isInverse(): number
  isInvisible(): number
  isStrikethrough(): number
  isOverline(): number
  isFgRGB(): boolean
  isFgPalette(): boolean
  getFgColor(): number
  isBgRGB(): boolean
  isBgPalette(): boolean
  getBgColor(): number
}

interface BufferState {
  x: number
  y: number
  ybase: number
  scrollTop: number
  scrollBottom: number
  savedX: number
  savedY: number
  savedCurAttrData: Attributes
  lines: { length: number; get(index: number): { length: number } | undefined }
}

/** What xterm 6.0.0 keeps out of its public API and a snapshot needs. */
interface Internals {
  coreService: { isCursorHidden: boolean }
  coreMouseService: { activeEncoding: string }
  _bufferService: { buffers: { active: BufferState; normal: BufferState } }
  _inputHandler: {
    onColor(listener: (events: ColorEvent[]) => void): void
    _curAttrData: Attributes
  }
}

/** The sequence that gives a terminal exactly these attributes. */
function sgr(attributes: Attributes): string {
  const codes = [0]
  const flags: [number, number][] = [
    [attributes.isBold(), 1],
    [attributes.isDim(), 2],
    [attributes.isItalic(), 3],
    [attributes.isUnderline(), 4],
    [attributes.isBlink(), 5],
    [attributes.isInverse(), 7],
    [attributes.isInvisible(), 8],
    [attributes.isStrikethrough(), 9],
    [attributes.isOverline(), 53]
  ]
  for (const [set, code] of flags) if (set) codes.push(code)
  const colour = (base: number, rgb: boolean, palette: boolean, value: number): void => {
    if (rgb) codes.push(base, 2, (value >> 16) & 255, (value >> 8) & 255, value & 255)
    else if (palette) codes.push(base, 5, value)
  }
  colour(38, attributes.isFgRGB(), attributes.isFgPalette(), attributes.getFgColor())
  colour(48, attributes.isBgRGB(), attributes.isBgPalette(), attributes.getBgColor())
  return `\x1b[${codes.join(';')}m`
}

/** Zero-based, as the buffer counts. */
const moveTo = (row: number, col: number): string => `\x1b[${row + 1};${col + 1}H`

const ALTERNATE_SWITCH = '\x1b[?1049h\x1b[H'

export function createHostScreen(options: HostScreenOptions): HostScreen {
  const term = new Terminal({
    cols: options.cols,
    rows: options.rows,
    scrollback: SCROLLBACK,
    // What the app's xterm has: DECRQM and DECRQSS report them.
    cursorBlink: true,
    // The two pixel reports are off in a headless build unless asked for, and a handler for one is
    // not even called.
    windowOptions: { getWinSizeChars: true, getWinSizePixels: true, getCellSizePixels: true },
    allowProposedApi: true
  })
  const serializer = new SerializeAddon()
  // The addon is typed against the browser build; it reads the same buffer and modes.
  term.loadAddon(serializer as unknown as Parameters<Terminal['loadAddon']>[0])
  const core = (term as unknown as { _core: Internals })._core

  let cell = options.looks?.cell
  const colors = createScreenColors(options.looks)
  let palette = PALETTE_DEFAULT
  let size = { cols: options.cols, rows: options.rows }

  /* ---- Replies ---------------------------------------------------------------------------------- */

  /** Who each chunk not yet parsed is answered to: the first is the one being parsed. */
  const answerTo: ((data: string) => void)[] = []
  const send = (data: string): void => answerTo[0]?.(data)

  term.onData(send)
  core._inputHandler.onColor((events) => {
    const replies = colors.apply(events)
    if (replies) send(replies)
  })

  const parser = term.parser
  // The image addon's answers, which change what a plain xterm would say.
  parser.registerCsiHandler({ final: 'c' }, (params) => {
    if (!params[0]) send('\x1b[?62;4;9;22c')
    return true
  })
  parser.registerCsiHandler({ prefix: '?', final: 'S' }, (params) => {
    if (params.length < 2) return true
    const [item, action, value] = params
    const report = (...fields: unknown[]): void =>
      send(`\x1b[?${String(item)};${fields.join(';')}S`)
    if (item === 1) {
      if (action === 1) report(0, palette)
      else if (action === 2) report(0, (palette = PALETTE_DEFAULT))
      else if (action === 3) {
        if (typeof value === 'number' && value <= PALETTE_MAX) report(0, (palette = value))
        else report(2)
      } else if (action === 4) report(0, PALETTE_MAX)
      else report(2)
    } else if (item === 2) {
      // The canvas size needs a renderer: that one query gets no reply.
      if (action === 4) report(0, IMAGE_SIDE_MAX, IMAGE_SIDE_MAX)
      else if (action !== 1) report(2)
    } else report(1)
    return true
  })
  const resetPalette = (): boolean => {
    palette = PALETTE_DEFAULT
    return false
  }
  parser.registerCsiHandler({ intermediates: '!', final: 'p' }, resetPalette)
  parser.registerEscHandler({ final: 'c' }, resetPalette)
  // The window reports in pixels, which the browser build answers from its renderer.
  parser.registerCsiHandler({ final: 't' }, (params) => {
    if (!cell) return false
    if (params[0] === 14 && params[1] !== 2) {
      const height = (term.rows * cell.height).toFixed(0)
      send(`\x1b[4;${height};${(term.cols * cell.width).toFixed(0)}t`)
    } else if (params[0] === 16) {
      send(`\x1b[6;${cell.height.toFixed(0)};${cell.width.toFixed(0)}t`)
    }
    return false
  })

  /* ---- The queue --------------------------------------------------------------------------------- */

  /** What the terminal has not been given yet, in order. */
  const jobs: { data: string; bytes: number; parsed: () => void }[] = []
  const parse: Turn = (done) => {
    let fed = 0
    let last = false
    while (!last) {
      const job = jobs.shift()!
      fed += job.bytes
      const ends = jobs.length === 0 || fed >= TURN_BYTES
      last = ends
      term.write(job.data, () => {
        job.parsed()
        if (!ends) return
        done()
        if (jobs.length > 0) options.turns.wait(parse)
      })
    }
  }
  /** Run `parsed` once the terminal has parsed `data`, after everything queued before it. */
  const later = (data: string, parsed: () => void): void => {
    jobs.push({ data, bytes: Buffer.byteLength(data, 'utf8'), parsed })
    options.turns.wait(parse)
  }

  /* ---- The stream -------------------------------------------------------------------------------- */

  const tracker = createSequenceTracker()
  const chunks: Chunk[] = []
  let endSeq = 0
  /** The offset the last resize took its place at. */
  let resizedAt: number | undefined
  let pending = 0
  let backlogged = false

  const weigh = (): void => {
    const next = backlogged ? pending >= BACKLOG_LOW : pending > BACKLOG_HIGH
    if (next === backlogged) return
    backlogged = next
    options.onBacklog(next)
  }

  /** Where the buffer a suffix comes from begins. */
  const floor = (): number =>
    chunks.length === 0 ? endSeq : Math.max(chunks[0]!.start, endSeq - REVEAL_BUFFER_BYTES)

  /** The stream from `from`, an offset on a code point, to here. */
  const since = (from: number): string => {
    let out = ''
    for (const chunk of chunks) {
      if (chunk.end <= from) continue
      out +=
        chunk.start >= from
          ? chunk.data
          : Buffer.from(chunk.data, 'utf8')
              .subarray(from - chunk.start)
              .toString('utf8')
    }
    return out
  }

  /* ---- The snapshot ------------------------------------------------------------------------------ */

  const region = (buffer: BufferState): string =>
    buffer.scrollTop === 0 && buffer.scrollBottom === term.rows - 1
      ? ''
      : `\x1b[${buffer.scrollTop + 1};${buffer.scrollBottom + 1}r`

  const savedRow = (buffer: BufferState): number => Math.max(buffer.savedY - buffer.ybase, 0)

  const modes = (): string => {
    const m = term.modes
    const tracking = { none: '', x10: '9', vt200: '1000', drag: '1002', any: '1003' }
    const encoding = core.coreMouseService.activeEncoding
    return [
      m.applicationCursorKeysMode && '\x1b[?1h',
      m.applicationKeypadMode && '\x1b[?66h',
      m.bracketedPasteMode && '\x1b[?2004h',
      m.insertMode && '\x1b[4h',
      m.reverseWraparoundMode && '\x1b[?45h',
      m.sendFocusMode && '\x1b[?1004h',
      !m.wraparoundMode && '\x1b[?7l',
      m.mouseTrackingMode !== 'none' && `\x1b[?${tracking[m.mouseTrackingMode]}h`,
      encoding === 'SGR' && '\x1b[?1006h',
      encoding === 'SGR_PIXELS' && '\x1b[?1016h',
      m.originMode && '\x1b[?6h'
    ]
      .filter(Boolean)
      .join('')
  }

  /** Put the cursor where it is, the wrap it may be waiting on included. */
  const cursor = (buffer: BufferState): string => {
    const top = term.modes.originMode ? buffer.scrollTop : 0
    if (buffer.x < term.cols) return moveTo(buffer.y - top, buffer.x)
    // No sequence moves the cursor past the last column: printing the last cell again does.
    const line = term.buffer.active.getLine(buffer.ybase + buffer.y)!
    let col = term.cols - 1
    if (line.getCell(col)!.getWidth() === 0) col--
    const cell = line.getCell(col)!
    return (
      moveTo(buffer.y - top, col) +
      sgr(cell as unknown as Attributes) +
      (cell.getChars() || ' ') +
      sgr(core._inputHandler._curAttrData)
    )
  }

  /**
   * The text of both screens, as far as the grid shows it. The alternate screen keeps the cells a
   * narrower grid cut off, and the serializer would write them into the rows below.
   */
  function serializeShown(): string {
    const { active, normal } = core._bufferService.buffers
    const cut: { line: { length: number }; length: number }[] = []
    for (const buffer of new Set([active, normal])) {
      for (let i = 0; i < buffer.lines.length; i++) {
        const line = buffer.lines.get(i)
        if (!line || line.length <= term.cols) continue
        cut.push({ line, length: line.length })
        line.length = term.cols
      }
    }
    try {
      return serializer.serialize({ excludeModes: true })
    } finally {
      // A wider grid shows them again.
      for (const { line, length } of cut) line.length = length
    }
  }

  function snapshot(): string {
    const { active, normal } = core._bufferService.buffers
    let out = serializeShown()
    if (term.buffer.active.type === 'alternate') {
      // The switch saves the normal cursor, so put it where the program's saved one is, and the
      // normal screen's region with it.
      const at = out.lastIndexOf(ALTERNATE_SWITCH)
      out =
        out.slice(0, at) +
        region(normal) +
        moveTo(savedRow(normal), Math.min(normal.savedX, term.cols - 1)) +
        out.slice(at)
    }
    out +=
      sgr(active.savedCurAttrData) +
      moveTo(savedRow(active), Math.min(active.savedX, term.cols - 1)) +
      '\x1b7' +
      sgr(core._inputHandler._curAttrData)
    out += region(active) + modes() + cursor(active)
    if (core.coreService.isCursorHidden) out += '\x1b[?25l'
    return out + colors.changed()
  }

  return {
    write(data, seq, reply) {
      const bytes = Buffer.byteLength(data, 'utf8')
      const start = seq - bytes
      endSeq = seq
      chunks.push({ start, end: seq, data })
      while (chunks.length > 1 && seq - chunks[0]!.end >= REVEAL_BUFFER_BYTES) chunks.shift()
      tracker.read(data, start)
      answerTo.push(reply)
      pending += bytes
      later(data, () => {
        answerTo.shift()
        pending -= bytes
        weigh()
      })
      weigh()
    },
    resize(cols, rows) {
      if (cols === size.cols && rows === size.rows) return
      size = { cols, rows }
      resizedAt = endSeq
      later('', () => term.resize(cols, rows))
    },
    looks(next) {
      cell = next.cell
      // After what was written: a chunk already sent keeps the colours it was printed with.
      later('', () => colors.theme(next))
    },
    reveal(fromSeq, answer) {
      const at = endSeq
      const held = floor()
      const suffix =
        fromSeq === 'none'
          ? resizedAt === undefined && held === 0
          : fromSeq >= held && fromSeq <= at && (resizedAt === undefined || resizedAt < fromSeq)
      if (suffix) {
        const data = since(fromSeq === 'none' ? 0 : fromSeq)
        answer({ kind: 'suffix', data, endSeq: at, ...size })
        return
      }
      const open = tracker.open()
      const tail = !open
        ? ''
        : open.start >= held
          ? replayable(open.kind, since(open.start))
          : INERT_OPENER[open.kind]
      later('', () =>
        answer({
          kind: 'snapshot',
          data: snapshot() + tail,
          endSeq: at,
          cols: term.cols,
          rows: term.rows
        })
      )
    },
    dispose() {
      options.turns.leave(parse)
      jobs.length = 0
      answerTo.length = 0
      term.dispose()
    }
  }
}
