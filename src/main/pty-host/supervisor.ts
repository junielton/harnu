/**
 * Main's hold on the PTY host process (spec 2026-12-09 typing path, S-3b): it starts the process,
 * queues what main says until the process is ready, replaces one that ends or never comes up,
 * watches for silence, and hands the client one port whatever happens behind it. No electron
 * here: the fork is injected ({@link utilityHost} adapts an Electron utility process).
 */
import {
  versionError,
  versioned,
  PTY_HOST_DOWN,
  type HostToMain,
  type MainPort,
  type MainToHost,
  type PortHandover,
  type Versioned
} from './protocol'
import { STALL_THRESHOLD_MS } from '../../shared/stall-core'

/** Without a message of any kind this long, the host is asked for one. */
export const PING_AFTER_MS = 5_000
/** And this long, it is silent. */
export const SILENT_AFTER_MS = 10_000
/** A host with no `ready` this long after its fork is given up on. */
export const READY_TIMEOUT_MS = 10_000
/** How often main looks at the host. */
export const CHECK_MS = 1_000
/** A check this much later than it was due means main itself was stalled. */
const LATE_MS = 1_000
/** A host that keeps failing is restarted at most this often inside the window. */
export const MAX_RESTARTS = 3
export const RESTART_WINDOW_MS = 60_000

/** One running host process, as the supervisor sees it. */
export interface HostProcess {
  /** `transfer`: the data port that goes with a `connectWindow`. */
  postMessage(message: Versioned<MainToHost>, transfer?: unknown[]): void
  onMessage(listener: (message: Versioned<HostToMain>) => void): void
  /** The process ended, for whatever reason, a failed start included. */
  onExit(listener: (code: number) => void): void
  kill(): void
  /**
   * Resolves once nothing more can arrive from the process: its port closed, or `ms` passed. What
   * it had already posted is delivered meanwhile.
   */
  drain?(ms: number): Promise<void>
}

export type HostFork = () => HostProcess

export interface SupervisorHooks {
  /** PTYs running or being spawned in the current host. */
  livePtys(): number
  /** The host is gone: end every PTY it held. Returns how many ran. */
  hostGone(): number
  /**
   * What a new host hears first, before the spawns queued for it: a screen model made for one of
   * them must already hold the theme.
   */
  greeting?(): Versioned<MainToHost>[]
}

export interface HostEvents {
  /** `restarted`: `count` PTYs ended with the lost host. */
  notice?(type: 'restarted' | 'down' | 'silent', count: number): void
  /** The condition of an earlier `down` or `silent` notice is over. */
  resolved?(type: 'down' | 'silent'): void
  /** The host's event loop was held for `ms`, or it has been silent that long. */
  stall?(ms: number): void
  /** A host process is up: a window that is already loaded may be given a link to it (S-4a). */
  ready?(): void
  /** Main's clock, for tests. */
  now?(): number
}

export interface PtyHostSupervisor {
  /** The client's end. It outlives every host process behind it. */
  port: MainPort
  start(fork: HostFork, events?: HostEvents): void
  /** The app is quitting: nothing is restarted or reported from here on. */
  stop(): void
  /**
   * The quit's host did not answer: ends the process for good, starts no other, and waits (`drainMs`
   * at most) for what it had already posted, so a `spawned` main had not read yet still arrives.
   */
  killHost(drainMs: number): Promise<void>
  /** Down and not to be tried yet: an open is refused at once. */
  isDown(): boolean
  /** A host is up and answering. */
  isReady(): boolean
}

