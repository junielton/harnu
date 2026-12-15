/**
 * Main's hold on the PTY host process (spec 2026-12-09 typing path, S-3b): it starts the process,
 * queues what main says until the process is ready, and hands the client one port whatever
 * happens behind it. No electron here: the fork is injected ({@link utilityHost} adapts an
 * Electron utility process).
 */
import {
  versioned,
  type HostToMain,
  type MainPort,
  type MainToHost,
  type PortHandover,
  type Versioned
} from './protocol'

/** One running host process, as the supervisor sees it. */
export interface HostProcess {
  postMessage(message: Versioned<MainToHost>): void
  onMessage(listener: (message: Versioned<HostToMain>) => void): void
  /** The process ended, for whatever reason, a failed start included. */
  onExit(listener: (code: number) => void): void
  kill(): void
}

export type HostFork = () => HostProcess

export interface SupervisorHooks {
  /** PTYs running or being spawned in the current host. */
  livePtys(): number
  /** The host is gone: end every PTY it held. Returns how many ran. */
  hostGone(): number
}

export interface PtyHostSupervisor {
  /** The client's end. It outlives every host process behind it. */
  port: MainPort
  start(fork: HostFork): void
  stop(): void
}

export function createPtyHostSupervisor(_hooks: SupervisorHooks): PtyHostSupervisor {
  let toClient: (message: Versioned<HostToMain>) => void = () => {}
  let host: HostProcess | undefined
  let ready = false
  const queue: Versioned<MainToHost>[] = []

  function receive(from: HostProcess, message: Versioned<HostToMain>): void {
    if (from !== host) return
    switch (message.type) {
      case 'ready':
        ready = true
        for (const queued of queue.splice(0)) from.postMessage(queued)
        return
      case 'heartbeat':
      case 'pong':
        return
      default:
        toClient(message)
    }
  }

  return {
    port: {
      postMessage(message) {
        if (ready) host?.postMessage(message)
        else queue.push(message)
      },
      onMessage: (listener) => {
        toClient = listener
      }
    },
    start(fork) {
      const next = fork()
      host = next
      next.onMessage((message) => receive(next, message))
    },
    stop() {}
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
    postMessage(message: unknown): void
    on(event: 'message', listener: (event: { data: unknown }) => void): unknown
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
    postMessage: (message) => channel.port1.postMessage(message),
    onMessage(listener) {
      channel.port1.on('message', (event) => listener(event.data as Versioned<HostToMain>))
      channel.port1.start()
    },
    onExit: (listener) => void child.on('exit', listener),
    kill: () => void child.kill()
  }
}
