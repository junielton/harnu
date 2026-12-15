/**
 * A program that draws inline, without the alternate screen (spec 2026-12-09 typing path, S-5a):
 * a viewport pinned at the bottom, and history pushed into the scrollback above it through a scroll
 * region, the way some agent CLIs draw.
 *
 * Run it in a terminal (`node tests/fixtures/inline-viewport.mjs`), or import `output` for the
 * bytes. It assumes 40 rows.
 */
import { fileURLToPath } from 'node:url'

const ESC = '\x1b'
const at = (row, col) => `${ESC}[${row};${col}H`

const viewport = (turn) =>
  `${at(33, 1)}${ESC}[J${ESC}[38;5;244m${'─'.repeat(70)}${ESC}[0m` +
  `${at(34, 1)}> turn ${turn}${at(35, 1)}${ESC}[2m  working${ESC}[0m` +
  `${at(36, 1)}${ESC}[38;5;244m${'─'.repeat(70)}${ESC}[0m`

/** `turns` history lines, each pushed above the viewport. */
export function output({ turns = 60 } = {}) {
  let out = `${ESC}[?2004h${ESC}[?1004h`
  for (let i = 0; i < 45; i++) out += `shell line ${i}\r\n`
  out += viewport(0)
  for (let i = 1; i <= turns; i++) {
    // The region above the viewport scrolls its top row into the scrollback.
    out += `${ESC}[1;32r${at(32, 1)}\r\n`
    out += `${ESC}[3${1 + (i % 6)}mhistory ${i}${ESC}[0m ${'.'.repeat(i % 90)}`
    out += `${ESC}[r${viewport(i)}`
  }
  out += `${ESC}[1;32r${at(34, 10)}`
  return out
}

/** Output that scrolls inside the region the program set. */
export function scroll(lines = 8) {
  let out = at(32, 1)
  for (let i = 0; i < lines; i++) out += `\r\nscrolled ${i}`
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(output())
