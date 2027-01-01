/**
 * T545 F7: a mission step on another client whose sessions take Harnu's MCP server, along the three
 * paths that start one (`create_session`, a drained manifest, the board's Dispatch). As in
 * `mission-dispatch-attach.test.ts`, everything Harnu runs in main is real: the drain, the board, the
 * `create_session` handler, `pty:create`, `pty:rekey` and the control server, which the session reaches
 * with the credential its client was launched with. The client, `node-pty` and the renderer are fakes.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  spawned: [] as Array<{ exit: (evt: { exitCode: number }) => void; env: Record<string, string> }>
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
  BrowserWindow: class {
    static getAllWindows = (): unknown[] => []
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void =>
      void h.handlers.set(channel, fn),
    on: (channel: string, fn: (...args: unknown[]) => unknown): void =>
      void h.listeners.set(channel, fn)
  }
}))
vi.mock('node-pty', () => ({
  spawn: (_command: string, _args: string[], opts: { env: Record<string, string> }): unknown => {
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
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/fleet-model', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFleetFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({})
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

import type { LaunchRequest } from '../src/shared/agent-adapter'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import {
  adapterBindings,
  resetAdapterRouterForTests,
  routeAdapterEvent,
  startAdapterRouter
} from '../src/main/adapter-router'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { createServerPort, realServerPortDeps } from '../src/main/server-port'
import { registerMcpServer, closeMcpServer } from '../src/main/mcp/server'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { SCOPED_VERBS } from '../src/main/mcp/scope'
import {
  configureScopedSessionStore,
  resetScopedSessionsForTest
} from '../src/main/mcp/scoped-sessions'
import { noteRunSpawnedSession } from '../src/main/automations/tick-sessions'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { registerManifestDrain } from '../src/main/manifest-drain-shell'
import { pokeManifestDrain, setDrainPoke } from '../src/main/manifest-drain'
import { openAgentStart, openAgentStarts, takeAgentStart } from '../src/main/agent-start'
import { registerRoadmapHandlers, resolveRoadmap } from '../src/main/roadmap-ipc'
import { readMissionRecord } from '../src/main/missions/record-store'
import {
  addUserProject,
  readUserProjects,
  setUserProjectAgentDenied
} from '../src/main/user-projects'
import { stampCardForStep } from '../src/main/missions/dispatch'
import { parseCard, type BootPromptLabels, type RoadmapCard } from '../src/main/roadmap-core'
import type { MissionV4 } from '../src/main/missions/model'
import {
  createServerShapedAdapter,
  SERVER_SHAPED_MANIFEST,
  SERVER_SHAPED_PROVIDER_ID as P
} from './fakes/server-shaped-adapter'
import { realTmpdir } from './helpers/tmp'

vi.setConfig({ testTimeout: 40_000 })

const quiet = { info: (): void => {}, warn: (): void => {}, error: (): void => {} }
const LEADER = '3f1c9a52-7d4e-4b8a-9c21-5e6a0b7d8f10'
const LABELS: BootPromptLabels = {
  heading: 'Card',
  framing: 'Work on this card.',
  specLabel: 'Spec',
  specFileHint: 'Read the spec file.',
  closure: 'Report when done.'
}

type Mcp = NonNullable<LaunchRequest['mcp']>
interface Row {
  syntheticId: string
  /** The id its client gave it. */
  nativeId: string
  mcp?: Mcp
  process: (typeof h.spawned)[number]
}
interface Reply {
  isError: boolean
  text: string
  body: Record<string, unknown>
}

