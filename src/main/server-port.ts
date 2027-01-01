/**
 * The server port (T545 F3, ADR-0028 §4 and §6): runs the long-lived servers of server-shaped agent
 * clients, so an adapter never spawns one itself.
 *
 * A server starts in its own process group, is ready once its Unix socket accepts a connection, and is
 * shared by holder count. When the last holder lets go the **whole group** gets SIGTERM and, after a grace
 * period, SIGKILL whether or not the leader already exited: a server's own children outlive a pid-only
 * kill (the F1 spike saw its `git` children do it). The port carries no protocol: each client opens its own
 * connection to the socket.
 *
 * A running server is never stopped through `child.kill`: once a child closes, the spawn runner's `kill`
 * sends nothing, so a delayed SIGKILL would be lost. The port signals the group by the leader's pid.
 *
 * Nothing a server prints is logged (it may carry the client's secrets): only keys, pids and outcomes.
 */
import { stat, unlink } from 'node:fs/promises'
import { connect } from 'node:net'
import type {
  AdapterLogger,
  ServerExit,
  ServerLease,
  ServerPort,
  ServerSpec
} from '../shared/agent-adapter'
import { spawnEnvOnce } from './appimage-env'
import { withOwner } from './monitor/stall-owner'
import { spawnChild, type SpawnedChild } from './spawn-runner'

export type ServerPortErrorCode =
  | 'SERVER_PATH_IN_USE'
  | 'SERVER_SPEC_CONFLICT'
  | 'SERVER_START_FAILED'
  | 'SERVER_NOT_READY'
  | 'SERVER_PORT_CLOSED'

export class ServerPortError extends Error {
  constructor(
    readonly code: ServerPortErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'ServerPortError'
  }
}

export interface ServerPortDeps {
  spawn: typeof spawnChild
  /** True when the path exists (fs.stat). */
  exists: (path: string) => Promise<boolean>
  /** Resolves when a connection to the socket succeeds; rejects otherwise. Closes it at once. */
  probe: (path: string) => Promise<void>
  unlink: (path: string) => Promise<void>
  /** The environment a child inherits: sanitized, with the login shell's PATH (`spawnEnvOnce`). */
  baseEnv: () => Promise<Record<string, string>>
  now: () => number
  /** Signals the process group `pid` leads: `process.kill(-pid, signal)`, an `ESRCH` swallowed. */
  killGroup: (pid: number, signal: NodeJS.Signals) => void
  log: AdapterLogger
  /** Defaults: poll every 50 ms; SIGTERM, then SIGKILL after 3000 ms. */
  pollMs?: number
  killGraceMs?: number
}

export interface ServerPortControl {
  /**
   * Closes the port for good, then SIGKILL to every group, synchronously. A child with no pid yet gets
   * `child.kill('SIGKILL')` instead.
   */
  stopAllNow(): void
}

const DEFAULT_READY_TIMEOUT_MS = 10_000
const DEFAULT_POLL_MS = 50
const DEFAULT_KILL_GRACE_MS = 3000

/** The part of an environment that `ServerSpec.ownEnv` lets through. */
const toFindPrograms = (env: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => name === 'PATH' || name === 'TMPDIR'))

interface Server {
  spec: ServerSpec
  holders: Set<string>
  phase: 'starting' | 'running' | 'stopping'
  child: SpawnedChild | null
  /** How the leader ended, once it did. */
  exit: { code: number | null; signal: string | null } | null
  startedAt: number
  /** Something was seen at the socket path after the spawn, so the path is this server's to unlink. */
  socketSeen: boolean
  readyTimer: ReturnType<typeof setTimeout> | null
  graceTimer: ReturnType<typeof setTimeout> | null
  ready: Promise<ServerLease>
  settleReady: { resolve(lease: ServerLease): void; reject(err: ServerPortError): void }
  /** Resolves when the stop is complete: SIGKILL sent, socket path unlinked, key free. */
  stopped: Promise<void>
  settleStopped: () => void
}

