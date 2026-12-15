/**
 * A full-screen program that keeps a still frame and repaints parts of it (spec 2026-12-09 typing
 * path, S-5a): alternate screen, a scroll region, mouse and paste modes, a hidden cursor.
 *
 * Run it in a terminal (`node tests/fixtures/static-tui.mjs`), or import `output` for the bytes.
 */
import { fileURLToPath } from 'node:url'

const ESC = '\x1b'
const at = (row, col) => `${ESC}[${row};${col}H`

/** `frames` repaints of the status line and of one row of the body. */
export function output({ frames = 40 } = {}) {
  let out = `${ESC}[?1049h${ESC}[2J${at(1, 1)}`
  out += `${ESC}]0;static tui\x07`
  out += `${ESC}[?1h${ESC}[?2004h${ESC}[?1004h${ESC}[?1002h${ESC}[?1006h`
  out += `${ESC}[1;37;44m  header  ${ESC}[0m${ESC}[K`
  out += `${at(2, 1)}${ESC}[38;5;208m${'─'.repeat(60)}${ESC}[0m`
  out += `${at(22, 1)}${ESC}[38;2;120;200;140m${'═'.repeat(60)}${ESC}[0m`
  out += `${ESC}[3;20r${at(3, 1)}`
  for (let i = 0; i < 24; i++) out += `${i ? '\r\n' : ''}  row ${i} ${ESC}[2mdim${ESC}[0m 漢字`
  for (let i = 0; i < frames; i++) {
    out += `${ESC}7${at(23, 1)}${ESC}[7m frame ${i} ${ESC}[0m${ESC}[K${ESC}8`
    out += `${at(3 + (i % 18), 40)}${ESC}[${31 + (i % 6)}mtick ${i}${ESC}[0m${ESC}[K`
  }
  out += `${ESC}[?25l${at(12, 9)}`
  return out
}

/** Output that scrolls inside the region the program set. */
export function scroll(lines = 8) {
  let out = at(20, 1)
  for (let i = 0; i < lines; i++) out += `\r\nscrolled ${i}`
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(output())
