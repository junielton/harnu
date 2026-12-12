/**
 * T545 D7: the main thread's cost of the screen model a message-tool session carries (#563).
 *
 * Main reads a Copilot session's composer before it types a message notice, from a headless terminal fed
 * every byte the session prints. That parse runs in a worker thread (`session-screens.ts`): parsing a 5 MB
 * burst on the main thread kept the loop busy for 92 ms on CI, over the performance contract's P1 limit.
 * What stays on main is posting each chunk to the worker and handling its acknowledgements, and that is
 * what this case measures: a real `worker_threads` Worker that acknowledges every write (its own parse is
 * off this thread, so it is left out), one busy session's 5 MB burst of Copilot-shaped output in 16 KiB
 * chunks, and the suite's busy-run probe. P1 is the assertion.
 */
import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { createSessionScreens, type ScreenWorker } from '../../src/main/session-screens'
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

/** A worker that acknowledges every write as parsed and answers snapshots, without parsing. */
const ACK_WORKER = `
const { parentPort } = require('node:worker_threads')
parentPort.on('message', (m) => {
  if (m.t === 'write') parentPort.postMessage({ t: 'parsed', id: m.id, bytes: m.bytes })
  else if (m.t === 'snap')
    parentPort.postMessage({ t: 'snap', id: m.id, req: m.req, seq: m.seq, stale: false,
      snapshot: { rows: [], cursor: { row: 0, col: 0 }, altScreen: true } })
})`

describe('session screen model (T545 D7), main thread side', () => {
  it('posting a 5 MB burst to the worker keeps every main-thread busy run under the P1 limit', async () => {
    const chunks = burst()
    const bytes = chunks.reduce((n, c) => n + Buffer.byteLength(c), 0)
    const workers: Worker[] = []
    const screens = createSessionScreens(() => {
      const w = new Worker(ACK_WORKER, { eval: true })
      workers.push(w)
      return w as unknown as ScreenWorker
    })
    let pauses = 0
    const screen = screens.open('pty-1', COLS, ROWS, (over) => {
      if (over) pauses++
    })
    // Let the worker start before measuring: a session's worker starts once, with the first session.
    await screen.read()
    const expired = { value: false }
    const m = await measureOnce(
      async () => {
        for (const c of chunks) {
          screen.write(c)
          // A PTY hands over its next read on a later turn of the loop.
          await new Promise((r) => setImmediate(r))
        }
        // The read is answered only after every write before it was acknowledged in order.
        await screen.read()
        while (screen.backlogBytes > 0) await new Promise((r) => setTimeout(r, 1))
      },
      60_000,
      expired
    )
    screens.close()
    await Promise.all(workers.map((w) => w.terminate()))
    const mb = bytes / (1024 * 1024)
    console.log(
      `[session-screen] main thread, ${mb.toFixed(1)} MB in ${chunks.length} chunks to the worker: ` +
        `longest busy run ${m.busyRunMs.toFixed(1)} ms, CPU ${m.cpuMs.toFixed(0)} ms ` +
        `(${(m.cpuMs / mb).toFixed(1)} ms/MB, all threads), wall ${m.wallMs.toFixed(0)} ms, backlog pauses ${pauses}`
    )
    expect(m.completed).toBe(true)
    expect(m.busyRunMs).toBeLessThan(STALL_THRESHOLD_MS)
  })
})
