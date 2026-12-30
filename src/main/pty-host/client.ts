/**
 * Main's side of the PTY host (spec 2026-12-09 typing path, S-3). {@link spawn} takes what
 * node-pty's `spawn` takes and returns a PTY with the same verbs, so `../pty.ts` keeps its shape
 * while the process itself lives in the host core.
 *
 * The differences from node-pty. The spawn is a request: `pid` is set when the host answers, and
 * `whenSpawned` settles then, with the pid or the spawn error. Nothing of the new process (output
 * for any reader, resize mark or exit) is delivered before {@link IPty.start}. And the host may be
 * a process of its own (the default; `HARNU_PTY_HOST=0` keeps the core in main, `supervisor.ts`), which can be lost: every PTY it
 * held then ends with `hostRestart`, and what was still unanswered is rejected.
 */
import { createDefaultSweeper, createPtyHostCore } from './core'
import { createHostCleanup, type QuitHandle } from './quit'
import {
  createPtyHostSupervisor,
  type HostFork,
  type HostEvents,
  type PtyHostSupervisor
} from './supervisor'
import {
  createPortPair,
  ptyHostEnabled,
  versionError,
  type DeliverySet,
  type RevealAnswer,
  type WindowReveal,
  versioned,
  PTY_HOST_DOWN,
  type HostToMain,
  type LiveEntry,
  type MainPort,
  type MainToHost,
  type PtySpawnOptions,
  type QuitEntry,
  type TerminalLooks,
  type Versioned
} from './protocol'
import { getStallMonitor } from '../monitor/stall-registry'

/** Applied output that is acknowledged at once, and how long a smaller amount may wait. */
const ACK_BYTES = 256 * 1024
const ACK_DELAY_MS = 100
/** A spawn or a flush the host has not answered by then is given up on. */
export const SPAWN_TIMEOUT_MS = 10_000
export const FLUSH_TIMEOUT_MS = 2_000

/** A terminal cannot be had from the host now. */
export class PtyHostDownError extends Error {
  /**
   * Set on a spawn that was only unanswered: settles once the process is known not to run. Until
   * then the folder it was for is not free.
   */
  confirmed?: Promise<void>
  constructor() {
    super(PTY_HOST_DOWN)
  }
}

/** The host that was asked is gone, so whatever it was asked for does not run. */
export class PtyHostGoneError extends PtyHostDownError {}

export interface PtyExit {
  exitCode: number
  signal?: number
  /** Spawn to exit, as the host measured it. */
  livedMs: number
  /** The host was lost, and this process with it: it did not end on its own. */
  hostRestart?: true
}

