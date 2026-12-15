/**
 * Main's side of the PTY host (spec 2026-12-09 typing path, S-3). {@link spawn} takes what
 * node-pty's `spawn` takes and returns a PTY with the same verbs, so `../pty.ts` keeps its shape
 * while the process itself lives in the host core.
 *
 * The one difference from node-pty: the spawn is a request. `pid` is set when the host answers,
 * and `whenSpawned` settles then, with the pid or the spawn error. An inline host (S-3a) answers
 * before `spawn` returns. Output and exit are held until their handlers are attached.
 */
import { createPtyHostCore } from './core'
import { createPtyHostSupervisor, type HostFork } from './supervisor'
import {
  createPortPair,
  versionError,
  versioned,
  type HostToMain,
  type MainPort,
  type MainToHost,
  type PtySpawnOptions
} from './protocol'

/** Applied output that is acknowledged at once, and how long a smaller amount may wait. */
const ACK_BYTES = 256 * 1024
const ACK_DELAY_MS = 100

export interface PtyExit {
  exitCode: number
  signal?: number
  /** Spawn to exit, as the host measured it. */
  livedMs: number
}

export interface IPty {
  readonly pid: number
  readonly whenSpawned: Promise<number>
  onData(listener: (data: string) => void): void
  /** A resize, at its place in the output. */
  onResized(listener: (cols: number, rows: number) => void): void
  onExit(listener: (evt: PtyExit) => void): void
  /** `operator`: a key the operator typed, which opens the echo fast path. */
  write(data: string, operator?: boolean): void
  resize(cols: number, rows: number): void
  kill(): void
  pause(): void
  resume(): void
}

/** `ptyId` names the stream; node-pty's options are the rest. */
export type RemoteSpawnOptions = PtySpawnOptions & { ptyId?: string }

export type OutputListener = (id: string, data: string, seq: number, fast: boolean) => void

export interface PtyHostClient {
  spawn(file: string, args: string[], options: RemoteSpawnOptions): IPty
  /** Every PTY's stream: what the ring keeps and the renderer draws. */
  onOutput(listener: OutputListener): void
  /**
   * `done` runs while the host's answer is being handled, after every byte the host had received
   * was delivered. Nothing else is delivered between that answer and `done`.
   */
  flush(id: string, done: () => void): void
  inject(id: string, data: string): void
  release(id: string): void
  killAll(): void
}

/** A listener that keeps what arrives before it is attached. */
function heldEvent<A extends unknown[]>(): {
  attach(listener: (...args: A) => void): void
  emit(...args: A): void
} {
  let listener: ((...args: A) => void) | undefined
  const held: A[] = []
  return {
    attach(next) {
      listener = next
      for (const args of held.splice(0)) next(...args)
    },
    emit(...args) {
      if (listener) listener(...args)
      else held.push(args)
    }
  }
}

interface Process {
  data: ReturnType<typeof heldEvent<[string]>>
  resized: ReturnType<typeof heldEvent<[number, number]>>
  exit: ReturnType<typeof heldEvent<[PtyExit]>>
  spawned(pid: number): void
  failed(error: Error): void
}

interface Applied {
  seq: number
  acked: number
  timer: ReturnType<typeof setTimeout> | null
}

