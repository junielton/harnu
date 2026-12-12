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
 *
 * A worker that is alive but stuck is treated the same way (review of #563): a read never waits past
 * {@link READ_TIMEOUT_MS} (it settles stale), and a watchdog terminates the worker and breaks every
 * screen once work was outstanding (unacknowledged bytes or an open snapshot request) and the worker
 * said nothing for {@link WORKER_STALL_MS}. A PTY paused on the backlog is then released.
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

/**
 * How long a read waits in all, asking again while output keeps arriving, before it settles for a
 * stale answer (a busy or stuck worker).
 */
export const READ_TIMEOUT_MS = 2000

/** A worker with work outstanding and silent this long is stuck: it is terminated. */
export const WORKER_STALL_MS = 10_000
/** How often the watchdog looks, while a worker runs. */
export const WATCHDOG_EVERY_MS = 1000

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
  /** When the worker last answered, or when work became outstanding after a quiet spell. */
  let lastHeard = 0
  let watchdog: ReturnType<typeof setInterval> | null = null

  const outstanding = (): boolean => {
    for (const s of open.values()) if (!s.broken && (s.pending > 0 || s.reads.size > 0)) return true
    return false
  }
  /** About to post work: if none was outstanding, the silence clock starts now. */
  const willPost = (): void => {
    if (!outstanding()) lastHeard = now()
  }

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
    if (watchdog) clearInterval(watchdog)
    watchdog = null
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
      if (w !== worker) return
      lastHeard = now()
      const s = open.get(msg.id)
      if (!s) return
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
    lastHeard = now()
    watchdog = setInterval(() => {
      if (w !== worker || !outstanding() || now() - lastHeard < WORKER_STALL_MS) return
      // Alive but stuck: stop it, so every read settles stale and every pause is released.
      breakAll()
      try {
        void w.terminate()
      } catch {
        // already gone
      }
    }, WATCHDOG_EVERY_MS)
    ;(watchdog as { unref?: () => void }).unref?.()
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
          willPost()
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
            let req = 0
            let settled = false
            const settle = (r: ScreenRead): void => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              if (req) s.reads.delete(req)
              resolve(r)
            }
            // The worker may never answer (stuck): the read settles stale on its own.
            const timer = setTimeout(() => settle({ stale: true, snapshot: last }), READ_TIMEOUT_MS)
            const ask = (): void => {
              if (s.broken || !worker || open.get(id) !== s) {
                settle({ stale: true, snapshot: last })
                return
              }
              willPost()
              req = ++reqSeq
              const seq = s.seq
              s.reads.set(req, (msg) => {
                req = 0
                if (!msg || !msg.snapshot) return settle({ stale: true, snapshot: last })
                last = msg.snapshot
                // Output arrived after the request: this answer is already old. Ask again.
                if (msg.seq !== s.seq) {
                  if (now() >= end) return settle({ stale: true, snapshot: last })
                  return ask()
                }
                settle({ stale: msg.stale, snapshot: msg.snapshot })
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