export interface IPty {
  readonly pid: number
  readonly whenSpawned: Promise<number>
  onData(listener: (data: string) => void): void
  /** A resize, at its place in the output. */
  onResized(listener: (cols: number, rows: number) => void): void
  onExit(listener: (evt: PtyExit) => void): void
  /** Delivers what has arrived, in order, and from now on as it arrives. */
  start(): void
  /** `operator`: a key the operator typed, which opens the echo fast path. */
  write(data: string, operator?: boolean): void
  /**
   * A write the host drops when the window has written something on its data port that main has not
   * been told of yet (T545 D7). Nothing says it was dropped but the note of that write.
   */
  writeUnlessTyped(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
  /** Each source holds on its own: the process runs while none does. Default: the renderer's. */
  pause(source?: HoldSource): void
  resume(source?: HoldSource): void
}

export type HoldSource = 'renderer' | 'mainModel'

/** `ptyId` names the stream; node-pty's options are the rest. */
export type RemoteSpawnOptions = PtySpawnOptions & { ptyId?: string; background?: boolean }

export type OutputListener = (
  id: string,
  data: string,
  seq: number,
  fast: boolean,
  /** S-5b: whether the window gets this chunk, and where the last one it got ended. */
  window: { deliver: boolean; prev: number }
) => void

/**
 * What a window said on its data port that main must still know (S-4a): the host posts a note for
 * each write and resize before it applies it, ordered with the output copy.
 */
export type PtyNote =
  | { kind: 'write'; id: string; data: string; operator: boolean; at: number }
  | { kind: 'resize'; id: string; cols: number; rows: number }

/** The life of the data link, as the host tells it. */
export type LinkEvent =
  | { type: 'active'; link: number; live: LiveEntry[] }
  /** The host is gone, said before the exits of the PTYs it held. */
  | { type: 'hostLost' }

export interface PtyHostClient {
  spawn(file: string, args: string[], options: RemoteSpawnOptions): IPty
  /** Every PTY's stream: what the ring keeps and the renderer draws. */
  onOutput(listener: OutputListener): void
  /**
   * `done` runs while the host's answer is being handled, after every byte the host had received
   * was delivered. Nothing else is delivered between that answer and `done`. A host that does not
   * answer in {@link FLUSH_TIMEOUT_MS} settles it with what main has.
   */
  flush(id: string, done: () => void): void
  inject(id: string, data: string): void
  /** The window's theme and cell size, kept for every host from here on. */
  setLooks(looks: TerminalLooks): void
  /** What a new host must hear before anything queued for it. */
  greeting(): Versioned<MainToHost>[]
  /** The window's writes and resizes, as the host accepted them. */
  onNote(listener: (note: PtyNote) => void): void
  onLink(listener: (event: LinkEvent) => void): void
  /** Hands the host the host end of a new data port (spec S-4a). */
  connectWindow(link: number, port: unknown): void
  /** The renderer's last IPC write is behind it; `paused`: the PTYs it holds paused. */
  cutover(link: number, paused: string[]): void
  disconnectWindow(link: number): void
  /** The window's document (S-5b), or null once it is gone. */
  setDocument(doc: string | null): void
  /** The document main last named, or null. */
  document(): string | null
  setDelivery(set: DeliverySet): void
  /** A window's reveal that came over IPC, and the answers to hand back to it (S-5b). */
  reveal(message: WindowReveal): void
  onRevealed(listener: (answer: RevealAnswer) => void): void
  release(id: string): void
  killAll(): void
  /** PTYs running or being spawned: what a silent host may not be killed with. */
  livePtys(): number
  /** The host is gone: ends every PTY it held. Returns how many were running. */
  hostGone(): number
  /** Which host what is spawned now goes to: it moves on each time one is lost. */
  hostGeneration(): number
  /**
   * The quit: no spawn is admitted from here on. Freezes the list of shells to sweep (every process
   * the host has not confirmed gone, with the start time `startTimes` gives each pid) and posts the
   * host's cleanup with it. A spawn already posted that answers later joins the list; no exit
   * leaves it.
   */
  beginQuit(startTimes: (pids: readonly number[]) => Map<number, string>): QuitHandle
  /** A spawn is refused from now on, as when the host is down. */
  closeAdmission(): void
  admissionClosed(): boolean
}

interface Process {
  id: string
  /** Set by the host's answer. */
  pid: number
  /** Events waiting for `start()`, in order; `null` once it has been called. */
  waiting: (() => void)[] | null
  data: ((data: string) => void) | undefined
  resized: ((cols: number, rows: number) => void) | undefined
  exit: ((evt: PtyExit) => void) | undefined
  spawnTimer: ReturnType<typeof setTimeout> | null
  spawned(pid: number): void
  failed(error: Error): void
  /** The window's writes on the data port, as far as main has been told. */
  portWrites: number
  /** Set once the spawn was given up on: called when the process is known not to run. */
  gone: (() => void) | null
  /** Spawned under an id that already had a process: a session being started again. */
  respawn: boolean
}

interface Applied {
  seq: number
  acked: number
  timer: ReturnType<typeof setTimeout> | null
}

interface Flush {
  id: string
  /** The process the flush was posted to, whose exit settles it. */
  incarnation: number | undefined
  done: () => void
  timer: ReturnType<typeof setTimeout>
}

export function createPtyHostClient(port: MainPort): PtyHostClient {
  let lastIncarnation = 0
  let lastRequest = 0
  /** Processes not known to have ended, by incarnation: their handlers outlive a kill or a park. */
  const processes = new Map<number, Process>()
  /** The incarnation whose output each id's is: data of an earlier one is ignored. */
  const latest = new Map<string, number>()
  const released = new Set<string>()
  const flushes = new Map<number, Flush>()
  const applied = new Map<string, Applied>()
  let output: OutputListener = () => {}
  let noteListener: (note: PtyNote) => void = () => {}
  let revealedListener: (answer: RevealAnswer) => void = () => {}
  let linkListener: (event: LinkEvent) => void = () => {}
  let generation = 0
  let admitting = true
  let looks: TerminalLooks | undefined
  /** The window's document, as last said: a new host hears it before anything queued. */
  let windowDoc: string | null = null
  /** Set by `beginQuit`: the list the fallback sweeps and what is still to answer. */
  let quit:
    | {
        entries: QuitEntry[]
        awaiting: Set<number>
        startTimes: (pids: readonly number[]) => Map<number, string>
        done(): void
      }
    | undefined

  const post = (message: MainToHost): void => port.postMessage(versioned(message))
  const postWith = (message: MainToHost, transfer: unknown[]): void =>
    port.postMessage(versioned(message), transfer)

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
    if (!pending) return
    flushes.delete(request)
    clearTimeout(pending.timer)
    pending.done()
  }

