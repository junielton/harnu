/**
 * Automations P6 S-4 (AC-16..AC-18): the worker verbs and the credential a worker's session holds.
 *
 * Driven through the real handlers and, where the gate matters, the real `handleToolCall` pipeline,
 * over a real job engine and job store. The spawn side is the real `pty:create` (Electron and
 * `node-pty` are fakes, the harness of `pty-worker-session.test.ts`), so what is asserted about a
 * session's Harnu verbs is the argv it would have been started with.
 */
import { promises as fs, existsSync } from 'node:fs'
import * as path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realTmpdir } from '../helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawned: [] as Array<{ exit: (evt: { exitCode: number; signal?: number }) => void }>,
  argv: [] as string[][],
  userDataDir: '',
  denied: [] as string[],
  pinned: [] as string[],
  /** What the folder scan sees. */
  scanned: [] as Array<{ path: string; sessions: Array<Record<string, string>> }>,
  /** The folder's resolved boot config, for what a confirm discloses. */
  config: {} as Record<string, unknown>,
  /** The engine `workerEngine()` answers with: each test builds its own. */
  engine: null as unknown,
  adopted: [] as string[]
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return []
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))

vi.mock('node-pty', () => ({
  spawn: (_file: string, args: string[]): unknown => {
    h.argv.push(args)
    const fake = {
      pid: 4000 + h.spawned.length,
      exit: (_evt: { exitCode: number; signal?: number }): void => {},
      onData: (): void => {},
      onExit: (fn: (evt: { exitCode: number; signal?: number }) => void): void => {
        fake.exit = fn
      },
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

vi.mock('../../src/main/automations/jobs-ipc', () => ({
  workerEngine: (): unknown => h.engine
}))
vi.mock('../../src/main/messaging', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendPeerMessage: async () => ({ ok: true, pid: 1, socket: 's', bytes: 5 })
}))
vi.mock('../../src/main/worktree-ipc', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  adoptExistingFolder: async (folder: string): Promise<unknown> => {
    h.adopted.push(folder)
    return { path: folder }
  }
}))
vi.mock('../../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
vi.mock('../../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeBootArgs: async (
    _cwd: string | undefined,
    base: string[]
  ): Promise<{ args: string[]; env: Record<string, string> }> => ({ args: [...base], env: {} }),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => h.config
}))
vi.mock('../../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => h.scanned
}))
vi.mock('../../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({
    projects: [
      ...h.pinned.map((p) => ({ path: p })),
      ...h.denied.map((p) => ({ path: p, agentDenied: true }))
    ]
  }),
  isPinnedFolder: async (folder: string): Promise<boolean> => h.pinned.includes(folder),
  getUserProjectAutoOrganize: async (): Promise<boolean> => false,
  getUserProjectOrchestratorDefault: async (): Promise<boolean> => false
}))
vi.mock('../../src/main/orchestrator-guard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isArmed: async (): Promise<boolean> => false,
  arm: async (): Promise<void> => {},
  shouldArmAtSpawn: (): boolean => false
}))
vi.mock('../../src/main/extensions/extensions-loader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModeContract: async (): Promise<string> => ''
}))
vi.mock('../../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

import {
  handleToolCall,
  callerOfScope,
  registerMcpServer,
  type McpCaller
} from '../../src/main/mcp/server'
import { writeMcpAsk, writeMcpEnabled } from '../../src/main/mcp/prefs'
import { writeMission } from '../../src/main/missions/write'
import { appendWorked } from '../../src/main/missions/sessions'
import { WIRED_TOOLS, type ToolHandlerCtx } from '../../src/main/mcp/tool-handlers'
import { planToolCall } from '../../src/main/mcp/plan-tool-call'
import {
  SCOPED_VERBS,
  mintScopedBearer,
  registerCardSpawn,
  registerPendingSpawn,
  scopeCallRefusal,
  scopedAllowedTools,
  verifyScopedBearer,
  type Scope
} from '../../src/main/mcp/scope'
import { MCP_TOOLS } from '../../src/main/mcp/tool-catalog'
import { createJob } from '../../src/main/automations/jobs-core'
import {
  createJobEngine,
  type JobEngine,
  type JobEngineDeps
} from '../../src/main/automations/jobs-shell'
import { createCardFile, readCard } from '../../src/main/roadmap-ipc'
import { openJobsStore } from '../../src/main/automations/jobs-store'
import { createWorkerStarter } from '../../src/main/automations/worker-start'
import {
  configureTickSessionStore,
  heldByMessagedTurn,
  noteRunSpawn,
  resetTickSessionsForTests,
  workerSessionOf
} from '../../src/main/automations/tick-sessions'
import { registerScheduler, stopSchedulerTicker } from '../../src/main/scheduler-shell'

const UUID = /^[0-9a-f-]{36}$/
const SID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const RUN_SID = '88888888-8888-4888-8888-888888888888'
const WORKER_SID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

let repo: string
let dir: string
let stopSweep: () => void = () => {}
/** What the scoped-credential provider was asked to mint, in order. */
const scopes: Scope[] = []
const engines: JobEngine[] = []

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-worker-verbs-ud-'))
  const pty = await import('../../src/main/pty')
  stopSweep = pty.stopHibernationSweep
  pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
  pty.setMcpArgsProvider(() => ['--mcp-config', '/full/harnu.mcp.json'])
  pty.setScopedMcpArgsProvider(async (scope) => {
    scopes.push(scope)
    return ['--mcp-config', `/scoped/${scope.role}.json`]
  })
  registerScheduler(() => null, {} as unknown as Parameters<typeof registerScheduler>[1])
})

