/**
 * A node-pty stand-in on the fake clock, with the two programs the typing-path measurements run:
 * one that answers the n-th byte written to it with the echo token `ESC ] 7777 ; n BEL`
 * (the in-memory twin of `tests/fixtures/echo-token.mjs`) and one that streams a chunk on an
 * interval (`tests/fixtures/stream-output.mjs`).
 */

import type { FakeClock } from './fake-clock'

export const STREAM_CHUNK_BYTES = 4096
export const STREAM_INTERVAL_MS = 5

export function echoToken(n: number): string {
  return `\x1b]7777;${n}\x07`
}

export interface FakePty {
  onData(cb: (data: string) => void): void
  write(data: string): void
  /** The program prints `data`. */
  emit(data: string): void
}

function createFakePty(onWrite?: (data: string, pty: FakePty) => void): FakePty {
  const listeners: Array<(data: string) => void> = []
  const pty: FakePty = {
    onData: (cb) => void listeners.push(cb),
    write: (data) => onWrite?.(data, pty),
    emit: (data) => {
      for (const cb of listeners) cb(data)
    }
  }
  return pty
}

/** Echoes each written byte back as its token, `latencyMs` after the write. */
export function createEchoPty(clock: FakeClock, latencyMs: number): FakePty {
  let count = 0
  return createFakePty((data, pty) => {
    for (let i = 0; i < data.length; i++) {
      const n = ++count
      clock.setTimer(() => pty.emit(echoToken(n)), latencyMs)
    }
  })
}

/** Streams `STREAM_CHUNK_BYTES` every `STREAM_INTERVAL_MS` until `stop()`. */
export function createStreamingPty(clock: FakeClock): FakePty & { stop(): void } {
  const pty = createFakePty()
  const chunk = 'x'.repeat(STREAM_CHUNK_BYTES - 2) + '\r\n'
  let running = true
  const tick = (): void => {
    if (!running) return
    pty.emit(chunk)
    clock.setTimer(tick, STREAM_INTERVAL_MS)
  }
  clock.setTimer(tick, STREAM_INTERVAL_MS)
  return Object.assign(pty, {
    stop: () => {
      running = false
    }
  })
}
