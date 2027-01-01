/**
 * The body of a request to the MCP server, over real HTTP: it is decoded once, however the network cut it,
 * and reading stops at the cap. Mocked: electron, the folder scan and the window behind the command bridge.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  repo: '',
  asked: [] as Array<Record<string, unknown>>,
  /** Cut every request body of the client inside its first character of more than one byte. */
  cut: false
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir,
    commandLine: { getSwitchValue: (): string => '' }
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: () => {}, on: () => {} },
  net: {}
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => [
    { path: h.repo, alias: 'example-web', isMainWorktree: true, sessions: [] }
  ]
}))

import { closeMcpServer, readBody, registerMcpServer } from '../src/main/mcp/server'
import { BODY_MAX } from '../src/main/mcp/http-guard'
import { createConfirmCore } from '../src/main/mcp/confirm-core'

let url: URL
let authorization = ''

/** Sends the body in two network chunks, the first ending in the middle of a character. */
const cutting: typeof fetch = async (input, init) => {
  if (!h.cut || typeof init?.body !== 'string') return fetch(input, init)
  const bytes = Buffer.from(init.body, 'utf8')
  const lead = bytes.findIndex((b) => b >= 0xc0)
  if (lead < 0) return fetch(input, init)
  const parts = [bytes.subarray(0, lead + 1), bytes.subarray(lead + 1)]
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const part = parts.shift()
      if (!part) return controller.close()
      controller.enqueue(new Uint8Array(part))
      // Long enough for the first part to arrive on its own.
      await delay(50)
    }
  })
  return fetch(input, { ...init, body, duplex: 'half' } as RequestInit)
}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'body-ud-'))
  h.repo = await fs.mkdtemp(path.join(realTmpdir(), 'body-repo-'))
  await registerMcpServer(() => null, {
    bridge: {
      dispatch: async (_command: string, payload: unknown) => {
        h.asked.push(payload as Record<string, unknown>)
        return { ok: true }
      },
      awaitMaterialization: async () => null
    } as never,
    confirm: createConfirmCore({
      send: () => true,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
      newId: () => randomUUID()
    })
  })
  const shared = JSON.parse(
    await fs.readFile(path.join(h.userDataDir, 'harnu.mcp.json'), 'utf8')
  ) as { mcpServers: { harnu: { url: string; headers: { Authorization: string } } } }
  url = new URL(shared.mcpServers.harnu.url)
  authorization = shared.mcpServers.harnu.headers.Authorization
})

beforeEach(() => {
  h.asked.length = 0
  h.cut = false
})

afterAll(async () => {
  await closeMcpServer()
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  await fs.rm(h.repo, { recursive: true, force: true })
})

/** A request of the test's own, so it can send less, more or later than it says. */
function open(headers: Record<string, string> = {}): {
  req: ClientRequest
  answer: Promise<number | 'closed'>
} {
  const req = httpRequest(url, {
    method: 'POST',
    agent: false,
    headers: {
      authorization,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers
    }
  })
  const answer = new Promise<number | 'closed'>((resolve) => {
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', () => resolve('closed'))
    req.on('close', () => resolve('closed'))
  })
  return { req, answer }
}

/** `answer`, or `'none'` when the server says nothing for two seconds. */
const within = (answer: Promise<number | 'closed'>): Promise<number | 'closed' | 'none'> =>
  Promise.race([answer, delay(2000, 'none' as const)])

/** Writes `bytes` in pieces, stopping when the server takes no more. */
async function pour(req: ClientRequest, bytes: number): Promise<void> {
  const piece = Buffer.alloc(64 * 1024, 0x20)
  for (let sent = 0; sent < bytes && !req.destroyed; sent += piece.length) {
    const written = new Promise<boolean>((resolve) => req.write(piece, () => resolve(true)))
    if (!(await Promise.race([written, delay(500, false)]))) return
  }
}

describe('the body is decoded once', () => {
  it('a character cut between two network chunks arrives whole', async () => {
    const client = new Client({ name: 'body-test', version: '0.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: authorization } },
        fetch: cutting
      })
    )
    h.cut = true

    const title = 'Café résumé — naïve façade'
    await client.callTool({ name: 'notify', arguments: { folder: h.repo, title } })
    await client.close()

    expect(h.asked.map((a) => a.title)).toEqual([title])
  })
})