afterAll(() => {
  stopSweep()
  stopSchedulerTicker()
})

beforeEach(async () => {
  resetTickSessionsForTests()
  h.denied = []
  h.adopted = []
  h.pinned = []
  h.scanned = []
  h.config = {}
  h.engine = null
  scopes.length = 0
  repo = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-worker-verbs-repo-'))
  dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-worker-verbs-jobs-'))
  await configureTickSessionStore(dir, { transcriptGone: async () => false })
})

afterEach(() => {
  for (const e of engines.splice(0)) e.dispose()
  // A PTY left alive would be reused by the next test that asks for the same row.
  for (const p of h.spawned.splice(0)) p.exit({ exitCode: 0 })
})

interface Options {
  window?: boolean
  startSession?: JobEngineDeps['startSession']
  ofBot?: JobEngineDeps['ofBot']
}

let ids = 0

/** A real engine over a real store; every effect on a session is a fake. */
async function engine(over: Options = {}): Promise<JobEngine> {
  const jobs = await openJobsStore(path.join(dir, 'workers.json'))
  let sessions = 0
  const e = createJobEngine({
    jobs,
    now: () => Date.now(),
    newId: () => `wk-${String(++ids).padStart(8, '0')}`,
    windowOpen: () => over.window ?? true,
    usageLimited: () => false,
    workingSessions: () => [],
    folderExists: (f) => existsSync(f),
    startSession:
      over.startSession ??
      (async () => ({ ok: true, sessionId: `00000000-0000-4000-8000-00000000000${++sessions}` })),
    deliverTurn: async () => true,
    sendMessage: async () => true,
    park: () => 'gone',
    processAlive: () => false,
    taskState: () => undefined,
    onScreen: () => false,
    transcriptSize: async () => null,
    readTranscript: async () => null,
    mayReadTranscript: async () => true,
    ...(over.ofBot ? { ofBot: over.ofBot } : {}),
    contextPercent: () => undefined,
    notify: () => {},
    schedule: () => {},
    log: () => {}
  })
  engines.push(e)
  h.engine = e
  return e
}

const def = (op: string): (typeof WIRED_TOOLS)[number] => {
  const found = WIRED_TOOLS.find((t) => t.op === op)
  if (!found) throw new Error(`no verb ${op}`)
  return found
}

function body(res: CallToolResult): Record<string, unknown> {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  try {
    return { ...(JSON.parse(first.text) as object), isError: res.isError === true }
  } catch {
    return { error: first.text, isError: res.isError === true }
  }
}

/** Through the real gate. */
const call = async (
  op: string,
  args: Record<string, unknown>,
  caller?: McpCaller
): Promise<Record<string, unknown>> => body(await handleToolCall(def(op), args, caller))

/** The handler alone, as the gate would call it. */
const run = async (
  op: string,
  args: Record<string, unknown>,
  ctx: Partial<ToolHandlerCtx> = {}
): Promise<Record<string, unknown>> =>
  body(
    await def(op).handler!(args, {
      folder: typeof args.folder === 'string' ? args.folder : repo,
      folders: [],
      denyFolders: [],
      ...ctx
    } as ToolHandlerCtx)
  )

/** The plan's verdict for one call in the default free mode, with nothing blocked. */
const verdictOf = (tool: string, input: Record<string, unknown>): string =>
  planToolCall({
    tool,
    input,
    policy: { serverEnabled: true, ask: false, denyFolders: [], knownRoots: [] },
    now: 0
  } as Parameters<typeof planToolCall>[0]).verdict

const workerCaller = (workerId: string, sessionId = WORKER_SID): McpCaller => ({
  kind: 'worker',
  scope: { role: 'job', workerId, folder: repo, sessionId }
})

const runCaller = (): McpCaller => ({
  kind: 'run',
  scope: { role: 'run', automationId: 'auto-1', folder: repo, sessionId: RUN_SID }
})

let pr = 100
/** A deal on a PR of its own. */
const deal = (over: Record<string, unknown> = {}): Record<string, unknown> => {
  const number = ++pr
  return {
    folder: repo,
    goal: `Get PR ${number} merged`,
    finish: { kind: 'pr', repo: 'org/repo', number },
    ...over
  }
}

async function createPty(opts: Record<string, unknown>): Promise<string[]> {
  const create = h.handlers.get('pty:create')
  if (!create) throw new Error('pty:create was not registered')
  await create({}, { cwd: repo, cols: 80, rows: 24, ...opts })
  return h.argv.at(-1)!
}

const mintedId = (argv: string[]): string => argv[argv.indexOf('--session-id') + 1]!

/** The argv of a resume of `sessionId`, after its process is gone. */
async function resume(sessionId: string): Promise<string[]> {
  for (const p of h.spawned.splice(0)) p.exit({ exitCode: 0 })
  return createPty({ kind: 'claude-resume', claudeSessionId: sessionId, sessionKey: sessionId })
}

let row = 0
/** An engine whose starts go all the way to `pty:create`, as the window would take them. */
async function engineThatSpawns(): Promise<JobEngine> {
  return engine({
    startSession: createWorkerStarter({
      dispatch: async (folder, prompt) => {
        const sessionKey = `synthetic-worker-${++row}`
        await createPty({
          cwd: folder,
          kind: 'claude-new',
          sessionKey,
          spawnedBy: 'agent',
          bootOverride: { prePrompt: prompt }
        })
        return { sessionId: sessionKey }
      },
      park: () => {},
      adopt: async () => {},
      timeoutMs: 5_000
    })
  })
}