export function createPtyHostSupervisor(hooks: SupervisorHooks): PtyHostSupervisor {
  let toClient: (message: Versioned<HostToMain>) => void = () => {}
  let fork: HostFork | undefined
  let events: HostEvents = {}
  /** `starting`: no host that is ready yet; what main says waits. `down`: none is being started. */
  let state: 'starting' | 'ready' | 'down' = 'starting'
  let host: HostProcess | undefined
  /** A host killed at quit: what it posted before that is still heard. */
  let retired: HostProcess | undefined
  const queue: { message: Versioned<MainToHost>; transfer?: unknown[] }[] = []
  let failures: number[] = []
  let downUntil = 0
  /** When the one restart tried from `down` began; `undefined` outside it. */
  let recovery: number | undefined
  let startedAt = 0
  let checkedAt = 0
  /** When the ready host last said anything, or main last lost track of it. */
  let heardAt = 0
  let pinged = false
  let silent = false
  let timer: ReturnType<typeof setInterval> | undefined
  let stopped = false

  const now = (): number => (events.now ? events.now() : performance.now())

  function launch(): void {
    state = 'starting'
    startedAt = now()
    let next: HostProcess
    try {
      next = fork!()
    } catch (err) {
      console.error('[pty-host] the host process could not be started', err)
      fail(undefined)
      return
    }
    host = next
    next.onMessage((message) => receive(next, message))
    next.onExit((code) => {
      if (next !== host) return
      if (!stopped) console.error(`[pty-host] the host process ended with code ${code}`)
      fail(next, true)
    })
  }

  /** The host is of no more use: end what it held, then start another or stay down. */
  function fail(failed: HostProcess | undefined, exited = false): void {
    if (failed !== host) return
    host = undefined
    queue.length = 0
    if (!exited) failed?.kill()
    if (stopped) return
    const at = now()
    failures = [...failures.filter((f) => at - f < RESTART_WINDOW_MS), at]
    const wasRecovery = recovery
    recovery = undefined
    const stayDown = wasRecovery !== undefined || failures.length > MAX_RESTARTS
    heard()
    state = stayDown ? 'down' : 'starting'
    if (stayDown) downUntil = (wasRecovery ?? failures[0]!) + RESTART_WINDOW_MS
    const ended = hooks.hostGone()
    if (ended > 0) events.notice?.('restarted', ended)
    if (stayDown) events.notice?.('down', 0)
    else launch()
  }

  /** The silence, if there was one, is over. */
  function heard(): void {
    heardAt = now()
    pinged = false
    if (!silent) return
    silent = false
    events.resolved?.('silent')
  }

  function receive(from: HostProcess, message: Versioned<HostToMain>): void {
    if (from !== host && from !== retired) return
    if (from === retired) {
      // Only the PTY traffic: a retired host has no health to report.
      if (message.type === 'spawned' || message.type === 'exited' || message.type === 'killedAll') {
        toClient(message)
      }
      return
    }
    const mismatch = versionError(message)
    if (mismatch || message.type === 'refused') {
      console.error(`[pty-host] ${mismatch ?? (message as { error: string }).error}`)
      fail(from)
      return
    }
    heard()
    switch (message.type) {
      case 'ready': {
        state = 'ready'
        if (recovery !== undefined) events.resolved?.('down')
        recovery = undefined
        for (const message of hooks.greeting?.() ?? []) from.postMessage(message)
        for (const queued of queue.splice(0)) from.postMessage(queued.message, queued.transfer)
        events.ready?.()
        return
      }
      case 'heartbeat':
        if (message.delayMs >= STALL_THRESHOLD_MS) events.stall?.(message.delayMs)
        return
      case 'pong':
        return
      default:
        toClient(message)
    }
  }

  /** What a host that is down would have answered. */
  function answerDown(message: MainToHost): void {
    if (message.type === 'spawn') {
      const { id, incarnation } = message
      toClient(versioned({ type: 'spawned', id, incarnation, error: PTY_HOST_DOWN }))
    } else if (message.type === 'flush') {
      toClient(versioned({ type: 'flushed', id: message.id, request: message.request }))
    }
  }

  function check(): void {
    const at = now()
    const late = at - checkedAt > CHECK_MS + LATE_MS
    checkedAt = at
    // Main was stalled: the host had no way to be heard, so its time starts again.
    if (late) {
      startedAt = at
      heardAt = at
      pinged = false
      return
    }
    if (state === 'starting' && host && at - startedAt >= READY_TIMEOUT_MS) fail(host)
    else if (state === 'ready' && host) listen(host, at - heardAt)
  }

  /** The silence rule: a host that owns a PTY is never killed for saying nothing. */
  function listen(ready: HostProcess, quiet: number): void {
    if (quiet >= SILENT_AFTER_MS) {
      if (hooks.livePtys() === 0) fail(ready)
      else if (!silent) {
        silent = true
        events.stall?.(quiet)
        events.notice?.('silent', 0)
      }
    } else if (quiet >= PING_AFTER_MS && !pinged) {
      pinged = true
      ready.postMessage(versioned({ type: 'ping' }))
    }
  }

  return {
    port: {
      postMessage(message, transfer) {
        if (state === 'ready') {
          host?.postMessage(message, transfer)
          return
        }
        // A link is never queued across host processes: its port is closed, the window stays on IPC.
        if (message.type === 'connectWindow') {
          for (const port of transfer ?? []) (port as { close?(): void }).close?.()
          return
        }
        if (message.type === 'cutover' || message.type === 'disconnectWindow') return
        if (state === 'down') {
          if (message.type !== 'spawn' || now() < downUntil) {
            answerDown(message)
            return
          }
          // The one restart an open buys: what comes while it starts waits with this spawn.
          recovery = now()
          queue.push({ message })
          const held = queue.splice(0)
          launch()
          if (host) queue.push(...held)
          return
        }
        queue.push({ message })
      },
      onMessage: (listener) => {
        toClient = listener
      }
    },
    start(next, given = {}) {
      fork = next
      events = given
      checkedAt = now()
      timer = setInterval(check, CHECK_MS)
      launch()
    },
    stop() {
      stopped = true
      clearInterval(timer)
    },
    async killHost(drainMs) {
      stopped = true
      clearInterval(timer)
      const ending = host
      if (!ending) return
      retired = ending
      ending.kill()
      await ending.drain?.(drainMs)
    },
    isDown: () => state === 'down' && now() < downUntil,
    isReady: () => state === 'ready'
  }
}

