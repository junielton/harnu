// Background load for the typing-path measurements (spec 2026-12-09, S-1): prints 4 KiB every 5 ms
// (about 800 KiB/s) until it is killed. Run it in a terminal: `node tests/fixtures/stream-output.mjs`.
const CHUNK_BYTES = 4096
const INTERVAL_MS = 5

// Lines of 80 columns, so the terminal scrolls as it would for a chatty program.
const line = 'harnu stream output '.padEnd(78, '.') + '\r\n'
const chunk = line.repeat(Math.ceil(CHUNK_BYTES / line.length)).slice(0, CHUNK_BYTES - 2) + '\r\n'

setInterval(() => {
  // A full pipe is backpressure from the terminal: skip the beat instead of queueing without bound.
  if (!process.stdout.writableNeedDrain) process.stdout.write(chunk)
}, INTERVAL_MS)
