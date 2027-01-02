/**
 * A scripted Codex app-server (T545 F5): what `rpc-client.ts` talks to through its `openSocket` seam,
 * with the `ServerPort` that starts and stops it. Nothing is spawned. The defaults answer as Codex
 * 0.180.0 does (`evals/t545-codex/results/0.180.0/`); a test scripts the rest with `on`.
 */
import { EventEmitter } from 'node:events'
import type { CodexSocket } from '../../src/main/providers/codex/rpc-client'
import type { ServerExit, ServerPort, ServerSpec } from '../../src/shared/agent-adapter'

type Params = Record<string, unknown>

/** One request as the server got it, and how to answer it. */
export interface FakeCall {
  server: FakeServer
  method: string
  params: Params
  reply(result: unknown): void
  fail(message: string, code?: number): void
}

/** Codex picks a model by itself for an OpenAI account that asks in a writable sandbox. */
const reviewerOf = (params: Params): unknown => params.approvalsReviewer ?? 'auto_review'

class Socket extends EventEmitter implements CodexSocket {
  open = false
  constructor(private readonly server: FakeServer) {
    super()
  }
  send(text: string): void {
    const frame = JSON.parse(text) as { id?: number; method?: string; params?: Params }
    this.server.frames.push(frame)
    if (frame.method === undefined || frame.id === undefined) return
    const { id, method } = frame
    this.server.codex.receive({
      server: this.server,
      method,
      params: frame.params ?? {},
      reply: (result) => this.feed({ id, result }),
      fail: (message, code = -32000) => this.feed({ id, error: { code, message } })
    })
  }
  feed(frame: unknown): void {
    if (this.open) this.emit('message', JSON.stringify(frame))
  }
  close(): void {
    this.drop()
  }
  drop(): void {
    if (!this.open) return
    this.open = false
    this.server.sockets.delete(this)
    this.emit('close')
  }
}

export class FakeServer {
  readonly sockets = new Set<Socket>()
  readonly holders = new Set<string>()
  /** Every frame Harnu sent, in order. */
  readonly frames: Array<{ id?: number | string; method?: string; params?: Params }> = []
  /** The turns that started here, oldest first. A test adds one Harnu was not told of. */
  readonly turns: string[] = []
  constructor(
    readonly codex: FakeCodex,
    readonly spec: ServerSpec,
    readonly pid: number
  ) {}
  /** Tell every client something, as Codex does. */
  notify(method: string, params: unknown): void {
    if (method === 'turn/started') this.turns.push((params as { turn: { id: string } }).turn.id)
    if (method === 'thread/started') {
      this.codex.begun.add((params as { thread: { id: string } }).thread.id)
    }
    for (const s of [...this.sockets]) s.feed({ method, params })
  }
  /** Ask the clients something. */
  ask(id: number, method: string, params: unknown): void {
    for (const s of [...this.sockets]) s.feed({ id, method, params })
  }
  methods(): string[] {
    return this.frames.flatMap((f) => (f.method === undefined ? [] : [f.method]))
  }
  /** Drop the connections and keep running. */
  dropConnections(): void {
    for (const s of [...this.sockets]) s.drop()
  }
}

export interface FakeCodexOptions {
  /** Resolves when a stop is complete. Default: at once. */
  stopped?: () => Promise<void>
}

export class FakeCodex {
  /** Every server ever started, in order. */
  readonly started: FakeServer[] = []
  private readonly running = new Map<string, FakeServer>()
  private readonly stopping = new Map<string, Promise<void>>()
  private readonly exits = new Set<(e: ServerExit) => void>()
  private readonly script = new Map<string, (call: FakeCall) => void>()
  private readonly stopped: () => Promise<void>
  private threads = 0
  /** The threads that started here. Any other is one from before, and has a turn. */
  readonly begun = new Set<string>()
  /** Set to refuse the next server. */
  refuseServer: Error | null = null