/** What the supervisor needs of an Electron `UtilityProcess`. */
export interface UtilityProcessLike {
  postMessage(message: unknown, transfer?: unknown[]): void
  on(event: 'spawn', listener: () => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  kill(): boolean
}

/** What it needs of an Electron `MessageChannelMain`. */
export interface UtilityChannelLike {
  port1: {
    postMessage(message: unknown, transfer?: unknown[]): void
    on(event: 'message', listener: (event: { data: unknown }) => void): unknown
    on(event: 'close', listener: () => void): unknown
    start(): void
  }
  port2: unknown
}

/**
 * A utility process and a channel to it. Main posts to the process handle exactly once, to hand
 * over the channel's other end: a later post to a process that is dying can abort main (Electron
 * 39.8.10), while a port whose peer is gone drops what it is given.
 */
export function utilityHost(child: UtilityProcessLike, channel: UtilityChannelLike): HostProcess {
  const handover: Versioned<PortHandover> = versioned({ type: 'port' })
  child.on('spawn', () => child.postMessage(handover, [channel.port2]))
  return {
    // Electron's port throws on a second argument that is not an array, `undefined` included.
    postMessage: (message, transfer) =>
      transfer ? channel.port1.postMessage(message, transfer) : channel.port1.postMessage(message),
    onMessage(listener) {
      channel.port1.on('message', (event) => listener(event.data as Versioned<HostToMain>))
      channel.port1.start()
    },
    onExit: (listener) => void child.on('exit', listener),
    kill: () => void child.kill(),
    drain: (ms) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms)
        channel.port1.on('close', () => {
          clearTimeout(timer)
          resolve()
        })
      })
  }
}
