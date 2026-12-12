/**
 * T545 D7 (perf follow-up to #563): main's side of the session screen models, which live in a worker
 * (`session-screen-host.ts`). Main posts every byte a message-tool session prints and asks for a snapshot
 * when the notice guard needs one; it never parses.
 *
 * A snapshot is current, not merely recent: main stamps its request with the last write it posted, the
 * worker answers after parsing every write before the request, and main accepts the answer only if no
 * byte was posted since (otherwise it asks again). The promise resolves from that message event, so the
 * guard's next steps (read the hooks, write the notice) run before any further PTY output is handled.
 *
 * Backlog: bytes posted and not yet acknowledged count against the same watermarks a terminal's model
 * uses (pause the PTY over 4 MB, resume under 1 MB), so a session that prints faster than the worker
 * parses is slowed instead of growing memory. A worker that errors or exits leaves every open screen
 * broken: its reads say stale (the guard then pastes nothing), and any pause it held is released.
 */
import { BACKLOG_HIGH_BYTES, BACKLOG_LOW_BYTES } from './terminal-screen'
import type { FromScreenHost, ToScreenHost } from './session-screen-host'
import type { ScreenSnapshot } from '../shared/agent-adapter'

/** What main needs from a `worker_threads` Worker (a fake in tests). */
export interface ScreenWorker {
  postMessage(msg: ToScreenHost): void
  on(event: 'message', fn: (msg: FromScreenHost) => void): void
  on(event: 'error' | 'exit', fn: (arg: unknown) => void): void
  terminate(): unknown
}

export interface ScreenRead {
  /** True when the snapshot may miss output: the parse timed out, or the worker is gone. */
  stale: boolean
  snapshot: ScreenSnapshot
}

export interface SessionScreen {
  write(data: string): void
  resize(cols: number, rows: number): void
  /** The screen as of every byte written so far. */
  read(): Promise<ScreenRead>
  dispose(): void
  /** Bytes posted and not yet parsed. */
  readonly backlogBytes: number
}

export interface SessionScreens {
  open(id: string, cols: number, rows: number, onBacklog: (over: boolean) => void): SessionScreen
  /** Stop the worker (app quit). */
  close(): void
}

/** How long a read keeps asking while output keeps arriving, before it settles for a stale answer. */
export const READ_TIMEOUT_MS = 2000

const EMPTY: ScreenSnapshot = { rows: [], cursor: { row: 0, col: 0 }, altScreen: false }

interface Open {
  seq: number
  pending: number
  over: boolean
  broken: boolean
  onBacklog: (over: boolean) => void
  /** Snapshot requests in flight, by request id. */
  reads: Map<number, (msg: Extract<FromScreenHost, { t: 'snap' }> | null) => void>
}

export function createSessionScreens(
  spawn: () => ScreenWorker,
  now: () => number = Date.now
): SessionScreens {
  let worker: ScreenWorker | null = null
  const open = new Map<string, Open>()
  let reqSeq = 0

  const flow = (s: Open): void => {
    if (!s.over && s.pending > BACKLOG_HIGH_BYTES) {
      s.over = true
      s.onBacklog(true)
    } else if (s.over && s.pending < BACKLOG_LOW_BYTES) {
      s.over = false
      s.onBacklog(false)
    }
  }

  const breakAll = (): void => {
    worker = null
    for (const s of open.values()) {
      s.broken = true
      s.pending = 0
      flow(s)
      for (const done of s.reads.values()) done(null)
      s.reads.clear()
    }
  }

  const ensure = (): ScreenWorker | null => {
    if (worker) return worker
    let w: ScreenWorker
    try {
      w = spawn()
    } catch {
      return null
    }
    w.on('message', (msg: FromScreenHost) => {
      const s = open.get(msg.id)
      if (!s || w !== worker) return
      if (msg.t === 'parsed') {
        s.pending = Math.max(0, s.pending - msg.bytes)
        flow(s)
      } else {
        const done = s.reads.get(msg.req)
        s.reads.delete(msg.req)
        done?.(msg)
      }
    })
    const lost = (): void => {
      if (w === worker) breakAll()
    }
    w.on('error', lost)
    w.on('exit', lost)
    worker = w
    return w
  }

  return {
    open(id, cols, rows, onBacklog) {
      const w = ensure()
      // No worker (it could not start): the screen is broken from the start, and reads say stale.
      const s: Open = { seq: 0, pending: 0, over: false, broken: !w, onBacklog, reads: new Map() }
      open.set(id, s)
      w?.postMessage({ t: 'open', id, cols, rows })
      const post = (msg: ToScreenHost): void => {
        if (!s.broken && worker) worker.postMessage(msg)
      }
      return {
        write(data) {
          if (s.broken || open.get(id) !== s) return
          const bytes = Buffer.byteLength(data, 'utf8')
          s.seq += 1
          s.pending += bytes
          post({ t: 'write', id, seq: s.seq, data, bytes })
          flow(s)
        },
        resize(c, r) {
          post({ t: 'resize', id, cols: c, rows: r })
        },
        read() {
          const end = now() + READ_TIMEOUT_MS
          let last: ScreenSnapshot = EMPTY
          return new Promise<ScreenRead>((resolve) => {
            const ask = (): void => {
              if (s.broken || !worker || open.get(id) !== s) {
                resolve({ stale: true, snapshot: last })
                return
              }
              const req = ++reqSeq
              const seq = s.seq
              s.reads.set(req, (msg) => {
                if (!msg || !msg.snapshot) return resolve({ stale: true, snapshot: last })
                last = msg.snapshot
                // Output arrived after the request: this answer is already old. Ask again.
                if (msg.seq !== s.seq) {
                  if (now() >= end) return resolve({ stale: true, snapshot: last })
                  return ask()
                }
                resolve({ stale: msg.stale, snapshot: msg.snapshot })
              })
              post({ t: 'snap', id, req, seq })
            }
            ask()
          })
        },
        dispose() {
          if (open.get(id) !== s) return
          open.delete(id)
          for (const done of s.reads.values()) done(null)
          s.reads.clear()
          if (s.over) {
            s.over = false
            s.onBacklog(false)
          }
          post({ t: 'close', id })
        },
        get backlogBytes() {
          return s.pending
        }
      }
    },
    close() {
      const w = worker
      breakAll()
      void w?.terminate()
    }
  }
}
