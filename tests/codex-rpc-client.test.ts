/**
 * T545 F4: the JSON-RPC client for the Codex app-server, against a fake socket, the committed F1
 * transcripts (recorded on Codex 0.174.0) and one real WebSocket over a Unix socket.
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { Server } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import {
  CODEX_DELTA_METHODS,
  CodexRpcError,
  createCodexRpcClient,
  type CodexNotification,
  type CodexRequestRef,
  type CodexRpcClientOptions,
  type CodexServerRequest,
  type CodexSocket
} from '../src/main/providers/codex/rpc-client'
import { realTmpdir } from './helpers/tmp'

class FakeSocket extends EventEmitter implements CodexSocket {
  sent: string[] = []
  closed = false
  send(text: string): void {
    this.sent.push(text)
  }
  close(): void {
    this.closed = true
  }
  frames(): Array<Record<string, unknown>> {
    return this.sent.map((t) => JSON.parse(t))
  }
  feed(frame: unknown): void {
    this.emit('message', typeof frame === 'string' ? frame : JSON.stringify(frame))
  }
}

function setup(over: Partial<CodexRpcClientOptions> = {}, opens: () => boolean = () => true) {
  const sockets: FakeSocket[] = []
  const notifications: CodexNotification[] = []
  const serverRequests: CodexServerRequest[] = []
  const states: string[] = []
  const logs: string[] = []
  const handshake = vi.fn(async () => {})
  const client = createCodexRpcClient({
    socketPath: '/s',
    openSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      const ok = opens()
      queueMicrotask(() => {
        if (ok) socket.emit('open')
        else {
          socket.emit('error', new Error('ECONNREFUSED'))
          socket.emit('close')
        }
      })
      return socket
    },
    handshake,
    onNotification: (n) => notifications.push(n),
    onServerRequest: (r) => serverRequests.push(r),
    onState: (s) => states.push(s),
    log: {
      info: (m) => logs.push(m),
      warn: (m) => logs.push(m),
      error: (m) => logs.push(m)
    },
    ...over
  })
  const socket = (): FakeSocket => sockets[sockets.length - 1]
  return { client, sockets, socket, notifications, serverRequests, states, logs, handshake }
}

/** The rejection of `p`, which must be a {@link CodexRpcError}. */
async function failure(p: Promise<unknown>): Promise<CodexRpcError> {
  const err = await p.then(
    () => {
      throw new Error('resolved')
    },
    (e: unknown) => e
  )
  expect(err).toBeInstanceOf(CodexRpcError)
  return err as CodexRpcError
}

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

const TRANSCRIPTS = join(__dirname, '../evals/t545-codex/results/transcripts')

interface Line {
  dir: 'in' | 'out'
  msg: {
    id?: number | string
    method?: string
    params?: unknown
    result?: unknown
    error?: unknown
  }
}

