/**
 * The PTY output path: one coalescing window per PTY (spec 2026-12-09 typing path, S-1).
 *
 * Output is buffered as a string and sent when a 16 ms timer fires or when 256 KB are pending, so a
 * chatty program costs one send per frame instead of one per chunk
 * (`findings/05-ipc-streaming-perf.md` §3, option c). The flusher owns each PTY's pending buffer and
 * its next `seq`: the byte offset just after the last byte sent, which `pty:replay` uses to drop the
 * live chunks a snapshot already holds.
 *
 * The echo fast path (S-2): an operator key opens a short window on its PTY, and output pushed while
 * it is open leaves at once instead of waiting for the timer. The window is a timestamp, not a timer,
 * and what it may send is capped, so a flood or a held key costs no more than the coalesce would save.
 *
 * No electron and no node-pty here: the clock and the send are injected, so tests and the perf case
 * drive it on a fake clock, and the PTY host can take the file as it is (S-3).
 */

export const COALESCE_MS = 16
export const HIGH_WATERMARK = 256 * 1024
/** How long an operator key keeps the fast path open. */
export const KEY_WINDOW_MS = 100
/** What one window may send through the fast path. */
export const KEY_WINDOW_BYTES = 32 * 1024
export const KEY_WINDOW_SENDS = 16

export interface PtyFlusherDeps {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  /** `seqEnd` is the offset just after the last byte of `data`; `fast`: sent by the fast path. */
  onFlush(id: string, data: string, seqEnd: number, fast: boolean): void
}

export interface PtyFlusher {
  /**
   * Buffer output of `id`, or send it at once inside a keystroke window. `due` is what the timer and
   * the burst call to drain it, by default {@link PtyFlusher.flush}: `createPty` passes its injected
   * `flushNow`, so that seam still sees every one of those drains.
   */
  push(id: string, data: string, due?: (id: string) => void): void
  /** Send what is pending now. */
  flush(id: string): void
  /** Put bytes the app adds itself into the stream, after what is pending, and send them now. */
  inject(id: string, data: string): void
  /** The operator typed into `id` at `at`: open, or extend once, its fast-path window. */
  noteInput(id: string, at: number): void
  /** Whether a keystroke window of `id` is open at `at`, whatever it has sent. */
  windowOpen(id: string, at: number): boolean
  /** Forget `id` without sending what is pending. */
  drop(id: string): void
}

/** One operator key's fast-path window, and what has left through it. */
interface KeyWindow {
  openedAt: number
  until: number
  extended: boolean
  bytes: number
  sends: number
}

interface PendingOutput {
  buf: string
  size: number
  timer: unknown
  seq: number
  window: KeyWindow | null
}

/** The longest prefix of `text` that is at most `maxBytes` of UTF-8 and ends on a code point. */
function headWithin(text: string, maxBytes: number): string {
  // Every code unit of the string is at least one byte, so the first `maxBytes` cover the limit. A surrogate
  // pair split by that slice encodes past the limit, and the walk back below leaves it out.
  const bytes = Buffer.from(text.slice(0, maxBytes), 'utf8')
  if (bytes.length <= maxBytes) return text.slice(0, maxBytes)
  let end = maxBytes
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--
  return bytes.toString('utf8', 0, end)
}

export function createPtyFlusher(deps: PtyFlusherDeps): PtyFlusher {
  const pending = new Map<string, PendingOutput>()

  function stateOf(id: string): PendingOutput {
    let s = pending.get(id)
    if (!s) {
      s = { buf: '', size: 0, timer: null, seq: 0, window: null }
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

  /** Send `data`, which the caller has already taken out of the pending buffer. */
  function send(id: string, s: PendingOutput, data: string, bytes: number, fast: boolean): void {
    s.seq += bytes
    deps.onFlush(id, data, s.seq, fast)
  }

  function flush(id: string): void {
    const s = pending.get(id)
    if (!s) return
    disarm(s)
    if (!s.buf) return
    const data = s.buf
    const bytes = s.size
    s.buf = ''
    s.size = 0
    send(id, s, data, bytes, false)
  }

  /** Send from the front of the pending buffer what the open keystroke window still allows. */
  function sendFast(id: string, s: PendingOutput): void {
    const w = s.window
    if (!w || deps.now() >= w.until || w.sends >= KEY_WINDOW_SENDS) return
    const room = KEY_WINDOW_BYTES - w.bytes
    const whole = s.size <= room
    const data = whole ? s.buf : headWithin(s.buf, room)
    if (!data) return
    const bytes = whole ? s.size : Buffer.byteLength(data, 'utf8')
    s.buf = s.buf.slice(data.length)
    s.size -= bytes
    if (whole) disarm(s)
    w.sends++
    w.bytes += bytes
    send(id, s, data, bytes, true)
  }

  return {
    push(id, data, due = flush) {
      const s = stateOf(id)
      append(s, data)
      sendFast(id, s)
      if (!s.buf) return
      if (s.size >= HIGH_WATERMARK) due(id)
      else if (s.timer === null) s.timer = deps.setTimer(() => due(id), COALESCE_MS)
    },
    flush,
    inject(id, data) {
      flush(id)
      append(stateOf(id), data)
      flush(id)
    },
    noteInput(id, at) {
      const s = stateOf(id)
      const w = s.window
      if (!w || at >= w.until) {
        s.window = {
          openedAt: at,
          until: at + KEY_WINDOW_MS,
          extended: false,
          bytes: 0,
          sends: 0
        }
      } else if (!w.extended && at - w.openedAt >= KEY_WINDOW_MS / 2) {
        // One extension, from the second half only: no window reaches twice its length.
        w.until = at + KEY_WINDOW_MS
        w.extended = true
      }
    },
    windowOpen(id, at) {
      const w = pending.get(id)?.window
      return !!w && at < w.until
    },
    drop(id) {
      const s = pending.get(id)
      if (!s) return
      disarm(s)
      pending.delete(id)
    }
  }
}