  /** Now if `start()` has been called, else in its turn after it is. */
  function deliver(proc: Process, event: () => void): void {
    if (proc.waiting) proc.waiting.push(event)
    else event()
  }

  function answered(proc: Process): void {
    if (proc.spawnTimer !== null) clearTimeout(proc.spawnTimer)
    proc.spawnTimer = null
  }

  /** A process with no handlers left to call: forget it and say it is gone. */
  function drop(incarnation: number): void {
    const proc = processes.get(incarnation)
    if (!proc) return
    processes.delete(incarnation)
    answered(proc)
    proc.gone?.()
  }

  function ended(incarnation: number, id: string, evt: PtyExit): void {
    const proc = processes.get(incarnation)
    drop(incarnation)
    if (released.has(id) && latest.get(id) === incarnation) {
      released.delete(id)
      latest.delete(id)
      forgetApplied(id)
    }
    // A spawn given up on was never wired: nobody waits for its exit.
    if (proc && !proc.gone) deliver(proc, () => proc.exit?.(evt))
    // Nothing more can come from it, so a flush still waiting has all it will get.
    for (const [request, pending] of flushes) {
      if (pending.id === id && pending.incarnation === incarnation) settleFlush(request)
    }
  }

  function receive(message: HostToMain): void {
    switch (message.type) {
      case 'revealed': {
        const { type: _type, ...answer } = message
        revealedListener(answer)
        return
      }
      case 'spawned': {
        // A spawn posted before the quit list was frozen: its shell is swept too.
        if (message.error === undefined && quit?.awaiting.delete(message.incarnation)) {
          const start = quit.startTimes([message.pid]).get(message.pid)
          quit.entries.push({ pid: message.pid, start })
        }
        const proc = processes.get(message.incarnation)
        if (!proc) return
        if (message.error !== undefined) {
          drop(message.incarnation)
          if (proc.gone) return
          // The host's own refusal while it is down, else node-pty's spawn error.
          const down = message.error === PTY_HOST_DOWN
          proc.failed(down ? new PtyHostDownError() : new Error(message.error))
          return
        }
        // Given up on: its kill is already on the way. Its pid is kept: the quit list needs it.
        if (proc.gone) {
          proc.pid = message.pid
          return
        }
        answered(proc)
        proc.pid = message.pid
        proc.spawned(message.pid)
        return
      }
      case 'data': {
        const current = latest.get(message.id)
        // Injected bytes are main's own, sent just before the respawn that advanced `latest`: no
        // process printed them, so they belong to the id and the incarnation filter never sees
        // them. One whose offset is already applied is a repeat and is dropped (S-4a).
        if (message.injected) {
          if (message.seq <= (applied.get(message.id)?.seq ?? 0)) return
          output(message.id, message.data, message.seq, message.fast, message)
          noteApplied(message.id, message.seq)
          return
        }
        // Output of an earlier process is dropped.
        if (current !== undefined && message.incarnation < current) return
        const proc = processes.get(message.incarnation)
        if (proc?.gone) return
        const apply = (): void => {
          // The process's own copy first: the screen model reads a chunk no later than the ring.
          proc?.data?.(message.data)
          output(message.id, message.data, message.seq, message.fast, message)
          noteApplied(message.id, message.seq)
        }
        if (proc) deliver(proc, apply)
        else apply()
        return
      }
      case 'resized': {
        const proc = processes.get(message.incarnation)
        if (proc) deliver(proc, () => proc.resized?.(message.cols, message.rows))
        return
      }
      case 'exited':
        ended(message.incarnation, message.id, {
          exitCode: message.exitCode,
          signal: message.signal,
          livedMs: message.livedMs
        })
        return
      case 'flushed':
        settleFlush(message.request)
        return
      case 'killedAll':
        quit?.done()
        return
      case 'screens': {
        // Main's log is where a packaged build shows that the model worker runs, and what it lost.
        const { state, ...what } = message
        const detail = JSON.stringify(what, (key, value) =>
          key === 'type' || key === 'v' ? undefined : value
        )
        console.log(`[pty-host] screen models ${state} ${detail}`)
        return
      }
      case 'linkActive':
        linkListener({ type: 'active', link: message.link, live: message.live })
        return
      case 'wrote':
      case 'resizeRequested': {
        // A note of a process that is not the current one of its id is of no use to main.
        if (latest.get(message.id) !== message.incarnation) return
        const note: PtyNote =
          message.type === 'wrote'
            ? {
                kind: 'write',
                id: message.id,
                data: message.data,
                operator: message.operator,
                at: message.at
              }
            : { kind: 'resize', id: message.id, cols: message.cols, rows: message.rows }
        const proc = processes.get(message.incarnation)
        const tell = (): void => {
          if (proc && message.type === 'wrote') proc.portWrites = message.count
          noteListener(note)
        }
        if (proc) deliver(proc, tell)
        else tell()
      }
    }
  }

