/**
 * The PTY host core (spec 2026-12-09 typing path, S-3): every node-pty instance in Harnu is held
 * here, with the output coalescing in front of it (`../pty-flush.ts`). It takes requests and
 * reports output and exits as messages (`protocol.ts`), so it does not care whether it runs inline
 * in main (S-3a) or in the PTY host process (S-3b). No electron here.
 *
 * A PTY's stream (pending output and byte offsets) belongs to its id and lasts from the first spawn
 * until main sends `release`, so a respawn under the same id continues the offsets. Each process is
 * an incarnation of that id.
 *
 * Main acknowledges the output it has applied (`copyAck`). Past {@link COPY_PAUSE_BYTES} not
 * acknowledged the process is paused, so a main that stops reading cannot grow the queue between
 * them without limit. A keystroke window still lets the echo of a key through, up to
 * {@link COPY_HARD_BYTES}.
 */
import { spawn, type IPty } from 'node-pty'
import { createPtyFlusher } from '../pty-flush'
import {
  versionError,
  versioned,
  type HostPort,
  type HostToMain,
  type MainToHost
} from './protocol'

/** Unacknowledged output copy that pauses a process. */
export const COPY_PAUSE_BYTES = 8 * 1024 * 1024
/** Unacknowledged output copy a keystroke window may not resume past. */
export const COPY_HARD_BYTES = 9 * 1024 * 1024
/** How long an escalating kill waits between the hang-up and SIGKILL. */
export const KILL_ESCALATE_MS = 500

interface Incarnation {
  id: string
  incarnation: number
  proc: IPty
  startedAt: number
  exited: boolean
  /** The stream was released while the process still ran; its exit forgets what is left. */
  released: boolean
  /** The two reasons to hold the process; it runs while neither is set. */
  heldByMain: boolean
  heldByCopy: boolean
  paused: boolean
  /** Whether the process has printed anything yet. */
  printed: boolean
  /** Windows: resize marks waiting for the first output. */
  deferredMarks: { cols: number; rows: number }[]
}

interface Stream {
  /** The `seq` of the last data sent, and the last one main acknowledged. */
  sent: number
  acked: number
}

export interface PtyHostCoreOptions {
  /** `win32` changes when a resize takes effect (see the `resize` request). */
  platform?: NodeJS.Platform
}

