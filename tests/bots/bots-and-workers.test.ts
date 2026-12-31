/**
 * Automations P8 beside P6: a bot must not get past its rules through a worker, and a worker must not
 * change a bot. The app's own code runs: `registerWorkers`, the bots' store and records, and `pty:create`.
 * Only the edges are replaced: Electron, the terminals, and the window, which answers as the real one does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { BotSaved } from '../../src/main/bots/ipc'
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
  on: new Map<string, () => void>(),
  terminals: [] as Terminal[]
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