  /** The host speaks another protocol: nothing it says is acted on. */
  function refuse(error: string): void {
    console.error(`[pty-host] ${error}`)
    for (const [incarnation, proc] of processes) {
      drop(incarnation)
      if (!proc.gone) proc.failed(new Error(error))
    }
    for (const request of [...flushes.keys()]) settleFlush(request)
  }

  port.onMessage((message) => {
    const mismatch = versionError(message)
    if (mismatch) refuse(mismatch)
    else if (message.type === 'refused') refuse(message.error)
    else receive(message)
  })

  function hostGone(): number {
    generation++
    // Before any exit it causes: the window must be on IPC when it hears of them (S-4a).
    linkListener({ type: 'hostLost' })
    let running = 0
    const lost = [...processes]
    latest.clear()
    released.clear()
    for (const id of [...applied.keys()]) forgetApplied(id)
    for (const [incarnation, proc] of lost) {
      drop(incarnation)
      if (proc.gone) continue
      if (!proc.pid) {
        // A session waiting to be started again ends with the host too.
        if (proc.respawn) running++
        proc.failed(new PtyHostGoneError())
        continue
      }
      running++
      deliver(proc, () => proc.exit?.({ exitCode: -1, livedMs: 0, hostRestart: true }))
    }
    for (const request of [...flushes.keys()]) settleFlush(request)
    return running
  }

  /** A PTY that was never asked of the host: the app is quitting. */
  function refused(): IPty {
    const down = Promise.reject<number>(new PtyHostDownError())
    down.catch(() => {})
    const none = (): void => {}
    return {
      pid: 0,
      whenSpawned: down,
      onData: none,
      onResized: none,
      onExit: none,
      start: none,
      write: none,
      writeUnlessTyped: none,
      resize: none,
      kill: none,
      pause: none,
      resume: none
    }
  }

