/**
 * The JSON-RPC client for the Codex app-server (T545 F4). The app-server speaks WebSocket over its
 * Unix socket (F1), and omits `"jsonrpc"` on what it sends.
 *
 * The client owns one connection at a time. Requests made before the handshake is done are queued
 * and sent after it, in order; the handshake itself is the one caller that sends while connecting.
 * An unexpected close rejects what is in flight, says so (`onLost`), then reconnects on a fixed backoff
 * and runs the handshake again.
 *
 * An answer names the server request it answers, by the request's `token`, not only by its `id`:
 * ids belong to one app-server process, so a new connection can ask for something else under an old
 * id. An answer to a request of a lost connection, or a second answer to one request, is `stale`: it is
 * not sent, and the caller is told. Delta notifications are dropped here, at the socket: nothing above
 * reads them.
 * A frame's text is never logged: it can hold what the user typed or a secret.
 */
import { connect as netConnect, type Socket } from 'node:net'
import { WebSocket } from 'ws'
import type { AdapterLogger } from '../../../shared/agent-adapter'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { CODEX_PROVIDER_ID } from './provider-id'

/** `NOT_SENT`: Codex never saw the request. After `TIMEOUT` and `DISCONNECTED` it may have. */
export type CodexRpcErrorCode = 'TIMEOUT' | 'DISCONNECTED' | 'RPC_ERROR' | 'CLOSED' | 'NOT_SENT'

export class CodexRpcError extends Error {
  constructor(
    readonly code: CodexRpcErrorCode,
    message: string,
    readonly rpcCode?: number,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'CodexRpcError'
  }
}

/** The connection closed before the answer came. */
export const wasDropped = (err: unknown): boolean =>
  err instanceof CodexRpcError && err.code === 'DISCONNECTED'

export interface CodexNotification {
  method: string
  params: unknown
}

export interface CodexServerRequest {
  id: number | string
  /** Unique to this one asking, for the client's life. An answer must carry it. */
  token: number
  method: string
  params: unknown
}

/** What an answer names: a {@link CodexServerRequest} as it was received. */
export type CodexRequestRef = Pick<CodexServerRequest, 'id' | 'token'>

/** `stale`: the request is no longer open on this connection, and nothing was sent. */
export type CodexAnswerSent = 'sent' | 'stale'

/** The socket the client talks over. The real one wraps `ws`; tests pass a fake. */
export interface CodexSocket {
  send(text: string): void
  close(): void
  on(event: 'open', cb: () => void): void
  on(event: 'message', cb: (text: string) => void): void
  on(event: 'close', cb: () => void): void
  on(event: 'error', cb: (err: Error) => void): void
}

export interface CodexRpcClientOptions {
  socketPath: string
  /** Default: a `ws` WebSocket to `ws://localhost/` whose connection is `net.connect(socketPath)`. */
  openSocket?: (socketPath: string) => CodexSocket
  /** Runs after every (re)connect, before queued requests go out. Usually `initialize` + `initialized`. */
  handshake: (client: CodexRpcClient) => Promise<void>
  onNotification: (n: CodexNotification) => void
  onServerRequest: (r: CodexServerRequest) => void
  /** A ready connection closed on its own: once per loss, before any retry, never after close(). */
  onLost?: () => void
  /** `reconnected` after a successful reconnect; `gave-up` after the last attempt failed; `closed` after close(). */
  onState?: (s: 'reconnected' | 'gave-up' | 'closed') => void
  log: AdapterLogger
  requestTimeoutMs?: number
  reconnectDelaysMs?: readonly number[]
}

export interface CodexRpcClient {
  /** Opens the socket and runs the handshake. Rejects with the socket's error or the handshake's. */
  connect(): Promise<void>
  request<T = unknown>(
    method: string,
    params?: unknown,
    /** `onlyIfReady`: fail with `NOT_SENT` instead of waiting for a connection. */
    opts?: { timeoutMs?: number; onlyIfReady?: boolean }
  ): Promise<T>
  notify(method: string, params?: unknown): void
  /** Answer a server request (an approval), once and on the connection that asked. */
  respond(request: CodexRequestRef, result: unknown): CodexAnswerSent
  respondError(request: CodexRequestRef, code: number, message: string): CodexAnswerSent
  close(): void
  stats(): { sent: number; received: number; droppedDeltas: number; badFrames: number }
}