describe('start_worker', () => {
  it('starts a worker on its PR with the default deal, and answers its id and state', async () => {
    const e = await engine()
    h.scanned = [{ path: repo, sessions: [{ sessionId: SID, projectPath: repo }] }]
    const args = deal({ sessionId: `claude:${SID}`, brief: 'Keep the diff small.' })
    const ack = await call('start_worker', args)

    expect(ack.ok, String(ack.error)).toBe(true)
    expect(ack.workerId).toMatch(/^wk-/)
    expect(['asleep', 'working']).toContain(ack.state)
    const job = e.get(ack.workerId as string)!
    expect(job.folder).toBe(repo)
    expect(job.brief).toBe('Keep the diff small.')
    expect(job.origin).toEqual({ by: 'session', sessionId: SID })
    expect(job.sourceSessionId).toBe(SID)
    expect(job.pr).toEqual({ repo: 'org/repo', number: pr })
    expect(job.limits).toEqual({ days: 7, wakes: 10 })
    expect(job.wakes).toEqual([
      { kind: 'pr', on: 'check-red' },
      { kind: 'pr', on: 'conflict' },
      { kind: 'pr', on: 'review' }
    ])
  })

  it('runs free, like create_session', () => {
    expect(verdictOf('start_worker', deal())).toBe('allow')
  })

  it('says why it is not starting yet', async () => {
    await engine({ window: false })
    const ack = await call('start_worker', deal())
    expect(ack).toMatchObject({ ok: true, state: 'asleep', waiting: 'window' })
  })

  it('adopts no folder the operator already pinned: that would rewrite their entry', async () => {
    await engine({ window: false })
    h.pinned = [repo]
    const made = await call('start_worker', deal())
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true })
    expect(h.adopted).toEqual([])
  })

  it("watches the card of its own folder, keeps the given limits, and adopts a folder Harnu doesn't know", async () => {
    const e = await engine({ window: false })
    const ack = await call('start_worker', {
      folder: repo,
      goal: 'Finish the card',
      finish: { kind: 'card', slug: 'PROJ-231', folder: '/somewhere/else' },
      limits: { wakes: 3 }
    })
    expect(ack.ok, String(ack.error)).toBe(true)
    const job = e.get(ack.workerId as string)!
    expect(job.finish).toEqual({ kind: 'card', folder: repo, slug: 'PROJ-231' })
    expect(job.limits).toEqual({ days: 7, wakes: 3 })
    expect(job.wakes).toEqual([])
    expect(job.origin).toEqual({ by: 'session' })
    expect(h.adopted).toEqual([repo])
  })

  it('refuses a sixth worker of one session and a 21st in all', async () => {
    const e = await engine({ window: false })
    for (let i = 0; i < 5; i++) {
      expect((await run('start_worker', deal({ sessionId: SID }))).ok).toBe(true)
    }
    const sixth = await run('start_worker', deal({ sessionId: SID }))
    expect(sixth.isError).toBe(true)
    expect(sixth.error).toMatch(/^WORKER_LIMIT/)

    // Fifteen more from three other sessions reach 20 in all.
    for (let s = 1; s <= 3; s++) {
      for (let i = 0; i < 5; i++) {
        const sessionId = `dddddddd-dddd-4ddd-8ddd-ddddddddddd${s}`
        expect((await run('start_worker', deal({ sessionId }))).ok).toBe(true)
      }
    }
    expect(e.list()).toHaveLength(20)
    const past = await run(
      'start_worker',
      deal({ sessionId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' })
    )
    expect(past.error).toMatch(/^WORKER_LIMIT/)
    expect(e.list()).toHaveLength(20)
  })

  it('refuses a second worker on one PR and names the first', async () => {
    const e = await engine({ window: false })
    const args = deal()
    const first = await run('start_worker', args)
    const second = await run('start_worker', { ...args, goal: 'The same PR again' })
    expect(second).toMatchObject({
      isError: true,
      error: 'WORKER_EXISTS',
      workerId: first.workerId
    })
    expect(e.list()).toHaveLength(1)
  })

  it('refuses any call from a worker or from a run of an automation', async () => {
    const e = await engine({ window: false })
    const byWorker = await call('start_worker', deal(), workerCaller('wk-00000000'))
    expect(byWorker.error).toMatch(/^WORKER_CANNOT_START_WORKER/)
    const byRun = await call('start_worker', deal(), runCaller())
    expect(byRun.error).toMatch(/^RUN_CANNOT_START_WORKER/)
    expect(e.list()).toEqual([])

    // A worker's session that names itself on another config is refused too.
    await engineThatSpawns()
    const started = await run('start_worker', deal())
    const [job] = (h.engine as JobEngine).list()
    await vi.waitFor(() =>
      expect(job && (h.engine as JobEngine).get(job.id)!.sessions).toHaveLength(1)
    )
    const sid = (h.engine as JobEngine).get(started.workerId as string)!.sessions[0]!.id
    const named = await run('start_worker', deal({ sessionId: sid }))
    expect(named.error).toMatch(/^WORKER_CANNOT_START_WORKER/)
  })

  it('refuses a deal it could not watch', async () => {
    const e = await engine({ window: false })
    const refused = async (over: Record<string, unknown>): Promise<unknown> =>
      (await call('start_worker', deal(over))).error
    expect(await refused({ goal: '   ' })).toMatch(/BAD_ARGS/)
    expect(await refused({ finish: { kind: 'pr', repo: 'org/..', number: 1 } })).toMatch(/BAD_ARGS/)
    expect(await refused({ finish: { kind: 'card', slug: '../../etc' } })).toMatch(/BAD_ARGS/)
    expect(await refused({ wakes: [{ kind: 'session', on: 'stopped' }] })).toMatch(/BAD_ARGS/)
    // A pr wake needs a PR to watch.
    expect(
      await refused({ finish: { kind: 'confirm' }, wakes: [{ kind: 'pr', on: 'check-red' }] })
    ).toMatch(/BAD_ARGS/)
    expect(await refused({ limits: { wakes: 0 } })).toMatch(/BAD_ARGS/)
    expect(await refused({ folder: path.join(repo, 'gone') })).toMatch(/FOLDER_NOT_FOUND|BAD_ARGS/)
    expect(e.list()).toEqual([])
  })

  it('mints a credential that names its job, at the first spawn and again at every resume', async () => {
    await engineThatSpawns()
    const ack = await run('start_worker', deal())
    const workerId = ack.workerId as string
    await vi.waitFor(() => expect((h.engine as JobEngine).get(workerId)!.sessions).toHaveLength(1))
    const sessionId = (h.engine as JobEngine).get(workerId)!.sessions[0]!.id
    const first = h.argv.at(-1)!

    const credential = { role: 'job', workerId, folder: repo, sessionId }
    expect(sessionId).toMatch(UUID)
    expect(mintedId(first)).toBe(sessionId)
    expect(first).toContain('/scoped/job.json')
    expect(first).not.toContain('/full/harnu.mcp.json')
    expect(scopes).toEqual([credential])

    const again = await resume(sessionId)
    expect(again).toContain('/scoped/job.json')
    expect(again).not.toContain('/full/harnu.mcp.json')
    expect(scopes).toEqual([credential, credential])

    // Also after Harnu restarts: the record is on disk.
    await vi.waitFor(async () =>
      expect(await fs.readFile(path.join(dir, 'automation-run-sessions.json'), 'utf8')).toContain(
        workerId
      )
    )
    resetTickSessionsForTests()
    await configureTickSessionStore(dir, { transcriptGone: async () => false })
    expect(workerSessionOf(sessionId)).toEqual({ workerId, folder: repo })
    expect(await resume(sessionId)).toContain('/scoped/job.json')
  })

  it('gives a credential every catalog verb, and reads it back only with the right secret', () => {
    const scope: Scope = { role: 'job', workerId: 'wk-1', folder: repo, sessionId: WORKER_SID }
    const bearer = mintScopedBearer('secret', scope)
    expect(verifyScopedBearer('secret', bearer)).toEqual(scope)
    expect(verifyScopedBearer('another', bearer)).toBeNull()
    expect(
      verifyScopedBearer('secret', mintScopedBearer('secret', { ...scope, workerId: '' }))
    ).toBeNull()
    expect([...SCOPED_VERBS.job].sort()).toEqual(MCP_TOOLS.map((t) => t.op).sort())
    expect(scopedAllowedTools(scope)).toContain('mcp__harnu__finish_worker')
    const args = { folder: '/another' }
    expect(scopeCallRefusal({ op: 'create_session', args, scope, lookups: {} })).toEqual({
      ok: true,
      args
    })
    expect(callerOfScope(scope)).toEqual({ kind: 'worker', scope })
  })

  it('gives a session a worker started no Harnu verbs, at its spawn or at a resume', async () => {
    const bridge = {
      dispatch: async () => {
        await createPty({
          kind: 'claude-new',
          sessionKey: 'synthetic-child',
          spawnedBy: 'agent',
          agentControlled: true,
          bootOverride: { prePrompt: 'child prompt' }
        })
        return { syntheticId: 'synthetic-child' }
      },
      awaitMaterialization: async (syntheticId: string) => ({
        syntheticId,
        sessionId: mintedId(h.argv.at(-1)!),
        folder: repo
      })
    }
    const ack = await run('create_session', { folder: repo }, {
      bridge,
      caller: workerCaller('wk-00000001')
    } as unknown as Partial<ToolHandlerCtx>)
    expect(ack.isError, String(ack.error)).toBe(false)
    const first = h.argv.at(-1)!
    expect(first).not.toContain('--mcp-config')
    expect(await resume(mintedId(first))).not.toContain('--mcp-config')
    expect(scopes).toEqual([])
  })

  const STEP = { role: 'worker', missionId: 'mnt-12345678', stepId: 'stp-1' } as const

  it('speaks to the mission verbs as the session of its credential, whatever it says', async () => {
    const made = await call(
      'mission_create',
      { folder: repo, title: 'M', doneWhen: 'Done.', sessionId: SID },
      workerCaller('wk-00000001')
    )
    expect(made.isError, String(made.error)).toBe(false)
    const got = await call('mission_get', {
      folder: repo,
      missionId: made.missionId,
      sessionId: WORKER_SID
    })
    expect(JSON.stringify(got)).toContain(WORKER_SID)
    expect(JSON.stringify(got)).not.toContain(SID)
  })

  it("marks the turn a worker's message causes, so it triggers no automation", async () => {
    const target = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    await createPty({
      kind: 'claude-resume',
      claudeSessionId: target,
      sessionKey: target,
      spawnedBy: 'agent'
    })
    const sent = await run('message_session', { sessionId: target, message: 'hello' }, {
      caller: workerCaller('wk-00000001'),
      folders: [{ path: repo, sessions: [{ sessionId: target }] }]
    } as unknown as Partial<ToolHandlerCtx>)
    expect(sent.isError, String(sent.error)).toBe(false)
    expect(
      heldByMessagedTurn({
        sessionId: target,
        event: 'UserPromptSubmit',
        next: 'working',
        ts: Date.now() + 1
      })
    ).toBe(true)
  })

  it('gives a step session a worker started no step credential either', async () => {
    // What `create_session` with a mission step leaves for a worker caller.
    noteRunSpawn({ run: 'worker:wk-00000001', folder: repo, agentOnly: true })
    registerPendingSpawn(repo, STEP, Date.now(), { agentOnly: true })
    const argv = await createPty({
      kind: 'claude-new',
      sessionKey: 'synthetic-step',
      spawnedBy: 'agent',
      agentControlled: true,
      bootOverride: { prePrompt: 'step prompt' }
    })
    expect(argv).not.toContain('--mcp-config')
    expect(await resume(mintedId(argv))).not.toContain('--mcp-config')
    expect(scopes).toEqual([])
  })

  it("gives a card a worker's manifest stamped no Harnu verbs, a step card included", async () => {
    // What the drain leaves for a card whose `dispatchedBy` names a worker: its run note, and the
    // step note of its card.
    noteRunSpawn({ run: 'worker:wk-00000001', prompt: 'card prompt' })
    registerCardSpawn({ spawn: STEP, prompt: 'card prompt' })
    const drained = await createPty({
      kind: 'claude-new',
      sessionKey: 'synthetic-card',
      spawnedBy: 'agent',
      bootOverride: { prePrompt: 'card prompt' }
    })
    expect(drained).not.toContain('--mcp-config')
    expect(await resume(mintedId(drained))).not.toContain('--mcp-config')
    expect(scopes).toEqual([])
  })

  it('stamps a manifest a worker submits as its own', async () => {
    await engine({ window: false })
    const card = await createCardFile(
      repo,
      'PROJ-231',
      '---\nid: PROJ-231\ntitle: PROJ-231\nstatus: ready\nkind: feature\n---\nBody.\n'
    )
    expect(card.ok).toBe(true)
    const ack = await call(
      'submit_manifest',
      { folder: repo, cards: [{ slug: 'PROJ-231' }] },
      workerCaller('wk-00000001')
    )
    expect(ack.isError, String(ack.error)).toBe(false)
    const stamped = await readCard(repo, 'PROJ-231')
    expect(stamped.ok && stamped.card.dispatchedBy).toBe('worker:wk-00000001')
  })
})