  function spawn(file: string, args: string[], options: RemoteSpawnOptions): IPty {
    if (!admitting) return refused()
    const { ptyId, background, ...spawnOptions } = options
    const id = ptyId ?? `pty-${lastIncarnation + 1}`
    const incarnation = ++lastIncarnation
    const to = { id, incarnation }
    let spawned: (pid: number) => void
    let failed: (error: Error) => void
    const whenSpawned = new Promise<number>((resolve, reject) => {
      spawned = resolve
      failed = reject
    })
    // A caller that never awaits must not turn a failed spawn into an unhandled rejection.
    whenSpawned.catch(() => {})
    const proc: Process = {
      id,
      pid: 0,
      waiting: [],
      data: undefined,
      resized: undefined,
      exit: undefined,
      spawnTimer: null,
      spawned: (value) => spawned(value),
      failed: (error) => failed(error),
      portWrites: 0,
      gone: null,
      respawn: latest.has(id)
    }
    proc.spawnTimer = setTimeout(() => {
      proc.spawnTimer = null
      const error = new PtyHostDownError()
      error.confirmed = new Promise<void>((resolve) => {
        proc.gone = resolve
      })
      proc.failed(error)
      post({ type: 'kill', ...to, escalate: true })
    }, SPAWN_TIMEOUT_MS)
    // Recorded before the request is posted: an inline host answers inside `postMessage`.
    processes.set(incarnation, proc)
    latest.set(id, incarnation)
    released.delete(id)
    post({
      type: 'spawn',
      ...to,
      file,
      args,
      options: spawnOptions,
      ...(background ? { background: true } : {})
    })

    return {
      get pid() {
        return proc.pid
      },
      whenSpawned,
      onData: (listener) => {
        proc.data = listener
      },
      onResized: (listener) => {
        proc.resized = listener
      },
      onExit: (listener) => {
        proc.exit = listener
      },
      start() {
        const waiting = proc.waiting
        if (!waiting) return
        // An event that arrives while these run takes its turn behind them.
        for (let i = 0; i < waiting.length; i++) waiting[i]!()
        proc.waiting = null
      },
      write: (data, operator) => post({ type: 'write', ...to, data, operator: operator === true }),
      writeUnlessTyped: (data) =>
        post({ type: 'write', ...to, data, operator: false, ifPortWrites: proc.portWrites }),
      resize: (cols, rows) => post({ type: 'resize', ...to, cols, rows }),
      kill: () => post({ type: 'kill', ...to }),
      pause: (source = 'renderer') => post({ type: 'pause', ...to, source }),
      resume: (source = 'renderer') => post({ type: 'resume', ...to, source })
    }
  }

  return {
    spawn,
    onOutput: (listener) => {
      output = listener
    },
    flush(id, done) {
      const request = ++lastRequest
      const timer = setTimeout(() => settleFlush(request), FLUSH_TIMEOUT_MS)
      // Recorded before the request is posted: an inline host answers inside `postMessage`.
      flushes.set(request, { id, incarnation: latest.get(id), done, timer })
      post({ type: 'flush', id, request })
    },
    inject: (id, data) => post({ type: 'inject', id, data }),
    setLooks(next) {
      looks = next
      post({ type: 'theme', looks })
    },
    greeting: () => [
      ...(looks ? [versioned<MainToHost>({ type: 'theme', looks })] : []),
      ...(windowDoc !== null ? [versioned<MainToHost>({ type: 'document', doc: windowDoc })] : [])
    ],
    setDocument(doc) {
      if (doc === null && windowDoc === null) return
      windowDoc = doc
      post({ type: 'document', doc })
    },
    document: () => windowDoc,
    setDelivery: (set) => post({ type: 'setDelivery', ...set }),
    reveal: (message) => post({ type: 'reveal', ...message }),
    onRevealed: (listener) => {
      revealedListener = listener
    },
    onNote: (listener) => {
      noteListener = listener
    },
    onLink: (listener) => {
      linkListener = listener
    },
    connectWindow: (link, port) => postWith({ type: 'connectWindow', link }, [port]),
    cutover: (link, paused) => post({ type: 'cutover', link, paused }),
    disconnectWindow: (link) => post({ type: 'disconnectWindow', link }),
    release(id) {
      forgetApplied(id)
      const incarnation = latest.get(id)
      if (incarnation !== undefined && processes.has(incarnation)) released.add(id)
      else latest.delete(id)
      post({ type: 'release', id })
    },
    killAll: () => post({ type: 'killAll' }),
    livePtys: () => [...processes.values()].filter((proc) => !proc.gone).length,
    hostGone,
    hostGeneration: () => generation,
    closeAdmission: () => {
      admitting = false
    },
    admissionClosed: () => !admitting,
    beginQuit(startTimes) {
      admitting = false
      const awaiting = new Set<number>()
      const pids: number[] = []
      for (const [incarnation, proc] of processes) {
        if (proc.pid) pids.push(proc.pid)
        else awaiting.add(incarnation)
      }
      const starts = startTimes(pids)
      const entries: QuitEntry[] = pids.map((pid) => ({ pid, start: starts.get(pid) }))
      let done: () => void = () => {}
      const killedAll = new Promise<void>((resolve) => {
        done = resolve
      })
      quit = { entries, awaiting, startTimes, done }
      post({ type: 'killAll', entries: entries.map((entry) => ({ ...entry })) })
      return { entries: () => entries.map((entry) => ({ ...entry })), killedAll }
    }
  }
}