/**
 * The streaming notifications nothing in Harnu reads: the F1 harness list
 * (`evals/t545-codex/rpc.mjs`) and every other delta in the tested schema.
 */
export const CODEX_DELTA_METHODS: ReadonlySet<string> = new Set([
  'item/agentMessage/delta',
  'item/plan/delta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/reasoning/textDelta',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'command/exec/outputDelta',
  'process/outputDelta',
  'thread/realtime/item/transcript/delta',
  'thread/realtime/outputAudio/delta',
  'thread/realtime/transcript/delta',
  'thread/sample/textDelta'
])

/**
 * What every connection of Harnu's says first. Without `experimentalApi` Codex drops
 * `additionalPermissions` from the request it sends, so a row could not say what its Allow gives (BUG-37),
 * and refuses the one experimental method Harnu calls (`thread-settings.ts`). What else the mode changes
 * is in the contract's pin `experimental-adds-only`.
 */
export const codexHandshake =
  (version: string) =>
  async (c: CodexRpcClient): Promise<void> => {
    await c.request('initialize', {
      clientInfo: { name: 'harnu', title: 'Harnu', version },
      capabilities: { experimentalApi: true }
    })
    c.notify('initialized')
  }

const REQUEST_TIMEOUT_MS = 30_000
const RECONNECT_DELAYS_MS: readonly number[] = [100, 200, 400, 800, 1600]

const EVENTS_OWNER = adapterOwner(CODEX_PROVIDER_ID, 'events')

/**
 * The connection, with all that a chunk sets off run under Codex's owner (contract P9). Each frame by
 * itself would not do: a flood of deltas is thousands of spans too short for the span ring to keep.
 */
function connectOwned(socketPath: string): Socket {
  const socket = netConnect(socketPath)
  const emit = socket.emit.bind(socket) as (event: string, ...args: unknown[]) => boolean
  socket.emit = ((event: string, ...args: unknown[]) =>
    event === 'data'
      ? withOwner(EVENTS_OWNER, 'job', () => emit(event, ...args))
      : emit(event, ...args)) as typeof socket.emit
  return socket
}

function openWebSocket(socketPath: string): CodexSocket {
  // Not `ws+unix:`: `ws` parses that with `new URL()`, which turns a space in the path into %20.
  const ws = new WebSocket('ws://localhost/', { createConnection: () => connectOwned(socketPath) })
  return {
    send: (text) => ws.send(text),
    close: () => ws.close(),
    on(event: 'open' | 'message' | 'close' | 'error', cb: (arg: never) => void): void {
      if (event === 'message') {
        ws.on('message', (data) => (cb as (text: string) => void)(String(data)))
      } else {
        ws.on(event, cb as () => void)
      }
    }
  }
}