describe('the cap holds whatever the request says about itself', () => {
  const OVER = 12 * 1024 * 1024

  it('a request of 7 MiB is read and answered', async () => {
    const client = new Client({ name: 'body-test', version: '0.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: authorization } }
      })
    )
    // A field no verb reads, so the size is the request's alone and no verb's own limit answers first.
    const padding = 'x'.repeat(7 * 1024 * 1024)

    await client.callTool({ name: 'notify', arguments: { folder: h.repo, title: 'Long', padding } })
    await client.close()

    expect(h.asked.map((x) => x.title)).toEqual(['Long'])
  })

  it('a body with no declared length is answered 413 as soon as it passes the cap', async () => {
    const { req, answer } = open({ 'transfer-encoding': 'chunked' })
    const ended = new Promise<string>((resolve) => req.on('close', () => resolve('ended')))
    // One byte over, and nothing more: the server has nothing unread, so its answer cannot be lost to a reset.
    req.write(Buffer.alloc(BODY_MAX + 1, 0x20))

    // The request is never finished: the answer cannot have waited for its end.
    expect(await within(answer)).toBe(413)
    expect(await Promise.race([ended, delay(2000, 'open')])).toBe('ended')
  })

  it('a client that goes on sending past the cap is cut off', async () => {
    const { req, answer } = open({ 'transfer-encoding': 'chunked' })
    const sent = pour(req, OVER)

    // The reset that stops the client may overtake the 413 on its way.
    expect([413, 'closed']).toContain(await within(answer))
    await sent
    req.destroy()
  })

  it('a body longer than it declares is cut at what it declares, and the connection ends', async () => {
    const { req, answer } = open({ 'content-length': '2' })
    req.write('{}')

    expect(await within(answer)).not.toBe('none')
    await pour(req, 256 * 1024)
    req.destroy()
  })

  it('a wrong bearer is refused before a byte of the body is read', async () => {
    const wrong = { authorization: 'Bearer nobody', 'transfer-encoding': 'chunked' }
    const silent = open(wrong)
    silent.req.flushHeaders()
    expect(await within(silent.answer)).toBe(403)
    silent.req.destroy()

    const large = open(wrong)
    const sent = pour(large.req, OVER)
    expect(await within(large.answer)).toBe(403)
    await sent
    large.req.destroy()
  })
})

describe('reading stops for good', () => {
  const stream = (): PassThrough => new PassThrough()
  const read = (s: PassThrough): ReturnType<typeof readBody> =>
    readBody(s as unknown as IncomingMessage)
  /** The reader's answer, or `'none'` when it gives none. */
  const soon = (answer: ReturnType<typeof readBody>): Promise<unknown> =>
    Promise.race([answer, delay(1000, 'none' as const)])

  it('a connection that closes mid-body, with no error, ends the read', async () => {
    const s = stream()
    const answer = read(s)
    s.write('{"jsonrpc"')
    s.destroy()

    expect(await soon(answer)).toEqual({ ok: false, status: 400 })
  })

  it('past the cap the stream is paused, so nothing more is taken from the socket', async () => {
    const s = stream()
    const answer = read(s)
    s.write(Buffer.alloc(BODY_MAX + 1, 0x20))

    expect(await soon(answer)).toEqual({ ok: false, status: 413 })
    expect(s.isPaused()).toBe(true)
  })

  it('the 413 says the connection closes', async () => {
    const req = httpRequest(url, {
      method: 'POST',
      agent: false,
      headers: { authorization, 'transfer-encoding': 'chunked', connection: 'keep-alive' }
    })
    const head = new Promise<string | undefined>((resolve) => {
      req.on('response', (res) => {
        res.resume()
        resolve(res.headers.connection)
      })
      req.on('error', () => resolve('no answer'))
    })
    req.write(Buffer.alloc(BODY_MAX + 1, 0x20))

    expect(await Promise.race([head, delay(2000, 'none')])).toBe('close')
    req.destroy()
  })
})