export { ptyHostEnabled }

export interface PtyHostStart extends HostEvents {
  /** Starts one host process. Never called while the core runs in main. */
  fork: HostFork
}

/** The app's one host: the core inline in main over a port that delivers at once, or a process. */
function createAppHost(): { client: PtyHostClient; supervisor: PtyHostSupervisor | null } {
  if (!ptyHostEnabled()) {
    const { main, host } = createPortPair()
    createPtyHostCore(host)
    return { client: createPtyHostClient(main), supervisor: null }
  }
  const supervisor = createPtyHostSupervisor({
    livePtys: () => client.livePtys(),
    hostGone: () => client.hostGone(),
    greeting: () => client.greeting()
  })
  const client = createPtyHostClient(supervisor.port)
  return { client, supervisor }
}

const app = createAppHost()

export const spawn = app.client.spawn
export const onOutput = app.client.onOutput
export const flush = app.client.flush
export const inject = app.client.inject
export const setTerminalLooks = app.client.setLooks
export const onNote = app.client.onNote
export const onLink = app.client.onLink
export const hostLink = {
  connectWindow: app.client.connectWindow,
  cutover: app.client.cutover,
  disconnectWindow: app.client.disconnectWindow,
  setDocument: app.client.setDocument,
  document: app.client.document,
  setDelivery: app.client.setDelivery,
  reveal: app.client.reveal,
  onRevealed: app.client.onRevealed
}
export const release = app.client.release
export const killAll = app.client.killAll
export const hostGeneration = app.client.hostGeneration
export const closeSpawnAdmission = app.client.closeAdmission

const quitSweeper = createDefaultSweeper()
/**
 * The quit's cleanup of every PTY and the session of each: posts it to the host first, and when the
 * host does not answer in 2 s, kills it and sweeps from main. Settles within 3 s of the quit and
 * never rejects.
 */
export function cleanupPtys(): Promise<void> {
  // A host that ends from here on is not replaced.
  app.supervisor?.stop()
  return createHostCleanup({
    begin: () => app.client.beginQuit((pids) => quitSweeper.startTimes(pids)),
    killHost: (drainMs) => app.supervisor?.killHost(drainMs) ?? Promise.resolve(),
    sweep: (entries) => quitSweeper.sweep(entries)
  })()
}

export function startPtyHost({ fork, ...events }: PtyHostStart): void {
  app.supervisor?.start(fork, events)
}
/**
 * The app's own start: `index.ts` gives the process to fork and the operator's notices. A slow or
 * silent host goes to the stall monitor, looked up each time since it can be switched off.
 */
export function startAppPtyHost(
  fork: HostFork,
  { notice, resolved, ready }: Pick<HostEvents, 'notice' | 'resolved' | 'ready'>
): void {
  startPtyHost({
    fork,
    notice,
    resolved,
    ready,
    stall: (ms) => getStallMonitor()?.ptyHostStall(ms)
  })
}
/** The app is quitting: a host that ends from here on is not replaced. */
export const stopPtyHost = (): void => app.supervisor?.stop()
/** A utility host is up and answering (always false while the core runs in main). */
export const isPtyHostReady = (): boolean => app.supervisor?.isReady() ?? false
/** Whether an open must be refused at once: the host is down and will not be tried yet. */
export const isPtyHostDown = (): boolean =>
  (app.supervisor?.isDown() ?? false) || app.client.admissionClosed()
