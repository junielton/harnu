/**
 * T545 D7, Task 2: `message_read` serves a body to its recipient and to nobody else (plan D-1, D-2,
 * Review Focus 5). Graded through the real MCP transport, the way the scoped-session tests are: the
 * recipient connects with its own `recipient` credential; the main bearer and another recipient's
 * credential are refused with nothing disclosed.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const h = vi.hoisted(() => ({ userDataDir: '' }))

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
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))

import { registerMcpServer, closeMcpServer } from '../src/main/mcp/server'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { MESSAGE_BODY_NOTE } from '../src/main/mcp/tool-handlers'
import {
  mintScopedBearer,
  SCOPED_VERBS,
  verifyScopedBearer,
  type Scope
} from '../src/main/mcp/scope'
import { resetMessageDeliveryForTests, sharedMessageStore } from '../src/main/message-delivery'
import { realTmpdir } from './helpers/tmp'

const RECIPIENT = 'copilot:0f8fad5b-d9cb-469f-a165-70867728950e'
const OTHER = 'copilot:1f8fad5b-d9cb-469f-a165-70867728950f'

let serverUrl = ''
let serverToken = ''
let repo = ''
let mainClient: Client
const open: Client[] = []

async function connectAs(bearer: string): Promise<Client> {
  const c = new Client({ name: 'message-read-test', version: '0.0.0' })
  await c.connect(
    new StreamableHTTPClientTransport(new URL(serverUrl), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } }
    })
  )
  open.push(c)
  return c
}

async function callOn(
  c: Client,
  name: string,
  args: Record<string, unknown>
): Promise<{ isError: boolean; text: string }> {
  try {
    const res = (await c.callTool({ name, arguments: args })) as {
      isError?: boolean
      content: Array<{ type: string; text?: string }>
    }
    return { isError: res.isError === true, text: res.content[0]?.text ?? '' }
  } catch (err) {
    return { isError: true, text: String(err instanceof Error ? err.message : err) }
  }
}

const recipientScope = (sessionId: string): Scope => ({
  role: 'recipient',
  sessionId,
  folder: repo
})

// A minute before the test runs: the store reads the real clock, and a body is only readable for 24 hours.
const SENT_AT = Date.now() - 60_000

function putMessage(id: string, recipient: string, body: string): void {
  sharedMessageStore().put({
    envelope: { kind: 'peer', title: 'Rebase done', origin: 'example-web · 3f2a91bc', id },
    recipient,
    body,
    sentAt: SENT_AT
  })
}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-msgread-ud-'))
  await registerMcpServer(() => null, {
    bridge: { dispatch: async () => ({}) } as never,
    confirm: createConfirmCore({
      send: () => true,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now()
    })
  })
  const cfg = JSON.parse(await fs.readFile(path.join(h.userDataDir, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: { harnu: { url: string; headers: { Authorization: string } } }
  }
  serverUrl = cfg.mcpServers.harnu.url
  serverToken = cfg.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
  mainClient = await connectAs(serverToken)
})

afterAll(async () => {
  for (const c of open) await c.close().catch(() => {})
  await closeMcpServer()
})

beforeEach(async () => {
  resetMessageDeliveryForTests()
  const base = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-msgread-repo-'))
  repo = path.join(base, 'main')
  await fs.mkdir(path.join(repo, '.git'), { recursive: true })
})

const OTHER_CLAUDE = '0f8fad5b-d9cb-469f-a165-70867728950e'
const STEP_OF = { missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' }

describe('the recipient credential', () => {
  it('holds message_read and nothing else', async () => {
    expect(SCOPED_VERBS.recipient).toEqual(['message_read'])
    const c = await connectAs(mintScopedBearer(serverToken, recipientScope(RECIPIENT)))
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['message_read'])
    const r = await callOn(c, 'get_fleet', {})
    expect(r.isError).toBe(true)
  })

  it('is not what a Claude session of a mission step holds: messages reach its own inbox', async () => {
    for (const role of ['worker', 'verifier'] as const) {
      expect(SCOPED_VERBS[role]).not.toContain('message_read')
      const scope = { role, sessionId: OTHER_CLAUDE, folder: repo, ...STEP_OF }
      const c = await connectAs(mintScopedBearer(serverToken, scope))
      expect((await c.listTools()).tools.map((t) => t.name)).not.toContain('message_read')
    }
  })

  it('round-trips a provider-qualified session key and refuses anything else', () => {
    const scope = recipientScope(RECIPIENT)
    expect(verifyScopedBearer(serverToken, mintScopedBearer(serverToken, scope))).toEqual(scope)
    const bad = mintScopedBearer(serverToken, { ...scope, sessionId: 'not a session' } as Scope)
    expect(verifyScopedBearer(serverToken, bad)).toBeNull()
  })
})

describe('message_read', () => {
  it('serves the body to its recipient, with the untrusted-data note', async () => {
    putMessage('msg-1a2b3c4d', RECIPIENT, 'Please re-run the tests.\nThen push.')
    const c = await connectAs(mintScopedBearer(serverToken, recipientScope(RECIPIENT)))
    const r = await callOn(c, 'message_read', { messageId: 'msg-1a2b3c4d' })
    expect(r.isError, r.text).toBe(false)
    expect(JSON.parse(r.text)).toEqual({
      ok: true,
      op: 'message_read',
      messageId: 'msg-1a2b3c4d',
      kind: 'peer',
      title: 'Rebase done',
      origin: 'example-web · 3f2a91bc',
      sentAt: new Date(SENT_AT).toISOString(),
      body: 'Please re-run the tests.\nThen push.',
      note: MESSAGE_BODY_NOTE
    })
  })

  it('refuses the main bearer and discloses nothing', async () => {
    putMessage('msg-1a2b3c4d', RECIPIENT, 'secret plan')
    const r = await callOn(mainClient, 'message_read', { messageId: 'msg-1a2b3c4d', folder: repo })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^NOT_THE_RECIPIENT/)
    expect(r.text).not.toContain('secret plan')
  })

  it("refuses another recipient's credential, and the body stays readable by its own", async () => {
    putMessage('msg-1a2b3c4d', RECIPIENT, 'secret plan')
    const other = await connectAs(mintScopedBearer(serverToken, recipientScope(OTHER)))
    const r = await callOn(other, 'message_read', { messageId: 'msg-1a2b3c4d' })
    expect(r.text).toMatch(/^NOT_THE_RECIPIENT/)
    expect(r.text).not.toContain('secret plan')
    const own = await connectAs(mintScopedBearer(serverToken, recipientScope(RECIPIENT)))
    expect((await callOn(own, 'message_read', { messageId: 'msg-1a2b3c4d' })).isError).toBe(false)
  })

  it('an unknown id is MESSAGE_NOT_FOUND', async () => {
    const c = await connectAs(mintScopedBearer(serverToken, recipientScope(RECIPIENT)))
    const r = await callOn(c, 'message_read', { messageId: 'msg-00000000' })
    expect(r.text).toMatch(/^MESSAGE_NOT_FOUND/)
  })
})
