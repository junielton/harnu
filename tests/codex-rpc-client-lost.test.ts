/**
 * T545 F5, task 3.1: the client says when a ready connection is lost, before it tries again, and an
 * answer says whether it went out. `lost` has a callback of its own: the cases of
 * `codex-rpc-client.test.ts` pin every call of `onState`.
 */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createCodexRpcClient,
  type CodexRpcClientOptions,
  type CodexServerRequest,
  type CodexSocket
} from '../src/main/providers/codex/rpc-client'

class FakeSocket extends EventEmitter implements CodexSocket {
  sent: string[] = []
  send(text: string): void {
    this.sent.push(text)
  }
  close = (): void => undefined
  ask(id: number): void {
    this.emit('message', JSON.stringify({ id, method: 'item/x/requestApproval', params: {} }))
  }
}

function setup(over: Partial<CodexRpcClientOptions> = {}) {
  const sockets: FakeSocket[] = []
  const asked: CodexServerRequest[] = []
  /** What was told, and how many sockets had been opened by then. */
  const told: Array<[string, number]> = []
  const client = createCodexRpcClient({
    socketPath: '/s',
    openSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      queueMicrotask(() => socket.emit('open'))
      return socket
    },
    handshake: async () => {},
    onNotification: () => {},
    onServerRequest: (r) => asked.push(r),
    onLost: () => told.push(['lost', sockets.length]),
    onState: (s) => told.push([s, sockets.length]),
    log: { info: () => {}, warn: () => {}, error: () => {} },
    reconnectDelaysMs: [100, 100],
    ...over
  })
  return { client, sockets, asked, told }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('lost', () => {
  it('is told once per loss, before any retry', async () => {
    const { client, sockets, told } = setup()
    await client.connect()
    sockets[0].emit('close')
    expect(told).toEqual([['lost', 1]])
    await vi.advanceTimersByTimeAsync(100)
    expect(told).toEqual([
      ['lost', 1],
      ['reconnected', 2]
    ])
    sockets[1].emit('close')
    expect(told.map(([s]) => s)).toEqual(['lost', 'reconnected', 'lost'])
  })

  it('is told once when the retries fail too', async () => {
    let up = true
    const { client, sockets, told } = setup({
      handshake: async () => {
        if (!up) throw new Error('down')
      }
    })
    await client.connect()
    up = false
    sockets[0].emit('close')
    await vi.advanceTimersByTimeAsync(1000)
    expect(told.map(([s]) => s)).toEqual(['lost', 'gave-up'])
  })

  it('is not told for a connection that was never ready, nor after close()', async () => {
    const never = setup({ handshake: (c) => c.request('initialize') })
    const connecting = never.client.connect().catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    never.sockets[0].emit('close')
    never.client.close()
    await connecting
    expect(never.told.map(([s]) => s)).toEqual(['closed'])

    const closed = setup()
    await closed.client.connect()
    closed.client.close()
    closed.sockets[0].emit('close')
    expect(closed.told.map(([s]) => s)).toEqual(['closed'])
  })
})

describe('an answer says whether it was sent', () => {
  const answers = [
    ['respond', (c, r) => c.respond(r, { ok: 1 })],
    ['respondError', (c, r) => c.respondError(r, -1, 'no')]
  ] as Array<
    [string, (c: ReturnType<typeof setup>['client'], r: CodexServerRequest) => 'sent' | 'stale']
  >

  it.each(answers)('%s: sent once, stale the second time', async (_, answer) => {
    const { client, sockets, asked } = setup()
    await client.connect()
    sockets[0].ask(7)
    expect(answer(client, asked[0])).toBe('sent')
    expect(answer(client, asked[0])).toBe('stale')
    expect(sockets[0].sent).toHaveLength(1)
  })

  it.each(answers)('%s: stale for a request of a lost connection', async (_, answer) => {
    const { client, sockets, asked } = setup()
    await client.connect()
    sockets[0].ask(7)
    sockets[0].emit('close')
    expect(answer(client, asked[0])).toBe('stale')
    await vi.advanceTimersByTimeAsync(100)
    sockets[1].ask(7)
    expect(answer(client, asked[0])).toBe('stale')
    expect(sockets.flatMap((s) => s.sent)).toEqual([])
    expect(answer(client, asked[1])).toBe('sent')
  })
})