describe('the recorded F1 transcripts (Codex CLI 0.174.0)', () => {
  it('every committed F1 message parses', async () => {
    const files = readdirSync(TRANSCRIPTS).filter((f) => f.endsWith('.jsonl'))
    expect(files).toHaveLength(7)
    let answers = 0
    let settled = 0
    let asked = 0
    for (const file of files) {
      const lines: Line[] = readFileSync(join(TRANSCRIPTS, file), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
      const t = setup()
      await t.client.connect()
      const ids = new Map<number | string, number>()
      let expectedNotifications = 0
      let deltas = 0
      for (const { dir, msg } of lines) {
        if (dir === 'out') {
          if (msg.id !== undefined && msg.method) {
            void t.client.request(msg.method, msg.params).then(
              () => settled++,
              () => settled++
            )
            ids.set(msg.id, t.socket().frames().at(-1)!.id as number)
          }
          continue
        }
        const isAnswer = msg.id !== undefined && !msg.method
        if (isAnswer) answers++
        else if (msg.id === undefined) {
          if (CODEX_DELTA_METHODS.has(msg.method!)) deltas++
          else expectedNotifications++
        }
        t.socket().feed(isAnswer ? { ...msg, id: ids.get(msg.id!) } : msg)
        await flush()
      }
      expect(t.client.stats().badFrames, file).toBe(0)
      expect(t.notifications, file).toHaveLength(expectedNotifications)
      expect(t.client.stats().droppedDeltas, file).toBe(deltas)
      asked += t.serverRequests.length
      t.client.close()
      await flush()
    }
    expect(answers).toBe(45)
    // Every answer settled its request; the rest (never answered) reject on close().
    expect(settled).toBeGreaterThanOrEqual(answers)
    expect(asked).toBe(6)
  })

  it('delta notifications never reach the callback', async () => {
    const t = setup()
    await t.client.connect()
    const lines = readFileSync(join(__dirname, 'fixtures/codex/0.180.0/deltas.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
    for (const line of lines) t.socket().feed(JSON.parse(line).msg)
    expect(t.notifications.map((n) => n.method)).toEqual(['turn/completed'])
    expect(t.client.stats().droppedDeltas).toBe(9)
  })

  it('every delta notification in the tested schema is dropped', () => {
    const schema = JSON.parse(
      readFileSync(join(__dirname, 'fixtures/codex/0.180.0/schema/ServerNotification.json'), 'utf8')
    ) as { oneOf: Array<{ properties: { method: { enum: string[] } } }> }
    const streaming = schema.oneOf
      .map((o) => o.properties.method.enum[0])
      .filter((m) => /delta$/i.test(m))
    expect(streaming.length).toBeGreaterThan(9)
    expect(streaming.filter((m) => !CODEX_DELTA_METHODS.has(m))).toEqual([])
  })
})

describe('requests and answers', () => {
  it('requests carry jsonrpc 2.0 and rising ids; answers resolve their request', async () => {
    const t = setup()
    await t.client.connect()
    let first = false
    void t.client.request('a', { x: 1 }).then(
      () => (first = true),
      () => {}
    )
    const second = t.client.request('b')
    expect(t.socket().frames()).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'a', params: { x: 1 } },
      { jsonrpc: '2.0', id: 2, method: 'b' }
    ])
    t.socket().feed({ id: 2, result: { ok: true } })
    await expect(second).resolves.toEqual({ ok: true })
    expect(first).toBe(false)
    t.client.close()
  })

  it('a JSON-RPC error answer rejects with RPC_ERROR', async () => {
    const t = setup()
    await t.client.connect()
    const p = failure(t.client.request('a'))
    t.socket().feed({ id: 1, error: { code: -32600, message: 'bad', data: 'd' } })
    expect(await p).toMatchObject({ code: 'RPC_ERROR', rpcCode: -32600, message: 'bad', data: 'd' })
  })

  it('a request times out, and a late answer is a bad frame', async () => {
    const t = setup()
    await t.client.connect()
    const p = failure(t.client.request('thread/start'))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await p).toMatchObject({
      code: 'TIMEOUT',
      message: 'Codex did not answer thread/start within 30000 ms.'
    })
    t.socket().feed({ id: 1, result: {} })
    expect(t.client.stats().badFrames).toBe(1)
  })

  it('takes a per-call timeout', async () => {
    const t = setup()
    await t.client.connect()
    const p = failure(t.client.request('a', undefined, { timeoutMs: 5 }))
    await vi.advanceTimersByTimeAsync(5)
    expect((await p).message).toBe('Codex did not answer a within 5 ms.')
  })

  it("respond and respondError send a server request's answer", async () => {
    const t = setup()
    await t.client.connect()
    t.socket().feed({ id: 'req-7', method: 'item/fileChange/requestApproval', params: { a: 1 } })
    t.socket().feed({ id: 8, method: 'item/permissions/requestApproval' })
    expect(t.serverRequests[0]).toMatchObject({
      id: 'req-7',
      method: 'item/fileChange/requestApproval',
      params: { a: 1 }
    })
    t.client.respond(t.serverRequests[0], { decision: 'decline' })
    t.client.respondError(t.serverRequests[1], -32000, 'no')
    t.client.notify('initialized')
    expect(t.socket().sent).toEqual([
      '{"jsonrpc":"2.0","id":"req-7","result":{"decision":"decline"}}',
      '{"jsonrpc":"2.0","id":8,"error":{"code":-32000,"message":"no"}}',
      '{"jsonrpc":"2.0","method":"initialized"}'
    ])
    expect(t.client.stats()).toEqual({ sent: 3, received: 2, droppedDeltas: 0, badFrames: 0 })
  })

  it('a request is answered once', async () => {
    const t = setup()
    await t.client.connect()
    t.socket().feed({ id: 0, method: 'item/fileChange/requestApproval', params: {} })
    t.client.respond(t.serverRequests[0], { decision: 'decline' })
    t.client.respond(t.serverRequests[0], { decision: 'accept' })
    t.client.respondError(t.serverRequests[0], -32000, 'no')
    expect(t.socket().frames()).toEqual([
      { jsonrpc: '2.0', id: 0, result: { decision: 'decline' } }
    ])
    expect(t.logs).toContain('[codex-rpc] dropped an answer to a request that is no longer open')
  })

  it('an answered id asked again is a new request: the old one cannot answer it', async () => {
    const t = setup()
    await t.client.connect()
    t.socket().feed({ id: 0, method: 'item/fileChange/requestApproval', params: {} })
    t.client.respond(t.serverRequests[0], { decision: 'decline' })
    t.socket().feed({ id: 0, method: 'item/commandExecution/requestApproval', params: {} })
    t.client.respond(t.serverRequests[0], { decision: 'accept' })
    expect(t.socket().sent).toHaveLength(1)
  })

  it('a non-JSON frame is counted and never logged', async () => {
    const t = setup()
    await t.client.connect()
    t.socket().feed('secret-token')
    expect(t.client.stats().badFrames).toBe(1)
    t.socket().feed('[1]')
    t.socket().feed({ neither: true })
    expect(t.client.stats().badFrames).toBe(3)
    expect(t.logs).toContain('[codex-rpc] dropped a frame that is not JSON-RPC')
    expect(t.logs.join('\n')).not.toContain('secret-token')
  })

  it('a callback that throws does not stop the client', async () => {
    const t = setup({
      onNotification: () => {
        throw new Error('boom')
      }
    })
    await t.client.connect()
    expect(() => t.socket().feed({ method: 'error', params: {} })).not.toThrow()
    const p = t.client.request('a')
    t.socket().feed({ id: 1, result: 1 })
    await expect(p).resolves.toBe(1)
  })
})

