/**
 * T545 F10: `message_session` to a Codex session and `message_read` by it, with Harnu's real parts
 * between: the control server over HTTP, the PTY host, the router, the task-state hub, the queue and the
 * Codex adapter. Only Codex, node-pty, Electron and the folder scan are fakes. What a session may read is
 * judged with the token its own Codex server was started with.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  spawned: [] as Array<{ args: string[]; exit: (evt: { exitCode: number }) => void }>,
  folders: [] as unknown[],
  notices: [] as Array<{ title: string; description: string }>,
  userDataDir: ''
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => h.userDataDir,
    getAppPath: () => h.userDataDir,
    getVersion: () => '9.9.9',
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
vi.mock('node-pty', () => ({
  spawn: (_cmd: string, args: string[]): unknown => {
    const fake = {
      pid: 4000 + h.spawned.length,
      args,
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
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => h.folders
}))

import { probeManifest, registerFactoryForTests } from '../src/main/adapter-registry'
import { addRouterSink, routeAdapterEvent } from '../src/main/adapter-router'
import { observeRouted } from '../src/main/detect/task-state-hub'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { clearHibernated, markHibernated } from '../src/main/hibernation'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import {
  dropPendingSpawn,
  mintScopedBearer,
  registerPendingSpawn,
  SCOPED_VERBS
} from '../src/main/mcp/scope'
import { closeMcpServer, registerMcpServer } from '../src/main/mcp/server'
import { noteRunSpawnedSession } from '../src/main/automations/tick-sessions'
import {
  resetMessageDeliveryForTests,
  reportMessagesAtQuit,
  setMessageDeliveryBridge,
  sharedMessageStore
} from '../src/main/message-delivery'
import { CODEX_CLIENT_STATICS, CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { addUserProject, setUserProjectAgentDenied } from '../src/main/user-projects'
import type { AgentAdapter } from '../src/shared/agent-adapter'
import { FakeCodex, type FakeServer } from './fakes/codex-server'
import { codexId, fakeCodexAdapter, script, tick } from './helpers/codex-harness'

/** What brings messages back while the terminal is on another conversation. */
const OWN_ROW =
  /open the first conversation from its own row\. If that row still shows the ended terminal, choose Restart session/
const BODY = 'secret plan\x1b[201~\rrm -rf ~'
const bridge = {
  dispatch: async (command: string, payload: unknown) => {
    if (command === 'notify.push') h.notices.push(payload as (typeof h.notices)[number])
    return { ok: true }
  }
}
async function block(folder: string): Promise<void> {
  const addedAt = new Date(0).toISOString()
  await addUserProject({ path: folder, alias: 'repo', addedAt, worktrees: [] })
  await setUserProjectAgentDenied(folder, true)
}
const window = (() => ({
  isDestroyed: () => false,
  webContents: { send: (): void => {} }
})) as never

interface Session {
  row: string
  id: string
  address: string
  ptyId: string
  server: FakeServer
  s: ReturnType<typeof script>
  token: string | undefined
  exit(): void
}