  constructor(opts: FakeCodexOptions = {}) {
    this.stopped = opts.stopped ?? (() => Promise.resolve())
    this.on('initialize', (c) => c.reply({ userAgent: 'fake/0.180.0' }))
    this.on('config/read', (c) => c.reply({ config: {}, origins: {}, layers: [] }))
    const opened = (c: FakeCall, id: string): void =>
      c.reply({ ...this.threadAnswer(id), approvalsReviewer: reviewerOf(c.params) })
    this.on('thread/start', (c) => {
      const id = `thr-${++this.threads}`
      this.begun.add(id)
      opened(c, id)
    })
    this.on('thread/resume', (c) => opened(c, String(c.params.threadId)))
    this.on('thread/fork', (c) => opened(c, `fork-${++this.threads}`))
    this.on('thread/name/set', (c) => c.reply({}))
    this.on('thread/settings/update', (c) => c.reply({}))
    this.on('thread/loaded/list', (c) => c.reply({ data: [], nextCursor: null }))
    this.on('turn/interrupt', (c) => c.reply({}))
    this.on('thread/turns/list', (c) => {
      const earlier = this.begun.has(String(c.params.threadId)) ? [] : ['earlier']
      const last = [...earlier, ...c.server.turns].slice(-1)
      c.reply({ data: last.map((id) => ({ id })), nextCursor: null })
    })
  }

  threadAnswer(id: string, status: unknown = { type: 'idle' }): Params {
    return {
      thread: { id, status },
      model: 'gpt-6-sol',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user'
    }
  }

  on(method: string, fn: (call: FakeCall) => void): void {
    this.script.set(method, fn)
  }

  /** What answers a method now, to script around it. */
  scripted(method: string): (call: FakeCall) => void {
    return this.script.get(method) ?? ((c) => c.fail(`unknown method ${method}`, -32601))
  }

  receive(call: FakeCall): void {
    const fn = this.script.get(call.method)
    if (!fn) return call.fail(`unknown method ${call.method}`, -32601)
    // Over a real socket an answer is never synchronous.
    queueMicrotask(() => fn(call))
  }

  live(): FakeServer[] {
    return [...this.running.values()]
  }

  /** The server ends on its own. */
  crash(server: FakeServer): void {
    this.running.delete(server.spec.key)
    server.dropConnections()
    for (const fn of [...this.exits]) {
      fn({ key: server.spec.key, code: 1, signal: null, expected: false })
    }
  }

  readonly openSocket = (path: string): CodexSocket => {
    const server = this.live().find((s) => s.spec.socketPath === path)
    const socket = new Socket(server ?? new FakeServer(this, {} as ServerSpec, 0))
    queueMicrotask(() => {
      if (!server || this.running.get(server.spec.key) !== server) {
        socket.emit('error', new Error('connect ENOENT'))
        socket.emit('close')
        return
      }
      socket.open = true
      server.sockets.add(socket)
      socket.emit('open')
    })
    return socket
  }

  readonly servers: ServerPort = {
    acquire: async (spec, holder) => {
      await this.stopping.get(spec.key)
      if (this.refuseServer) {
        const err = this.refuseServer
        this.refuseServer = null
        throw err
      }
      let server = this.running.get(spec.key)
      if (server && server.spec.socketPath !== spec.socketPath) throw new Error('SPEC_CONFLICT')
      if (!server) {
        server = new FakeServer(this, spec, 1000 + this.started.length)
        this.started.push(server)
        this.running.set(spec.key, server)
      }
      server.holders.add(holder)
      await Promise.resolve()
      return { key: spec.key, pid: server.pid, socketPath: spec.socketPath }
    },
    release: async (key, holder) => {
      const server = this.running.get(key)
      if (!server?.holders.delete(holder)) return 'unknown'
      if (server.holders.size > 0) return 'kept'
      this.running.delete(key)
      server.dropConnections()
      const done = this.stopped().finally(() => this.stopping.delete(key))
      this.stopping.set(key, done)
      await done
      return 'stopped'
    },
    onExit: (fn) => {
      this.exits.add(fn)
      return () => this.exits.delete(fn)
    },
    servers: () =>
      this.live().map((s) => ({
        key: s.spec.key,
        pid: s.pid,
        holders: s.holders.size,
        startedAt: 0
      }))
  }

  /** Listeners left on the port. */
  exitListeners(): number {
    return this.exits.size
  }
}
