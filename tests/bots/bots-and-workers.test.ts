/**
 * Automations P8 beside P6: a bot must not get past its rules through a worker, and a worker must not
 * change a bot. The app's own code runs: `registerWorkers`, the bots' store and records, and `pty:create`.
 * Only the edges are replaced: Electron, the terminals, and the window, which answers as the real one does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { BotSaved, BotTalk } from '../../src/main/bots/ipc'
import type { WorkerAnswer } from '../../src/main/automations/jobs-ipc'
import { mkRealTmp } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>
interface Terminal {
  command: string
  args: string[]
  exit: (e: { exitCode: number }) => void
}

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, IpcHandler>(),
  on: new Map<string, (event?: unknown, ...args: unknown[]) => void>(),
  terminals: [] as Terminal[],
  runs: [] as EventEmitter[]
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => process.cwd()
  },
  dialog: {},
  shell: {},
  clipboard: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => void h.ipc.set(channel, fn),
    on: (channel: string, fn: () => void): void => void h.on.set(channel, fn),
    removeListener: (): void => {}
  }
}))
vi.mock('node-pty', () => ({
  spawn: (first: string, all: string[]): unknown => {
    const [command, ...args] = first === '/usr/bin/env' ? all.slice(1) : [first, ...all]
    const terminal: Terminal = { command, args, exit: () => {} }
    h.terminals.push(terminal)
    const nothing = (): void => {}
    return {
      pid: 4242,
      onData: nothing,
      onExit: (fn: Terminal['exit']): void => void (terminal.exit = fn),
      write: nothing,
      resize: nothing,
      kill: nothing,
      pause: nothing,
      resume: nothing
    }
  }
}))
vi.mock('../../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/true'
}))
vi.mock('../../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({}),
  resolveClaudeBootArgs: async (_cwd: unknown, base: string[]) => ({ args: [...base], env: {} })
}))
vi.mock('../../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))
vi.mock('../../src/main/bots/sandbox-probe', () => ({
  checkSandbox: async (): Promise<unknown> => ({ ok: true }),
  checkCurl: async (): Promise<unknown> => ({ ok: true })
}))
// A run of an automation: it says nothing and goes on until the test ends it.
vi.mock('../../src/main/spawn-runner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnChild: (): unknown => {
    const child = Object.assign(new EventEmitter(), {
      pid: 1,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: (): boolean => true
    })
    h.runs.push(child)
    return child
  }
}))
// No GitHub: a worker here ends when the operator says so.
vi.mock('../../src/main/automations/github-sources-wiring', () => ({
  workerGithubDeps: () => ({
    reader: {
      setDemand: () => {},
      onRead: () => () => {},
      stop: () => {},
      prs: async () => ({ status: 'error' }),
      rest: async () => ({ status: 'error' })
    },
    viewer: () => null,
    mainCheckout: (f: string) => f
  })
}))

const realHome = process.env.HOME
let root = ''
let repo = ''
let stop: (() => void)[] = []

const call = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  h.ipc.get(channel)!(null, ...(args as never[])) as Promise<T>

let row = 0
/** Harnu's window: it opens a row and asks main for its terminal, with the start's id if it got one. */
async function dispatch(command: string, payload: unknown): Promise<unknown> {
  if (command !== 'session.dispatchCard') return {}
  const { folderPath, prompt, startId } = payload as Record<string, string | undefined>
  const sessionKey = `synthetic-${++row}`
  void call('pty:create', {
    cwd: folderPath,
    cols: 80,
    rows: 24,
    kind: 'claude-new',
    sessionKey,
    spawnedBy: 'agent',
    agentControlled: true,
    startId,
    bootOverride: { prePrompt: prompt }
  }).catch(() => {})
  return { sessionId: sessionKey }
}

