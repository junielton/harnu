/**
 * The PTY host process (spec 2026-12-09 typing path, S-3b): the utility process main forks unless
 * `HARNU_PTY_HOST=0` keeps the core in main. It runs the host core (`core.ts`) over the channel main hands it, says when
 * it is ready, beats once a second, and ends when main is gone. No electron import: the parent
 * port is a global of a utility process.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { createPtyHostCore } from './core'
import {
  MAIN_PID_ARG,
  versioned,
  type HostDataPort,
  type HostPort,
  type HostToMain,
  type MainToHost
} from './protocol'
import type { ScreenWorkerSource } from './screen-protocol'

export const HEARTBEAT_MS = 1_000
export const PARENT_CHECK_MS = 500

export interface ParentCheck {
  platform: NodeJS.Platform
  /** This process's parent id now. */
  ppid: number
  kill(pid: number, signal: 0): unknown
}

/**
 * Whether main has gone away. Linux and macOS reparent a child of a dead process, so a changed
 * `ppid` says so and a reused pid cannot fake it; Windows does not update `ppid`, so main's pid is
 * asked for.
 */
export function isMainGone(mainPid: number, now: ParentCheck): boolean {
  if (now.platform !== 'win32') return now.ppid !== mainPid
  try {
    now.kill(mainPid, 0)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

export interface HostRuntime {
  /** The longest event-loop delay since the last call, in ms. */
  loopDelayMs?: () => number
  /** How to start the screen models' worker. Without it the models are in this thread. */
  screenWorker?: ScreenWorkerSource
}

/** The worker the main build puts beside this script (`screen-worker.ts`). */
function builtScreenWorker(): ScreenWorkerSource {
  const path = join(__dirname, 'screen-worker.js')
  return { path, start: () => new Worker(path) }
}

/** The histogram's own sampling interval, which is not delay. */
const DELAY_RESOLUTION_MS = 10

function measuredLoopDelay(): () => number {
  const histogram = monitorEventLoopDelay({ resolution: DELAY_RESOLUTION_MS })
  histogram.enable()
  return () => {
    const worst = Math.round(histogram.max / 1e6) - DELAY_RESOLUTION_MS
    histogram.reset()
    return Math.max(0, worst)
  }
}

export interface PtyHost {
  /** Kills every PTY the host holds. */
  killAll(): void
}

/** The core on `port`, then `ready`, then a heartbeat a second. */
export function runPtyHost(port: HostPort, runtime: HostRuntime = {}): PtyHost {
  let receive: (
    message: ReturnType<typeof versioned<MainToHost>>,
    ports?: HostDataPort[]
  ) => void = () => {}
  createPtyHostCore(
    {
      postMessage: (message) => port.postMessage(message),
      onMessage: (listener) => {
        receive = listener
        port.onMessage(listener)
      }
    },
    { screenWorker: runtime.screenWorker }
  )
  const post = (message: HostToMain): void => port.postMessage(versioned(message))
  post({ type: 'ready' })
  const loopDelayMs = runtime.loopDelayMs ?? measuredLoopDelay()
  setInterval(() => post({ type: 'heartbeat', delayMs: loopDelayMs() }), HEARTBEAT_MS)
  return { killAll: () => receive(versioned({ type: 'killAll' })) }
}

/** What a utility process's `process.parentPort` gives, without importing electron. */
interface ParentPort {
  once(event: 'message', listener: (event: { ports: ChannelPort[] }) => void): void
}

interface ChannelPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: { data: unknown; ports?: ChannelPort[] }) => void): void
  on(event: 'close', listener: () => void): void
  start(): void
  close(): void
}

/** A data port to a window, as the core holds it: `port` is a utility process's message port. */
export function dataPortOf(port: ChannelPort): HostDataPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage(listener) {
      port.on('message', (event) => listener(event.data))
      port.start()
    },
    onClose: (listener) => port.on('close', listener),
    close: () => port.close()
  }
}

export interface MainWatch {
  mainPid: number
  platform: NodeJS.Platform
  ppid(): number
  kill(pid: number, signal: 0): unknown
  /** The host to hang up, once it exists. */
  host(): { killAll(): void } | undefined
  exit(code: number): void
}

/**
 * Ends this process within {@link PARENT_CHECK_MS} of main going away: the PTYs are hung up and the
 * process exits. A killed main takes the utility process with it before this runs; this is for a
 * host that outlives it. No group cleanup is owed then (spec D-8, blk-2).
 */
export function watchMain(watch: MainWatch): ReturnType<typeof setInterval> {
  const timer = setInterval(() => {
    const gone = isMainGone(watch.mainPid, {
      platform: watch.platform,
      ppid: watch.ppid(),
      kill: watch.kill
    })
    if (!gone) return
    clearInterval(timer)
    watch.host()?.killAll()
    watch.exit(0)
  }, PARENT_CHECK_MS)
  return timer
}

function boot(parent: ParentPort, argv: readonly string[]): void {
  const mainPid = Number(
    argv.find((arg) => arg.startsWith(MAIN_PID_ARG))?.slice(MAIN_PID_ARG.length)
  )
  let host: PtyHost | undefined
  if (mainPid > 0) {
    watchMain({
      mainPid,
      platform: process.platform,
      ppid: () => process.ppid,
      kill: (pid, signal) => process.kill(pid, signal),
      host: () => host,
      exit: (code) => process.exit(code)
    })
  }
  parent.once('message', (event) => {
    const port = event.ports[0]
    if (!port) return
    host = runPtyHost(
      {
        postMessage: (message) => port.postMessage(message),
        onMessage: (listener) => {
          port.on('message', (e) =>
            listener(e.data as Parameters<typeof listener>[0], e.ports?.map(dataPortOf))
          )
          port.start()
        }
      },
      { screenWorker: builtScreenWorker() }
    )
  })
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parentPort) boot(parentPort, process.argv)
