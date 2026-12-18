/**
 * The screen model of one PTY (spec 2026-12-09 typing path, S-5a, S-5a2): a headless xterm fed the
 * same stream as a window's xterm, and the thread that serves such models over messages.
 *
 * It is the only answerer of terminal queries: its replies are what the app's xterm with its addons
 * would have sent (`tests/fixtures/terminal-query-replies.json` records them). It also writes down
 * its own state as a stream a terminal can be rebuilt from. It writes to no process and keeps no
 * copy of the stream: the host does both (`screen-host.ts`).
 *
 * Importing this file does nothing: the worker entry, or the host thread, starts the serving.
 */
import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'
import type { TerminalLooks } from './protocol'
import { createScreenColors, type ColorEvent } from './screen-colors'
import type { FromScreen, ToScreen } from './screen-protocol'

export const SCROLLBACK = 10_000
/** What one turn feeds a model at most, so a flooding one does not hold the others up. */
const TURN_BYTES = 64 * 1024

/** The sixel palette the image addon starts with, and the largest it takes. */
const PALETTE_DEFAULT = 256
const PALETTE_MAX = 4096
/** The side of the largest square image the addon takes, from its pixel limit. */
const IMAGE_SIDE_MAX = 4096

export interface ScreenState {
  data: string
  cols: number
  rows: number
}

export interface ScreenModel {
  /** Feed a chunk; `parsed` gets the replies to the queries in it, once it is parsed. */
  write(data: string, parsed: (replies: string[]) => void): void
  /** Takes its place after what was written, as `theme` and `snapshot` do. */
  resize(cols: number, rows: number): void
  theme(looks: TerminalLooks): void
  /** A stream that rebuilds a terminal into this state; nothing if it cannot be made. */
  snapshot(answer: (state?: ScreenState) => void): void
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

export interface ScreenModelOptions {
  /** Shared by the models of one thread. */
  turns: ParseTurns
  cols: number
  rows: number
  looks?: TerminalLooks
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

export function createScreenModel(options: ScreenModelOptions): ScreenModel {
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

  /* ---- Replies ---------------------------------------------------------------------------------- */

  /** The answers of the chunk being parsed, the one next in line. */
  let replies: string[] = []
  const send = (data: string): void => void replies.push(data)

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
      // A job that throws must not keep the turn: no model of this thread would parse again.
      const finish = (): void => {
        try {
          job.parsed()
        } finally {
          if (ends) {
            done()
            if (jobs.length > 0) options.turns.wait(parse)
          }
        }
      }
      try {
        term.write(job.data, finish)
      } catch {
        // The terminal refused it: it still leaves the queue, in its place.
        term.write('', finish)
      }
    }
  }
  /** Run `parsed` once the terminal has parsed `data`, after everything queued before it. */
  const later = (data: string, parsed: () => void): void => {
    jobs.push({ data, bytes: Buffer.byteLength(data, 'utf8'), parsed })
    options.turns.wait(parse)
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
    write(data, parsed) {
      later(data, () => {
        const mine = replies
        replies = []
        parsed(mine)
      })
    },
    resize(cols, rows) {
      later('', () => term.resize(cols, rows))
    },
    theme(next) {
      // After what was written: a chunk already sent keeps the colours it was printed with.
      later('', () => {
        cell = next.cell
        colors.theme(next)
      })
    },
    snapshot(answer) {
      later('', () => {
        let data: string
        try {
          data = snapshot()
        } catch (error) {
          console.error('[pty-host] a screen snapshot failed', error)
          return answer()
        }
        answer({ data, cols: term.cols, rows: term.rows })
      })
    },
    dispose() {
      options.turns.leave(parse)
      jobs.length = 0
      term.dispose()
    }
  }
}

/**
 * The models of one thread: hand it each message of `screen-protocol.ts`, it answers on `post`. The
 * worker entry runs it behind the worker's port; the host thread runs it directly when there is no
 * worker. A message about a model it does not hold is ignored.
 */
export function serveScreenModels(
  post: (message: FromScreen) => void
): (message: ToScreen) => void {
  const turns = createParseTurns()
  const models = new Map<number, ScreenModel>()

  return (message) => {
    if (message.type === 'create') {
      const { model, cols, rows, looks } = message
      models.set(model, createScreenModel({ turns, cols, rows, looks }))
      return
    }
    const model = models.get(message.model)
    if (!model) return
    switch (message.type) {
      case 'write': {
        const { n } = message
        model.write(message.data, (replies) =>
          post({ type: 'parsed', model: message.model, n, replies })
        )
        break
      }
      case 'resize':
        model.resize(message.cols, message.rows)
        break
      case 'theme':
        model.theme(message.looks)
        break
      case 'snapshot':
        model.snapshot((state) =>
          post({
            type: 'snapshot',
            model: message.model,
            request: message.request,
            data: state?.data ?? null,
            cols: state?.cols ?? 0,
            rows: state?.rows ?? 0
          })
        )
        break
      case 'dispose':
        model.dispose()
        models.delete(message.model)
    }
  }
}
