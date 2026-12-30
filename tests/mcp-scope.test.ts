/**
 * Memory chapter 6, S-2 (AC-4): an agent's session searches and reads memory and never writes it.
 *
 * Graded through the real MCP transport on the scoped credentials themselves. `memory-reader-scope`
 * grades what those verbs may return, and which credential a spawn is given.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'

const h = vi.hoisted(() => ({
  userDataDir: '',
  dispatched: [] as Array<{ command: string; payload: unknown }>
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
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))

import { registerMcpServer, closeMcpServer } from '../src/main/mcp/server'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { mintScopedBearer, verifyScopedBearer, type Scope } from '../src/main/mcp/scope'
import { callVerb, connectMcp, listedVerbs } from './helpers/mcp-client'
import { realTmpdir } from './helpers/tmp'

const SESSION = '5b7d9f11-2a4c-4e6a-8b0d-1c3e5a7c9e21'
const MISSION_VERBS = [
  'mission_get',
  'mission_link',
  'mission_log',
  'mission_set_blocker',
  'mission_settle_ac'
]
const MEMORY_VERBS = ['memory_query', 'memory_read']
const DECISIONS = '# Decisions\n\n## Walrus exports are CSV\n\nBecause spreadsheets open them.\n'

let serverUrl = ''
let serverToken = ''
let repo = ''
const open: Client[] = []

async function connectAs(scope: Scope): Promise<Client> {
  const client = await connectMcp(serverUrl, mintScopedBearer(serverToken, scope))
  open.push(client)
  return client
}

const reader = (): Scope => ({ role: 'reader', sessionId: SESSION, folder: repo })
const step = (role: 'worker' | 'verifier', memory = true): Scope => ({
  role,
  sessionId: SESSION,
  folder: repo,
  missionId: 'mnt-aaaaaaaa',
  stepId: 'stp-1',
  ...(memory ? { memory: true as const } : {})
})

const decisionsOnDisk = (): Promise<string> =>
  fs.readFile(path.join(repo, '.harnu', 'memory', 'decisions.md'), 'utf8')

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-mcp-scope-ud-'))
  const base = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-mcp-scope-repo-'))
  repo = path.join(base, 'main')
  await fs.mkdir(path.join(repo, '.git'), { recursive: true })
  await fs.mkdir(path.join(repo, '.harnu', 'memory'), { recursive: true })
  await fs.writeFile(path.join(repo, '.harnu', 'memory', 'decisions.md'), DECISIONS)
  await registerMcpServer(() => null, {
    bridge: {
      dispatch: async (command: string, payload: unknown) => {
        h.dispatched.push({ command, payload })
        return {}
      }
    } as never,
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
})

afterAll(async () => {
  for (const client of open) await client.close().catch(() => {})
  await closeMcpServer()
})

describe('agent sessions read memory and never write it', () => {
  it('a child without a step lists exactly the two reads, and reads a decision', async () => {
    const child = await connectAs(reader())
    expect(await listedVerbs(child)).toEqual(MEMORY_VERBS)

    const read = await callVerb(child, 'memory_read', { folder: repo, page: 'decisions' })
    expect(read.isError, read.text).toBe(false)
    expect(read.body.content).toBe(DECISIONS)
    const found = await callVerb(child, 'memory_query', { folder: repo, query: 'walrus' })
    expect(found.isError, found.text).toBe(false)
    expect(found.text).toContain('Walrus exports are CSV')
  })

  it('a step worker and a verifier list the two reads beside their mission verbs', async () => {
    for (const role of ['worker', 'verifier'] as const) {
      const client = await connectAs(step(role))
      expect(await listedVerbs(client)).toEqual([...MEMORY_VERBS, ...MISSION_VERBS].sort())
    }
  })

  it('a step credential without the memory grant (a run started it) keeps the five and no more', async () => {
    for (const role of ['worker', 'verifier'] as const) {
      const client = await connectAs(step(role, false))
      expect(await listedVerbs(client)).toEqual(MISSION_VERBS)
      const read = await callVerb(client, 'memory_read', { folder: repo, page: 'decisions' })
      expect(read.isError).toBe(true)
      expect(read.text).not.toContain('Walrus')
    }
  })

  it('a reader, a worker, a verifier and an observer cannot call memory_append', async () => {
    const scopes: Scope[] = [
      reader(),
      step('worker'),
      step('verifier'),
      { role: 'observer', folder: repo }
    ]
    for (const scope of scopes) {
      const client = await connectAs(scope)
      expect(await listedVerbs(client), scope.role).not.toContain('memory_append')
      const res = await callVerb(client, 'memory_append', {
        folder: repo,
        page: 'decisions',
        body: 'A decision an agent session tries to add'
      })
      expect(res.isError, scope.role).toBe(true)
    }
    expect(await decisionsOnDisk()).toBe(DECISIONS)
  })

  it('a reader is bound to its folder', async () => {
    const child = await connectAs(reader())
    const res = await callVerb(child, 'memory_read', {
      folder: path.dirname(repo),
      page: 'decisions'
    })
    expect(res.isError).toBe(true)
    expect(res.text).toContain('SCOPE_FOLDER')
  })

  it('a reader is on no mission: nothing tries to attach it', async () => {
    const before = h.dispatched.length
    const child = await connectAs(reader())
    await callVerb(child, 'memory_read', { folder: repo, page: 'decisions' })
    expect(h.dispatched.slice(before)).toEqual([])
  })

  it('a reader credential proves a reader, and a forged or incomplete one proves nothing', () => {
    const scope = reader()
    const bearer = mintScopedBearer('secret', scope)
    expect(verifyScopedBearer('secret', bearer)).toEqual(scope)
    expect(verifyScopedBearer('other', bearer)).toBeNull()
    const nameless = mintScopedBearer('secret', { ...scope, sessionId: 'nope' } as Scope)
    expect(verifyScopedBearer('secret', nameless)).toBeNull()
    expect(verifyScopedBearer('secret', mintScopedBearer('secret', step('worker')))).toEqual(
      step('worker')
    )
    expect(verifyScopedBearer('secret', mintScopedBearer('secret', step('worker', false)))).toEqual(
      step('worker', false)
    )
  })
})