export function createServerPort(deps: ServerPortDeps): ServerPort & ServerPortControl {
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS
  const killGraceMs = deps.killGraceMs ?? DEFAULT_KILL_GRACE_MS
  /** Every server not completely stopped yet; one per key. */
  const byKey = new Map<string, Server>()
  const listeners = new Set<(exit: ServerExit) => void>()
  /** Rejects each `acquire` still waiting for something when the port closes. */
  const pending = new Set<() => void>()
  let closed = false

  const closedError = (key: string): ServerPortError =>
    new ServerPortError('SERVER_PORT_CLOSED', `Server "${key}" was not started: Harnu is quitting.`)
  const startFailed = (key: string, detail: string): ServerPortError =>
    new ServerPortError('SERVER_START_FAILED', `Server "${key}" could not start: ${detail}`)

  /** `p`, or `SERVER_PORT_CLOSED` as soon as the port closes. */
  function untilClosed<T>(key: string, p: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const onClose = (): void => reject(closedError(key))
      pending.add(onClose)
      p.then(resolve, reject).finally(() => pending.delete(onClose))
    })
  }

  /** Signal the group a server leads. Without a pid there is no group yet: its `spawn` handler does it. */
  function signalGroup(server: Server, signal: NodeJS.Signals): void {
    const pid = server.child?.pid
    if (pid === undefined) return
    try {
      deps.killGroup(pid, signal)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? 'unknown error'
      deps.log.warn(`server "${server.spec.key}" (pid ${pid}): ${signal} failed: ${code}`)
    }
  }

  function tell(exit: ServerExit): void {
    for (const listener of [...listeners]) {
      try {
        listener(exit)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        deps.log.error(`an onExit listener threw: ${message}`)
      }
    }
  }

  function clearTimers(server: Server): void {
    if (server.readyTimer) clearTimeout(server.readyTimer)
    if (server.graceTimer) clearTimeout(server.graceTimer)
    server.readyTimer = server.graceTimer = null
  }

  /** The end of a stop: the group got its SIGKILL. Removes the socket, then frees the key. */
  async function finishStop(server: Server): Promise<void> {
    const { key, socketPath } = server.spec
    try {
      // A child that never ran created nothing: whatever is at the path is not Harnu's.
      const ran = server.child?.pid !== undefined
      if (server.socketSeen || (ran && (await deps.exists(socketPath)))) {
        await deps.unlink(socketPath)
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') deps.log.warn(`server "${key}": its socket was not removed: ${code}`)
    }
    if (byKey.get(key) === server) byKey.delete(key)
    server.settleStopped()
  }

  /** Stop a server's group: `first` now and, when that is SIGTERM, SIGKILL after the grace period. */
  function stop(server: Server, first: 'SIGTERM' | 'SIGKILL'): void {
    server.phase = 'stopping'
    server.holders.clear()
    clearTimers(server)
    signalGroup(server, first)
    if (first === 'SIGKILL' || !server.child) {
      void finishStop(server)
      return
    }
    server.graceTimer = setTimeout(() => {
      server.graceTimer = null
      signalGroup(server, 'SIGKILL')
      void finishStop(server)
    }, killGraceMs)
  }

  /** The first of the child's `exit`, `error` and `close`; the later ones are ignored. */
  function onGone(
    server: Server,
    code: number | null,
    signal: string | null,
    error?: NodeJS.ErrnoException
  ): void {
    if (server.exit) return
    server.exit = { code, signal }
    const { key } = server.spec
    if (server.phase === 'starting') {
      const detail =
        error?.code ??
        error?.name ??
        (signal !== null ? `exited on ${signal}` : `exited with code ${code}`)
      deps.log.warn(`server "${key}" could not start: ${detail}`)
      server.settleReady.reject(startFailed(key, detail))
      stop(server, 'SIGKILL')
    } else if (server.phase === 'running') {
      deps.log.warn(`server "${key}" (pid ${server.child?.pid}) exited on its own`)
      stop(server, 'SIGTERM')
      tell({ key, code, signal, expected: false })
    }
  }

  async function pollUntilReady(server: Server): Promise<void> {
    const { key, socketPath } = server.spec
    while (server.phase === 'starting') {
      try {
        if (await deps.exists(socketPath)) {
          server.socketSeen = true
          await deps.probe(socketPath)
          const pid = server.child?.pid
          if (server.phase !== 'starting' || pid === undefined) return
          clearTimers(server)
          server.phase = 'running'
          deps.log.info(`server "${key}" is ready (pid ${pid})`)
          server.settleReady.resolve({ key, pid, socketPath })
          return
        }
      } catch {
        // Nothing accepts there yet: keep polling until the ready timer gives up.
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
  }

  /** Check the path, spawn, and watch the child. The outcome arrives through `server.ready`. */
  async function start(server: Server): Promise<void> {
    const { key, process: proc, socketPath } = server.spec
    const inherited = await deps.baseEnv()
    const env = server.spec.ownEnv ? toFindPrograms(inherited) : inherited
    const taken = await deps.exists(socketPath)
    if (server.phase !== 'starting') return
    if (taken) {
      server.settleReady.reject(
        new ServerPortError(
          'SERVER_PATH_IN_USE',
          `The socket path for server "${key}" already exists, and Harnu did not create it: ${socketPath}`
        )
      )
      stop(server, 'SIGKILL') // no child: nothing is signalled and the path is not touched
      return
    }
    const spawn = (): SpawnedChild =>
      deps.spawn(proc.command, proc.args, {
        cwd: proc.cwd,
        env: { ...env, ...proc.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        group: true
      })
    const { owner } = server.spec
    const child = owner === undefined ? spawn() : withOwner(owner, 'job', spawn)
    server.child = child
    server.startedAt = deps.now()
    // Drained so the server never blocks on a full pipe, and dropped: it may print secrets.
    child.stdout?.resume()
    child.stderr?.resume()
    child.on('error', (err: NodeJS.ErrnoException) => onGone(server, null, null, err))
    child.on('exit', (code, signal) => onGone(server, code, signal))
    child.on('close', (code, signal) => onGone(server, code, signal))
    child.on('spawn', () => {
      if (child.pid !== undefined) server.spec.onSpawned?.(child.pid)
      if (server.phase === 'starting') void pollUntilReady(server)
      // Stopped before its pid was known, so no signal has reached its group yet.
      else signalGroup(server, 'SIGKILL')
    })
    const timeoutMs = server.spec.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS
    server.readyTimer = setTimeout(() => {
      deps.log.warn(`server "${key}" (pid ${child.pid}) was not ready within ${timeoutMs} ms`)
      server.settleReady.reject(
        new ServerPortError(
          'SERVER_NOT_READY',
          `Server "${key}" did not accept a connection within ${timeoutMs} ms.`
        )
      )
      stop(server, 'SIGTERM')
    }, timeoutMs)
  }

  function open(spec: ServerSpec): Server {
    let settleReady!: Server['settleReady']
    let settleStopped!: () => void
    const server: Server = {
      spec,
      holders: new Set(),
      phase: 'starting',
      child: null,
      exit: null,
      startedAt: 0,
      socketSeen: false,
      readyTimer: null,
      graceTimer: null,
      ready: new Promise((resolve, reject) => (settleReady = { resolve, reject })),
      settleReady,
      stopped: new Promise((resolve) => (settleStopped = resolve)),
      settleStopped
    }
    // Every acquirer awaits it through `untilClosed`; with none left, a rejection is nobody's.
    server.ready.catch(() => {})
    byKey.set(spec.key, server)
    start(server).catch((err: NodeJS.ErrnoException) => onGone(server, null, null, err))
    return server
  }

  const sameServer = (a: ServerSpec, b: ServerSpec): boolean =>
    a.socketPath === b.socketPath &&
    a.process.command === b.process.command &&
    a.process.args.length === b.process.args.length &&
    a.process.args.every((arg, i) => arg === b.process.args[i])

  return {
    async acquire(spec, holder) {
      for (;;) {
        if (closed) throw closedError(spec.key)
        const current = byKey.get(spec.key)
        if (current?.phase === 'stopping') {
          await untilClosed(spec.key, current.stopped)
          continue
        }
        if (current && !sameServer(current.spec, spec)) {
          throw new ServerPortError(
            'SERVER_SPEC_CONFLICT',
            `Server "${spec.key}" is already running with a different command or socket.`
          )
        }
        const server = current ?? open(spec)
        server.holders.add(holder)
        return { ...(await untilClosed(spec.key, server.ready)) }
      }
    },

    async release(key, holder) {
      const server = byKey.get(key)
      if (!server?.holders.delete(holder)) return 'unknown'
      if (server.holders.size > 0) return 'kept'
      const wasRunning = server.phase === 'running'
      if (!wasRunning) server.settleReady.reject(startFailed(key, 'exited on SIGTERM'))
      stop(server, 'SIGTERM')
      await server.stopped
      if (wasRunning) {
        const { code, signal } = server.exit ?? { code: null, signal: null }
        deps.log.info(`server "${key}" stopped (pid ${server.child?.pid})`)
        tell({ key, code, signal, expected: true })
      }
      return 'stopped'
    },

    onExit(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    // A server being stopped is listed, with no holder, until its leader is gone.
    servers() {
      const live: Array<{ key: string; pid: number; holders: number; startedAt: number }> = []
      for (const [key, { child, exit, holders, startedAt }] of byKey) {
        if (child?.pid === undefined || exit) continue
        live.push({ key, pid: child.pid, holders: holders.size, startedAt })
      }
      return live
    },

    stopAllNow() {
      closed = true
      for (const server of byKey.values()) {
        server.phase = 'stopping'
        clearTimers(server)
        if (server.child?.pid !== undefined) signalGroup(server, 'SIGKILL')
        // Its `spawn` request is still on its way to the helper: this queues right behind it.
        else if (server.child && !server.exit) server.child.kill('SIGKILL')
        server.settleReady.reject(closedError(server.spec.key))
        server.settleStopped()
      }
      byKey.clear()
      for (const reject of [...pending]) reject()
    }
  }
}

/** What the port runs on outside unit tests. */
export function realServerPortDeps(): ServerPortDeps {
  return {
    spawn: spawnChild,
    exists: async (path) => {
      try {
        await stat(path)
        return true
      } catch (err) {
        const { code } = err as NodeJS.ErrnoException
        // Anything else means Harnu cannot tell, so the path is treated as taken.
        return code !== 'ENOENT' && code !== 'ENOTDIR'
      }
    },
    probe: (path) =>
      new Promise((resolve, reject) => {
        const socket = connect({ path })
        socket.once('connect', () => {
          socket.destroy()
          resolve()
        })
        socket.once('error', reject)
      }),
    unlink,
    // An app opened from the Dock never read the login shell's PATH, where `node` and the CLIs are.
    baseEnv: () => spawnEnvOnce(),
    now: () => Date.now(),
    killGroup: (pid, signal) => {
      try {
        process.kill(-pid, signal)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err
      }
    },
    log: {
      info: (m) => console.info(`[server-port] ${m}`),
      warn: (m) => console.warn(`[server-port] ${m}`),
      error: (m) => console.error(`[server-port] ${m}`)
    }
  }
}

let shared: (ServerPort & ServerPortControl) | null = null

/** The process-wide port, built on first use with the real deps. */
export function serverPort(): ServerPort & ServerPortControl {
  return (shared ??= createServerPort(realServerPortDeps()))
}
