/**
 * T545 D7: the cost of the main-process screen model a message-tool session carries (re-review of #563).
 *
 * Main keeps a headless xterm (`ScreenModel`) per Copilot session launched with Harnu's message tool and
 * feeds it every byte the PTY prints, so a notice is pasted only when Copilot's own screen shows an empty
 * prompt. That parse runs on the Electron main thread, so it falls under P1 (no busy run of 50 ms or more).
 * This case feeds one busy session's burst, 5 MB of Copilot-shaped output (full alternate-screen redraws
 * with truecolor SGR and cursor moves, as Ink draws them), in 16 KiB chunks as a PTY delivers them, and
 * measures the main thread with the suite's busy-run probe. The CPU per MB and the backlog pauses are printed
 * for the report; P1 is the assertion.
 */
import { describe, expect, it } from 'vitest'
import { BACKLOG_HIGH_BYTES, ScreenModel } from '../../src/main/terminal-screen'
import { STALL_THRESHOLD_MS } from '../../src/shared/stall-core'
import { measureOnce } from './support/harness'

const COLS = 120
const ROWS = 43
const BURST_BYTES = 5 * 1024 * 1024
const CHUNK_BYTES = 16 * 1024

/** One Ink-style frame: home, every row recolored and rewritten, the prompt at the bottom. */
function frame(n: number): string {
  let out = '\x1b[H'
  for (let r = 0; r < ROWS - 4; r++) {
    const text = `● step ${n}.${r} reading src/main/file-${(n * 7 + r) % 97}.ts and writing the result `
    out += `\x1b[${r + 1};1H\x1b[38;2;${(n + r) % 255};180;120m${text.padEnd(COLS - 2).slice(0, COLS - 2)}\x1b[0m\x1b[K`
  }
  const rule = '─'.repeat(COLS)
  out += `\x1b[${ROWS - 3};1H${rule}\x1b[${ROWS - 2};1H❯ \x1b[K\x1b[${ROWS - 1};1H${rule}`
  out += `\x1b[${ROWS};1H \x1b[2m○ Working ctrl+c interrupt\x1b[0m\x1b[K\x1b[${ROWS - 2};3H`
  return out
}

function burst(): string[] {
  const chunks: string[] = []
  let pending = '\x1b[?1049h\x1b[?25l'
  let total = 0
  for (let n = 0; total < BURST_BYTES; n++) {
    pending += frame(n)
    while (Buffer.byteLength(pending) >= CHUNK_BYTES) {
      const c = pending.slice(0, CHUNK_BYTES)
      pending = pending.slice(CHUNK_BYTES)
      chunks.push(c)
      total += Buffer.byteLength(c)
    }
  }
  return chunks
}

describe('session screen model (T545 D7)', () => {
  it('parsing a 5 MB burst keeps every main-thread busy run under the P1 limit', async () => {
    const chunks = burst()
    const bytes = chunks.reduce((n, c) => n + Buffer.byteLength(c), 0)
    let pauses = 0
    const model = new ScreenModel({
      cols: COLS,
      rows: ROWS,
      onReply: () => {},
      onBacklog: (over) => {
        if (over) pauses++
      }
    })
    const expired = { value: false }
    const m = await measureOnce(
      async () => {
        for (const c of chunks) {
          model.write(c, false)
          // A PTY hands over its next read on a later turn of the loop.
          await new Promise((r) => setImmediate(r))
        }
        await model.barrier(60_000)
      },
      60_000,
      expired
    )
    const snap = model.snapshotNow()
    model.dispose()
    const mb = bytes / (1024 * 1024)
    console.log(
      `[session-screen] ${mb.toFixed(1)} MB in ${chunks.length} chunks: longest busy run ${m.busyRunMs.toFixed(1)} ms, ` +
        `CPU ${m.cpuMs.toFixed(0)} ms (${(m.cpuMs / mb).toFixed(0)} ms/MB), wall ${m.wallMs.toFixed(0)} ms, ` +
        `backlog pauses ${pauses}`
    )
    expect(m.completed).toBe(true)
    expect(snap.altScreen).toBe(true)
    expect(snap.rows[ROWS - 3]).toMatch(/^❯/)
    expect(m.busyRunMs).toBeLessThan(STALL_THRESHOLD_MS)
  })

  // A PTY that hands over its output faster than the parser: past 4 MB unparsed the model asks for the
  // PTY to pause (pty.ts pauses its reads) until the backlog drains under 1 MB. The parse still yields.
  it('a burst written faster than it parses pauses the PTY at the 4 MB backlog and keeps P1', async () => {
    const chunks = burst()
    const events: boolean[] = []
    const model = new ScreenModel({
      cols: COLS,
      rows: ROWS,
      onReply: () => {},
      onBacklog: (over) => void events.push(over)
    })
    let peak = 0
    const expired = { value: false }
    const m = await measureOnce(
      async () => {
        for (const c of chunks) {
          model.write(c, false)
          peak = Math.max(peak, model.backlogBytes)
        }
        await model.barrier(60_000)
      },
      60_000,
      expired
    )
    model.dispose()
    console.log(
      `[session-screen] 5 MB written at once: peak backlog ${(peak / 1048576).toFixed(1)} MB, ` +
        `backlog events ${JSON.stringify(events)}, longest busy run ${m.busyRunMs.toFixed(1)} ms, ` +
        `CPU ${m.cpuMs.toFixed(0)} ms`
    )
    expect(peak).toBeGreaterThan(BACKLOG_HIGH_BYTES)
    expect(events).toEqual([true, false])
    expect(m.busyRunMs).toBeLessThan(STALL_THRESHOLD_MS)
  })
})
