/**
 * The messages between main and the PTY host (spec 2026-12-09 typing path, S-3), shared by both
 * sides. S-3a runs the host core inline in main over {@link createPortPair}; S-3b puts the same
 * messages on a utility process's channels.
 *
 * Every message carries {@link PTY_HOST_PROTOCOL_VERSION}. A side that receives another version
 * acts on nothing of it and says so, naming both.
 *
 * A PTY has an id (main's, kept across the one respawn a sideload retry does) and each process
 * spawned under it an incarnation number, also main's. A request names the incarnation it is for,
 * so a write or a kill meant for a process that has exited never reaches its replacement.
 */

export const PTY_HOST_PROTOCOL_VERSION = 2

export interface PtySpawnOptions {
  name?: string
  cwd?: string
  cols?: number
  rows?: number
  env?: Record<string, string | undefined>
}

/** What an open is refused with while no terminal can be had from the host. */
export const PTY_HOST_DOWN = 'pty.hostDown'

interface Target {
  id: string
  incarnation: number
}

/** A shell the quit cleanup sweeps the session of. `start` guards against a reused pid. */
export interface QuitEntry {
  pid: number
  start?: string
}

export type MainToHost =
  | ({ type: 'spawn'; file: string; args: string[]; options: PtySpawnOptions } & Target)
  /** `operator`: a key the operator typed, which opens the echo fast path. */
  | ({ type: 'write'; data: string; operator: boolean } & Target)
  | ({ type: 'resize'; cols: number; rows: number } & Target)
  /** `escalate`: SIGKILL too, for a process that does not end on the hang-up. */
  | ({ type: 'kill'; escalate?: boolean } & Target)
  | ({ type: 'pause' | 'resume'; source: 'main' } & Target)
  /** Answered by `flushed` after every byte received before it was sent. */
  | { type: 'flush'; id: string; request: number }
  /** Main has applied the output copy up to `seq`. */
  | { type: 'copyAck'; id: string; seq: number }
  /** Bytes the app adds itself into the stream, with their own `seq`. */
  | { type: 'inject'; id: string; data: string }
  /** The stream of `id` ends: forget its pending output and offsets. */
  | { type: 'release'; id: string }
  /**
   * The quit: end every PTY and every process of its terminal session, and answer `killedAll`.
   * `entries` is main's frozen list of the shells it knows (pid and start time), so a shell that
   * exited while this was on its way still has its session swept.
   */
  | { type: 'killAll'; entries?: QuitEntry[] }
  /** Answered by `pong`: main asks a host that has been quiet whether it is still there. */
  | { type: 'ping' }

/** How main tells the host process its pid, on the command line. */
export const MAIN_PID_ARG = '--harnu-main-pid='

/**
 * The one message posted to the utility process itself, with the host's end of the channel; every
 * other message goes over that channel.
 */
export interface PortHandover {
  type: 'port'
}

export type HostToMain =
  /** The host process is up: the first thing it says. */
  | { type: 'ready' }
  /** Once a second. `delayMs`: the longest the host's event loop was held since the last one. */
  | { type: 'heartbeat'; delayMs: number }
  | { type: 'pong' }
  | ({ type: 'spawned'; pid: number; error?: undefined } & Target)
  | ({ type: 'spawned'; pid?: undefined; error: string } & Target)
  /** `seq` is the byte offset just after the last byte of `data`. */
  | ({ type: 'data'; data: string; seq: number; fast: boolean; injected?: true } & Target)
  /** The resize took effect here in the stream. */
  | ({ type: 'resized'; cols: number; rows: number } & Target)
  /** Sent after the incarnation's last `data`. `livedMs`: spawn to exit, as the host saw it. */
  | ({ type: 'exited'; exitCode: number; signal?: number; livedMs: number } & Target)
  | { type: 'flushed'; id: string; request: number }
  /** The cleanup of `killAll` is over: the hang-up and the kill pass both ran. */
  | { type: 'killedAll' }
  /** The host got a message it may not act on. */
  | { type: 'refused'; error: string }

export type Versioned<T> = T & { v: number }

export function versioned<T extends object>(message: T): Versioned<T> {
  return { ...message, v: PTY_HOST_PROTOCOL_VERSION }
}

/** Why `message` must not be acted on, or null when the peer speaks this version. */
export function versionError(message: unknown): string | null {
  const v = (message as { v?: unknown } | null)?.v
  if (v === PTY_HOST_PROTOCOL_VERSION) return null
  return (
    `PTY host protocol mismatch: this side speaks version ${PTY_HOST_PROTOCOL_VERSION}, ` +
    `the peer sent version ${typeof v === 'number' ? v : 'none'}. Nothing was delivered.`
  )
}

export interface PtyPort<Out, In> {
  postMessage(message: Versioned<Out>): void
  /** `message` is unchecked: the receiver reads its version first. */
  onMessage(listener: (message: Versioned<In>) => void): void
}

export type MainPort = PtyPort<MainToHost, HostToMain>
export type HostPort = PtyPort<HostToMain, MainToHost>

/**
 * The two ends of an in-process channel. `schedule` runs each delivery: at once by default, which
 * is how main talks to an inline host, so a throw there reaches the caller as node-pty's would.
 */
export function createPortPair(schedule: (deliver: () => void) => void = (deliver) => deliver()): {
  main: MainPort
  host: HostPort
} {
  let toMain: (message: Versioned<HostToMain>) => void = () => {}
  let toHost: (message: Versioned<MainToHost>) => void = () => {}
  return {
    main: {
      postMessage: (message) => schedule(() => toHost(message)),
      onMessage: (listener) => {
        toMain = listener
      }
    },
    host: {
      postMessage: (message) => schedule(() => toMain(message)),
      onMessage: (listener) => {
        toHost = listener
      }
    }
  }
}