describe('connecting, dropping and closing', () => {
  it('queues requests until the handshake is done; the handshake sends at once', async () => {
    let release = (): void => {}
    const t = setup({
      handshake: (client) => {
        client.notify('initialized')
        return new Promise<void>((resolve) => (release = resolve))
      }
    })
    const connected = t.client.connect()
    void t.client.request('thread/list').catch(() => {})
    await flush()
    expect(
      t
        .socket()
        .frames()
        .map((f) => f.method)
    ).toEqual(['initialized'])
    release()
    await connected
    expect(
      t
        .socket()
        .frames()
        .map((f) => f.method)
    ).toEqual(['initialized', 'thread/list'])
    t.client.close()
  })

  it("connect() rejects with the socket's error, or the handshake's", async () => {
    const refused = setup({}, () => false)
    await expect(refused.client.connect()).rejects.toThrow('ECONNREFUSED')

    const bad = setup({
      handshake: async () => {
        throw new Error('no handshake')
      }
    })
    await expect(bad.client.connect()).rejects.toThrow('no handshake')
    expect(bad.socket().closed).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(bad.sockets).toHaveLength(1)
  })

  it('a drop rejects in-flight requests, reconnects, handshakes again, and resumes', async () => {
    const t = setup()
    await t.client.connect()
    const inFlight = failure(t.client.request('turn/start'))
    t.socket().emit('close')
    expect(await inFlight).toMatchObject({
      code: 'DISCONNECTED',
      message: 'The connection to Codex closed before it answered turn/start.'
    })
    const queued = t.client.request('thread/list')
    await vi.advanceTimersByTimeAsync(99)
    expect(t.sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.sockets).toHaveLength(2)
    expect(t.handshake).toHaveBeenCalledTimes(2)
    expect(t.states).toEqual(['reconnected'])
    expect(t.socket().frames()).toEqual([{ jsonrpc: '2.0', id: 2, method: 'thread/list' }])
    t.socket().feed({ id: 2, result: 'ok' })
    await expect(queued).resolves.toBe('ok')
  })

  it('it gives up after the fifth failed attempt', async () => {
    let up = true
    const t = setup({}, () => up)
    await t.client.connect()
    up = false
    t.socket().emit('close')
    const queued = failure(t.client.request('a'))
    await vi.advanceTimersByTimeAsync(3099)
    expect(t.states).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(t.sockets).toHaveLength(6)
    expect(t.states).toEqual(['gave-up'])
    expect(await queued).toMatchObject({ code: 'CLOSED' })
    expect(await failure(t.client.request('b'))).toMatchObject({
      code: 'CLOSED',
      message: 'The connection to Codex is closed.'
    })
  })

  it('close() stops everything', async () => {
    const t = setup()
    await t.client.connect()
    const pending = failure(t.client.request('a'))
    t.client.close()
    t.socket().emit('close')
    expect(await pending).toMatchObject({ code: 'CLOSED' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.sockets).toHaveLength(1)
    expect(t.socket().closed).toBe(true)
    expect(t.states).toEqual(['closed'])
    t.client.close()
    expect(t.states).toEqual(['closed'])
  })

  it('close() during a reconnect wait cancels it', async () => {
    const t = setup()
    await t.client.connect()
    t.socket().emit('close')
    t.client.close()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.sockets).toHaveLength(1)
  })
})

