/**
 * The PTY output path: one coalescing window per PTY (spec 2026-12-09 typing path, S-1).
 *
 * Output is buffered as a string and sent when a 16 ms timer fires or when 256 KB are pending, so a
 * chatty program costs one send per frame instead of one per chunk
 * (`findings/05-ipc-streaming-perf.md` §3, option c). The flusher owns each PTY's pending buffer and
 * its next `seq`: the byte offset just after the last byte sent, which `pty:replay` uses to drop the
 * live chunks a snapshot already holds.
 *
 * No electron and no node-pty here: the clock and the send are injected, so tests and the perf case
 * drive it on a fake clock, and the PTY host can take the file as it is (S-3).
 */

export const COALESCE_MS = 16
export const HIGH_WATERMARK = 256 * 1024

export interface PtyFlusherDeps {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  /** `seqEnd` is the offset just after the last byte of `data`. */
  onFlush(id: string, data: string, seqEnd: number): void
}

export interface PtyFlusher {
  /**
   * Buffer output of `id`. `due` is what the timer and the burst call to drain it, by default
   * {@link PtyFlusher.flush}: `createPty` passes its injected `flushNow`, so that seam still sees
   * every drain.
   */
  push(id: string, data: string, due?: (id: string) => void): void
  /** Send what is pending now. */
  flush(id: string): void
  /** Put bytes the app adds itself into the stream, after what is pending, and send them now. */
  inject(id: string, data: string): void
  /** The operator typed into `id` at `at`. Nothing reads it yet: the echo fast path does (S-2). */
  noteInput(id: string, at: number): void
  /** Forget `id` without sending what is pending. */
  drop(id: string): void
}

interface PendingOutput {
  buf: string
  size: number
  timer: unknown
  seq: number
}

export function createPtyFlusher(deps: PtyFlusherDeps): PtyFlusher {
  const pending = new Map<string, PendingOutput>()

  function stateOf(id: string): PendingOutput {
    let s = pending.get(id)
    if (!s) {
      s = { buf: '', size: 0, timer: null, seq: 0 }
      pending.set(id, s)
    }
    return s
  }

  function append(s: PendingOutput, data: string): void {
    s.buf += data
    s.size += Buffer.byteLength(data, 'utf8')
  }

  function disarm(s: PendingOutput): void {
    if (s.timer === null) return
    deps.clearTimer(s.timer)
    s.timer = null
  }

  function flush(id: string): void {
    const s = pending.get(id)
    if (!s) return
    disarm(s)
    if (!s.buf) return
    const data = s.buf
    s.buf = ''
    s.size = 0
    s.seq += Buffer.byteLength(data, 'utf8')
    deps.onFlush(id, data, s.seq)
  }

  return {
    push(id, data, due = flush) {
      const s = stateOf(id)
      append(s, data)
      if (s.size >= HIGH_WATERMARK) due(id)
      else if (s.timer === null) s.timer = deps.setTimer(() => due(id), COALESCE_MS)
    },
    flush,
    inject(id, data) {
      flush(id)
      append(stateOf(id), data)
      flush(id)
    },
    noteInput() {
      // No-op in S-1: the keystroke window arrives with the fast path (S-2).
    },
    drop(id) {
      const s = pending.get(id)
      if (!s) return
      disarm(s)
      pending.delete(id)
    }
  }
}
