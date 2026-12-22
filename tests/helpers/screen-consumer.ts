/**
 * A terminal that consumes what the PTY host sends, and what two of them are compared by (spec
 * 2026-12-09 typing path, AC-27). Moved out of `pty-host-reveal.test.ts` so the model worker's
 * suite compares the same things.
 */
import { Terminal } from '@xterm/headless'

export interface Consumer {
  term: Terminal
  write(data: string): Promise<void>
  /** The colours the program set, by index. */
  colours: Map<number, string>
}

export function consumer(cols: number, rows: number): Consumer {
  const term = new Terminal({ cols, rows, scrollback: 10_000, allowProposedApi: true })
  const colours = new Map<number, string>()
  const core = (
    term as unknown as {
      _core: {
        _inputHandler: {
          onColor(l: (e: { type: number; index?: number; color?: number[] }[]) => void): void
        }
      }
    }
  )._core
  core._inputHandler.onColor((events) => {
    for (const event of events) {
      if (event.type === 1) colours.set(event.index!, event.color!.join(','))
      else if (event.type === 2) colours.delete(event.index!)
    }
  })
  return { term, colours, write: (data) => new Promise((done) => term.write(data, done)) }
}

interface Internals {
  coreService: { isCursorHidden: boolean }
  coreMouseService: { activeEncoding: string }
  _bufferService: { buffer: { scrollTop: number; scrollBottom: number } }
}

/** A line with what every cell shows: its character and its colours and styles. */
function line(term: Terminal, y: number): string {
  const row = term.buffer.active.getLine(y)
  if (!row) return ''
  let out = ''
  for (let x = 0; x < term.cols; x++) {
    const c = row.getCell(x)!
    if (c.getWidth() === 0) continue
    const style = [
      c.isBold(),
      c.isDim(),
      c.isItalic(),
      c.isUnderline(),
      c.isInverse(),
      c.getFgColorMode(),
      c.getFgColor(),
      c.getBgColorMode(),
      c.getBgColor()
    ]
    const plain = style.every((v) => !v)
    const chars = c.getChars() || ' '
    out += plain ? chars : `${chars}{${style.map(Number).join('.')}}`
  }
  // A blank cell and one never written look the same.
  return out.replace(/ +$/, '')
}

/** What AC-27 compares: the screen, the cursor, the region and the modes. */
export function shown(c: Consumer): object {
  const { term } = c
  const core = (term as unknown as { _core: Internals })._core
  const buffer = term.buffer.active
  return {
    grid: [term.cols, term.rows],
    buffer: buffer.type,
    rows: Array.from({ length: term.rows }, (_, y) => line(term, buffer.baseY + y)),
    cursor: [buffer.cursorX, buffer.cursorY, core.coreService.isCursorHidden],
    region: [core._bufferService.buffer.scrollTop, core._bufferService.buffer.scrollBottom],
    modes: term.modes,
    encoding: core.coreMouseService.activeEncoding,
    colours: [...c.colours]
  }
}

/** Every line, scrollback included. */
export const history = (c: Consumer): string[] =>
  Array.from({ length: c.term.buffer.normal.length }, (_, y) => {
    const row = c.term.buffer.normal.getLine(y)!
    return row.translateToString(true)
  })