describe.skipIf(process.platform === 'win32')('a mission step on another client', () => {
  let repo = ''
  let dir = ''
  let main: Client
  let port: ReturnType<typeof createServerPort>
  let undo: () => void
  let rows: Row[] = []
  let notices: Array<Record<string, unknown>> = []
  let synthetic = 0
  /** What the client answers a launch with, when it refuses it. */
  let refusal = ''
  /** The client keeps Harnu's server out: the operator's own has its name, or nobody could say. */
  let ownServer = false
  /** Harnu loses its connection to the client while it starts. */
  let lost = false
  /** Set, a drained card's launch waits for it. */
  let gate: Promise<unknown> | null = null
  /** What the drain told the window. */
  const drained: Array<{ active: boolean; failedCards: Array<{ slug: string; reason: string }> }> =
    []
  /** The folders the window was told are gone. */
  const gone: string[] = []
  const asked: LaunchRequest[] = []
  /** Main's tickets, one for each card its drain started. */
  const tickets: unknown[] = []
  const clients: Client[] = []

  /** A drain pass can outlive its test: each test hears of its own repo only. */
  const ofThisTest = (folder: string): boolean => folder.startsWith(repo)

  async function connect(mcp: Pick<Mcp, 'url' | 'headers'>): Promise<Client> {
    const c = new Client({ name: 'step-client-test', version: '0.0.0' })
    await c.connect(
      new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: mcp.headers } })
    )
    clients.push(c)
    return c
  }
  /** With Harnu's own key, for as long as the control server runs. */
  async function connectMain(): Promise<void> {
    const file = JSON.parse(
      await fs.readFile(path.join(h.userDataDir, 'harnu.mcp.json'), 'utf8')
    ) as { mcpServers: { harnu: Mcp } }
    main = await connect(file.mcpServers.harnu)
    clients.splice(clients.indexOf(main), 1)
  }
  const parse = (isError: boolean, text: string): Reply => {
    let body: Record<string, unknown> = {}
    try {
      body = JSON.parse(text) as Record<string, unknown>
    } catch {
      /* a refusal is plain text */
    }
    return { isError, text, body }
  }
  async function call(c: Client, name: string, args: Record<string, unknown>): Promise<Reply> {
    const res = (await c.callTool({ name, arguments: args })) as {
      isError?: boolean
      content: Array<{ text?: string }>
    }
    return parse(res.isError === true, res.content[0]?.text ?? '')
  }
  const ok = async (c: Client, name: string, args: Record<string, unknown>): Promise<Reply> => {
    const r = await call(c, name, args)
    expect(r.isError, `${name}: ${r.text}`).toBe(false)
    return r
  }

  /** The renderer opens the terminal of a row, keyed by the row. */
  async function boot(
    over: Record<string, unknown>,
    agent: Record<string, unknown> = {},
    key = `synthetic-00000000-0000-4000-8000-${String(++synthetic).padStart(12, '0')}`
  ): Promise<Row> {
    await h.handlers.get('pty:create')!(
      {},
      { cwd: repo, cols: 80, rows: 24, sessionKey: key, agent: { provider: P, ...agent }, ...over }
    )
    const mcp = asked.at(-1)!.mcp as Mcp | undefined
    const row: Row = {
      syntheticId: key,
      nativeId: adapterBindings().find((b) => b.harnuSessionId === key)!.nativeId,
      ...(mcp ? { mcp } : {}),
      process: h.spawned.at(-1)!
    }
    rows.push(row)
    return row
  }
  /** The row is told its real id: another client's row is keyed by the bare one. */
  const rekey = (row: Row): void =>
    void h.listeners.get('pty:rekey')!({}, row.syntheticId, row.nativeId)

  const bridge = {
    dispatch: async (command: string, payload: Record<string, unknown>): Promise<unknown> => {
      if (command === 'roadmap.bootLabels') return { labels: LABELS }
      if (command === 'notify.push') {
        notices.push(payload)
        return {}
      }
      if (command === 'session.dispatchCard') {
        // A pass an earlier test left behind: its card stays where it was.
        if (!ofThisTest(payload.folderPath as string)) throw new Error('NO_WINDOW')
        tickets.push(payload.agentStart)
        await gate
        // The renderer's answer when the client refuses.
        if (refusal) return { error: refusal }
        const row = await boot(
          { spawnedBy: 'agent', agentStart: payload.agentStart },
          { prompt: payload.prompt }
        )
        return { sessionId: row.syntheticId }
      }
      return {}
    },
    awaitMaterialization: (): Promise<null> => new Promise(() => {})
  }

  async function handler(
    op: string,
    args: Record<string, unknown>,
    ctx: Record<string, unknown> = {}
  ): Promise<Reply> {
    const fn = WIRED_TOOLS.find((t) => t.op === op)!.handler as unknown as (
      a: Record<string, unknown>,
      c: Record<string, unknown>
    ) => Promise<{ isError?: boolean; content: Array<{ text?: string }> }>
    const r = await fn(
      { folder: repo, ...args },
      { folder: repo, folders: [], denyFolders: [], ...ctx }
    )
    return parse(r.isError === true, r.content[0]?.text ?? '')
  }

  /** `create_session` for a step; `inFirstTurn` runs before the session's id reaches its row. */
  async function createSession(
    args: Record<string, unknown>,
    inFirstTurn: (row: Row) => Promise<void> = async () => {}
  ): Promise<{ reply: Reply; row: Row }> {
    let row: Row | undefined
    const reply = await handler(
      'create_session',
      { provider: P, prePrompt: 'go', ...args },
      {
        bridge: {
          dispatch: async (command: string, payload: Record<string, unknown>) => {
            if (command !== 'session.create') return bridge.dispatch(command, payload)
            row = await boot(
              { spawnedBy: 'agent', agentControlled: true, agentStart: payload.agentStart },
              { prompt: payload.prePrompt }
            )
            return { syntheticId: row.syntheticId }
          },
          awaitMaterialization: async (syntheticId: string) => {
            await inFirstTurn(row!)
            rekey(row!)
            return { syntheticId, sessionId: row!.nativeId, folder: repo }
          }
        }
      }
    )
    return { reply, row: row! }
  }

  const record = async (id: string): Promise<MissionV4> => {
    const read = await readMissionRecord(repo, id)
    if (!read.ok) throw new Error(read.error)
    return read.record
  }
  const card = async (slug: string): Promise<RoadmapCard> => {
    const { roadmapDir } = await resolveRoadmap(repo)
    return parseCard(await fs.readFile(path.join(roadmapDir, `${slug}.md`), 'utf8'), slug)
  }
  async function newMission(steps = 1): Promise<string> {
    const r = await ok(main, 'mission_create', {
      folder: repo,
      title: `Export the report ${++synthetic}`,
      doneWhen: 'The CSV export is merged and a spreadsheet opens it',
      sessionId: LEADER,
      steps: Array.from({ length: steps }, (_, i) => ({
        title: `Add exporter number ${'ABCD'[i]}`,
        criteria: [{ text: 'The exporter writes valid CSV' }]
      }))
    })
    return r.body.id as string
  }
  async function newCard(title: string): Promise<string> {
    const r = await ok(main, 'create_card', {
      folder: repo,
      title,
      kind: 'feature',
      body: `${title}.`,
      provider: P
    })
    return r.body.slug as string
  }

  /** The step names the session by its address, as its worker, and nothing was reported as failed. */
  async function expectWorker(missionId: string, row: Row, stepId = 'stp-1'): Promise<void> {
    const address = `${P}:${row.nativeId}`
    await vi.waitFor(
      async () => {
        const step = (await record(missionId)).steps.find((s) => s.id === stepId)!
        expect(step.links).toContainEqual({ kind: 'session', ref: address })
        expect(step.card).toBeTruthy()
      },
      { timeout: 10_000 }
    )
    const m = await record(missionId)
    // One entry, whichever of the first call and the dispatch attached it.
    expect(m.sessions.filter((s) => s.id !== LEADER)).toMatchObject([
      { id: address, role: 'worked', to: null }
    ])
    expect(m.steps[0].links.filter((l) => l.kind === 'session')).toHaveLength(1)
    expect(notices).toEqual([])
  }

  beforeAll(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'step-client-ud-'))
    dir = await fs.mkdtemp(path.join(realTmpdir(), 'step-client-'))
    const pty = await import('../src/main/pty')
    pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
    await registerMcpServer(() => null, {
      bridge: bridge as never,
      confirm: createConfirmCore({
        send: () => true,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        now: () => Date.now()
      })
    })
    await connectMain()
    registerRoadmapHandlers(() => null)
    const send = (channel: string, event: unknown): void => {
      const { folder, path: removed } = event as { folder?: string; path?: string }
      if (channel === 'roadmap:drainEvent' && ofThisTest(folder!)) {
        drained.push(event as (typeof drained)[number])
      }
      if (channel === 'folders:removed' && ofThisTest(removed!)) gone.push(removed!)
    }
    registerManifestDrain(
      bridge as never,
      () => ({ isDestroyed: () => false, webContents: { send } }) as never
    )
    await loadExperimentalClients(async () => [P], {})
    port = createServerPort({ ...realServerPortDeps(), log: quiet, killGraceMs: 200 })
    const base = createServerShapedAdapter({ dir })
    undo = registerFactoryForTests(P, {
      make: () => ({
        ...base,
        launch: async (req: LaunchRequest) => {
          if (refusal) throw new Error(refusal)
          asked.push(req)
          if (ownServer) req.mcp?.leftOut?.()
          const launched = await base.launch(req)
          if (lost) {
            const ref = { harnuSessionId: req.harnuSessionId, nativeId: launched.nativeId }
            const gone = { type: 'provider.error', kind: 'disconnected' } as const
            routeAdapterEvent(P, { ...gone, ref, at: Date.now() })
          }
          return launched
        },
        resume: async (req: LaunchRequest & { nativeId: string }) => (
          asked.push(req),
          base.resume!(req)
        ),
        fork: async (req: LaunchRequest & { fromNativeId: string }) => (
          asked.push(req),
          base.launch(req)
        )
      }),
      defaults: { ...SERVER_SHAPED_MANIFEST, mcpRegistration: 'launch' }
    })
    await startAdapterRouter([P], {
      dataDir: '',
      log: quiet,
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: port
    })
  }, 30_000)

  beforeEach(async () => {
    repo = await fs.mkdtemp(path.join(dir, 'repo-'))
    await fs.mkdir(path.join(repo, '.git'))
    rows = []
    notices = []
    refusal = ''
    ownServer = false
    lost = false
    gate = null
    drained.splice(0)
    gone.splice(0)
    tickets.splice(0)
  })
  afterEach(async () => {
    for (const p of h.spawned.splice(0)) p.exit({ exitCode: 0 })
    for (const c of clients.splice(0)) await c.close().catch(() => {})
  })
  afterAll(async () => {
    setDrainPoke(null)
    await main?.close().catch(() => {})
    ;(await import('../src/main/pty')).stopHibernationSweep()
    port.stopAllNow()
    await closeMcpServer()
    undo()
    resetExperimentalClientsForTests()
    resetAdapterRouterForTests()
    resetScopedSessionsForTest()
    for (const d of [dir, h.userDataDir])
      await fs.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  it('create_session gives the caller the reason the client refused, and starts and binds nothing', async () => {
    const id = await newMission()
    const pty = await import('../src/main/pty')
    const failures = new Map<string, string>()
    pty.onSpawnFailures({
      failed: (key, why) => void failures.set(key, why),
      unconfirmed: () => {}
    })
    refusal = 'Codex does not trust /work/acme yet: run "codex" once there'
    const key = 'synthetic-00000000-0000-4000-8000-0000000refus'
    const reply = await handler(
      'create_session',
      { provider: P, prePrompt: 'go', missionId: id, stepId: 'stp-1' },
      {
        bridge: {
          dispatch: async () => {
            await boot({ spawnedBy: 'agent', agentControlled: true }, {}, key).catch(() => {})
            return { syntheticId: key }
          },
          awaitMaterialization: async () => null,
          materializationFailure: (k: string) => failures.get(k)
        }
      }
    )
    expect(reply.text).toContain(refusal)
    expect(reply.text).not.toContain('SPAWN_NOT_MATERIALIZED')
    expect(h.spawned).toHaveLength(0)
    expect((await record(id)).sessions.map((s) => s.id)).toEqual([LEADER])
    expect((await record(id)).steps[0]!.links).toEqual([])

    // The step's note went with it: the next session an agent starts there gets no verbs.
    refusal = ''
    expect((await boot({ spawnedBy: 'agent' })).mcp).toBeUndefined()
  })

  /** What a worker does in its first turn, and what it is refused. */
  async function firstTurn(row: Row, missionId: string): Promise<void> {
    expect(row.mcp, 'the session was given no Harnu server').toBeDefined()
    const c = await connect(row.mcp!)
    const { tools } = await c.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([...SCOPED_VERBS.worker].sort())
    await ok(c, 'mission_get', { folder: repo, missionId })
    await ok(c, 'mission_log', { folder: repo, missionId, note: 'Started on the step' })
    const claim = await ok(c, 'mission_settle_ac', {
      folder: repo,
      missionId,
      stepId: 'stp-1',
      criterionId: 'ac-1',
      evidence: 'Ran the export on the sample file and opened the CSV'
    })
    // It built the step, so what it says of it is a claim.
    expect(claim.body.outcome).toBe('claimed')
  }

  it('create_session with a step: its verbs in the first turn, then its card and its worker', async () => {
    const id = await newMission()
    const { reply, row } = await createSession({ missionId: id, stepId: 'stp-1' }, (r) =>
      firstTurn(r, id)
    )
    expect(reply.isError, reply.text).toBe(false)
    expect(reply.body.bindError).toBeUndefined()
    expect(reply.body.worker).toMatchObject({ sessionId: `${P}:${row.nativeId}`, stepId: 'stp-1' })
    await expectWorker(id, row)
  })

  it('create_session with a step, and no call before it is bound', async () => {
    const id = await newMission()
    const { reply, row } = await createSession({ missionId: id, stepId: 'stp-1' })
    expect(reply.body.bindError).toBeUndefined()
    expect(reply.body.verbsError).toBeUndefined()
    await expectWorker(id, row)
  })

  describe('it runs without the step’s verbs (review of #759, notes 17 and 23)', () => {
    const readLog = async (id: string): Promise<string> => {
      const read = await readMissionRecord(repo, id)
      if (!read.ok) throw new Error(read.error)
      return read.log
    }
    /** It is the step's worker like any other, still runs, and the Log and one notice say what it lacks. */
    async function expectTold(id: string, row: Row): Promise<void> {
      await vi.waitFor(() => expect(notices).toHaveLength(1), { timeout: 10_000 })
      expect(notices[0]).toMatchObject({ kind: 'warning', folderPath: repo })
      expect(`${notices[0].title} ${notices[0].description}`).toMatch(/without Harnu.s verbs/)
      const log = await readLog(id)
      const surprise = log.slice(log.indexOf('· surprise'))
      expect(surprise).toContain('NO_STEP_VERBS')
      expect(surprise).not.toContain('could not attach')
      expect(surprise).not.toContain(row.nativeId)
      expect((await record(id)).sessions).toContainEqual(
        expect.objectContaining({ id: `${P}:${row.nativeId}`, role: 'worked', to: null })
      )
      expect((await import('../src/main/pty')).liveSessionKeys().has(row.nativeId)).toBe(true)
    }

    it('create_session says so in its answer', async () => {
      const id = await newMission()
      ownServer = true
      const { reply, row } = await createSession({ missionId: id, stepId: 'stp-1' })
      expect(reply.isError, reply.text).toBe(false)
      expect(reply.body).toMatchObject({ ok: true, worker: { stepId: 'stp-1' } })
      expect(reply.body.bindError).toBeUndefined()
      expect(reply.body.verbsError).toMatch(/^NO_STEP_VERBS: /)
      // Nor the messages sent to it (T545 F10).
      const { launchedWithMessageTool } = await import('../src/main/pty')
      expect(launchedWithMessageTool(row.syntheticId)).toBe(false)
      await expectTold(id, row)
    })

    /** The agent that started it, the notice and the mission Log give one reason. */
    async function expectOneReason(id: string, why: RegExp, verbsError?: unknown): Promise<void> {
      await vi.waitFor(() => expect(notices).toHaveLength(1), { timeout: 10_000 })
      const reason = String(notices[0].description)
      expect(reason).toMatch(/^NO_STEP_VERBS: /)
      expect(reason).toMatch(why)
      expect(reason).toMatch(/To give it the verbs, the operator (.+ and )?restarts the session\.$/)
      expect(CAUSES.filter(([, , text]) => text.test(reason))).toHaveLength(1)
      if (verbsError !== undefined) expect(verbsError).toBe(reason)
      await vi.waitFor(async () => expect(await readLog(id)).toContain(reason))
    }
    const setTo = async (channel: string, on: boolean): Promise<void> =>
      void (await h.handlers.get(channel)!({}, on))
    const block = (on: boolean) => async (): Promise<void> => {
      const addedAt = new Date(0).toISOString()
      if (on) await addUserProject({ path: repo, alias: 'repo', addedAt, worktrees: [] })
      await setUserProjectAgentDenied(repo, on)
    }
    /** What leaves it without them, how it is put right, and what only its own text says. */
    const CAUSES: Array<[string, { cause(): Promise<void>; undo(): Promise<void> }, RegExp]> = [
      [
        'the switch is off',
        {
          cause: () => setTo('mcp:autoRegister:set', false),
          undo: () => setTo('mcp:autoRegister:set', true)
        },
        /"Auto-register in new sessions" is off in Settings → Control server/
      ],
      [
        'the control server is off',
        {
          cause: () => setTo('mcp:setEnabled', false),
          undo: async () => {
            await setTo('mcp:setEnabled', true)
            await connectMain()
          }
        },
        /control server was not running/
      ],
      [
        'its folder is blocked',
        { cause: block(true), undo: block(false) },
        /its folder, or one above it, is blocked for agents/
      ],
      [
        'its client left the server out',
        { cause: async () => void (ownServer = true), undo: async () => {} },
        /MCP server named harnu/
      ],
      [
        'the connection to its client was lost as it started',
        { cause: async () => void (lost = true), undo: async () => {} },
        /lost its connection to it/
      ]
    ]
    describe.each(CAUSES)('%s', (_, { cause, undo }, why) => {
      it('create_session, the notice and the Log say so', async () => {
        const id = await newMission()
        await cause()
        try {
          const { reply } = await createSession({ missionId: id, stepId: 'stp-1' })
          expect(reply.body).toMatchObject({ ok: true, worker: { stepId: 'stp-1' } })
          await expectOneReason(id, why, reply.body.verbsError)
        } finally {
          await undo()
        }
      })

      it('so do the notice and the Log of a card', async () => {
        const id = await newMission()
        const slug = await newCard('Add the CSV exporter')
        await stampCardForStep(repo, { slug, missionId: id, stepId: 'stp-1' })
        const plan = (await h.handlers.get('roadmap:planDispatch')!(
          {},
          { folder: repo, slug, labels: LABELS }
        )) as { prompt: string }
        await cause()
        try {
          const row = await boot({ spawnedBy: 'agent' }, { prompt: plan.prompt })
          const bound = { folder: repo, slug, sessionId: row.syntheticId }
          await h.handlers.get('roadmap:bindSession')!({}, bound)
          rekey(row)
          await expectOneReason(id, why)
        } finally {
          await undo()
        }
      })
    })

    it('a session with no step has nothing to miss', async () => {
      ownServer = true
      const { reply } = await createSession({})
      expect(reply.body).toMatchObject({ ok: true })
      expect(reply.body.verbsError).toBeUndefined()
      expect(notices).toEqual([])
    })

    it('the board’s Dispatch, which answers before the session starts', async () => {
      const id = await newMission()
      const slug = await newCard('Add the CSV exporter')
      await stampCardForStep(repo, { slug, missionId: id, stepId: 'stp-1' })
      const plan = (await h.handlers.get('roadmap:planDispatch')!(
        {},
        { folder: repo, slug, labels: LABELS }
      )) as { prompt: string }
      ownServer = true
      const row = await boot({ spawnedBy: 'agent' }, { prompt: plan.prompt })
      await h.handlers.get('roadmap:bindSession')!(
        {},
        { folder: repo, slug, sessionId: row.syntheticId }
      )
      rekey(row)
      await expectTold(id, row)
      expect(String(notices[0].title)).toContain(slug)
    })
  })

  it('a verifier settles the step it did not build', async () => {
    const id = await newMission()
    const { reply, row } = await createSession(
      { missionId: id, stepId: 'stp-1', role: 'verifier' },
      async (r) => {
        const c = await connect(r.mcp!)
        const done = await ok(c, 'mission_settle_ac', {
          folder: repo,
          missionId: id,
          stepId: 'stp-1',
          criterionId: 'ac-1',
          evidence: 'Ran the export and opened the CSV'
        })
        expect(done.body.outcome).toBe('settled')
      }
    )
    expect(reply.isError, reply.text).toBe(false)
    const m = await record(id)
    expect(m.steps[0].links.some((l) => l.kind === 'session')).toBe(false)
    expect(m.sessions.find((s) => s.id === `${P}:${row.nativeId}`)).toMatchObject({ to: null })
  })

  describe('one card starts one session', () => {
    /** The window that holds a card, and what it hears of itself. */
    function newWindow(id: number): {
      event: { sender: unknown }
      emit: (name: string) => void
    } {
      const on = new Map<string, () => void>()
      const listen = (name: string, fn: () => void): void => void on.set(name, fn)
      return {
        event: { sender: { id, on: listen, once: listen } },
        emit: (name) => on.get(name)?.()
      }
    }
    const ipc = async (channel: string, args: unknown, event: unknown = {}): Promise<unknown> =>
      h.handlers.get(channel)!(event, args)
    const hold = (slug: string, event = newWindow(1).event, folder = repo): Promise<unknown> =>
      ipc('roadmap:holdCard', { folder, slug }, event)
    const letGo = (held: unknown): Promise<unknown> =>
      ipc('roadmap:letGoCard', { hold: (held as { hold: string }).hold })
    const plan = (slug: string): Promise<unknown> =>
      ipc('roadmap:planDispatch', { folder: repo, slug, labels: LABELS })
    const starting = { ok: false, code: 'card-starting' }
    const stamp = async (slug: string): Promise<Reply> => {
      await ok(main, 'move_card', { folder: repo, slug, to: 'ready' })
      return handler('submit_manifest', { cards: [{ slug }] })
    }
    /** The end of a drain pass. */
    const passed = (): Promise<(typeof drained)[number]> =>
      vi.waitFor(
        () => {
          const end = drained.find((e) => !e.active)
          if (!end) throw new Error('the drain has not ended')
          return end
        },
        { timeout: 15_000 }
      )

    it('while the board starts it, the board and a manifest are refused, and nothing is stamped', async () => {
      const slug = await newCard('Add the CSV exporter')
      const held = await hold(slug)
      expect(held).toMatchObject({ ok: true })
      expect(await plan(slug)).toEqual(starting)
      expect(await hold(slug, newWindow(2).event)).toEqual(starting)
      const r = await stamp(slug)
      expect(r.isError).toBe(true)
      expect(r.text).toBe(
        `CARD_STARTING: card "${slug}" is starting a session now. Read the card again in a moment, then decide. (nothing in this manifest was stamped.)`
      )
      expect((await card(slug)).approved).toBeUndefined()
      await letGo(held)
      expect(await hold(slug)).toMatchObject({ ok: true })
    })

    it('while the board starts it, the drain starts nothing and says why', async () => {
      const slug = await newCard('Add the CSV exporter')
      const other = await newCard('Add the PDF exporter')
      expect((await stamp(slug)).isError).toBe(false)
      expect((await stamp(other)).isError).toBe(false)
      expect(await hold(slug)).toMatchObject({ ok: true })
      pokeManifestDrain(repo)
      expect((await passed()).failedCards).toEqual([
        { slug, reason: `CARD_STARTING: card "${slug}" is starting a session now` }
      ])
      // The other card of the manifest goes on.
      expect(rows).toHaveLength(1)
      expect((await card(other)).session).toBeTruthy()
    })

    it('while the drain starts it, the board is refused; once it is bound, too', async () => {
      const slug = await newCard('Add the CSV exporter')
      let open = (): void => {}
      gate = new Promise<void>((resolve) => (open = resolve))
      await stamp(slug)
      pokeManifestDrain(repo)
      await vi.waitFor(async () => expect(await plan(slug)).toEqual(starting), { timeout: 15_000 })
      expect(await hold(slug)).toEqual(starting)
      open()
      await vi.waitFor(async () => expect((await card(slug)).session).toBeTruthy(), {
        timeout: 15_000
      })
      await passed()
      expect(await hold(slug)).toEqual({ ok: false, code: 'card-bound' })
      expect(rows).toHaveLength(1)
    })

    it('a refused launch in the drain lets the card go', async () => {
      const slug = await newCard('Add the CSV exporter')
      refusal = 'Codex would save this folder as trusted'
      await stamp(slug)
      pokeManifestDrain(repo)
      expect((await passed()).failedCards).toEqual([{ slug, reason: refusal }])
      expect((await card(slug)).status).toBe('ready')
      expect(await hold(slug)).toMatchObject({ ok: true })
    })

    it('a card its client refused waits for a new manifest: other board writes do not try it again', async () => {
      const slug = await newCard('Add the CSV exporter')
      const ends = (): typeof drained => drained.filter((e) => !e.active)
      refusal = 'Codex would save this folder as trusted'
      await stamp(slug)
      pokeManifestDrain(repo)
      await passed()
      refusal = ''
      pokeManifestDrain(repo)
      await new Promise((r) => setTimeout(r, 1500))
      expect(ends()).toHaveLength(1)
      expect(rows).toHaveLength(0)
      expect((await stamp(slug)).isError).toBe(false)
      await vi.waitFor(async () => expect((await card(slug)).session).toBeTruthy(), {
        timeout: 15_000
      })
    })

    it('a launch the window never answered is tried again', async () => {
      const slug = await newCard('Add the CSV exporter')
      gate = Promise.reject(new Error('renderer-reload'))
      gate.catch(() => {})
      await stamp(slug)
      pokeManifestDrain(repo)
      expect((await passed()).failedCards).toEqual([{ slug, reason: 'renderer-reload' }])
      gate = null
      pokeManifestDrain(repo)
      await vi.waitFor(async () => expect((await card(slug)).session).toBeTruthy(), {
        timeout: 15_000
      })
    })

    it.each(['destroyed', 'render-process-gone', 'renderer:ready'])(
      'a window that goes (%s) lets its cards go, and no other window’s',
      async (how) => {
        const slug = await newCard('Add the CSV exporter')
        const other = await newCard('Add the PDF exporter')
        const w = newWindow(31)
        const old = await hold(slug, w.event)
        expect(await hold(other, newWindow(32).event)).toMatchObject({ ok: true })
        if (how === 'renderer:ready') h.listeners.get(how)!(w.event)
        else w.emit(how)
        const held = await hold(slug)
        expect(held).toMatchObject({ ok: true })
        expect(await hold(other)).toEqual(starting)
        // The old holder's late answer does not take the new one's hold.
        await letGo(old)
        expect(await hold(slug)).toEqual(starting)
      }
    )

    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args], {
        cwd: repo,
        encoding: 'utf8'
      })
    /** Makes the folder of the test a real repository. */
    async function realRepo(): Promise<void> {
      await fs.rm(path.join(repo, '.git'), { recursive: true })
      git('init', '-q', '-b', 'main')
      git('commit', '-q', '--allow-empty', '-m', 'first')
    }

    it('the worktree of a refused card leaves the disk and the list of folders', async () => {
      await realRepo()
      const slug = await newCard('Add the CSV exporter')
      await ok(main, 'update_card', { folder: repo, slug, set: { substrate: 'worktree' } })
      const listed = async (): Promise<string[]> =>
        (await readUserProjects()).projects.map((p) => p.path).filter((p) => p.includes(slug))
      let cut: string[] = []
      gate = {
        then: (go: (v: unknown) => void) => void listed().then((l) => go((cut = l)))
      } as unknown as Promise<unknown>
      refusal = 'Codex would save this folder as trusted'
      await stamp(slug)
      pokeManifestDrain(repo)
      expect((await passed()).failedCards).toEqual([{ slug, reason: refusal }])
      expect(cut).toHaveLength(1)
      expect(git('worktree', 'list', '--porcelain')).not.toContain(slug)
      expect(await listed()).toEqual([])
      expect(gone).toEqual(cut)
    })

    it('one card, whichever worktree of the repo names it', async () => {
      await realRepo()
      const slug = await newCard('Add the CSV exporter')
      const worktree = `${repo}-wt`
      git('worktree', 'add', '-q', worktree)
      expect(await hold(slug)).toMatchObject({ ok: true })
      expect(await hold(slug, newWindow(1).event, worktree)).toEqual(starting)
      expect(await hold('no-such-card')).toEqual({ ok: false, code: 'not-found' })
    })
  })

  it('submit_manifest with a step', async () => {
    const id = await newMission()
    const slug = await newCard('Add the CSV exporter')
    await ok(main, 'move_card', { folder: repo, slug, to: 'ready' })
    const r = await handler('submit_manifest', {
      cards: [{ slug, missionId: id, stepId: 'stp-1' }]
    })
    expect(r.isError, r.text).toBe(false)
    pokeManifestDrain(repo)
    await vi.waitFor(() => expect(rows).toHaveLength(1), { timeout: 15_000 })
    await firstTurn(rows[0], id)
    rekey(rows[0])
    await expectWorker(id, rows[0])
    // The card names the session as its row does, like any other client's card.
    await vi.waitFor(async () => expect((await card(slug)).session).toBe(rows[0].nativeId))
  })

  it('the board’s Dispatch on a step card', async () => {
    const id = await newMission()
    const slug = await newCard('Add the CSV exporter')
    expect(await stampCardForStep(repo, { slug, missionId: id, stepId: 'stp-1' })).toMatchObject({
      ok: true
    })
    const plan = (await h.handlers.get('roadmap:planDispatch')!(
      {},
      { folder: repo, slug, labels: LABELS }
    )) as { ok: boolean; prompt: string }
    expect(plan.ok, JSON.stringify(plan)).toBe(true)
    const row = await boot({ spawnedBy: 'agent' }, { prompt: plan.prompt })
    const bound = (await h.handlers.get('roadmap:bindSession')!(
      {},
      { folder: repo, slug, sessionId: row.syntheticId }
    )) as { ok: boolean }
    expect(bound.ok, JSON.stringify(bound)).toBe(true)
    await firstTurn(row, id)
    rekey(row)
    await expectWorker(id, row)
  })

  describe('a model answers only in the one start Harnu makes for an agent (T545 stp-11)', () => {
    const KEY = 'synthetic-00000000-0000-4000-8000-00000start00'
    const agents = { spawnedBy: 'agent', agentControlled: true }
    type Launch = Record<string, unknown>
    /** `create_session` whose window starts what the test says, with what main sent. */
    const ask = (
      starts: (sent: Launch) => Promise<unknown>,
      then: () => Promise<unknown> = async () => null
    ): Promise<Reply> =>
      handler(
        'create_session',
        { provider: P, prePrompt: 'go' },
        {
          bridge: {
            dispatch: async (_: string, sent: Launch) => {
              await starts(sent)
              return { syntheticId: KEY }
            },
            awaitMaterialization: then,
            materializationFailure: () => 'it did not start'
          }
        }
      )
    const last = (): unknown => {
      const { unattended, askedByAgent } = asked.at(-1)!
      return unattended ? 'a model' : askedByAgent ? 'the operator, for an agent' : 'the operator'
    }
    const ends = (): void => h.spawned.at(-1)!.exit({ exitCode: 0 })

    it('who each start and each opening counts as', async () => {
      const { row } = await createSession({})
      const whose: Record<string, unknown> = { create_session: last() }
      ends()
      const id = await newMission()
      await createSession({ missionId: id, stepId: 'stp-1' })
      whose['create_session for a step'] = last()
      ends()
      const slug = await newCard('Add the CSV exporter')
      await ok(main, 'move_card', { folder: repo, slug, to: 'ready' })
      rows = []
      await handler('submit_manifest', { cards: [{ slug }] })
      pokeManifestDrain(repo)
      await vi.waitFor(() => expect(rows).toHaveLength(1), { timeout: 15_000 })
      whose['a card of a manifest'] = last()
      ends()

      const resumeNativeId = row.nativeId
      const clicks: Array<[string, Launch, Launch]> = [
        ['New session', { spawnedBy: 'operator' }, {}],
        ['the board’s Dispatch', { spawnedBy: 'agent' }, { prompt: 'go' }],
        ['a click on an agent’s row that never started', agents, { prompt: 'go' }],
        ['Retry on it', agents, { prompt: 'go' }],
        ['a fork', { spawnedBy: 'operator' }, { forkFromNativeId: resumeNativeId }],
        ['a click on its row', { ...agents, wakeGesture: 'select' }, { resumeNativeId }],
        ['a restart', { ...agents, wakeGesture: 'restart' }, { resumeNativeId }],
        [
          'a walk, a comment, a button of a page',
          { ...agents, wakeGesture: 'peer-message' },
          { resumeNativeId }
        ],
        ['one read from disk', { spawnedBy: 'operator' }, { resumeNativeId }]
      ]
      for (const [name, over, agent] of clicks) {
        await boot(over, agent)
        whose[name] = last()
        ends()
      }
      expect(whose).toEqual({
        create_session: 'a model',
        'create_session for a step': 'a model',
        'a card of a manifest': 'a model',
        'New session': 'the operator',
        'the board’s Dispatch': 'the operator, for an agent',
        'a click on an agent’s row that never started': 'the operator, for an agent',
        'Retry on it': 'the operator, for an agent',
        'a fork': 'the operator',
        'a click on its row': 'the operator',
        'a restart': 'the operator',
        'a walk, a comment, a button of a page': 'the operator',
        'one read from disk': 'the operator'
      })
      expect(openAgentStarts()).toBe(0)
    })

    it('a start that fails has used it up: started again, the operator answers', async () => {
      refusal = 'Codex does not trust this folder yet'
      let ticket: unknown
      const again = async (): Promise<unknown> => {
        await boot({ ...agents, agentStart: ticket }, { prompt: 'go' }, KEY)
        return last()
      }
      let retried: unknown
      await ask(
        async ({ agentStart }) => {
          ticket = agentStart
          await expect(boot({ ...agents, agentStart }, { prompt: 'go' }, KEY)).rejects.toThrow(
            refusal
          )
        },
        // The request is still open here: the operator trusts the folder and starts it again.
        async () => {
          refusal = ''
          retried = await again()
          return null
        }
      )
      expect(typeof ticket).toBe('string')
      expect(retried).toBe('the operator, for an agent')
      ends()
      expect(await again()).toBe('the operator, for an agent')
    })

    it.each(['answered', 'given up'])('is gone once the request is %s', async (how) => {
      let ticket: unknown
      const starts = async ({ agentStart }: Launch): Promise<void> => {
        ticket = agentStart
        if (how === 'given up') throw new Error('TIMEOUT')
      }
      await ask(starts).catch(() => {})
      expect(typeof ticket).toBe('string')
      expect(openAgentStarts()).toBe(0)
      await boot({ ...agents, agentStart: ticket }, { prompt: 'go' })
      expect(last()).toBe('the operator, for an agent')
    })

    it('a card’s is gone too, when it started and when its client refused', async () => {
      for (const why of ['', 'Codex does not trust this folder yet']) {
        refusal = why
        const before = tickets.length
        const slug = await newCard(`Add the exporter${why ? ' again' : ''}`)
        await ok(main, 'move_card', { folder: repo, slug, to: 'ready' })
        await handler('submit_manifest', { cards: [{ slug }] })
        pokeManifestDrain(repo)
        await vi.waitFor(() => expect(tickets.length).toBe(before + 1), { timeout: 15_000 })
        await vi.waitFor(() => expect(openAgentStarts()).toBe(0))
        refusal = ''
        await boot({ spawnedBy: 'agent', agentStart: tickets.at(-1) }, { prompt: 'go' })
        expect(last()).toBe('the operator, for an agent')
      }
    })

    it('two starts at the same time each have their own, and neither gives the operator one', async () => {
      const mine = { provider: P, folder: repo, prompt: 'mine' }
      const [a, b] = [openAgentStart(mine), openAgentStart({ ...mine, prompt: 'other' })]
      const who: unknown[] = []
      for (const [over, prompt] of [
        [{ spawnedBy: 'operator' }, undefined],
        [{ ...agents, agentStart: b.ticket }, 'other'],
        [{ ...agents, agentStart: b.ticket }, 'other'],
        [{ ...agents, agentStart: a.ticket }, 'mine']
      ] as const) {
        await boot(over, prompt ? { prompt } : {})
        who.push(last())
      }
      expect(who).toEqual(['the operator', 'a model', 'the operator, for an agent', 'a model'])
    })

    it('a start without the ticket has none, also while the same request is open', async () => {
      const request = openAgentStart({ provider: P, folder: repo, prompt: 'go' })
      for (const agentStart of [undefined, '', 'made-up']) {
        await boot({ ...agents, agentStart }, { prompt: 'go' })
        expect(last(), String(agentStart)).toBe('the operator, for an agent')
        ends()
      }
      // And it did not use up the one of the request.
      await boot({ ...agents, agentStart: request.ticket }, { prompt: 'go' })
      expect(last()).toBe('a model')
    })

    it('covers only what the agent asked for, and only a new session', async () => {
      const asks = { provider: P, folder: repo, prompt: 'go' }
      const start = async (over: Launch, agent: Launch): Promise<unknown> => {
        const { ticket } = openAgentStart(asks)
        await boot({ ...agents, agentStart: ticket, ...over }, { prompt: 'go', ...agent })
        expect(openAgentStarts(), 'spent, whatever came of it').toBe(0)
        const who = last()
        ends()
        return who
      }
      expect(await start({}, { prompt: ' go\n' })).toBe('a model')
      expect(await start({}, { prompt: 'something else' })).toBe('the operator, for an agent')
      expect(await start({ cwd: dir }, {})).toBe('the operator, for an agent')
      expect(await start({}, { resumeNativeId: 'thr-1' })).toBe('the operator')
      expect(await start({}, { forkFromNativeId: 'thr-1' })).toBe('the operator')
      expect(takeAgentStart(openAgentStart(asks).ticket, { ...asks, provider: 'other' })).toBe(
        false
      )
      expect(takeAgentStart('made-up', asks)).toBe(false)
      expect(takeAgentStart(undefined, asks)).toBe(false)
    })
  })

  describe('the credential of a step', () => {
    const start = async (): Promise<{ id: string; row: Row }> => {
      const id = await newMission(2)
      const { row } = await createSession({ missionId: id, stepId: 'stp-1' })
      return { id, row }
    }
    const refused = async (p: Promise<unknown>): Promise<boolean> =>
      p.then(
        () => false,
        () => true
      )

    it('reaches no other verb, step, mission or folder', async () => {
      const { id, row } = await start()
      const other = await newMission()
      const c = await connect(row.mcp!)
      const said = async (name: string, args: Record<string, unknown>): Promise<string> =>
        call(c, name, args).then(
          (r) => r.text,
          (e: Error) => e.message
        )
      expect(await said('create_session', { folder: repo })).toMatch(/not found|SCOPE_VERB/)
      expect(await said('get_fleet', {})).toMatch(/not found|SCOPE_VERB/)
      const note = { folder: repo, note: 'x' }
      expect(await said('mission_log', { ...note, missionId: id, stepId: 'stp-2' })).toMatch(
        /^SCOPE_STEP/
      )
      expect(await said('mission_log', { ...note, missionId: other })).toMatch(/^SCOPE_MISSION/)
      expect(await said('mission_get', { folder: dir, missionId: id })).toMatch(/^SCOPE_FOLDER/)
      // Naming another session changes nothing: who calls is in the credential.
      await ok(c, 'mission_log', { ...note, missionId: id, sessionId: LEADER })
    })

    it('ends with the session, also on an open connection', async () => {
      const { id, row } = await start()
      const c = await connect(row.mcp!)
      await ok(c, 'mission_get', { folder: repo, missionId: id })
      row.process.exit({ exitCode: 0 })
      expect(await refused(c.listTools())).toBe(true)
      expect(await refused(connect(row.mcp!))).toBe(true)
    })

    it('is in no file of Harnu and not in the environment of its terminal', async () => {
      const { row } = await start()
      const token = row.mcp!.headers.Authorization.replace(/^Bearer /, '')
      expect(token.length).toBeGreaterThan(20)
      expect(JSON.stringify(row.process.env)).not.toContain(token)
      for (const f of await fs.readdir(h.userDataDir, { recursive: true, withFileTypes: true })) {
        if (!f.isFile()) continue
        const text = await fs.readFile(path.join(f.parentPath, f.name), 'utf8')
        expect(text.includes(token), f.name).toBe(false)
      }
    })

    it('comes with the line that says what the session is, and never the one about draft cards', async () => {
      const { id, row } = await start()
      expect(row.mcp!.instructions).toContain(`the worker of step stp-1 of mission ${id}`)
      expect(row.mcp!.instructions).not.toMatch(/draft/i)
    })

    it('comes back when the session is opened again, by the operator and after Harnu restarted', async () => {
      const { id, row } = await start()
      row.process.exit({ exitCode: 0 })
      await configureScopedSessionStore(h.userDataDir)
      resetScopedSessionsForTest()
      await configureScopedSessionStore(h.userDataDir)
      const again = await boot({}, { resumeNativeId: row.nativeId }, row.nativeId)
      expect(again.mcp!.headers.Authorization).not.toBe(row.mcp!.headers.Authorization)
      const c = await connect(again.mcp!)
      const { tools } = await c.listTools()
      expect(tools.map((t) => t.name).sort()).toEqual([...SCOPED_VERBS.worker].sort())
      await ok(c, 'mission_get', { folder: repo, missionId: id })
    })

    it('stays with a session of an automation’s run, which gets nothing more', async () => {
      const id = await newMission()
      const { row } = await createSession({ missionId: id, stepId: 'stp-1' })
      row.process.exit({ exitCode: 0 })
      await noteRunSpawnedSession(`${P}:${row.nativeId}`)
      const again = await boot({}, { resumeNativeId: row.nativeId }, row.nativeId)
      const { tools } = await (await connect(again.mcp!)).listTools()
      expect(tools).toHaveLength(SCOPED_VERBS.worker.length)
    })

    it('is for that session alone: not a copy, a read-only one, or the next one an agent starts', async () => {
      const { row } = await start()
      row.process.exit({ exitCode: 0 })
      const readOnly = await boot({ readOnly: true }, { resumeNativeId: row.nativeId })
      expect(readOnly.mcp).toBeUndefined()
      const next = await boot({ spawnedBy: 'agent', agentControlled: true }, { prompt: 'go' })
      expect(next.mcp).toBeUndefined()
      // A copy the operator makes is a session of the operator's.
      const copy = await boot({}, { forkFromNativeId: row.nativeId })
      const { tools } = await (await connect(copy.mcp!)).listTools()
      expect(tools.length).toBeGreaterThan(SCOPED_VERBS.worker.length)
    })
  })
})