describe('a socket that never opens, and connect() called again', () => {
  /** A socket that stays silent until the test says otherwise. */
  function manual(over: Partial<CodexRpcClientOptions> = {}) {
    const sockets: FakeSocket[] = []
    const t = setup({
      openSocket: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
      ...over
    })
    return { ...t, sockets, socket: () => sockets[sockets.length - 1] }
  }

  it('close() before the socket opens rejects connect()', async () => {
    const t = manual()
    const connected = failure(t.client.connect())
    t.client.close()
    expect(await connected).toMatchObject({ code: 'CLOSED' })
  })

  it('an open that never finishes times out and closes its socket', async () => {
    const t = manual()
    const connected = failure(t.client.connect())
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await connected).toMatchObject({
      code: 'TIMEOUT',
      message: 'Codex did not accept the connection within 30000 ms.'
    })
    expect(t.socket().closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a reconnect that never opens still reaches gave-up', async () => {
    const t = manual({ requestTimeoutMs: 1000, reconnectDelaysMs: [1, 1] })
    const connected = t.client.connect()
    t.socket().emit('open')
    await connected
    t.socket().emit('close')
    await vi.advanceTimersByTimeAsync(2002)
    expect(t.sockets).toHaveLength(3)
    expect(t.states).toEqual(['gave-up'])
  })

  it('connect() twice while connecting opens one socket and settles both', async () => {
    const t = manual()
    const first = t.client.connect()
    const second = t.client.connect()
    expect(t.sockets).toHaveLength(1)
    t.socket().emit('open')
    await expect(Promise.all([first, second])).resolves.toBeDefined()
    await t.client.connect()
    expect(t.sockets).toHaveLength(1)
  })

  it('connect() during a reconnect wait resolves with that reconnect', async () => {
    const t = setup()
    await t.client.connect()
    t.socket().emit('close')
    const again = t.client.connect()
    expect(t.sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(100)
    await again
    expect(t.sockets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.sockets).toHaveLength(2)
  })

  it('connect() during a reconnect wait rejects when the client gives up or closes', async () => {
    let up = true
    const gone = setup({}, () => up)
    await gone.client.connect()
    up = false
    gone.socket().emit('close')
    const waiting = failure(gone.client.connect())
    await vi.advanceTimersByTimeAsync(3100)
    expect(await waiting).toMatchObject({ code: 'CLOSED' })

    const shut = setup()
    await shut.client.connect()
    shut.socket().emit('close')
    const held = failure(shut.client.connect())
    shut.client.close()
    expect(await held).toMatchObject({ code: 'CLOSED' })
  })
})

describe('after a drop', () => {
  it('an answer to a request from the lost connection is not sent', async () => {
    const t = setup()
    await t.client.connect()
    t.socket().feed({ id: 0, method: 'item/fileChange/requestApproval', params: {} })
    t.socket().emit('close')
    await vi.advanceTimersByTimeAsync(100)
    t.client.respond(t.serverRequests[0], { decision: 'accept' })
    t.client.respondError(t.serverRequests[0], -32000, 'no')
    expect(t.socket().sent).toEqual([])
    expect(t.logs).toContain('[codex-rpc] dropped an answer to a request that is no longer open')
  })

  it('an old Allow never approves a new request that reuses its id', async () => {
    const t = setup()
    await t.client.connect()
    t.socket().feed({ id: 0, method: 'item/fileChange/requestApproval', params: {} })
    t.socket().emit('close')
    await vi.advanceTimersByTimeAsync(100)
    t.socket().feed({ id: 0, method: 'item/commandExecution/requestApproval', params: {} })
    t.client.respond(t.serverRequests[0], { decision: 'accept' })
    t.client.respondError(t.serverRequests[0], -32000, 'no')
    expect(t.socket().sent).toEqual([])
    t.client.respond(t.serverRequests[1], { decision: 'decline' })
    expect(t.socket().frames()).toEqual([
      { jsonrpc: '2.0', id: 0, result: { decision: 'decline' } }
    ])
  })

  it('an answer for an id that was never asked is not sent, with or without a token', async () => {
    const t = setup()
    await t.client.connect()
    t.client.respond({ id: 99 } as CodexRequestRef, { decision: 'accept' })
    t.client.respond({ id: 99, token: 1 }, { decision: 'accept' })
    t.client.respondError({ id: 99 } as CodexRequestRef, -32000, 'no')
    expect(t.socket().sent).toEqual([])
  })

  it('a failed handshake forgets the requests it received', async () => {
    let fail = true
    const t = setup({
      handshake: async () => {
        if (!fail) return
        t.socket().feed({ id: 0, method: 'item/fileChange/requestApproval', params: {} })
        throw new Error('no handshake')
      }
    })
    await expect(t.client.connect()).rejects.toThrow('no handshake')
    fail = false
    await t.client.connect()
    t.client.respond(t.serverRequests[0], { decision: 'accept' })
    expect(t.socket().sent).toEqual([])
  })

  it('a handshake request after the socket dropped fails at once', async () => {
    const codes: string[] = []
    let socket: FakeSocket | undefined
    const t = setup({
      handshake: async (client) => {
        socket!.emit('close')
        await client.request('initialize').catch((e: CodexRpcError) => codes.push(e.code))
      },
      openSocket: () => {
        const s = (socket = new FakeSocket())
        queueMicrotask(() => s.emit('open'))
        return s
      }
    })
    await expect(t.client.connect()).rejects.toThrow()
    expect(codes).toEqual(['DISCONNECTED'])
  })

  it('a throwing onState callback is logged, not thrown', async () => {
    const t = setup({
      onState: () => {
        throw new Error('boom')
      }
    })
    await t.client.connect()
    t.socket().emit('close')
    await vi.advanceTimersByTimeAsync(100)
    expect(t.logs.join('\n')).toContain('the state handler failed')
    expect(() => t.client.close()).not.toThrow()
  })
})

// Last: a real socket finishes closing after its test, on whatever timers are installed then.
describe('the default opener', () => {
  it('connects over the socket path', async () => {
    const opened: Array<{ url: string; createConnection: () => unknown }> = []
    const connect = vi.fn(() => new EventEmitter())
    vi.resetModules()
    vi.doMock('node:net', () => ({ connect, default: { connect } }))
    vi.doMock('ws', () => ({
      WebSocket: class {
        constructor(url: string, options: { createConnection: () => unknown }) {
          opened.push({ url, createConnection: options.createConnection })
        }
        on(): void {
          // No events: the socket never opens.
        }
        close(): void {
          // Nothing to close.
        }
      }
    }))
    const mod = await import('../src/main/providers/codex/rpc-client')
    const client = mod.createCodexRpcClient({
      socketPath: '/tmp/a b.sock',
      handshake: async () => {},
      onNotification: () => {},
      onServerRequest: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} }
    })
    void client.connect().catch(() => {})
    expect(opened.map((o) => o.url)).toEqual(['ws://localhost/'])
    opened[0].createConnection()
    expect(connect).toHaveBeenCalledWith('/tmp/a b.sock')
    client.close()
    vi.doUnmock('node:net')
    vi.doUnmock('ws')
    vi.resetModules()
  })

  it.skipIf(process.platform === 'win32')(
    'talks WebSocket over a real Unix socket whose path has a space',
    async () => {
      vi.useRealTimers()
      const dir = mkdtempSync(join(realTmpdir(), 'codex rpc-'))
      const path = join(dir, 's.sock')
      const wss = new WebSocketServer({ noServer: true })
      const server = new Server()
      server.on('upgrade', (req, socket, head) => {
        wss.handleUpgrade(req, socket, head, (ws) => {
          ws.on('message', (data) => {
            const msg = JSON.parse(String(data))
            ws.send(JSON.stringify({ id: msg.id, result: msg.method }))
          })
        })
      })
      await new Promise<void>((resolve) => server.listen(path, resolve))
      const client = createCodexRpcClient({
        socketPath: path,
        handshake: async () => {},
        onNotification: () => {},
        onServerRequest: () => {},
        log: { info: () => {}, warn: () => {}, error: () => {} }
      })
      try {
        await client.connect()
        await expect(client.request('ping')).resolves.toBe('ping')
      } finally {
        client.close()
        wss.close()
        server.closeAllConnections()
        server.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
