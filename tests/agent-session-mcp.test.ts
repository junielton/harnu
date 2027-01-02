/**
 * T545 F5: Harnu's MCP server for a session of another client, end to end without that client: the real
 * control server over HTTP, the real `pty:create`, and a fake client that keeps what it was launched
 * with. The credential is judged by using it, never by asking the code that made it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  spawned: [] as Array<{ exit: (evt: { exitCode: number }) => void; env: Record<string, string> }>,
  failSpawn: false,
  failRestore: false,
  userDataDir: ''
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => h.userDataDir,
    getAppPath: () => h.userDataDir,
    commandLine: { getSwitchValue: () => '' }
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => unknown) => void h.handlers.set(name, fn),
    on: (name: string, fn: (...args: unknown[]) => void) => void h.listeners.set(name, fn)
  }
}))
// A killed process stays until a test ends it: what must hold at once cannot lean on its exit.
vi.mock('node-pty', () => ({
  spawn: (_cmd: string, _args: string[], opts: { env: Record<string, string> }): unknown => {
    if (h.failSpawn) throw new Error('posix_spawnp failed')
    const fake = {
      pid: 4000 + h.spawned.length,
      env: opts.env,
      exit: (_evt: { exitCode: number }): void => {},
      onData: (): void => {},
      onExit: (fn: (evt: { exitCode: number }) => void): void => void (fake.exit = fn),
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {}
    }
    h.spawned.push(fake)
    return fake
  }
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))
vi.mock('../src/main/gc/shelve-restore-shell', async (importOriginal) => {
  const real = await importOriginal<{ ensureShelvedRestored(cwd: string): Promise<unknown> }>()
  return {
    ...real,
    ensureShelvedRestored: async (cwd: string): Promise<unknown> =>
      h.failRestore
        ? { status: 'failed', reason: 'repo-busy', message: 'busy' }
        : real.ensureShelvedRestored(cwd)
  }
})
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))

import type { AdapterContext, LaunchRequest } from '../src/shared/agent-adapter'
import { probeManifest, registerFactoryForTests } from '../src/main/adapter-registry'
import {
  adapterBindings,
  resetAdapterRouterForTests,
  startAdapterRouter
} from '../src/main/adapter-router'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { createServerPort, realServerPortDeps } from '../src/main/server-port'
import {
  configureTickSessionStore,
  isTickSession,
  isWithheldSession,
  noteRunSpawn,
  noteRunSpawnedSession,
  resetTickSessionsForTests
} from '../src/main/automations/tick-sessions'
import { createTranscriptLocator } from '../src/main/transcript-locator'
import {
  clearAuditLog,
  getAuditLog,
  parseFromPersist,
  serializeForPersist
} from '../src/main/mcp/audit-log'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { closeMcpServer, registerMcpServer } from '../src/main/mcp/server'
import { addUserProject, setUserProjectAgentDenied } from '../src/main/user-projects'
import {
  createServerShapedAdapter,
  SERVER_SHAPED_MANIFEST,
  SERVER_SHAPED_PROVIDER_ID as P
} from './fakes/server-shaped-adapter'

const quiet = { info: () => {}, warn: () => {}, error: () => {} }
const LEADER = '3f1c9a52-7d4e-4b8a-9c21-5e6a0b7d8f10'

type Mcp = NonNullable<LaunchRequest['mcp']>

const serverDeps = () => ({
  bridge: { dispatch: async () => ({}) } as never,
  confirm: createConfirmCore({
    send: () => true,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    now: () => Date.now()
  })
})

describe.skipIf(process.platform === 'win32')('Harnu’s MCP server for another client', () => {
  let dir: string
  let repo: string
  let pty: typeof import('../src/main/pty')
  let port: ReturnType<typeof createServerPort>
  let undo: () => void
  let ctx: AdapterContext
  let failLaunch = false
  let takesMcp = true
  let main: Mcp
  const asked: LaunchRequest[] = []
  const clients: Client[] = []

  const readMain = (): Mcp => {
    const file = JSON.parse(readFileSync(join(h.userDataDir, 'harnu.mcp.json'), 'utf8')) as {
      mcpServers: { harnu: Mcp }
    }
    return file.mcpServers.harnu
  }

  beforeAll(async () => {
    h.userDataDir = mkdtempSync(join(realTmpdir(), 'mcp-ud-'))
    dir = mkdtempSync(join(realTmpdir(), 'mcp-'))
    repo = join(dir, 'main')
    mkdirSync(join(repo, '.git'), { recursive: true })
    pty = await import('../src/main/pty')
    pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
    await registerMcpServer(() => null, serverDeps())
    main = readMain()
    await loadExperimentalClients(async () => [P], {})
    port = createServerPort({ ...realServerPortDeps(), log: quiet, killGraceMs: 200 })
    const base = createServerShapedAdapter({ dir })
    const keep = (req: LaunchRequest): void => {
      asked.push(req)
      if (failLaunch) throw new Error('the handshake failed')
    }
    const adapter = {
      ...base,
      environmentTopics: (kind: string) => [
        { name: 'canvas', about: 'How to draw.', text: `CANVAS for ${kind}` },
        ...(kind === 'all' ? [{ name: 'walks', about: 'How to walk.', text: 'WALKS' }] : [])
      ],
      start: async (c: AdapterContext) => ((ctx = c), base.start(c)),
      launch: async (req: LaunchRequest) => (keep(req), base.launch(req)),
      resume: async (req: LaunchRequest & { nativeId: string }) => (keep(req), base.resume!(req)),
      fork: async (req: LaunchRequest & { fromNativeId: string }) => (keep(req), base.launch(req))
    }
    undo = registerFactoryForTests(P, {
      make: () => adapter,
      defaults: {
        ...SERVER_SHAPED_MANIFEST,
        get mcpRegistration() {
          return takesMcp ? ('launch' as const) : ('none' as const)
        }
      }
    })
    await startAdapterRouter([P], {
      dataDir: '',
      log: quiet,
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: port
    })
  }, 30_000)
  beforeEach(() => {
    asked.splice(0)
    clearAuditLog()
  })
  afterEach(async () => {
    failLaunch = false
    takesMcp = true
    h.failSpawn = false
    h.failRestore = false
    for (const p of h.spawned.splice(0)) p.exit({ exitCode: 0 })
    for (const c of clients.splice(0)) await c.close().catch(() => {})
  })
  afterAll(async () => {
    pty.stopHibernationSweep()
    port.stopAllNow()
    await closeMcpServer()
    undo()
    resetExperimentalClientsForTests()
    resetAdapterRouterForTests()
    for (const d of [dir, h.userDataDir]) rmSync(d, { recursive: true, force: true })
  })

  /** The id its client gave a row. */
  const boundTo = (row: string): string =>
    adapterBindings().find((b) => b.harnuSessionId === row)!.nativeId

  let rows = 0
  /** Open a session the way the app does; what its client was launched with. */
  async function open(over: Record<string, unknown> = {}, agent: Record<string, unknown> = {}) {
    const row = (over.sessionKey as string) ?? `synthetic-${++rows}`
    const id = (await h.handlers.get('pty:create')!(
      {},
      { cwd: repo, cols: 80, rows: 24, sessionKey: row, agent: { provider: P, ...agent }, ...over }
    )) as string
    const req = asked.at(-1)!
    return { id, row, req, mcp: req.mcp as Mcp, process: h.spawned.at(-1)! }
  }

  async function connect(mcp: Mcp): Promise<Client> {
    const c = new Client({ name: 'session-test', version: '0.0.0' })
    await c.connect(
      new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: mcp.headers } })
    )
    clients.push(c)
    return c
  }
  const refused = async (p: Promise<unknown>): Promise<boolean> =>
    p.then(
      () => false,
      () => true
    )
  /** Neither the open connection nor a new one gets an answer. */
  async function expectOver(mcp: Mcp, c: Client): Promise<void> {
    expect(await refused(c.listTools())).toBe(true)
    expect(await refused(c.callTool({ name: 'get_fleet', arguments: {} }))).toBe(true)
    expect(await refused(connect(mcp))).toBe(true)
  }
  const call = async (c: Client, name: string, args: Record<string, unknown>) => {
    const res = (await c.callTool({ name, arguments: args })) as {
      isError?: boolean
      content: Array<{ text?: string }>
    }
    return { isError: res.isError === true, text: res.content[0]?.text ?? '' }
  }

  /** One request to the server, on a connection of its own or on an open one. */
  const post = (bearer: string, sid?: string) =>
    fetch(main.url, {
      method: 'POST',
      headers: {
        Authorization: bearer,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(sid ? { 'mcp-session-id': sid } : {})
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        ...(sid
          ? { method: 'tools/list' }
          : {
              method: 'initialize',
              params: {
                protocolVersion: '2025-06-18',
                capabilities: {},
                clientInfo: { name: 't', version: '0' }
              }
            })
      })
    })

  describe('a session the operator starts', () => {
    it('gets the server with a token of its own, and every verb an ordinary session has', async () => {
      const { req, mcp } = await open()
      expect(mcp.name).toBe('harnu')
      expect(mcp.url).toBe(main.url)
      expect(mcp.headers.Authorization).toMatch(/^Bearer \S{32,}$/)
      const names = async (m: Mcp): Promise<string[]> =>
        (await (await connect(m)).listTools()).tools.map((t) => t.name)
      expect(await names(mcp)).toEqual(await names(main))
      expect(JSON.stringify(req)).not.toContain(main.headers.Authorization.slice('Bearer '.length))
    })

    it('two sessions have two tokens, and neither can use the other’s connection', async () => {
      const a = await open()
      const b = await open()
      expect(a.mcp.headers.Authorization).not.toBe(b.mcp.headers.Authorization)
      const sid = (await post(a.mcp.headers.Authorization)).headers.get('mcp-session-id')!
      expect((await post(a.mcp.headers.Authorization, sid)).status).toBe(200)
      expect((await post(b.mcp.headers.Authorization, sid)).status).toBe(403)
      expect((await post(main.headers.Authorization, sid)).status).toBe(403)
    })

    it('the token is in no file of Harnu and not in the terminal’s environment', async () => {
      const { mcp, process } = await open()
      const token = mcp.headers.Authorization.slice('Bearer '.length)
      expect(JSON.stringify(process.env)).not.toContain(token)
      const files = readdirSync(h.userDataDir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => readFileSync(join(f.parentPath, f.name), 'utf8'))
      expect(files.length).toBeGreaterThan(0)
      expect(files.filter((text) => text.includes(token))).toEqual([])
    })
  })

  describe('the topics of its client’s guide (T545 T122)', () => {
    const topics = async (c: Client): Promise<Array<[string, string | undefined]>> =>
      (await c.listResources()).resources.map((r) => [r.uri, r.description])
    const read = async (c: Client, uri: string): Promise<unknown> =>
      (await c.readResource({ uri })).contents[0]

    it('are resources of its server, read whole and without a verb', async () => {
      const c = await connect((await open()).mcp)
      expect(await topics(c)).toEqual([
        ['harnu://guide/canvas', 'How to draw.'],
        ['harnu://guide/walks', 'How to walk.']
      ])
      expect(await read(c, 'harnu://guide/canvas')).toEqual({
        uri: 'harnu://guide/canvas',
        mimeType: 'text/markdown',
        text: 'CANVAS for all'
      })
      expect(await refused(c.readResource({ uri: 'harnu://guide/nothing' }))).toBe(true)
      expect(getAuditLog()).toEqual([])
    })

    it('are those its key can use', async () => {
      // The manifest Harnu keeps: the sessions of the other tests here take no message.
      const kept = (await probeManifest(P)) as { receivesMessages?: boolean }
      kept.receivesMessages = true
      const c = await connect((await open({ spawnedBy: 'agent' })).mcp)
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['message_read'])
      expect(await topics(c)).toEqual([['harnu://guide/canvas', 'How to draw.']])
      expect(await read(c, 'harnu://guide/canvas')).toMatchObject({ text: 'CANVAS for messages' })
      expect(await refused(c.readResource({ uri: 'harnu://guide/walks' }))).toBe(true)
      kept.receivesMessages = false
    })

    it('are not read once the session has ended', async () => {
      const { mcp, process } = await open()
      const c = await connect(mcp)
      process.exit({ exitCode: 0 })
      expect(await refused(c.readResource({ uri: 'harnu://guide/canvas' }))).toBe(true)
    })

    it('an ordinary client is offered no resource, as before', async () => {
      const c = await connect(main)
      expect(c.getServerCapabilities()).not.toHaveProperty('resources')
    })
  })

  describe('the token ends with its session', () => {
    type Opened = Awaited<ReturnType<typeof open>>
    const ends: Array<[string, (s: Opened) => void]> = [
      [
        'its row is closed, before its process is gone',
        (s) => h.listeners.get('pty:destroy')!({}, s.id)
      ],
      ['its terminal quits', (s) => s.process.exit({ exitCode: 0 })],
      ['its terminal crashes', (s) => s.process.exit({ exitCode: 139 })],
      ['it is parked', (s) => void h.handlers.get('pty:park')!({}, s.row)],
      [
        'it loses its server',
        (s) =>
          ctx.emit({
            ref: { harnuSessionId: s.row },
            at: Date.now(),
            type: 'provider.error',
            kind: 'disconnected'
          })
      ]
    ]
    it.each(ends)('when %s, also on an open connection', async (_, end) => {
      const session = await open()
      const c = await connect(session.mcp)
      expect((await c.listTools()).tools.length).toBeGreaterThan(0)
      end(session)
      await expectOver(session.mcp, c)
    })

    it('another session’s token goes on', async () => {
      const [a, b] = [await open(), await open()]
      const c = await connect(b.mcp)
      h.listeners.get('pty:destroy')!({}, a.id)
      expect((await c.listTools()).tools.length).toBeGreaterThan(0)
    })

    it('it goes on after an error of its client that leaves the server running', async () => {
      const { mcp, row } = await open()
      const c = await connect(mcp)
      for (const kind of ['rate_limit', 'overloaded', 'billing', 'auth', 'unknown'] as const) {
        ctx.emit({
          ref: { harnuSessionId: row },
          at: Date.now(),
          type: 'provider.error',
          kind
        })
      }
      expect((await c.listTools()).tools.length).toBeGreaterThan(0)
    })

    it('it ends as soon as the client says it left Harnu’s server out', async () => {
      const { mcp, process } = await open()
      const c = await connect(mcp)
      mcp.leftOut!()
      await expectOver(mcp, c)
      expect(process).toBeDefined()
    })

    it('another session’s token goes on when one loses its server', async () => {
      const [a, b] = [await open(), await open()]
      const c = await connect(b.mcp)
      ctx.emit({
        ref: { harnuSessionId: a.row },
        at: Date.now(),
        type: 'provider.error',
        kind: 'disconnected'
      })
      expect((await c.listTools()).tools.length).toBeGreaterThan(0)
    })

    it('a launch that fails leaves no token behind, whether its client or its terminal fails', async () => {
      failLaunch = true
      expect(await refused(open())).toBe(true)
      failLaunch = false
      h.failSpawn = true
      expect(await refused(open())).toBe(true)
      expect(asked).toHaveLength(2)
      for (const { mcp } of asked) expect(await refused(connect(mcp as Mcp))).toBe(true)
    })

    it('opened again, the session gets a new token and the old one stays refused', async () => {
      const first = await open()
      const c = await connect(first.mcp)
      first.process.exit({ exitCode: 0 })
      const again = await open({ sessionKey: first.row }, { resumeNativeId: 'n-1' })
      expect(again.mcp.headers.Authorization).not.toBe(first.mcp.headers.Authorization)
      expect((await (await connect(again.mcp)).listTools()).tools.length).toBeGreaterThan(0)
      await expectOver(first.mcp, c)
    })

    it('opened again before its old process is gone, its new token outlives that process', async () => {
      const first = await open()
      h.listeners.get('pty:destroy')!({}, first.id)
      const again = await open({ sessionKey: first.row }, { resumeNativeId: 'n-1' })
      first.process.exit({ exitCode: 0 })
      expect((await (await connect(again.mcp)).listTools()).tools.length).toBeGreaterThan(0)
      expect(await refused(connect(first.mcp))).toBe(true)
    })

    it('a request whose body is still on its way when the session ends is refused', async () => {
      const { mcp, id } = await open()
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(mcp.url, {
          method: 'POST',
          headers: { ...mcp.headers, 'content-type': 'application/json', expect: '100-continue' }
        })
        req.on('response', (res) => (res.resume(), resolve(res.statusCode)))
        req.on('error', reject)
        // The server has the headers, the token among them, and waits for the rest.
        req.on('continue', () => {
          h.listeners.get('pty:destroy')!({}, id)
          req.end(body)
        })
        req.flushHeaders()
      })
      expect(status).toBe(401)
    })

    it('a request that is still arriving when the session ends does nothing', async () => {
      const { mcp, id } = await open()
      const c = await connect(mcp)
      const sent = call(c, 'mission_list', { folder: repo })
      h.listeners.get('pty:destroy')!({}, id)
      expect(await refused(sent)).toBe(true)
      expect(getAuditLog()).toEqual([])
    })
  })

  describe('who gets none', () => {
    it.each([
      ['a session an agent starts', { spawnedBy: 'agent' }],
      ['an agent-controlled one', { agentControlled: true }],
      ['a read-only one', { readOnly: true }]
    ])('%s', async (_, over) => {
      expect(await open(over)).not.toHaveProperty('req.mcp')
    })

    it('a session an automation’s run started, by whichever id it is opened again', async () => {
      await noteRunSpawnedSession('synthetic-of-a-run')
      await noteRunSpawnedSession(`${P}:n-of-a-run`)
      const byRow = await open({ sessionKey: 'synthetic-of-a-run' })
      const byId = await open({}, { resumeNativeId: 'n-of-a-run' })
      const copy = await open({}, { forkFromNativeId: 'n-of-a-run' })
      expect(byRow.req).not.toHaveProperty('mcp')
      expect(byId.req).not.toHaveProperty('mcp')
      expect(copy.req).not.toHaveProperty('mcp')
      expect((await open({}, { forkFromNativeId: 'n-other' })).req.mcp).toBeDefined()
    })

    it('one that is known by its bare id alone', async () => {
      await noteRunSpawnedSession('n-bare')
      expect((await open({}, { resumeNativeId: 'n-bare' })).req).not.toHaveProperty('mcp')
    })

    it('one whose client takes no MCP server', async () => {
      takesMcp = false
      const { req, process } = await open()
      expect(req).not.toHaveProperty('mcp')
      expect(process).toBeDefined()
    })

    describe('a session an automation’s run started, also after Harnu starts again', () => {
      const CLAUDE = '22222222-2222-4222-8222-222222222222'
      const RUN = 'run:88888888-8888-4888-8888-888888888888'
      let ud: string
      /** The store as the app wires it, with a Claude home that lists every transcript it has. */
      const restart = async (): Promise<void> => {
        resetTickSessionsForTests()
        const locator = createTranscriptLocator({
          root: '/projects',
          fs: { readdir: async (d) => (d === '/projects' ? ['-w'] : ['other.jsonl']) },
          now: () => Date.now(),
          indexed: () => undefined
        } as never)
        await configureTickSessionStore(ud, {
          transcriptGone: async (sid) => (await locator.lookup(sid)).state === 'missing'
        })
      }
      beforeEach(async () => {
        ud = mkdtempSync(join(dir, 'runs-'))
        await restart()
      })
      afterEach(() => resetTickSessionsForTests())

      type Start = (row?: string) => Promise<Awaited<ReturnType<typeof open>>>
      /** Each way a run starts a session: what the run leaves, and the start of its row. */
      const ways: Array<[string, () => void, Start]> = [
        [
          'create_session',
          () => noteRunSpawn({ run: RUN, folder: repo, agentOnly: true }),
          (row) =>
            open({ spawnedBy: 'agent', agentControlled: true, ...(row ? { sessionKey: row } : {}) })
        ],
        [
          'a card',
          () => noteRunSpawn({ run: RUN, prompt: 'Do the card' }),
          (row) =>
            open(
              { spawnedBy: 'agent', ...(row ? { sessionKey: row } : {}) },
              { prompt: 'Do the card' }
            )
        ]
      ]
      const doors = ways.map(([name, note, start]): [string, () => ReturnType<Start>] => [
        name,
        () => (note(), start())
      ])
      const failures: Array<[string, (on: boolean) => void]> = [
        ['its client refuses it', (on) => void (failLaunch = on)],
        ['its terminal does not start', (on) => void (h.failSpawn = on)],
        ['its folder cannot be brought back', (on) => void (h.failRestore = on)]
      ]
      const twice = ways.flatMap(([door, note, start]) =>
        failures.map(([why, fail]) => ({ door, why, note, start, fail }))
      )
      it.each(twice)(
        'through $door, when $why at first and the same row is started again',
        async ({ note, start, fail }) => {
          const row = `synthetic-again-${++rows}`
          note()
          fail(true)
          expect(await refused(start(row))).toBe(true)
          fail(false)
          // The operator can take longer than the run's note lives.
          const later = Date.now() + 31 * 60_000
          const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
          const again = await start(row).finally(() => clock.mockRestore())
          const nativeId = boundTo(row)
          expect(again.req).not.toHaveProperty('mcp')
          for (const next of [async () => {}, restart]) {
            await next()
            const op = { spawnedBy: 'operator' }
            expect((await open(op, { resumeNativeId: nativeId })).req).not.toHaveProperty('mcp')
            expect((await open(op, { forkFromNativeId: nativeId })).req).not.toHaveProperty('mcp')
            expect(isTickSession(`${P}:${nativeId}`)).toBe(true)
          }
        }
      )
      it('a session of an agent that is no run’s, refused first and started again, is not withheld', async () => {
        const row = `synthetic-again-${++rows}`
        const agent = { spawnedBy: 'agent', agentControlled: true, sessionKey: row }
        failLaunch = true
        expect(await refused(open(agent))).toBe(true)
        failLaunch = false
        await open(agent)
        const nativeId = boundTo(row)
        await restart()
        expect((await open({}, { resumeNativeId: nativeId })).req.mcp).toBeDefined()
      })
      it.each(doors)('through %s', async (_, start) => {
        const first = await start()
        const nativeId = boundTo(first.row)
        expect(first.req).not.toHaveProperty('mcp')
        expect(isWithheldSession(first.row)).toBe(true)
        // Before a restart and after it, opened again and copied by the operator.
        for (const again of [async () => {}, restart]) {
          await again()
          const op = { spawnedBy: 'operator' }
          expect((await open(op, { resumeNativeId: nativeId })).req).not.toHaveProperty('mcp')
          expect((await open(op, { forkFromNativeId: nativeId })).req).not.toHaveProperty('mcp')
          // What it does starts no automation: an event names it by its address.
          expect(isTickSession(`${P}:${nativeId}`)).toBe(true)
        }
        expect((await open({}, { resumeNativeId: 'n-other' })).req.mcp).toBeDefined()
      })

      it.each(doors)('through %s: the note is for that session alone', async (_, start) => {
        await start()
        const next = await open(
          { spawnedBy: 'agent', agentControlled: true },
          { prompt: 'Do the card' }
        )
        expect(isWithheldSession(next.row)).toBe(false)
      })

      it('a session the operator starts or opens takes no note of a run', async () => {
        noteRunSpawn({ run: RUN, folder: repo, agentOnly: true })
        noteRunSpawn({ run: RUN, prompt: 'Do the card' })
        const mine = [
          await open({ spawnedBy: 'operator' }, { prompt: 'Do the card' }),
          await open({ spawnedBy: 'agent' }, { resumeNativeId: 'n-mine', prompt: 'Do the card' })
        ]
        expect(mine.map((m) => isWithheldSession(m.row))).toEqual([false, false])
        expect(isWithheldSession(`${P}:n-mine`)).toBe(false)
      })

      it('a Claude session of a run is dropped with its transcript, as before', async () => {
        await noteRunSpawnedSession(CLAUDE)
        await restart()
        expect(isWithheldSession(CLAUDE)).toBe(false)
      })
    })

    it('one in a blocked folder, below it, or behind a link to it; each opening is judged again', async () => {
      const blocked = join(dir, 'blocked')
      mkdirSync(join(blocked, 'sub'), { recursive: true })
      symlinkSync(blocked, join(dir, 'link'))
      await addUserProject({ path: blocked, addedAt: new Date().toISOString() } as never)
      const gets = async (cwd: string): Promise<boolean> =>
        (await open({ cwd }, { resumeNativeId: `n-${++rows}` })).req.mcp !== undefined
      expect(await gets(blocked)).toBe(true)
      await setUserProjectAgentDenied(blocked, true)
      for (const cwd of [blocked, join(blocked, 'sub'), join(dir, 'link')]) {
        expect(await gets(cwd), cwd).toBe(false)
      }
      expect(await gets(repo)).toBe(true)
      await setUserProjectAgentDenied(blocked, false)
      expect(await gets(blocked)).toBe(true)
    })

    it.each([
      ['auto-register is off', 'mcp:autoRegister:set'],
      ['the control server is off', 'mcp:setEnabled']
    ])('while %s the session starts without it', async (_, channel) => {
      await h.handlers.get(channel)!({}, false)
      try {
        const { req, process } = await open()
        expect(req).not.toHaveProperty('mcp')
        expect(process).toBeDefined()
      } finally {
        await h.handlers.get(channel)!({}, true)
      }
      expect((await open()).req.mcp).toBeDefined()
    })
  })

  describe('what is recorded', () => {
    const missions = (root: string): string => join(root, '.harnu', 'missions-v4')
    const plan = {
      title: 'Export the report',
      doneWhen: 'The CSV export is merged and a spreadsheet opens it',
      steps: [
        { title: 'Add the CSV exporter', criteria: [{ text: 'The exporter writes valid CSV' }] }
      ]
    }

    it('its calls carry its id in the audit log; an ordinary client’s records stay as they are', async () => {
      const session = await open({}, { resumeNativeId: 'n-audit' })
      await call(await connect(session.mcp), 'mission_list', { folder: repo })
      const mine = getAuditLog()
      expect(mine.length).toBeGreaterThan(0)
      expect(mine.map((r) => (r as { session?: string }).session)).toEqual(
        mine.map(() => `${P}:n-audit`)
      )
      parseFromPersist(serializeForPersist())
      expect(getAuditLog()).toEqual(mine)
      clearAuditLog()
      await call(await connect(main), 'mission_list', { folder: repo })
      expect(getAuditLog().length).toBeGreaterThan(0)
      for (const r of getAuditLog()) expect(Object.keys(r)).not.toContain('session')
    })

    it.each([
      ['another session’s id', { sessionId: LEADER }],
      ['none', {}]
    ])('a mission it creates is led by it, when the call names %s', async (_, named) => {
      const root = mkdtempSync(join(dir, 'lead-'))
      mkdirSync(join(root, '.git'))
      const session = await open({}, { resumeNativeId: 'n-lead' })
      const made = await call(await connect(session.mcp), 'mission_create', {
        folder: root,
        ...plan,
        ...named
      })
      expect(made.isError, made.text).toBe(false)
      const [file] = readdirSync(missions(root)).filter((f) => f.endsWith('.md'))
      const text = readFileSync(join(missions(root), file), 'utf8')
      expect(text).toContain(`${P}:n-lead`)
      expect(text).not.toContain(LEADER)
    })

    it.each(['get_session', 'message_session', 'orchestrator_arm', 'orchestrator_disarm'])(
      'the session %s is asked about stays the one it names',
      async (verb) => {
        const session = await open()
        const args = { sessionId: LEADER, ...(verb === 'message_session' ? { message: 'hi' } : {}) }
        const mine = await call(await connect(session.mcp), verb, args)
        expect(mine).toEqual(await call(await connect(main), verb, args))
      }
    )
  })

  it('after Harnu starts again, a token of before is refused and the main one still works', async () => {
    const { mcp } = await open()
    await connect(mcp)
    await closeMcpServer()
    vi.resetModules()
    const next = await import('../src/main/mcp/server')
    await next.registerMcpServer(() => null, serverDeps())
    try {
      const { url } = readMain()
      expect(readMain().headers).toEqual(main.headers)
      expect((await (await connect(readMain())).listTools()).tools.length).toBeGreaterThan(0)
      expect(await refused(connect({ ...mcp, url }))).toBe(true)
    } finally {
      await next.closeMcpServer()
    }
  })

  // Last: no terminal can be opened after it.
  it('when Harnu quits the token ends, also on an open connection', async () => {
    await registerMcpServer(() => null, serverDeps())
    const { mcp } = await open()
    const c = await connect(mcp)
    expect((await c.listTools()).tools.length).toBeGreaterThan(0)
    void pty.quitPtys()
    await expectOver(mcp, c)
  })
})
