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

export const PTY_HOST_PROTOCOL_VERSION = 7

export interface PtySpawnOptions {
  name?: string
  cwd?: string
  cols?: number
  rows?: number
  env?: Record<string, string | undefined>
}

/**
 * A data port as the host holds it: one end of the channel to a window document (spec S-4a). It
 * is a link's only way to the renderer. `onClose` fires when the other end goes away.
 */
export interface HostDataPort {
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): void
  onClose?(listener: () => void): void
  close(): void
}

/**
 * The host core runs in its own process unless `HARNU_PTY_HOST=0` keeps it in main (the fallback
 * of one release). A test run keeps it in main on its own, so the suites that mock node-pty run
 * against the same core; `HARNU_PTY_HOST=1` asks for the process there too.
 */
export const ptyHostEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => {
  if (env.HARNU_PTY_HOST === '1') return true
  if (env.HARNU_PTY_HOST === '0') return false
  return !env.VITEST
}

/**
 * Whether hidden terminals get no output (spec 2026-12-09 typing path, S-5b and S-5c): on unless
 * `HARNU_PTY_HIDE=0`. Off, the window sends no delivery set and asks for no reveal, so every PTY is
 * delivered.
 */
export const ptyHideEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.HARNU_PTY_HIDE !== '0'

/**
 * The window's delivery set (S-5b). `hidden`: the PTYs to stop sending to the window; one not
 * listed keeps its state. `doc` names the sending document, `rev` rises with each send and the
 * host keeps the last one per PTY, so an older send on the other route changes nothing.
 */
export interface DeliverySet {
  doc: string
  rev: number
  hidden: string[]
}

/** What an open is refused with while no terminal can be had from the host. */
export const PTY_HOST_DOWN = 'pty.hostDown'

interface Target {
  id: string
  incarnation: number
}

/**
 * How a window draws a terminal, which the host's screen models report to programs: the theme's
 * colours by their xterm names, and the size of a cell in CSS pixels.
 */
export interface TerminalLooks {
  colors: Record<string, string | undefined>
  cell?: { width: number; height: number }
}

/** One PTY the host holds when a link activates, and the offset of what it has sent. */
export interface LiveEntry extends Target {
  seq: number
}

/**
 * What travels on a data port (S-4a). The preload speaks first with `hello`; each side checks the
 * other's `v` before it acts on anything.
 */
export type WindowToHost =
  | { type: 'hello'; link: number }
  | { type: 'write'; id: string; data: string; operator: boolean }
  | { type: 'resize'; id: string; cols: number; rows: number }
  | { type: 'flow'; id: string; paused: boolean }
  /** The delivery set, on the port while the link is active (S-5b). */
  | ({ type: 'setDelivery' } & DeliverySet)
  | ({ type: 'reveal' } & WindowReveal)

/** A window's reveal of one PTY (S-5b). `fromSeq`: `none` a new terminal, `live` an observer. */
export interface WindowReveal {
  id: string
  request: number
  fromSeq: number | 'none' | 'live'
  doc: string
  rev: number
}

/** The host's answer to a reveal, as it reaches the window on either route. */
export type RevealAnswer = Omit<Extract<HostToMain, { type: 'revealed' }>, 'type'>

export type HostToWindow =
  | ({ type: 'revealed' } & RevealAnswer)
  | { type: 'welcome'; link: number }
  | { type: 'data'; id: string; data: string; seq: number; prev: number; fast: boolean }
  /** A PTY spawned after the activation: input for it may go on the port now. */
  | ({ type: 'open' } & Target)

/** A shell the quit cleanup sweeps the session of. `start` guards against a reused pid. */
export interface QuitEntry {
  pid: number
  start?: string
}

