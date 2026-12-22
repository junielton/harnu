#!/usr/bin/env node
/**
 * Is replaying the 256 KiB ring enough to restore a hidden screen? (spec 2026-12-09 typing path,
 * Problem; AC-3)
 *
 * Each case streams output into one xterm from the first byte ("continuous") and into the real
 * `RingBuffer` of `src/main/pty-ring-buffer.ts`, then replays the ring into a fresh xterm, as a
 * renderer that adopts the PTY does. It reports how many of the 40 visible rows differ, whether the
 * cursor is where it was, and which buffer (normal or alternate) each terminal ends in.
 *
 *   node scripts/dev/bench/ring-fidelity.mjs
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'
import headless from '@xterm/headless'

const { Terminal } = headless
const COLS = 120
const ROWS = 40
const RING_CAP_BYTES = appRingCapBytes()
/** About what one coalesced flush pushes into the ring. */
const CHUNK = 4096
const ALT_ON = '\x1b[?1049h'

/** The app's ring size, read from `src/main/pty.ts`, which needs electron and cannot be imported. */
function appRingCapBytes() {
  const source = readFileSync(new URL('../../../src/main/pty.ts', import.meta.url), 'utf8')
  const kib = /const RING_CAP_BYTES = (\d+) \* 1024\b/.exec(source)?.[1]
  if (!kib) throw new Error('RING_CAP_BYTES was not found in src/main/pty.ts')
  return Number(kib) * 1024
}

/** The ring is TypeScript: compile that one file in memory and import it. */
async function loadRingBuffer() {
  const file = fileURLToPath(new URL('../../../src/main/pty-ring-buffer.ts', import.meta.url))
  const { code } = await transform(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm' })
  const module = await import(`data:text/javascript,${encodeURIComponent(code)}`)
  return module.RingBuffer
}

const fill = (text) => text.padEnd(COLS - 1, ' ')
const at = (row) => `\x1b[${row};1H`

/** A shell printing coloured command output, three times the ring. */
function shellOutput() {
  let out = ''
  for (let n = 1; out.length < 3 * RING_CAP_BYTES; n++) {
    out += `\x1b[32m${String(n).padStart(6, '0')}\x1b[0m compiled src/module-${n % 97}.ts in ${n % 41} ms\r\n`
  }
  return out
}

/** A full-screen program that repaints every row on each frame. */
function broadRepaint() {
  let out = '\x1b[2J'
  for (let frame = 1; out.length < 3 * RING_CAP_BYTES; frame++) {
    for (let row = 1; row <= ROWS; row++) {
      out += at(row) + fill(`row ${row} of frame ${frame}`)
    }
  }
  return out
}

/** A full-screen program that draws once and then updates its last row only. */
function drawOnceThenOneRow() {
  let out = '\x1b[2J'
  for (let row = 1; row <= ROWS; row++) out += at(row) + fill(`row ${row}: drawn once`)
  for (let tick = 1; out.length < 3 * RING_CAP_BYTES; tick++) {
    out += at(ROWS) + fill(`row ${ROWS}: tick ${tick}`)
  }
  return out
}

const CASES = [
  ['shell output', shellOutput()],
  ['full screen, repaints every row', broadRepaint()],
  ['full screen, draws once then updates one row', drawOnceThenOneRow()],
  ['alternate screen: shell output', ALT_ON + shellOutput()],
  ['alternate screen: repaints every row', ALT_ON + broadRepaint()],
  ['alternate screen: draws once then updates one row', ALT_ON + drawOnceThenOneRow()]
]

async function screenOf(data) {
  const term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 10_000, allowProposedApi: true })
  await new Promise((done) => term.write(data, done))
  const buffer = term.buffer.active
  return {
    type: buffer.type,
    cursor: `${buffer.cursorY},${buffer.cursorX}`,
    rows: Array.from(
      { length: ROWS },
      (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? ''
    )
  }
}

const RingBuffer = await loadRingBuffer()
console.log(
  '| case | output KiB | rows that differ (of 40) | cursor | buffer, continuous | buffer, replayed |'
)
console.log('| --- | --- | --- | --- | --- | --- |')
for (const [name, output] of CASES) {
  const ring = new RingBuffer(RING_CAP_BYTES)
  for (let i = 0; i < output.length; i += CHUNK) ring.push(output.slice(i, i + CHUNK))
  const continuous = await screenOf(output)
  const replayed = await screenOf(ring.snapshot())
  const differ = continuous.rows.filter((row, i) => row !== replayed.rows[i]).length
  console.log(
    `| ${name} | ${(output.length / 1024).toFixed(0)} | ${differ} | ${continuous.cursor === replayed.cursor ? 'same' : 'differs'} | ${continuous.type} | ${replayed.type} |`
  )
}