export function createPtyHostCore(port: HostPort, options: PtyHostCoreOptions = {}): void {
  const platform = options.platform ?? process.platform
  const incarnations = new Map<number, Incarnation>()
  /** The incarnation each id's output belongs to: the last one spawned under it. */
  const current = new Map<string, Incarnation>()
  const streams = new Map<string, Stream>()
  /** Set while an `inject` sends its own bytes, which no process printed. */
  let injecting = false

  const post = (message: HostToMain): void => port.postMessage(versioned(message))

  const flusher = createPtyFlusher({
    // Monotonic: a wall clock stepped backwards would hold a keystroke window open.
    now: () => performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    onFlush: (id, data, seq, fast) => {
      let stream = streams.get(id)
      if (!stream) streams.set(id, (stream = { sent: 0, acked: 0 }))
      stream.sent = seq
      post({
        type: 'data',
        id,
        incarnation: current.get(id)?.incarnation ?? 0,
        data,
        seq,
        fast,
        ...(injecting ? { injected: true as const } : {})
      })
      weigh(id)
    }
  })

  /** What the timer and a burst call to drain a stream. */
  const drain = (id: string): void => flusher.flush(id)

  function applyHolds(inc: Incarnation): void {
    const want = inc.heldByMain || inc.heldByCopy
    if (want === inc.paused) return
    inc.paused = want
    try {
      if (want) inc.proc.pause()
      else inc.proc.resume()
    } catch {
      // the PTY is already gone
    }
  }

  /** Hold or free the process of `id` by how much of its output copy is unacknowledged. */
  function weigh(id: string): void {
    const inc = current.get(id)
    if (!inc || inc.exited) return
    const stream = streams.get(id)
    const unacked = stream ? stream.sent - stream.acked : 0
    inc.heldByCopy =
      unacked > COPY_HARD_BYTES ||
      (unacked > COPY_PAUSE_BYTES && !flusher.windowOpen(id, performance.now()))
    applyHolds(inc)
  }

  function forget(inc: Incarnation): void {
    incarnations.delete(inc.incarnation)
    if (current.get(inc.id) === inc) current.delete(inc.id)
  }

  function start(message: Extract<MainToHost, { type: 'spawn' }>): void {
    const { id, incarnation } = message
    let proc: IPty
    try {
      proc = spawn(message.file, message.args, message.options as Parameters<typeof spawn>[2])
    } catch (err) {
      post({
        type: 'spawned',
        id,
        incarnation,
        error: err instanceof Error ? err.message : String(err)
      })
      return
    }
    const before = current.get(id)
    if (before?.exited) forget(before)
    const inc: Incarnation = {
      id,
      incarnation,
      proc,
      startedAt: Date.now(),
      exited: false,
      released: false,
      heldByMain: false,
      heldByCopy: false,
      paused: false,
      printed: false,
      deferredMarks: []
    }
    incarnations.set(incarnation, inc)
    current.set(id, inc)
    // Answered before the handlers attach, so no output or exit can precede the pid.
    post({ type: 'spawned', id, incarnation, pid: proc.pid })

    proc.onData((data) => {
      if (inc.exited || current.get(id) !== inc) return
      flusher.push(id, data, drain)
      weigh(id)
      if (inc.printed) return
      inc.printed = true
      if (inc.deferredMarks.length === 0) return
      // The held resizes take effect now: their marks follow the output that released them.
      drain(id)
      for (const size of inc.deferredMarks.splice(0)) mark(inc, size.cols, size.rows)
    })
    proc.onExit((evt) => {
      // The final drain: `exited` is the last thing said about this incarnation.
      drain(id)
      inc.exited = true
      post({
        type: 'exited',
        id,
        incarnation,
        exitCode: evt.exitCode,
        signal: evt.signal,
        livedMs: Date.now() - inc.startedAt
      })
      // A stream already released, or a process already replaced, has nothing left to keep.
      if (current.get(id) !== inc) {
        forget(inc)
      } else if (inc.released) {
        flusher.drop(id)
        streams.delete(id)
        forget(inc)
      }
    })
  }

  /** A resize at its place in the output. */
  function mark(inc: Incarnation, cols: number, rows: number): void {
    post({ type: 'resized', id: inc.id, incarnation: inc.incarnation, cols, rows })
  }

  function escalate(inc: Incarnation): void {
    setTimeout(() => {
      if (inc.exited) return
      try {
        inc.proc.kill('SIGKILL')
      } catch {
        // the PTY is already gone
      }
    }, KILL_ESCALATE_MS)
  }

  /** The process a request names, while it runs. */
  function running(message: { incarnation: number }): Incarnation | undefined {
    const inc = incarnations.get(message.incarnation)
    return inc && !inc.exited ? inc : undefined
  }

  function release(id: string): void {
    flusher.drop(id)
    streams.delete(id)
    const inc = current.get(id)
    if (!inc) return
    if (inc.exited) {
      forget(inc)
      return
    }
    inc.released = true
    inc.heldByCopy = false
    applyHolds(inc)
  }

  function killAll(): void {
    for (const inc of incarnations.values()) {
      flusher.drop(inc.id)
      if (inc.exited) continue
      inc.released = true
      try {
        inc.proc.kill()
      } catch {
        // ignore: one dead PTY must not keep the others running
      }
    }
    streams.clear()
  }

  function handle(message: MainToHost): void {
    switch (message.type) {
      case 'spawn':
        start(message)
        return
      case 'write': {
        const inc = running(message)
        if (!inc) return
        if (message.operator) {
          flusher.noteInput(inc.id, performance.now())
          weigh(inc.id)
        }
        inc.proc.write(message.data)
        return
      }
      case 'resize': {
        const inc = running(message)
        if (!inc) return
        // What the process printed at the old size is sent before the mark.
        drain(inc.id)
        try {
          inc.proc.resize(message.cols, message.rows)
        } catch {
          // The process has exited: it never had this size, so there is nothing to mark.
          return
        }
        // Windows node-pty holds a resize until the process has printed, so the mark waits too.
        if (platform === 'win32' && !inc.printed) {
          inc.deferredMarks.push({ cols: message.cols, rows: message.rows })
          return
        }
        mark(inc, message.cols, message.rows)
        return
      }
      case 'kill': {
        const inc = running(message)
        if (!inc) return
        // A throw reaches the caller of an inline host, which is how a park learns it failed.
        inc.proc.kill()
        // Windows node-pty takes no signal and ends the process with its own kill.
        if (message.escalate && platform !== 'win32') escalate(inc)
        return
      }
      case 'pause':
      case 'resume': {
        const inc = running(message)
        if (!inc) return
        inc.heldByMain = message.type === 'pause'
        applyHolds(inc)
        return
      }
      case 'flush':
        drain(message.id)
        post({ type: 'flushed', id: message.id, request: message.request })
        return
      case 'copyAck': {
        const stream = streams.get(message.id)
        if (!stream) return
        stream.acked = Math.max(stream.acked, Math.min(message.seq, stream.sent))
        weigh(message.id)
        return
      }
      case 'inject':
        drain(message.id)
        injecting = true
        try {
          flusher.inject(message.id, message.data)
        } finally {
          injecting = false
        }
        return
      case 'release':
        release(message.id)
        return
      case 'killAll':
        killAll()
        return
      case 'ping':
        post({ type: 'pong' })
    }
  }

  port.onMessage((message) => {
    const mismatch = versionError(message)
    if (mismatch) {
      post({ type: 'refused', error: mismatch })
      return
    }
    handle(message)
  })
}