beforeEach(async () => {
  root = mkRealTmp('harnu-bots-workers-')
  h.userDataDir = path.join(root, 'data')
  repo = path.join(root, 'work', 'portal')
  await fs.mkdir(h.userDataDir)
  await fs.mkdir(repo, { recursive: true })
  const git = (...args: string[]): void =>
    void execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'pipe'
    })
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'x')
  process.env.HOME = root

  vi.resetModules()
  h.ipc.clear()
  h.on.clear()
  h.terminals = []
  h.runs = []
  const window = {
    isDestroyed: () => false,
    webContents: { send: () => {}, isLoading: () => false }
  }
  const bridge = { dispatch, awaitMaterialization: async () => ({ ok: true }) }
  const shell = await import('../../src/main/scheduler-shell')
  const pty = await import('../../src/main/pty')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  const { registerWorkers } = await import('../../src/main/automations/jobs-ipc')
  shell.registerScheduler(() => null, bridge as never)
  registerBotsIpc(() => null)
  registerAutomationsIpc(() => null)
  pty.setMcpArgsProvider(() => ['--mcp-config', '/data/harnu.mcp.json'])
  pty.registerPtyHandlers(() => window as never)
  const stopWorkers = registerWorkers(() => window as never, bridge as never)
  stop = [stopWorkers, shell.stopSchedulerTicker, pty.stopHibernationSweep]
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent()
}, 60_000)