export function createPtyHostClient(port: MainPort): PtyHostClient {
  let lastIncarnation = 0
  let lastRequest = 0
  /** Processes that have not exited, by incarnation: their handlers outlive a kill or a park. */
  const processes = new Map<number, Process>()
  /** The incarnation whose output each id's is: data of an earlier one is ignored. */
  const latest = new Map<string, number>()
  const released = new Set<string>()
  /** `incarnation`: the process the flush was posted to, whose exit settles it. */
  const flushes = new Map<number, { id: string; incarnation?: number; done: () => void }>()
  const applied = new Map<string, Applied>()
  let output: OutputListener = () => {}

  const post = (message: MainToHost): void => port.postMessage(versioned(message))

  function acknowledge(id: string): void {
    const a = applied.get(id)
    if (!a) return
    if (a.timer !== null) clearTimeout(a.timer)
    a.timer = null
    a.acked = a.seq
    post({ type: 'copyAck', id, seq: a.seq })
  }

  /** Called once a chunk has reached every listener: the copy is applied up to `seq`. */
  function noteApplied(id: string, seq: number): void {
    let a = applied.get(id)
    if (!a) applied.set(id, (a = { seq: 0, acked: 0, timer: null }))
    a.seq = seq
    if (a.seq - a.acked >= ACK_BYTES) acknowledge(id)
    else a.timer ??= setTimeout(() => acknowledge(id), ACK_DELAY_MS)
  }

  function forgetApplied(id: string): void {
    const a = applied.get(id)
    if (a && a.timer !== null) clearTimeout(a.timer)
    applied.delete(id)
  }

  function settleFlush(request: number): void {
    const pending = flushes.get(request)
    flushes.delete(request)
    pending?.done()
  }

  function receive(message: HostToMain): void {
    switch (message.type) {
      case 'spawned': {
        const proc = processes.get(message.incarnation)
        if (!proc) return
        if (message.error === undefined) {
          proc.spawned(message.pid)
          return
        }
        processes.delete(message.incarnation)
        proc.failed(new Error(message.error))
        return
      }
      case 'data': {
        const current = latest.get(message.id)
        if (current !== undefined && message.incarnation < current) return
        // The process's own copy first: the screen model reads a chunk no later than the ring.
        if (!message.injected) processes.get(message.incarnation)?.data.emit(message.data)
        output(message.id, message.data, message.seq, message.fast)
        noteApplied(message.id, message.seq)
        return
      }
      case 'resized':
        processes.get(message.incarnation)?.resized.emit(message.cols, message.rows)
        return
      case 'exited': {
        const proc = processes.get(message.incarnation)
        processes.delete(message.incarnation)
        if (released.has(message.id) && latest.get(message.id) === message.incarnation) {
          released.delete(message.id)
          latest.delete(message.id)
          forgetApplied(message.id)
        }
        proc?.exit.emit({
          exitCode: message.exitCode,
          signal: message.signal,
          livedMs: message.livedMs
        })
        // Nothing more can come from it, so a flush still waiting has all it will get.
        for (const [request, pending] of flushes) {
          if (pending.id === message.id && pending.incarnation === message.incarnation) {
            settleFlush(request)
          }
        }
        return
      }
      case 'flushed':
        settleFlush(message.request)
    }
  }

  /** The host speaks another protocol: nothing it says is acted on. */
  function refuse(error: string): void {
    console.error(`[pty-host] ${error}`)
    for (const [incarnation, proc] of processes) {
      processes.delete(incarnation)
      proc.failed(new Error(error))
    }
    for (const request of [...flushes.keys()]) settleFlush(request)
  }

  port.onMessage((message) => {
    const mismatch = versionError(message)
    if (mismatch) refuse(mismatch)
    else if (message.type === 'refused') refuse(message.error)
    else receive(message)
  })

  function spawn(file: string, args: string[], options: RemoteSpawnOptions): IPty {
    const { ptyId, ...spawnOptions } = options
    const id = ptyId ?? `pty-${lastIncarnation + 1}`
    const incarnation = ++lastIncarnation
    let pid = 0
    let spawned: (pid: number) => void
    let failed: (error: Error) => void
    const whenSpawned = new Promise<number>((resolve, reject) => {
      spawned = resolve
      failed = reject
    })
    // A caller that never awaits must not turn a failed spawn into an unhandled rejection.
    whenSpawned.catch(() => {})
    const proc: Process = {
      data: heldEvent(),
      resized: heldEvent(),
      exit: heldEvent(),
      spawned: (value) => {
        pid = value
        spawned(value)
      },
      failed: (error) => failed(error)
    }
    // Recorded before the request is posted: an inline host answers inside `postMessage`.
    processes.set(incarnation, proc)
    latest.set(id, incarnation)
    released.delete(id)
    post({ type: 'spawn', id, incarnation, file, args, options: spawnOptions })

    const to = { id, incarnation }
    return {
      get pid() {
        return pid
      },
      whenSpawned,
      onData: (listener) => proc.data.attach(listener),
      onResized: (listener) => proc.resized.attach(listener),
      onExit: (listener) => proc.exit.attach(listener),
      write: (data, operator) => post({ type: 'write', ...to, data, operator: operator === true }),
      resize: (cols, rows) => post({ type: 'resize', ...to, cols, rows }),
      kill: () => post({ type: 'kill', ...to }),
      pause: () => post({ type: 'pause', ...to, source: 'main' }),
      resume: () => post({ type: 'resume', ...to, source: 'main' })
    }
  }

  return {
    spawn,
    onOutput: (listener) => {
      output = listener
    },
    flush(id, done) {
      const request = ++lastRequest
      flushes.set(request, { id, incarnation: latest.get(id), done })
      post({ type: 'flush', id, request })
    },
    inject: (id, data) => post({ type: 'inject', id, data }),
    release(id) {
      forgetApplied(id)
      const incarnation = latest.get(id)
      if (incarnation !== undefined && processes.has(incarnation)) released.add(id)
      else latest.delete(id)
      post({ type: 'release', id })
    },
    killAll: () => post({ type: 'killAll' })
  }
}

/** `HARNU_PTY_HOST=1` runs the host core in its own process; anything else runs it in main. */
export const ptyHostEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.HARNU_PTY_HOST === '1'

export interface PtyHostStart {
  /** Starts one host process. Never called while the core runs in main. */
  fork: HostFork
}

/** The app's one host: the core inline in main over a port that delivers at once, or a process. */
function createAppHost(): {
  client: PtyHostClient
  start(options: PtyHostStart): void
  stop(): void
} {
  if (!ptyHostEnabled()) {
    const { main, host } = createPortPair()
    createPtyHostCore(host)
    return { client: createPtyHostClient(main), start: () => {}, stop: () => {} }
  }
  const supervisor = createPtyHostSupervisor({ livePtys: () => 0, hostGone: () => 0 })
  return {
    client: createPtyHostClient(supervisor.port),
    start: (options) => supervisor.start(options.fork),
    stop: () => supervisor.stop()
  }
}

const app = createAppHost()

export const spawn = app.client.spawn
export const onOutput = app.client.onOutput
export const flush = app.client.flush
export const inject = app.client.inject
export const release = app.client.release
export const killAll = app.client.killAll
export const startPtyHost = app.start
export const stopPtyHost = app.stop