export type MainToHost =
  /**
   * `background`: main creates it on its own (an agent's terminal), so no window has a terminal
   * for it yet. It starts hidden once the window's document has sent a hidden set (S-5b).
   */
  | ({
      type: 'spawn'
      file: string
      args: string[]
      options: PtySpawnOptions
      background?: boolean
    } & Target)
  /**
   * `operator`: a key the operator typed, which opens the echo fast path. `ifPortWrites`: dropped
   * unless the window has written exactly this many times to the process on its port, so main never
   * writes over a key whose note is still on its way (T545 D7).
   */
  | ({ type: 'write'; data: string; operator: boolean; ifPortWrites?: number } & Target)
  | ({ type: 'resize'; cols: number; rows: number } & Target)
  /** `escalate`: SIGKILL too, for a process that does not end on the hang-up. */
  | ({ type: 'kill'; escalate?: boolean } & Target)
  /**
   * Hold the process or free it. `renderer`: a window that stopped keeping up; a keystroke window
   * lifts it. `mainModel`: main's own model of an agent terminal is behind; nothing lifts it.
   */
  | ({ type: 'pause' | 'resume'; source: 'renderer' | 'mainModel' } & Target)
  /** The newest window's theme and cell size: every screen model reports them from here on. */
  | { type: 'theme'; looks: TerminalLooks }
  /**
   * What a terminal needs that has applied the stream of `id` up to `fromSeq` (`none`: a new one).
   * Answered by `revealed`, with the same `request`.
   */
  | {
      type: 'reveal'
      id: string
      request: number
      fromSeq: number | 'none' | 'live'
      /** The window's document and the send's number (S-5b); without them delivery is not touched. */
      doc?: string
      rev?: number
    }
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
  /**
   * A new data port to the window, in the transfer list (S-4a). `link` is main's counter, never
   * reused in a run; the host keeps one link, so a new one ends the old.
   */
  | { type: 'connectWindow'; link: number }
  /** The window's document is gone, or the link is given up on: close the port, free its holds. */
  | { type: 'disconnectWindow'; link: number }
  /**
   * The preload has sent its last write on the IPC route and holds the rest. `paused`: the PTYs
   * its renderer holds paused, whose link holds the host installs before it answers `linkActive`.
   */
  | { type: 'cutover'; link: number; paused: string[] }
  /**
   * The window's document (S-5b): every PTY is delivered again and only sets of this document
   * count from here. `null`: the document is gone.
   */
  | { type: 'document'; doc: string | null }
  /** A delivery set that came on the IPC route. */
  | ({ type: 'setDelivery' } & DeliverySet)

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
  /**
   * `deliver`: whether the window gets this chunk; main's copy gets every one. `prev`: the offset
   * the last chunk given to the window ended at (S-5b).
   */
  | ({
      type: 'data'
      data: string
      seq: number
      fast: boolean
      deliver: boolean
      prev: number
      injected?: true
    } & Target)
  /** The resize took effect here in the stream. */
  | ({ type: 'resized'; cols: number; rows: number } & Target)
  /** Sent after the incarnation's last `data`. `livedMs`: spawn to exit, as the host saw it. */
  | ({ type: 'exited'; exitCode: number; signal?: number; livedMs: number } & Target)
  | { type: 'flushed'; id: string; request: number }
  /**
   * The answer of a `reveal`. `suffix`: the bytes after `fromSeq`. `snapshot`: reset the terminal,
   * then write `data`. Both bring it to `endSeq` at `cols` x `rows`; chunks at or below `endSeq` are
   * in it. `gone`: the host holds no screen for this PTY.
   */
  | {
      type: 'revealed'
      /** The document that asked, echoed so a later one can drop the answer (S-5b). */
      doc?: string
      id: string
      request: number
      kind: 'suffix' | 'snapshot' | 'gone'
      data: string
      endSeq: number
      cols: number
      rows: number
    }
  /** The cleanup of `killAll` is over: the hang-up and the kill pass both ran. */
  | { type: 'killedAll' }
  /** The screen models' worker said `ready`, running `path`. */
  | { type: 'screens'; state: 'up'; path: string }
  /**
   * What became of the worker after it was lost: a replacement was started, none will be for a
   * while, or the models stay in the host thread. `ptys` have a screen; `unanswered` chunks were
   * given up, their queries never answered.
   */
  | {
      type: 'screens'
      state: 'restarted' | 'stopped' | 'inThread'
      ptys: number
      unanswered: number
    }
  /** The host wrote a reply a worker worked out to this PTY: once per PTY and worker. */
  | { type: 'screens'; state: 'answered'; id: string }
  /** The host got a message it may not act on. */
  | { type: 'refused'; error: string }
  /**
   * The link's one activation (S-4a): every chunk before this message is on the output copy only,
   * every chunk after it is on the port too. `live`: each PTY the host holds and the offset sent.
   */
  | { type: 'linkActive'; link: number; live: LiveEntry[] }
  /**
   * A write a window sent on its port, posted before the PTY gets it. `at` is the host's clock,
   * `count` how many such writes the process has had, this one included.
   */
  | ({ type: 'wrote'; data: string; operator: boolean; at: number; count: number } & Target)
  /** A resize a window sent on its port, posted before it is applied. */
  | ({ type: 'resizeRequested'; cols: number; rows: number } & Target)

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
  /** `transfer`: ports that go with the message (`connectWindow`'s data port). */
  postMessage(message: Versioned<Out>, transfer?: unknown[]): void
  /** `message` is unchecked: the receiver reads its version first. `ports`: what came with it. */
  onMessage(listener: (message: Versioned<In>, ports?: HostDataPort[]) => void): void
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
  let toHost: (message: Versioned<MainToHost>, ports?: HostDataPort[]) => void = () => {}
  return {
    main: {
      postMessage: (message, transfer) =>
        schedule(() => toHost(message, transfer as HostDataPort[] | undefined)),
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