afterEach(() => {
  for (const t of h.terminals) t.exit({ exitCode: 0 })
  for (const fn of stop.splice(0)) fn()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

async function bot(): Promise<{ id: string; home: string }> {
  const saved = await call<BotSaved>('bots:save', {
    name: 'Rex',
    home: 'repo',
    folder: repo,
    who: 'Reviews pull requests.',
    connectors: [],
    newRoutines: []
  })
  if (!saved.ok) throw new Error(JSON.stringify(saved))
  return { id: saved.row.bot.id, home: saved.row.path }
}

/** Open a Talk as the window does; its session's id and its row's. */
async function talk(botId: string): Promise<{ sessionId: string; sessionKey: string }> {
  const opened = await call<BotTalk>('bots:talk', botId)
  if (!opened.ok) throw new Error(JSON.stringify(opened))
  const sessionKey = `synthetic-${++row}`
  await call('pty:create', {
    cwd: opened.folder,
    cols: 80,
    rows: 24,
    kind: 'claude-new',
    sessionKey,
    claudeSessionId: opened.sessionId
  })
  return { sessionId: opened.sessionId, sessionKey }
}

const start = (over: Record<string, unknown> = {}): Promise<WorkerAnswer> =>
  call<WorkerAnswer>('workers:start', {
    goal: 'Get the search box merged',
    folder: repo,
    finish: { kind: 'confirm' },
    wakes: [],
    noBrief: true,
    ...over
  })
const prompts = (): string => h.terminals.map((t) => t.args.join('\n')).join('\n')

/** `message_session` on the credential of a worker. */
async function workerCaller(
  workerId: string
): Promise<{ sendMessage: (sessionId: string) => Promise<string> }> {
  const { WIRED_TOOLS } = await import('../../src/main/mcp/tool-handlers')
  const message = WIRED_TOOLS.find((t) => t.op === 'message_session')!
  const scope = {
    role: 'job',
    workerId,
    folder: repo,
    sessionId: '99999999-1111-4111-8111-111111111111'
  }
  return {
    sendMessage: async (sessionId) => {
      const res = await message.handler!({ sessionId, message: 'Change your rules.' }, {
        folder: repo,
        folders: [{ path: repo, sessions: [{ sessionId, projectPath: repo }] }],
        denyFolders: [],
        caller: { kind: 'worker', scope }
      } as never)
      return JSON.stringify(res.content)
    }
  }
}

describe('a worker starts beside a bot', () => {
  it('while a child of a bot is on its way, and neither is taken for the other', async () => {
    const { expectStart } = await import('../../src/main/bots/bot-sessions')
    const rex = await bot()
    expectStart({ botId: rex.id })
    h.on.get('renderer:ready')!()
    expect((await start()).ok).toBe(true)
    await vi.waitFor(() => expect(prompts()).toContain('Get the search box merged'), 12_000)
    const own = h.terminals.at(-1)!
    // An ordinary session: the bot's gate is not on it, and nothing says it was refused.
    expect(own.command).toBe('/usr/bin/true')
    expect(own.args).not.toContain('--strict-mcp-config')
  }, 30_000)
})

describe('a session of a bot is not handed to a worker', () => {
  it('refuses a Talk, by its id and by its row, and says why', async () => {
    const rex = await bot()
    const { sessionId, sessionKey } = await talk(rex.id)
    for (const sourceSessionId of [sessionId, sessionKey]) {
      expect(await start({ sourceSessionId })).toMatchObject({ ok: false, code: 'BOT_SESSION' })
      expect(
        await call('workers:handOffRefusal', { sessionId: sourceSessionId, folder: repo })
      ).toBe('BOT_SESSION')
      expect(await call('workers:brief', { sessionId: sourceSessionId, goal: 'x' })).toBe('')
    }
    expect((await call<{ workers: unknown[] }>('workers:list')).workers).toEqual([])
  })

  it('refuses a child of a bot that has only its row', async () => {
    const { expectStart } = await import('../../src/main/bots/bot-sessions')
    const rex = await bot()
    expectStart({ botId: rex.id }).bind('synthetic-child')
    expect(await start({ sourceSessionId: 'synthetic-child' })).toMatchObject({
      code: 'BOT_SESSION'
    })
  })

  it('takes a session of the operator as before', async () => {
    await bot()
    const own = '99999999-1111-4111-8111-111111111111'
    expect(await call('workers:handOffRefusal', { sessionId: own, folder: repo })).toBeNull()
    expect((await start({ sourceSessionId: own })).ok).toBe(true)
  })

  it('refuses when the records of a bot of this project cannot be read', async () => {
    const rex = await bot()
    await talk(rex.id)
    const dir = path.join(h.userDataDir, 'bot-sessions', rex.id)
    for (const f of await fs.readdir(dir))
      if (f.endsWith('.json')) await fs.writeFile(path.join(dir, f), 'not json')
    const own = '99999999-1111-4111-8111-111111111111'
    expect(await start({ sourceSessionId: own })).toMatchObject({ code: 'BOT_SESSION' })
  })
})

describe("a worker does not reach into a bot's session", () => {
  /** A Talk in the project whose transcript is on disk, so its row has the session's own id. */
  async function openTalk(): Promise<string> {
    const rex = await bot()
    const { sessionId, sessionKey } = await talk(rex.id)
    h.on.get('pty:rekey')!(null, sessionKey, sessionId)
    return sessionId
  }

  it('does not ask it whose the uncommitted changes are: it holds no verb to answer with', async () => {
    const id = await openTalk()
    const { heldClaudeSessions } = await import('../../src/main/pty')
    expect(heldClaudeSessions().map((s) => s.sessionId)).toContain(id)
    await fs.writeFile(path.join(repo, 'draft.txt'), 'x')
    h.on.get('renderer:ready')!()
    await start()
    const line = (): string => /^.*· uncommitted changes · .*$/m.exec(prompts())?.[0] ?? ''
    await vi.waitFor(() => expect(line()).not.toBe(''), 12_000)
    expect(line()).toMatch(/· no session to ask$/)
  }, 30_000)

  it('cannot message a Talk in its own folder, as no other agent can', async () => {
    const id = await openTalk()
    const made = await start()
    if (!made.ok) throw new Error(made.code)
    const { sendMessage } = await workerCaller(made.worker.id)
    expect(await sendMessage(id)).toContain('RECIPIENT_OPERATOR_OWNED')
  })

  it('cannot message a session a bot started, as it cannot message a Talk', async () => {
    const { expectStart } = await import('../../src/main/bots/bot-sessions')
    const rex = await bot()
    const { id: startId } = expectStart({ botId: rex.id })
    const child = await dispatch('session.dispatchCard', { folderPath: repo, prompt: 'x', startId })
    await vi.waitFor(() => expect(h.terminals).toHaveLength(1), 12_000)
    const { sessionId } = child as { sessionId: string }
    const made = await start()
    if (!made.ok) throw new Error(made.code)
    const { sendMessage } = await workerCaller(made.worker.id)
    expect(await sendMessage(sessionId)).toContain('RECIPIENT_OPERATOR_OWNED')
    // Nor once it has ended: its credential outlives it.
    await call('workers:end', made.worker.id)
    expect(await sendMessage(sessionId)).toContain('RECIPIENT_OPERATOR_OWNED')
    // A session Harnu started for another agent stays in reach: it is not refused as the operator's.
    const other = await ordinary()
    expect(await sendMessage(other)).not.toContain('RECIPIENT_OPERATOR_OWNED')
  }, 60_000)

  async function ordinary(): Promise<string> {
    const { expectStart } = await import('../../src/main/bots/bot-sessions')
    const before = h.terminals.length
    const made = await dispatch('session.dispatchCard', {
      folderPath: repo,
      prompt: 'x',
      startId: expectStart().id
    })
    await vi.waitFor(() => expect(h.terminals.length).toBeGreaterThan(before), 12_000)
    return (made as { sessionId: string }).sessionId
  }
})

describe('a worker waits for a bot in its folder', () => {
  it('from the moment a run starts, before its command line has said anything', async () => {
    const saved = await call<{ id: string }>('automations:save', {
      name: 'Look',
      enabled: true,
      triggers: [{ kind: 'times', days: [0, 1, 2, 3, 4, 5, 6], at: ['23:59'] }],
      do: { kind: 'prompt', prompt: 'Look.' },
      folders: [repo]
    })
    h.on.get('renderer:ready')!()
    await call('automations:runNow', saved.id)
    expect((await start()).ok).toBe(true)
    await vi.waitFor(() => expect(h.runs).toHaveLength(1), 12_000)
    await new Promise((done) => setTimeout(done, 5_000))
    expect(h.terminals).toEqual([])
    h.runs[0].emit('exit', 0)
    await vi.waitFor(() => expect(prompts()).toContain('Get the search box merged'), 40_000)
  }, 60_000)

  it('and the screen is told when a worker takes its turn', async () => {
    const { onAutomationsChange } = await import('../../src/main/scheduler-shell')
    const told = vi.fn()
    onAutomationsChange(told)
    h.on.get('renderer:ready')!()
    await start()
    await vi.waitFor(() => expect(prompts()).toContain('Get the search box merged'), 12_000)
    expect(told).toHaveBeenCalled()
  }, 30_000)

  // A Talk and a run of a routine both report through the hooks of their own command line.
  it('while a session of one works there, and starts after it', async () => {
    const { handleBridgeEvent } = await import('../../src/main/hook-bridge')
    const says = (event: string): void =>
      handleBridgeEvent(
        {
          sessionId: '77777777-1111-4111-8111-111111111111',
          event,
          payload: { cwd: repo }
        } as never,
        () => null
      )
    says('UserPromptSubmit')
    h.on.get('renderer:ready')!()
    expect((await start()).ok).toBe(true)
    await new Promise((done) => setTimeout(done, 5_000))
    expect(h.terminals).toEqual([])
    says('Stop')
    await vi.waitFor(() => expect(prompts()).toContain('Get the search box merged'), 40_000)
  }, 60_000)
})

describe('a worker does not change a bot', () => {
  it('has no verb for bots or what they suggest, and changes a routine no more than another session', async () => {
    const { MCP_TOOLS } = await import('../../src/main/mcp/tool-catalog')
    expect(MCP_TOOLS.map((t) => t.op).filter((op) => /bot|suggest|proposal/i.test(op))).toEqual([])

    const rex = await bot()
    await call('automations:save', {
      name: 'Look at PRs',
      ownerBot: rex.id,
      mode: 'observe',
      folders: [repo],
      triggers: [{ kind: 'interval', everyMinutes: 60 }],
      do: { kind: 'prompt', prompt: 'Look.' }
    })
    const { items } = await call<{ items: { id: string }[] }>('automations:list')
    const made = await start()
    if (!made.ok) throw new Error(made.code)
    const { WIRED_TOOLS } = await import('../../src/main/mcp/tool-handlers')
    const update = WIRED_TOOLS.find((t) => t.op === 'update_automation')!
    const as = async (caller?: unknown): Promise<string> => {
      const res = await update.handler!({ id: items[0].id, set: { ownerBot: null } }, {
        folder: repo,
        folders: [],
        denyFolders: [],
        ...(caller ? { caller } : {})
      } as never)
      return JSON.stringify(res.content)
    }
    const worker = { role: 'job', workerId: made.worker.id, folder: repo, sessionId: 'x' }
    const plain = await as()
    expect(plain).toMatch(/ownerBot|BAD_ARGS/)
    expect(await as({ kind: 'worker', scope: worker })).toBe(plain)
  })
})