describe('start_worker, after review', () => {
  const SRC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const temp = (name: string): Promise<string> => fs.mkdtemp(path.join(realTmpdir(), name))
  const scan = (folder: string): void => {
    h.scanned = [{ path: folder, sessions: [{ sessionId: SRC, projectPath: folder }] }]
  }

  it('reads no transcript of a session in a blocked folder, and still counts it for the limit', async () => {
    const e = await engine({ window: false })
    const blocked = await temp('harnu-worker-verbs-blocked-')
    scan(blocked)
    h.denied = [blocked]
    const made = await call('start_worker', deal({ sessionId: SRC }))
    const job = e.get(made.workerId as string)!
    expect(job.sourceSessionId).toBeUndefined()
    expect(job.origin).toEqual({ by: 'session', sessionId: SRC })
  })

  it('reads no transcript of a session it cannot place', async () => {
    const e = await engine({ window: false })
    const made = await call('start_worker', deal({ sessionId: SRC }))
    expect(e.get(made.workerId as string)!.sourceSessionId).toBeUndefined()
  })

  it('takes a session of a folder that is not blocked as the source of its first prompt', async () => {
    const e = await engine({ window: false })
    scan(repo)
    const made = await call('start_worker', deal({ sessionId: SRC }))
    expect(e.get(made.workerId as string)!.sourceSessionId).toBe(SRC)
  })

  it("refuses to go on from a bot's session, and writes and adopts nothing", async () => {
    const e = await engine({ ofBot: async (id) => id === SID })
    const no = await run('start_worker', deal({ sessionId: SID }))
    expect(no.isError).toBe(true)
    expect(no.error).toMatch(/^BOT_SESSION: .*without the bot's rules/)
    expect(e.list()).toEqual([])
    expect(h.adopted).toEqual([])
    expect((await run('start_worker', deal({ sessionId: WORKER_SID }))).ok).toBe(true)
  })

  it('adopts no folder for a start it refuses', async () => {
    const e = await engine({ window: false })
    for (let i = 0; i < 5; i++) await call('start_worker', deal({ sessionId: SID }))
    const elsewhere = await temp('harnu-worker-verbs-other-')
    h.adopted = []
    const sixth = await call('start_worker', deal({ folder: elsewhere, sessionId: SID }))
    expect(sixth.error).toMatch(/^WORKER_LIMIT/)
    const first = e.list()[0]!
    const twin = await call('start_worker', {
      folder: elsewhere,
      goal: 'The same PR again',
      finish: first.finish
    })
    expect(twin.error).toBe('WORKER_EXISTS')
    expect(h.adopted).toEqual([])
  })

  it('answers a retry with the same worker while it lives, and starts afresh once it has finished', async () => {
    const e = await engine({ window: false })
    const args = { folder: repo, goal: 'Check the numbers', finish: { kind: 'confirm' } }
    const first = await call('start_worker', args)
    const retry = await call('start_worker', args)
    expect(retry.workerId).toBe(first.workerId)
    expect(e.list()).toHaveLength(1)
    await e.end(first.workerId as string)
    const again = await call('start_worker', args)
    expect(again.ok, String(again.error)).toBe(true)
    expect(again.workerId).not.toBe(first.workerId)
  })

  it("says that a worker keeps the folder's permission mode, bypass included, and every Harnu verb", () => {
    const description = MCP_TOOLS.find((t) => t.op === 'start_worker')!.description
    expect(description).toMatch(/permission mode/)
    expect(description).toMatch(/bypass/)
    expect(description).toMatch(/every Harnu verb/)
  })

  it('claims, and never settles, the criteria of the mission step that finishes it', async () => {
    await engine({ window: false })
    const mission = await call('mission_create', {
      folder: repo,
      title: 'Export the report',
      doneWhen: 'The export is merged',
      sessionId: SID,
      steps: [
        { title: 'Add the exporter', criteria: [{ text: 'It writes valid CSV' }] },
        { title: 'Document it', criteria: [{ text: 'The README says how' }] }
      ]
    })
    expect(mission.isError, String(mission.error)).toBe(false)
    const missionId = mission.id as string
    const ack = await call('start_worker', {
      folder: repo,
      goal: 'Finish the exporter step',
      finish: { kind: 'step', missionId, stepId: 'stp-1' }
    })
    // The operator let the worker's session join, with no link on a step: nothing else marks it a builder.
    const joined = await writeMission(
      repo,
      missionId,
      { kind: 'harnu' },
      'operator',
      (record, log) => ({
        record: {
          ...record,
          sessions: appendWorked(record.sessions, WORKER_SID, new Date().toISOString())
        },
        log
      })
    )
    expect(joined.ok).toBe(true)
    const got = await call('mission_get', { folder: repo, missionId, sessionId: SID })
    const steps = got.steps as Array<{ id: string; criteria: Array<{ id: string }> }>
    const settle = (stepId: string): Promise<Record<string, unknown>> =>
      call(
        'mission_settle_ac',
        {
          folder: repo,
          missionId,
          stepId,
          criterionId: steps.find((s) => s.id === stepId)!.criteria[0]!.id,
          evidence: 'Ran it on the sample file'
        },
        workerCaller(ack.workerId as string)
      )
    const own = await settle('stp-1')
    expect(own.outcome, JSON.stringify(own)).toBe('claimed')
    const other = await settle('stp-2')
    expect(other.outcome, JSON.stringify(other)).toBe('settled')
  })

  it('claims its own finish on a converted mission too, whichever id of the step is used', async () => {
    await engine({ window: false })
    const mission = await call('mission_create', {
      folder: repo,
      title: 'Export the report',
      doneWhen: 'The export is merged',
      sessionId: SID,
      steps: [
        { title: 'Add the exporter', criteria: [{ text: 'It writes valid CSV' }] },
        { title: 'Document it', criteria: [{ text: 'The README says how' }] }
      ]
    })
    const missionId = mission.id as string
    // As a conversion leaves it: `stp-1` was `stp-9` in the mission it came from.
    const converted = await writeMission(
      repo,
      missionId,
      { kind: 'harnu' },
      'operator',
      (record, log) => ({
        record: {
          ...record,
          legacyV3: { stepIds: [{ mission: 'm-old', step: 'stp-9', id: 'stp-1' }] },
          sessions: appendWorked(record.sessions, WORKER_SID, new Date().toISOString())
        },
        log
      })
    )
    expect(converted.ok, JSON.stringify(converted)).toBe(true)
    const got = await call('mission_get', { folder: repo, missionId, sessionId: SID })
    const steps = got.steps as Array<{ id: string; criteria: Array<{ id: string }> }>
    const settled = async (finishStep: string, step: string): Promise<unknown> => {
      const ack = await call('start_worker', {
        folder: repo,
        goal: `Finish ${finishStep}, called ${step}`,
        finish: { kind: 'step', missionId, stepId: finishStep }
      })
      const real = step === 'stp-9' ? 'stp-1' : step
      const out = await call(
        'mission_settle_ac',
        {
          folder: repo,
          missionId,
          stepId: step,
          criterionId: steps.find((s) => s.id === real)!.criteria[0]!.id,
          evidence: `Ran it for ${finishStep} as ${step}`
        },
        workerCaller(ack.workerId as string)
      )
      return out.outcome ?? out
    }
    expect(await settled('stp-9', 'stp-1')).toBe('claimed')
    expect(await settled('stp-1', 'stp-9')).toBe('claimed')
    expect(await settled('stp-9', 'stp-2')).toBe('settled')
  })

  it('lets an observe run list workers, in its own folder, and start nothing', () => {
    expect(SCOPED_VERBS.observer).toContain('list_workers')
    expect(SCOPED_VERBS.observer).not.toContain('start_worker')
    expect(SCOPED_VERBS.observer).not.toContain('finish_worker')
    const scoped = scopeCallRefusal({
      op: 'list_workers',
      args: {},
      scope: { role: 'observer', folder: repo } as Scope,
      lookups: {}
    })
    expect(scoped).toEqual({ ok: true, args: { folder: repo } })
  })
})

describe('finish_worker', () => {
  async function confirmWorker(): Promise<{ e: JobEngine; id: string }> {
    const e = await engine({ window: false })
    const ack = await run('start_worker', {
      folder: repo,
      goal: 'Write the release note',
      finish: { kind: 'confirm' }
    })
    return { e, id: ack.workerId as string }
  }

  it('files "Is it done?" for a confirm worker on its own credential, and ends nothing', async () => {
    const { e, id } = await confirmWorker()
    const ack = await call(
      'finish_worker',
      { workerId: id, summary: 'The note is written.' },
      workerCaller(id)
    )
    expect(ack.ok, String(ack.error)).toBe(true)
    const job = e.get(id)!
    expect(job.ask).toEqual({ kind: 'confirm', text: 'The note is written.' })
    expect(job.state).toBe('needs-you')
    expect(job.ended).toBeUndefined()

    // "Not yet", then the same summary again: filed again, never replayed from the first call.
    await e.confirm(id, false)
    expect(e.get(id)!.ask).toBeUndefined()
    await call('finish_worker', { workerId: id, summary: 'The note is written.' }, workerCaller(id))
    expect(e.get(id)!.ask?.kind).toBe('confirm')
    expect(e.get(id)!.state).not.toBe('finished')
  })

  it('refuses any other caller with NOT_A_CONFIRM_WORKER', async () => {
    const { e, id } = await confirmWorker()
    const args = (summary: string): Record<string, unknown> => ({ workerId: id, summary })
    const anyone = await call('finish_worker', args('a'))
    expect(anyone.isError).toBe(true)
    for (const [summary, caller] of [
      ['b', workerCaller('wk-99999999')],
      ['c', runCaller()]
    ] as const) {
      expect((await call('finish_worker', args(summary), caller)).error).toMatch(
        /^NOT_A_CONFIRM_WORKER/
      )
    }
    expect((await run('finish_worker', args('d'))).error).toMatch(/^NOT_A_CONFIRM_WORKER/)
    expect(e.get(id)!.ask).toBeUndefined()
  })

  it('refuses a worker whose end Harnu decides', async () => {
    const e = await engine({ window: false })
    const id = (await run('start_worker', deal())).workerId as string
    const ack = await call('finish_worker', { workerId: id, summary: 'Done.' }, workerCaller(id))
    expect(ack.error).toMatch(/^NOT_A_CONFIRM_WORKER/)
    expect(e.get(id)!.ask).toBeUndefined()
  })

  it('tells a confirm worker the id it finishes with', async () => {
    let prompt = ''
    await engine({
      startSession: async (req) => {
        prompt = req.prompt
        return { ok: true, sessionId: WORKER_SID }
      }
    })
    const ack = await run('start_worker', {
      folder: repo,
      goal: 'Write the release note',
      finish: { kind: 'confirm' }
    })
    await vi.waitFor(() => expect(prompt).toContain(String(ack.workerId)))
    expect(prompt).toContain('finish_worker')
  })
})

describe('old verbs keep their meaning', () => {
  it('create_worker still makes an automation, and list_workers rows say which kind they are', async () => {
    const e = await engine({ window: false })
    const made = await call('create_worker', {
      folder: repo,
      name: `Sweep ${path.basename(repo)}`,
      prompt: 'Look for stale branches.',
      everyMinutes: 60
    })
    expect(made.ok, String(made.error)).toBe(true)
    expect(e.list()).toEqual([])
    const started = await call('start_worker', {
      folder: repo,
      goal: 'Finish the card',
      finish: { kind: 'card', slug: 'PROJ-231' }
    })

    const rows = (await call('list_workers', { folder: repo })).workers as Array<
      Record<string, unknown>
    >
    expect(rows.map((r) => [r.kind, r.id])).toEqual([
      ['automation', made.id],
      ['worker', started.workerId]
    ])
    expect(rows[1]).toMatchObject({
      goal: 'Finish the card',
      state: 'asleep',
      finish: { kind: 'card', slug: 'PROJ-231' },
      wakes: [],
      waiting: 'window',
      agentControllable: true
    })
    // No raw path leaves the process.
    expect(JSON.stringify(rows)).not.toContain(repo)
  })

  it('update_worker changes what a worker may change, and asks the operator every time', async () => {
    const e = await engine({ window: false })
    const id = (await run('start_worker', deal())).workerId as string
    const set = {
      goal: 'Get it merged today',
      brief: 'Only the failing test.',
      wakes: [{ kind: 'pr', on: 'check-red' }],
      limits: { wakes: 2 }
    }
    for (const [key, value] of Object.entries(set)) {
      expect(verdictOf('update_worker', { id, folder: repo, set: { [key]: value } }), key).toBe(
        'confirm'
      )
    }
    const ack = await run('update_worker', { id, set })
    expect(ack.ok, String(ack.error)).toBe(true)
    expect(e.get(id)).toMatchObject({ ...set, limits: { days: 7, wakes: 2 } })

    for (const bad of [{ mode: 'act' }, { prompt: 'x' }, { goal: 'y', enabled: false }]) {
      expect((await run('update_worker', { id, set: bad })).error).toMatch(/BAD_ARGS/)
    }
    expect(e.get(id)!.goal).toBe('Get it merged today')
  })

  it('update_worker lets a worker at its limit go on when the limit is raised past it', async () => {
    const job = createJob(
      {
        id: 'wk-limit',
        goal: 'Get PR 7 merged',
        brief: '',
        folder: repo,
        origin: { by: 'operator' },
        finish: { kind: 'pr', repo: 'org/repo', number: 7 },
        wakes: [],
        limits: { days: 7, wakes: 2 }
      },
      Date.now()
    )
    const atLimit = {
      ...job,
      queue: [],
      wakeCount: 2,
      state: 'needs-you',
      ask: { kind: 'limit', text: 'wakes' }
    }
    await fs.writeFile(
      path.join(dir, 'workers.json'),
      JSON.stringify({ version: 1, jobs: [atLimit] })
    )
    const e = await engine({ window: false })

    await run('update_worker', { id: 'wk-limit', set: { limits: { wakes: 2 } } })
    expect(e.get('wk-limit')!.ask?.kind).toBe('limit')
    await run('update_worker', { id: 'wk-limit', set: { limits: { wakes: 4 } } })
    expect(e.get('wk-limit')!.ask).toBeUndefined()
    expect(e.get('wk-limit')!.state).toBe('asleep')
  })

  it('delete_worker ends a live worker, and always asks the operator', async () => {
    const e = await engine({ window: false })
    const id = (await run('start_worker', deal())).workerId as string
    expect(verdictOf('delete_worker', { id, folder: repo })).toBe('confirm')
    const ack = await run('delete_worker', { id })
    expect(ack).toMatchObject({ ok: true, op: 'delete_worker', id, kind: 'worker' })
    expect(e.get(id)).toMatchObject({ state: 'finished', ended: { how: 'you' } })
  })

  it('refuses to touch a worker in a folder the operator blocked', async () => {
    const e = await engine({ window: false })
    const id = (await run('start_worker', deal())).workerId as string
    h.denied = [repo]
    for (const [op, args] of [
      ['update_worker', { id, set: { goal: 'z' } }],
      ['delete_worker', { id }]
    ] as const) {
      const res = await call(op, args)
      expect(res.isError).toBe(true)
      expect(String(res.error)).toContain('FOLDER_NOT_ALLOWED')
    }
    expect(e.get(id)!.state).not.toBe('finished')
  })
})

// Last in the file: registering the server replaces the credential providers the spawn tests fake.
describe('under "Ask before agent actions"', () => {
  const asked: Array<{ prompt: string; permissionMode: string }> = []

  beforeAll(async () => {
    // Registered while off, so no listener is opened; the gate reads the switch on each call.
    await writeMcpEnabled(false)
    await registerMcpServer(() => null, {
      bridge: {} as never,
      confirm: {
        park: (d: { prompt: string; permissionMode: string }) => {
          asked.push(d)
          return {
            kind: 'parked',
            id: `confirm-${asked.length}`,
            settled: Promise.resolve({ verdict: 'allow' })
          }
        }
      } as never
    })
    await writeMcpEnabled(true)
    await writeMcpAsk(true)
  })

  afterAll(async () => {
    await writeMcpAsk(false)
  })

  beforeEach(() => {
    asked.length = 0
    // Guarded mode reaches only folders Harnu knows.
    h.scanned = [{ path: repo, sessions: [] }]
  })

  it('shows the whole deal before a worker starts, and the mode it will run in', async () => {
    const e = await engine({ window: false })
    h.config = { permissionMode: 'bypassPermissions' }
    const made = await call(
      'start_worker',
      deal({ goal: 'Ship the exporter', brief: 'Keep the diff small.', limits: { wakes: 3 } })
    )
    expect(made.ok, String(made.error)).toBe(true)
    const { prompt, permissionMode } = asked[0]!
    expect(prompt).toContain('Ship the exporter')
    expect(prompt).toContain('Keep the diff small.')
    expect(prompt).toContain('"kind":"pr","repo":"org/repo"')
    expect(prompt).toContain('check-red')
    expect(prompt).toContain('7 days, 3 wakes')
    expect(prompt).toContain('every Harnu verb')
    expect(permissionMode).toBe('bypassPermissions')
    expect(e.list()).toHaveLength(1)
    // The allowed call is run with no scan in hand: it still knows the folder.
    expect(h.adopted).toEqual([])
  })

  it.each([
    ['an explicit auto', { permissionMode: 'auto' }, 'permission mode (auto)'],
    ['nothing set', {}, 'auto, because nothing sets one']
  ])('says what auto means in the confirm: %s', async (_name, config, words) => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', await fs.mkdtemp(path.join(realTmpdir(), 'harnu-no-settings-')))
    await engine({ window: false })
    h.config = config
    asked.length = 0
    await call('start_worker', deal())
    expect(asked[0]!.prompt).toContain(words)
    expect(asked[0]!.prompt).toContain('decides which actions run without asking')
    expect(asked[0]!.permissionMode).toBe('auto')
    vi.unstubAllEnvs()
  })

  it('still reads no blocked transcript on the confirmed path', async () => {
    const e = await engine({ window: false })
    const source = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    const blocked = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-worker-verbs-blocked-'))
    h.scanned.push({ path: blocked, sessions: [{ sessionId: source, projectPath: blocked }] })
    h.denied = [blocked]
    const made = await call('start_worker', deal({ sessionId: source }))
    expect(e.get(made.workerId as string)!.sourceSessionId).toBeUndefined()
  })

  it('shows the goal and the summary before "Is it done?" is filed', async () => {
    await engine({ window: false })
    const made = await call('start_worker', {
      folder: repo,
      goal: 'Check the numbers',
      finish: { kind: 'confirm' }
    })
    asked.length = 0
    await call(
      'finish_worker',
      { workerId: made.workerId, summary: 'All three totals match.' },
      workerCaller(made.workerId as string)
    )
    expect(asked[0]!.prompt).toContain('Check the numbers')
    expect(asked[0]!.prompt).toContain('All three totals match.')
  })
})