describe.skipIf(process.platform === 'win32')('message_session to a Codex session', () => {
  let dir: string
  let repo: string
  let pty: typeof import('../src/main/pty')
  let codex: FakeCodex
  let adapter: AgentAdapter
  let agent: Client
  let url: string
  /** Harnu's own key, which the key files it writes are derived from. */
  let main: string
  const undo: Array<() => void> = []
  const clients: Client[] = []
  let seq = 0
  const uid = (): string => `0f8fad5b-d9cb-469f-a165-${String(++seq).padStart(12, '0')}`

  async function connect(bearer: string): Promise<Client> {
    const c = new Client({ name: 'test', version: '0' })
    await c.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } }
      })
    )
    clients.push(c)
    return c
  }

  beforeAll(async () => {
    h.userDataDir = mkdtempSync(join(realTmpdir(), 'msg-codex-ud-'))
    mkdirSync(join(h.userDataDir, 'scoped-mcp'))
    writeFileSync(join(h.userDataDir, 'scoped-mcp', 'recipient-codex-old.json'), '{}')
    dir = mkdtempSync(join(realTmpdir(), 'msg-codex-'))
    pty = await import('../src/main/pty')
    pty.registerPtyHandlers(window)
    await registerMcpServer(() => null, {
      bridge: bridge as never,
      confirm: createConfirmCore({
        send: () => true,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
        now: () => Date.now()
      })
    })
  }, 30_000)
  afterAll(async () => {
    pty.stopHibernationSweep()
    await closeMcpServer()
    for (const d of [dir, h.userDataDir]) rmSync(d, { recursive: true, force: true })
  })

  beforeEach(async () => {
    repo = join(dir, `repo-${seq}`)
    mkdirSync(join(repo, '.git'), { recursive: true })
    h.folders = []
    h.notices.length = 0
    codex = new FakeCodex()
    codex.on('thread/start', (c) => c.reply(codex.threadAnswer(uid())))
    codex.on('turn/start', (c) => c.reply({ turn: { id: 'turn-m', status: 'inProgress' } }))
    // As Codex does: whoever joins a conversation is told its goal, right after the answer.
    codex.on('thread/resume', (c) => {
      const id = String(c.params.threadId)
      c.reply(codex.threadAnswer(id))
      script(c.server).opened(id)
    })
    await loadExperimentalClients(async () => ['codex'], {})
    adapter = fakeCodexAdapter(codex)
    await adapter.start({
      emit: (e) => routeAdapterEvent('codex', e),
      dataDir: h.userDataDir,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: codex.servers
    })
    undo.push(
      registerFactoryForTests('codex', {
        make: () => adapter,
        defaults: CODEX_MANIFEST_DEFAULTS,
        statics: CODEX_CLIENT_STATICS
      })
    )
    await probeManifest('codex')
    undo.push(addRouterSink((r) => observeRouted(r, window, pty.resolveSessionAlias)))
    setMessageDeliveryBridge(bridge)
    const config = JSON.parse(readFileSync(join(h.userDataDir, 'harnu.mcp.json'), 'utf8')) as {
      mcpServers: { harnu: { url: string; headers: { Authorization: string } } }
    }
    url = config.mcpServers.harnu.url
    main = config.mcpServers.harnu.headers.Authorization.replace('Bearer ', '')
    agent = await connect(main)
  })
  afterEach(async () => {
    for (const p of h.spawned.splice(0)) p.exit({ exitCode: 0 })
    for (const c of clients.splice(0)) await c.close().catch(() => {})
    await adapter.dispose()
    resetMessageDeliveryForTests()
    for (const f of undo.splice(0).reverse()) f()
    resetExperimentalClientsForTests()
  })

  /** The folder scan finds this session of Codex. */
  function listed(id: string): void {
    const row = { sessionId: id, provider: 'codex', fullPath: '', projectPath: repo, agents: [] }
    const folder = (h.folders[0] ??= { path: repo, alias: 'repo', sessions: [] }) as {
      sessions: unknown[]
    }
    folder.sessions.push(row)
  }

  /** Opened the way the app does, for an agent unless `over` says otherwise. */
  async function open(
    over: Record<string, unknown> = {},
    client: Record<string, unknown> = {}
  ): Promise<Session> {
    const row = (over.sessionKey as string) ?? `synthetic-${uid()}`
    const ptyId = (await h.handlers.get('pty:create')!(
      {},
      {
        cwd: repo,
        cols: 80,
        rows: 24,
        sessionKey: row,
        spawnedBy: 'agent',
        agentControlled: true,
        agent: { provider: 'codex', prompt: 'go', ...client },
        ...over
      }
    )) as string
    const server = codex.started.at(-1)!
    const { exit } = h.spawned.at(-1)!
    const opened = server.frames.find((f) => /^thread\/(start|resume)$/.test(f.method ?? ''))!
    const id =
      (opened.params as { threadId?: string }).threadId ??
      (server.frames.find((f) => f.method === 'thread/name/set')!.params as { threadId: string })
        .threadId
    if (!client.resumeNativeId) listed(id)
    return {
      row,
      id,
      address: `codex:${id}`,
      ptyId,
      server,
      s: script(server),
      token: server.spec.process.env.HARNU_MCP_TOKEN,
      exit: () => exit({ exitCode: 0 })
    }
  }

  const call = async (c: Client, name: string, args: Record<string, unknown>) => {
    const res = (await c.callTool({ name, arguments: args })) as {
      isError?: boolean
      content: Array<{ text: string }>
    }
    const text = res.content[0].text
    return { isError: res.isError === true, text, json: text.startsWith('{') && JSON.parse(text) }
  }
  const message = (to: string, over: Record<string, unknown> = {}) =>
    call(agent, 'message_session', { sessionId: to, message: BODY, title: 'Rebase done', ...over })
  const lines = (p: Session): string[] =>
    p.server.frames
      .filter((f) => f.method === 'turn/start')
      .map((f) => (f.params as { input: Array<{ text: string }> }).input[0].text)

  /** The terminal goes to a new conversation, and comes back to the one Harnu opened. */
  async function thereAndBack(p: Session): Promise<void> {
    codex.on('thread/read', (c) => {
      const thread = { id: c.params.threadId, parentThreadId: null, ephemeral: false }
      c.reply({ thread: { ...thread, status: { type: 'idle' } } })
    })
    const shown: string[] = []
    undo.push(
      addRouterSink(({ event }) => {
        if (event.type === 'identity.bound') shown.push(event.nativeId)
      })
    )
    const next = uid()
    p.s.threadStarted(next)
    await vi.waitFor(() => expect(shown).toEqual([next]))
    p.s.opened(p.id)
    await vi.waitFor(() => expect(shown).toEqual([next, p.id]))
    await tick()
  }

  /** The terminal goes to a new conversation while Harnu's connection is down. Codex lists it later. */
  async function newInGap(p: Session): Promise<string> {
    const next = codexId(Date.now() + 1000, ++seq)
    codex.on('thread/loaded/list', (c) => c.reply({ data: [p.id, next], nextCursor: null }))
    codex.on('thread/read', (c) => {
      const thread = { id: c.params.threadId, parentThreadId: null, ephemeral: false, preview: '' }
      c.reply({ thread: { ...thread, threadSource: 'user', status: { type: 'idle' } } })
    })
    const looks = (): number => p.server.frames.filter((f) => f.method === 'thread/read').length
    p.server.dropConnections()
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0))
    await tick(30)
    return next
  }

  describe('when it is sent', () => {
    it('idle: delivered, and only the session it was sent to reads it', async () => {
      const [p, other] = [await open(), await open()]
      const { json } = await message(p.address)
      expect(json).toMatchObject({ ok: true, provider: 'codex', status: 'delivered', woke: false })
      expect(lines(p)).toHaveLength(1)
      expect(lines(p)[0]).toContain(json.messageId)
      expect(JSON.stringify(p.server.frames)).not.toMatch(/secret plan|rm -rf/)
      const read = { messageId: json.messageId }
      const theirs = await call(await connect(other.token!), 'message_read', read)
      expect(theirs.text).toMatch(/^NOT_THE_RECIPIENT/)
      const own = await call(await connect(p.token!), 'message_read', read)
      expect(own.json).toMatchObject({ ok: true, title: 'Rebase done', body: BODY })
    })

    it('busy: queued as working, and sent once when it is idle again', async () => {
      const p = await open()
      p.s.startTurn(p.id, 't1')
      expect((await message(p.address)).json).toMatchObject({
        status: 'queued',
        waitingFor: 'working'
      })
      expect(lines(p)).toEqual([])
      p.s.endTurn(p.id, 't1')
      await vi.waitFor(() => expect(lines(p)).toHaveLength(1))
      p.s.startTurn(p.id, 't2')
      p.s.endTurn(p.id, 't2')
      await tick(20)
      expect(lines(p)).toHaveLength(1)
    })

    it('an approval is open: queued as needs-input, sent after it, and never its answer', async () => {
      const p = await open()
      p.s.startTurn(p.id, 't1')
      p.s.askCommand(3, p.id, { cwd: repo })
      await tick()
      expect((await message(p.address)).json).toMatchObject({
        status: 'queued',
        waitingFor: 'needs-input'
      })
      p.s.resolved(3, p.id)
      await tick()
      expect(lines(p)).toEqual([])
      p.s.endTurn(p.id, 't1')
      await vi.waitFor(() => expect(lines(p)).toHaveLength(1))
      expect(p.s.answers()).toEqual([])
    })

    it('parked: queued, and not woken', async () => {
      const p = await open()
      markHibernated(p.row, repo)
      const started = codex.started.length
      expect((await message(p.address)).json).toMatchObject({
        status: 'queued',
        waitingFor: 'parked'
      })
      expect(codex.started).toHaveLength(started)
      expect(lines(p)).toEqual([])
      clearHibernated(p.row)
    })
  })

  describe('a message still waits', () => {
    it('and Harnu quits with the session parked: the operator is told, once', async () => {
      const p = await open()
      p.s.startTurn(p.id, 't1')
      expect((await message(p.address)).json.status).toBe('queued')
      await h.handlers.get('pty:park')!({}, p.row)
      p.exit()
      await tick()
      expect(h.notices.map((n) => n.title)).toEqual([expect.stringMatching(/^Message → /)])
      h.notices.length = 0
      reportMessagesAtQuit()
      expect(h.notices).toMatchObject([
        { sessionId: p.address, description: expect.stringMatching(/^Harnu quit before/) }
      ])
    })

    const ways: Array<[string, (p: Session) => void]> = [
      ['its terminal quits', (p) => p.exit()],
      [
        'the operator closes it',
        (p) => {
          h.listeners.get('pty:destroy')!({}, p.ptyId)
          p.exit()
        }
      ],
      ['its server crashes', (p) => codex.crash(p.server)]
    ]
    it.each(ways)(
      'and %s: the operator is told, once, and nothing is sent later',
      async (_, end) => {
        const p = await open()
        p.s.startTurn(p.id, 't1')
        await message(p.address)
        h.notices.length = 0
        end(p)
        await vi.waitFor(() => expect(h.notices).toHaveLength(1))
        expect(h.notices[0].title).toMatch(/expired and was not delivered/)
        expect(h.notices[0].description).toMatch(/session ended/)
        p.exit()
        const again = await open({ sessionKey: p.id }, { resumeNativeId: p.id, prompt: undefined })
        again.s.status(p.id, 'idle')
        await tick(20)
        expect(lines(again)).toEqual([])
        expect(h.notices).toHaveLength(1)
      }
    )

    it('and its row moves to the id Codex gave it: the end is still told', async () => {
      const p = await open()
      h.listeners.get('pty:rekey')!({}, p.row, p.id)
      p.s.startTurn(p.id, 't1')
      expect((await message(p.address)).json).toMatchObject({ waitingFor: 'working' })
      h.notices.length = 0
      p.exit()
      await vi.waitFor(() => expect(h.notices).toHaveLength(1))
    })

    describe('and the operator goes on with /new', () => {
      async function left(): Promise<Session> {
        const p = await open()
        p.s.startTurn(p.id, 't1')
        expect((await message(p.address)).json).toMatchObject({ waitingFor: 'working' })
        h.notices.length = 0
        p.s.threadStarted(uid())
        await tick(20)
        return p
      }

      it.each([false, true])('the end is still told, once (row re-keyed: %s)', async (rekeyed) => {
        const p = await left()
        if (rekeyed) h.listeners.get('pty:rekey')!({}, p.row, p.id)
        expect(h.notices).toEqual([])
        p.exit()
        await vi.waitFor(() => expect(h.notices).toHaveLength(1))
        expect(h.notices[0].description).toMatch(/session ended/)
        expect(lines(p)).toEqual([])
      })

      it('a row that opened the conversation meanwhile keeps the message', async () => {
        const p = await left()
        await h.handlers.get('pty:park')!({}, p.row)
        p.exit()
        await tick()
        const other = await open({ sessionKey: p.id }, { resumeNativeId: p.id, prompt: undefined })
        other.s.startTurn(p.id, 't2')
        expect((await message(p.address, { title: 'Two' })).json.status).toBe('queued')
        clearHibernated(p.row)
        const again = await open({ sessionKey: p.row })
        again.exit()
        await tick(20)
        expect(h.notices.filter((n) => /expired/.test(n.title))).toEqual([])
        other.s.endTurn(p.id, 't2')
        await vi.waitFor(() => expect(lines(other)).toHaveLength(1))
      })

      it.each(['never', 'before /new', 'after the way back'])(
        'and back: it does not go, for Codex may have dropped the tool (row re-keyed: %s)',
        async (rekeyed) => {
          const p = await open()
          const rekey = (): void => h.listeners.get('pty:rekey')!({}, p.row, p.id)
          if (rekeyed === 'before /new') rekey()
          p.s.startTurn(p.id, 't1')
          expect((await message(p.address)).json).toMatchObject({ status: 'queued' })
          h.notices.length = 0
          await thereAndBack(p)
          if (rekeyed === 'after the way back') rekey()
          p.s.startTurn(p.id, 't2')
          p.s.endTurn(p.id, 't2')
          await tick(50)
          expect(lines(p)).toEqual([])
          p.exit()
          await vi.waitFor(() => expect(h.notices).toHaveLength(1))
          expect(h.notices[0].description).toMatch(/session ended/)
        }
      )

      describe('while Harnu’s connection is down, and sends no prompt there', () => {
        it.each(['stays there', 'comes back and works'])(
          'and %s: the sender is refused at once, and hears why',
          async (then) => {
            const p = await open()
            await newInGap(p)
            if (then !== 'stays there') {
              p.s.startTurn(p.id, 't2')
              p.s.endTurn(p.id, 't2')
              await tick(20)
            }
            const { isError, json } = await message(p.address)
            expect(isError).toBe(true)
            expect(json.error).toBe('RECIPIENT_CANNOT_RECEIVE')
            expect(json.message).toMatch(/went to another conversation/)
            expect(lines(p)).toEqual([])
          }
        )

        it('another session goes on getting messages', async () => {
          const [p, other] = [await open(), await open()]
          await newInGap(p)
          expect((await message(p.address)).isError).toBe(true)
          expect((await message(other.address)).json).toMatchObject({ status: 'delivered' })
          expect(lines(other)).toHaveLength(1)
        })

        it('a message that waited does not go, and its notice says what brings them back', async () => {
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'Date'],
            shouldAdvanceTime: true
          })
          try {
            const p = await open()
            p.s.startTurn(p.id, 't1')
            expect((await message(p.address)).json).toMatchObject({ waitingFor: 'working' })
            h.notices.length = 0
            await newInGap(p)
            p.s.endTurn(p.id, 't1')
            await tick(20)
            await vi.advanceTimersByTimeAsync(61 * 60_000)
            await vi.waitFor(() => expect(h.notices).toHaveLength(1))
            expect(h.notices[0].description).toMatch(
              /went to another conversation.*may have come back.*quit it and choose Restart session/
            )
            expect(lines(p)).toEqual([])
          } finally {
            vi.useRealTimers()
          }
        })

        it('and is opened again: messages go there', async () => {
          const p = await open()
          await newInGap(p)
          expect((await message(p.address)).isError).toBe(true)
          p.exit()
          await tick()
          const again = await open(
            { sessionKey: p.id },
            { resumeNativeId: p.id, prompt: undefined }
          )
          again.s.startTurn(p.id, 't2')
          again.s.endTurn(p.id, 't2')
          await tick(20)
          expect((await message(p.address)).json).toMatchObject({ status: 'delivered' })
          expect(lines(again)).toHaveLength(1)
        })
      })

      it.each([
        // Codex saves no conversation without a prompt: the row stays with the first one, and shows the
        // ended terminal until it is restarted. After a prompt the first one has a row of its own.
        ['stays there, with no prompt', 'stays', OWN_ROW, /come back/],
        ['stays there, with a prompt', 'prompt', OWN_ROW, /come back/],
        [
          'comes back and is idle there',
          'back',
          /come back.* choose Restart session/,
          /its own row/
        ]
      ])(
        'its hour ends, and the terminal %s: the real reason is told',
        async (_, where, then, not) => {
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'Date'],
            shouldAdvanceTime: true
          })
          try {
            const p = await open()
            p.s.startTurn(p.id, 't1')
            expect((await message(p.address)).json).toMatchObject({ waitingFor: 'working' })
            h.notices.length = 0
            if (where === 'back') {
              await thereAndBack(p)
              p.s.startTurn(p.id, 't2')
              p.s.endTurn(p.id, 't2')
            } else {
              const next = uid()
              p.s.threadStarted(next)
              if (where === 'prompt') {
                p.s.startTurn(next, 't2')
                p.s.endTurn(next, 't2')
              }
            }
            await tick(20)
            await vi.advanceTimersByTimeAsync(61 * 60_000)
            // A try can be in flight at the deadline: its folder check is real.
            await vi.waitFor(() => expect(h.notices).toHaveLength(1))
            expect(h.notices[0].title).toMatch(/expired and was not delivered/)
            expect(h.notices[0].description).toMatch(/another conversation/)
            expect(h.notices[0].description).toMatch(then)
            expect(h.notices[0].description).not.toMatch(not)
            expect(lines(p)).toEqual([])
          } finally {
            vi.useRealTimers()
          }
        }
      )
    })
  })

  describe('a message waited, and by the time it can go', () => {
    async function waiting(): Promise<{ p: Session; messageId: string }> {
      const p = await open()
      p.s.startTurn(p.id, 't1')
      const { json } = await message(p.address)
      expect(json).toMatchObject({ waitingFor: 'working' })
      h.notices.length = 0
      return { p, messageId: json.messageId }
    }

    it.each<[string, () => Promise<unknown>, RegExp]>([
      ['its folder is blocked', () => block(repo), /blocked/],
      ['its client is off', () => loadExperimentalClients(async () => [], {}), /turned off/],
      [
        'its client does not run on this system',
        async () => {
          const spy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
          undo.push(() => spy.mockRestore())
        },
        /Codex CLI does not run on Windows yet/
      ]
    ])('%s: it does not go, and the operator is told', async (_, change, why) => {
      const { p, messageId } = await waiting()
      await change()
      p.s.endTurn(p.id, 't1')
      await vi.waitFor(() => expect(h.notices).toHaveLength(1))
      expect(h.notices[0].title).toMatch(/could not be delivered/)
      expect(h.notices[0].description).toMatch(why)
      expect(lines(p)).toEqual([])
      expect(sharedMessageStore().has(messageId)).toBe(false)
    })
  })

  describe('the credential of a session an agent started', () => {
    it('has message_read alone, and a new one each time the session opens', async () => {
      const p = await open()
      const c = await connect(p.token!)
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['message_read'])
      expect(await call(c, 'get_fleet', {}).catch(() => ({ isError: true }))).toMatchObject({
        isError: true
      })
      p.exit()
      await expect(c.listTools()).rejects.toThrow()
      await expect(connect(p.token!)).rejects.toThrow()
      const again = await open({ sessionKey: p.id }, { resumeNativeId: p.id, prompt: undefined })
      expect(again.token).not.toBe(p.token)
      const { json } = await message(p.address)
      const read = await call(await connect(again.token!), 'message_read', {
        messageId: json.messageId
      })
      expect(read.json).toMatchObject({ body: BODY })
    })

    it.each<[string, (p: Session) => unknown]>([
      ['is parked', (p) => h.handlers.get('pty:park')!({}, p.row)],
      ['is closed', (p) => h.listeners.get('pty:destroy')!({}, p.ptyId)]
    ])('ends when the session %s, before its process is gone', async (_, end) => {
      const p = await open()
      await connect(p.token!)
      end(p)
      await expect(connect(p.token!)).rejects.toThrow()
      clearHibernated(p.row)
    })

    it('ends when the session fails to start', async () => {
      codex.on('thread/start', (c) => c.fail(-32603, 'no'))
      const before = codex.started.length
      await expect(open()).rejects.toThrow()
      const tokens = codex.started
        .slice(before)
        .map((x) => x.spec.process.env.HARNU_MCP_TOKEN)
        .filter((t) => t !== undefined)
      expect(tokens).toHaveLength(1)
      await expect(connect(tokens[0]!)).rejects.toThrow()
    })

    const again = (p: Session, over = {}): Promise<Session> =>
      open({ sessionKey: p.id, ...over }, { resumeNativeId: p.id, prompt: undefined })
    const ended = async (over = {}): Promise<Session> => {
      const p = await open(over)
      p.exit()
      return p
    }
    const step = (): void =>
      registerPendingSpawn(repo, { role: 'worker', missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' })

    it.each<[string, () => Promise<Session>]>([
      ['started', () => open()],
      ['resumed', async () => again(await ended())],
      [
        'forked',
        async () => {
          codex.on('thread/fork', (c) => c.reply(codex.threadAnswer(uid())))
          const { id } = await ended()
          await h.handlers.get('pty:create')!(
            {},
            {
              cwd: repo,
              cols: 80,
              rows: 24,
              sessionKey: `synthetic-${uid()}`,
              spawnedBy: 'agent',
              agentControlled: true,
              agent: { provider: 'codex', forkFromNativeId: id }
            }
          )
          const server = codex.started.at(-1)!
          const { exit } = h.spawned.at(-1)!
          const token = server.spec.process.env.HARNU_MCP_TOKEN
          return { server, token, exit: () => exit({ exitCode: 0 }) } as Session
        }
      ],
      [
        'parked and woken',
        async () => {
          const p = await open()
          await h.handlers.get('pty:park')!({}, p.row)
          p.exit()
          return again(p)
        }
      ],
      ['started for a step', () => (step(), open())],
      ['resumed for a step', async () => (step(), again(await ended()))]
    ])('%s: once it ended, no key Harnu made for it opens anything', async (_, start) => {
      const dir = join(h.userDataDir, 'scoped-mcp')
      rmSync(dir, { recursive: true, force: true })
      const p = await start()
      const files = existsSync(dir) ? readdirSync(dir) : []
      const keys = [
        p.token!,
        ...files.map((f) => /Bearer ([^"]+)/.exec(readFileSync(join(dir, f), 'utf8'))![1])
      ]
      await connect(p.token!)
      p.exit()
      for (const key of keys) await expect(connect(key)).rejects.toThrow()
      expect(files).toEqual([])
    })

    it('a key file an earlier Harnu wrote for Codex is gone, and a copy of its key is dead', async () => {
      expect(existsSync(join(h.userDataDir, 'scoped-mcp', 'recipient-codex-old.json'))).toBe(false)
      const p = await open()
      const keyOf = (sessionId: string): string =>
        mintScopedBearer(main, { role: 'recipient', sessionId, folder: repo })
      await connect(keyOf(`copilot:${p.id}`))
      await expect(connect(keyOf(p.address))).rejects.toThrow()
    })

    it('Codex is told of the server, and of no verb it does not have', async () => {
      const p = await open()
      const start = p.server.frames.find((f) => f.method === 'thread/start')!.params as {
        config: Record<string, unknown>
        developerInstructions?: string
      }
      expect(start.config['mcp_servers.harnu']).toMatchObject({ url })
      expect(JSON.stringify(start)).not.toContain(p.token)
      expect(start.developerInstructions ?? '').not.toMatch(/draft cards/)
    })
  })

  describe('the key a session gets', () => {
    const verbs = async (p: Session): Promise<string[]> =>
      (await (await connect(p.token!)).listTools()).tools.map((t) => t.name).sort()
    const STEP = [...SCOPED_VERBS.worker, 'message_read'].sort()
    const OPERATOR = { spawnedBy: 'operator', agentControlled: false }
    const forStep = (): void =>
      registerPendingSpawn(repo, { role: 'worker', missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' })
    /** Every key of Harnu's that Codex's process was started with. */
    const keys = (p: Session): string[] =>
      Object.values(p.server.spec.process.env).filter((v) => v?.startsWith('ses_')) as string[]

    it('read-only: none, also for a step', async () => {
      forStep()
      try {
        const p = await open({ readOnly: true })
        expect(keys(p)).toEqual([])
      } finally {
        dropPendingSpawn(repo)
      }
    })
    it('a mission step: the verbs of the step and message_read, one key for both', async () => {
      forStep()
      const p = await open()
      expect(keys(p)).toEqual([p.token])
      expect(await verbs(p)).toEqual(STEP)
      const start = p.server.frames.find((f) => f.method === 'thread/start')!
      expect(JSON.stringify(start)).toContain('message_read')
    })
    it('a mission step, opened again by the operator: a new key, and the old one is dead', async () => {
      forStep()
      const p = await open()
      p.exit()
      const again = await open(
        { sessionKey: p.id, ...OPERATOR },
        { resumeNativeId: p.id, prompt: undefined }
      )
      expect(keys(again)).toEqual([again.token])
      expect(again.token).not.toBe(p.token)
      expect(await verbs(again)).toEqual(STEP)
      await expect(connect(p.token!)).rejects.toThrow()
    })
    it('started by an agent: message_read only', async () => {
      const p = await open()
      expect(keys(p)).toEqual([p.token])
      expect(await verbs(p)).toEqual(['message_read'])
    })
    it('agent-controlled, or one an automation’s run started: none', async () => {
      expect(keys(await open({ spawnedBy: 'operator' }))).toEqual([])
      const p = await open()
      p.exit()
      await noteRunSpawnedSession(p.address)
      const again = await open(
        { sessionKey: p.id, ...OPERATOR },
        { resumeNativeId: p.id, prompt: undefined }
      )
      expect(keys(again)).toEqual([])
    })
    it('every other one: the ordinary key', async () => {
      const p = await open(OPERATOR)
      expect(keys(p)).toEqual([p.token])
      expect(await verbs(p)).toEqual(MCP_TOOLS.map((t) => t.name).sort())
    })

    describe('for a mission step opens messages', () => {
      it('sent to that session, and no other one’s', async () => {
        forStep()
        const p = await open()
        // Another session of the same step, and one with no step: neither reads what the other got.
        forStep()
        const same = await open()
        const other = await open()
        const { json } = await message(p.address)
        expect(json).toMatchObject({ ok: true, status: 'delivered' })
        expect(lines(p)).toHaveLength(1)
        expect(JSON.stringify(p.server.frames)).not.toMatch(/secret plan|rm -rf/)
        const own = await call(await connect(p.token!), 'message_read', {
          messageId: json.messageId
        })
        expect(own.json).toMatchObject({ ok: true, body: BODY })
        for (const [from, to] of [
          [same, p],
          [other, p],
          [p, same],
          [p, other]
        ]) {
          const sent = (await message(to.address, { message: `for ${to.id}` })).json
          const read = await call(await connect(from.token!), 'message_read', {
            messageId: sent.messageId
          })
          expect(read.text).toMatch(/^NOT_THE_RECIPIENT/)
          expect(read.text).not.toContain(to.id)
        }
      })

      it('and after /new in its terminal still only that session’s', async () => {
        forStep()
        const p = await open()
        const other = await open()
        const mine = (await message(p.address)).json
        const theirs = (await message(other.address)).json
        p.s.threadStarted(uid())
        await tick(20)
        const c = await connect(p.token!)
        expect(await verbs(p)).toEqual(STEP)
        expect((await call(c, 'message_read', { messageId: mine.messageId })).json).toMatchObject({
          body: BODY
        })
        expect((await call(c, 'message_read', { messageId: theirs.messageId })).text).toMatch(
          /^NOT_THE_RECIPIENT/
        )
        const later = await message(p.address, { title: 'Two' })
        expect(later.isError).toBe(true)
        expect(later.text).toMatch(/RECIPIENT_/)
        expect(lines(p)).toHaveLength(1)
      })
    })
  })

  describe('refused', () => {
    const refusal = async (to: string): Promise<string> => {
      const r = await message(to)
      expect(r.isError).toBe(true)
      return r.text
    }

    it('a session the operator started', async () => {
      const p = await open({ spawnedBy: 'operator', agentControlled: false })
      expect(await refusal(p.address)).toMatch(/RECIPIENT_OPERATOR_OWNED/)
      expect(lines(p)).toEqual([])
    })
    it('one in a blocked folder', async () => {
      const p = await open()
      await block(repo)
      expect(await refusal(p.address)).toMatch(/FOLDER_NOT_ALLOWED/)
      const read = await call(agent, 'get_session', { sessionId: p.address })
      expect(read.text).toMatch(/FOLDER_NOT_ALLOWED/)
      expect(lines(p)).toEqual([])
    })
    it('one of a client that is turned off', async () => {
      const p = await open()
      p.exit()
      // The switch counts from the next start: no adapter is built then.
      for (const f of undo.splice(0).reverse()) f()
      await loadExperimentalClients(async () => [], {})
      expect(await refusal(p.address)).toMatch(/RECIPIENT_CANNOT_RECEIVE.*turned off/)
      expect(lines(p)).toEqual([])
    })
    it('one no process of Harnu runs', async () => {
      const id = uid()
      listed(id)
      expect(await refusal(`codex:${id}`)).toMatch(/RECIPIENT_NOT_HARNU_SPAWNED/)
    })
    it.each<[string, (p: Session) => unknown, RegExp]>([
      [
        'whose terminal went on with a new conversation',
        (p) => p.s.threadStarted(uid()),
        /another conversation/
      ],
      [
        'whose terminal went to a new conversation and back',
        async (p) => {
          await thereAndBack(p)
        },
        /another conversation/
      ],
      ['whose server is gone', (p) => codex.crash(p.server), /lost its connection/]
    ])('one %s: it could not read the message', async (_, way, why) => {
      const p = await open()
      await way(p)
      await tick()
      h.listeners.get('pty:rekey')!({}, p.row, p.id)
      const said = await refusal(p.address)
      expect(said).toMatch(/RECIPIENT_CANNOT_RECEIVE/)
      expect(said).toMatch(why)
      expect(said).not.toMatch(/was started without/)
      expect(lines(p)).toEqual([])
    })
    it('one whose operator has an MCP server named harnu', async () => {
      codex.on('config/read', (c) =>
        c.reply({
          config: { mcp_servers: { harnu: { url: 'http://x' } } },
          origins: {},
          layers: []
        })
      )
      const p = await open()
      expect(await refusal(p.address)).toMatch(/RECIPIENT_CANNOT_RECEIVE/)
      await expect(connect(p.token!)).rejects.toThrow()
    })
  })
})