interface Pending {
  method: string
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** A frame waiting for the handshake. `id` is set for a request. */
interface Queued {
  id?: number
  frame: Record<string, unknown>
}

type State = 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'closed' | 'gave-up'

const closedError = (): CodexRpcError =>
  new CodexRpcError('CLOSED', 'The connection to Codex is closed.')

const disconnected = (method: string): CodexRpcError =>
  new CodexRpcError('DISCONNECTED', `The connection to Codex closed before it answered ${method}.`)

export function createCodexRpcClient(opts: CodexRpcClientOptions): CodexRpcClient {
  const openSocket = opts.openSocket ?? openWebSocket
  const delays = opts.reconnectDelaysMs ?? RECONNECT_DELAYS_MS
  const counts = { sent: 0, received: 0, droppedDeltas: 0, badFrames: 0 }
  /** Every request not yet settled, queued or sent. */
  const pending = new Map<number, Pending>()
  let queue: Queued[] = []
  let state: State = 'idle'
  /** The socket in use, and whether it is open. Events of any other socket are ignored. */
  let socket: CodexSocket | null = null
  let isOpen = false
  let nextId = 1
  let retry: ReturnType<typeof setTimeout> | null = null
  /** The `connect()` in progress, and those waiting for a reconnect. */
  let connecting: Promise<void> | null = null
  let waiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
  /** Fails the open wait of the attempt in progress. */
  let abortOpen: ((err: Error) => void) | null = null
  /** The current connection's unanswered server requests: id to the token of that asking. */
  const unanswered = new Map<number | string, number>()
  let nextToken = 1

  const isDead = (): boolean => state === 'closed' || state === 'gave-up'

  function write(frame: Record<string, unknown>): void {
    if (!socket || !isOpen) return
    counts.sent++
    socket.send(JSON.stringify({ jsonrpc: '2.0', ...frame }))
  }

  function settle(id: number): Pending | undefined {
    const p = pending.get(id)
    if (!p) return undefined
    pending.delete(id)
    clearTimeout(p.timer)
    return p
  }

  /** Reject every unsettled request; `keepQueued` leaves those not sent yet. */
  function rejectPending(error: (method: string) => CodexRpcError, keepQueued = false): void {
    const queued = new Set(keepQueued ? queue.map((q) => q.id) : [])
    for (const id of [...pending.keys()]) {
      if (queued.has(id)) continue
      const p = settle(id)!
      p.reject(error(p.method))
    }
  }

  function send(
    method: string,
    params: unknown,
    timeoutMs: number,
    now: boolean
  ): Promise<unknown> {
    if (isDead()) return Promise.reject(closedError())
    // The handshake's socket is gone: nothing would ever answer.
    if (now && !isOpen) return Promise.reject(disconnected(method))
    const id = nextId++
    const frame = { id, method, ...(params === undefined ? {} : { params }) }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        queue = queue.filter((q) => q.id !== id)
        settle(id)?.reject(
          new CodexRpcError('TIMEOUT', `Codex did not answer ${method} within ${timeoutMs} ms.`)
        )
      }, timeoutMs)
      pending.set(id, { method, resolve, reject, timer })
      if (now || state === 'ready') write(frame)
      else queue.push({ id, frame })
    })
  }

  function guard(what: string, fn: () => void): void {
    try {
      fn()
    } catch (err) {
      opts.log.error(`[codex-rpc] the ${what} handler failed: ${String(err)}`)
    }
  }

  function tell(change: 'reconnected' | 'gave-up' | 'closed'): void {
    guard('state', () => opts.onState?.(change))
  }

  function settleWaiters(err?: Error): void {
    const held = waiters
    waiters = []
    for (const w of held) {
      if (err) w.reject(err)
      else w.resolve()
    }
  }

  function answer({ id, token }: CodexRequestRef, body: Record<string, unknown>): CodexAnswerSent {
    if (!unanswered.has(id) || unanswered.get(id) !== token) {
      opts.log.warn('[codex-rpc] dropped an answer to a request that is no longer open')
      return 'stale'
    }
    unanswered.delete(id)
    write({ id, ...body })
    return 'sent'
  }

  function bad(): void {
    counts.badFrames++
    opts.log.warn('[codex-rpc] dropped a frame that is not JSON-RPC')
  }

  function onFrame(text: string): void {
    counts.received++
    let frame: {
      id?: unknown
      method?: unknown
      params?: unknown
      result?: unknown
      error?: { code?: number; message?: string; data?: unknown }
    }
    try {
      frame = JSON.parse(text)
    } catch {
      return bad()
    }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return bad()
    const hasId = typeof frame.id === 'number' || typeof frame.id === 'string'
    if (hasId && ('result' in frame || 'error' in frame)) {
      const p = typeof frame.id === 'number' ? settle(frame.id) : undefined
      if (!p) return bad()
      if (!frame.error) return p.resolve(frame.result)
      const { code, message, data } = frame.error
      return p.reject(new CodexRpcError('RPC_ERROR', String(message), code, data))
    }
    if (typeof frame.method !== 'string') return bad()
    const { method, params } = frame
    if (hasId) {
      const id = frame.id as number | string
      const token = nextToken++
      unanswered.set(id, token)
      return guard('server request', () => opts.onServerRequest({ id, token, method, params }))
    }
    if (CODEX_DELTA_METHODS.has(method)) {
      counts.droppedDeltas++
      return
    }
    guard('notification', () => opts.onNotification({ method, params }))
  }

  /** The client the handshake sees: what it sends goes out at once. */
  const direct: CodexRpcClient = {
    connect: () => Promise.resolve(),
    request: <T>(method: string, params?: unknown, o?: { timeoutMs?: number }) =>
      send(method, params, o?.timeoutMs ?? timeout, true) as Promise<T>,
    notify: (method, params) => write({ method, ...(params === undefined ? {} : { params }) }),
    respond: (request, result) => answer(request, { result }),
    respondError: (request, code, message) => answer(request, { error: { code, message } }),
    close: () => client.close(),
    stats: () => ({ ...counts })
  }
  const timeout = opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS

  /** One attempt: a new socket, then the handshake, then the queue. */
  async function attempt(): Promise<void> {
    const s = openSocket(opts.socketPath)
    socket = s
    isOpen = false
    let failOpen: (err: Error) => void = () => undefined
    const opened = new Promise<void>((resolve, reject) => {
      failOpen = reject
      s.on('open', () => {
        if (socket !== s) return
        isOpen = true
        resolve()
      })
    })
    s.on('message', (text) => {
      if (socket === s) onFrame(text)
    })
    s.on('error', (err) => {
      if (socket === s) failOpen(err)
    })
    s.on('close', () => {
      if (socket !== s) return
      socket = null
      isOpen = false
      unanswered.clear()
      failOpen(closedError())
      dropped()
    })
    // A server can accept the socket and never answer the upgrade: nothing else would end that.
    const openTimer = setTimeout(() => {
      failOpen(
        new CodexRpcError('TIMEOUT', `Codex did not accept the connection within ${timeout} ms.`)
      )
    }, timeout)
    abortOpen = failOpen
    try {
      await opened.finally(() => clearTimeout(openTimer))
      await opts.handshake(direct)
      // The socket may have closed, or close() been called, while the handshake ran.
      if (socket !== s) throw closedError()
    } catch (err) {
      if (socket === s) {
        socket = null
        isOpen = false
        unanswered.clear()
        s.close()
        rejectPending((method) => disconnected(method), true)
      }
      throw err
    }
    state = 'ready'
    const waiting = queue
    queue = []
    for (const q of waiting) write(q.frame)
  }

  /** The socket in use closed on its own. */
  function dropped(): void {
    rejectPending(disconnected, true)
    // While connecting, the attempt itself reports the failure.
    if (state !== 'ready') return
    state = 'reconnecting'
    guard('lost', () => opts.onLost?.())
    // The handler may have closed the client.
    if (state === 'reconnecting') reconnect(0)
  }

  function reconnect(n: number): void {
    if (n >= delays.length) {
      state = 'gave-up'
      queue = []
      rejectPending(closedError)
      settleWaiters(closedError())
      tell('gave-up')
      return
    }
    retry = setTimeout(() => {
      retry = null
      attempt().then(
        () => {
          settleWaiters()
          tell('reconnected')
        },
        () => {
          if (!isDead()) reconnect(n + 1)
        }
      )
    }, delays[n])
  }

  const client: CodexRpcClient = {
    connect() {
      if (isDead()) return Promise.reject(closedError())
      if (state === 'ready') return Promise.resolve()
      if (state === 'reconnecting') {
        return new Promise<void>((resolve, reject) => waiters.push({ resolve, reject }))
      }
      if (connecting) return connecting
      state = 'connecting'
      connecting = attempt()
        .catch((err: unknown) => {
          if (!isDead()) {
            state = 'idle'
            queue = []
            rejectPending(closedError)
          }
          throw err
        })
        .finally(() => (connecting = null))
      return connecting
    },
    request<T>(
      method: string,
      params?: unknown,
      o?: { timeoutMs?: number; onlyIfReady?: boolean }
    ): Promise<T> {
      if (o?.onlyIfReady && state !== 'ready') {
        return Promise.reject(
          new CodexRpcError('NOT_SENT', `There is no connection to Codex for ${method}.`)
        )
      }
      return send(method, params, o?.timeoutMs ?? timeout, false) as Promise<T>
    },
    notify(method, params) {
      const frame = { method, ...(params === undefined ? {} : { params }) }
      if (state === 'ready') write(frame)
      else if (!isDead()) queue.push({ frame })
    },
    // A server request belongs to the connection that asked: with none open, there is nobody to tell.
    respond: (request, result) => answer(request, { result }),
    respondError: (request, code, message) => answer(request, { error: { code, message } }),
    close() {
      if (state === 'closed') return
      state = 'closed'
      if (retry) clearTimeout(retry)
      retry = null
      const s = socket
      socket = null
      isOpen = false
      queue = []
      rejectPending(closedError)
      abortOpen?.(closedError())
      settleWaiters(closedError())
      s?.close()
      tell('closed')
    },
    stats: () => ({ ...counts })
  }
  return client
}
