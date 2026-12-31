/**
 * T545 E5 (plan D-4 (b)): the PTY host tells the signal monitor about the first Enter written into
 * the PTY of a client whose "no signal" clock starts at the first prompt (Antigravity). Both writers
 * count: `pty:write` (the operator's keys) and `writeHarnuBytes` (bytes Harnu chose). A PTY of a
 * client that counts from launch (Copilot), and a Claude PTY, are never looked at.
 *
 * The harness is `pty-agent-launch.test.ts`'s, with the real router and a real signal monitor wired
 * the way `adapter-router-ipc.ts` wires them; `resolveAgentLaunch` is a fake that announces the row
 * without a native id, as Antigravity's adapter does.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  /** One killable fake per spawn, in spawn order. */
  spawned: [] as Array<{
    kill: ReturnType<typeof import('vitest').vi.fn>
    exit: (evt: { exitCode: number; signal?: number }) => void
    command: string
    args: string[]
    env: Record<string, string>
  }>,
  launches: [] as Array<Record<string, unknown>>,
  /** What the login-shell PATH capture returns; null is a failed capture. */
  loginPath: null as string | null,
  failLaunch: false,
  /** T545 E1: launch the way a client that returns its own id does (no native id at launch). */
  returnedId: false,
  /** The fake launch says its prompt rode in on the command line (`--prompt-interactive`). */
  promptSubmitted: false,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  userDataDir: '',
  /** Set to make the next `spawn` throw, as node-pty does when posix_spawnp fails. */
  failNextSpawn: false,
  /** Set to hold the next `resolveClaudeBootArgs` until the promise it returns resolves. */
  holdBootArgs: undefined as Promise<void> | undefined
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (channel: string, fn: (...args: unknown[]) => void): void => {
      h.listeners.set(channel, fn)
    }
  }
}))

vi.mock('node-pty', async () => {
  const { vi: v } = await import('vitest')
  return {
    spawn: (command: string, args: string[], opts: { env: Record<string, string> }): unknown => {
      if (h.failNextSpawn) {
        h.failNextSpawn = false
        throw new Error('posix_spawnp failed.')
      }
      const fake = {
        pid: 4000 + h.spawned.length,
        exit: (_evt: { exitCode: number; signal?: number }): void => {},
        onData: (): void => {},
        onExit: (fn: (evt: { exitCode: number; signal?: number }) => void): void => {
          fake.exit = fn
        },
        write: (): void => {},
        resize: (): void => {},
        kill: v.fn(),
        command,
        args,
        env: opts.env,
        pause: (): void => {},
        resume: (): void => {}
      }
      h.spawned.push(fake)
      return fake
    }
  }
})

// The environment probes around the spawn, as in `pty-spawn-mcp-withholding.test.ts`.
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeBootArgs: async (
    _cwd: string | undefined,
    base: string[]
  ): Promise<{ args: string[]; env: Record<string, string> }> => {
    const hold = h.holdBootArgs
    h.holdBootArgs = undefined
    if (hold) await hold
    return { args: [...base], env: {} }
  },
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({})
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserProjectAutoOrganize: async (): Promise<boolean> => false,
  getUserProjectOrchestratorDefault: async (): Promise<boolean> => false
}))
vi.mock('../src/main/orchestrator-guard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isArmed: async (): Promise<boolean> => false,
  arm: async (): Promise<void> => {},
  shouldArmAtSpawn: (): boolean => false
}))
vi.mock('../src/main/extensions/extensions-loader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModeContract: async (): Promise<string> => ''
}))
vi.mock('../src/main/agent-launch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveAgentLaunch: async (opts: {
    provider: string
    harnuSessionId: string
    cwd: string
    messageTool?: (address: string) => Promise<string | undefined>
  }): Promise<unknown> => {
    h.launches.push(opts)
    if (h.failLaunch) {
      h.failLaunch = false
      throw new Error('CLIENT_DISABLED')
    }
    const { routeAdapterEvent } = await import('../src/main/adapter-router')
    if (h.returnedId || opts.provider === 'antigravity') {
      routeAdapterEvent(opts.provider, {
        ref: { harnuSessionId: opts.harnuSessionId },
        at: Date.now(),
        type: 'session.started',
        provider: opts.provider,
        cwd: opts.cwd,
        ...(h.promptSubmitted ? { promptSubmitted: true } : {})
      })
      return {
        spec: { command: '/opt/bin/returned', args: [], cwd: opts.cwd, env: {}, secretEnv: [] },
        nativeId: null,
        hooksDisabledByRepo: false,
        messageTool: false
      }
    }
    const nativeId = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const ref = { harnuSessionId: opts.harnuSessionId, nativeId }
    routeAdapterEvent(opts.provider, {
      ref,
      at: Date.now(),
      type: 'session.started',
      provider: opts.provider,
      cwd: opts.cwd
    })
    routeAdapterEvent(opts.provider, {
      ref,
      at: Date.now(),
      type: 'identity.bound',
      harnuSessionId: opts.harnuSessionId,
      nativeId
    })
    return {
      spec: {
        command: '/opt/bin/copilot',
        args: ['--session-id', nativeId, '--no-auto-update'],
        cwd: opts.cwd,
        env: { COPILOT_AUTO_UPDATE: 'false' },
        secretEnv: []
      },
      nativeId,
      hooksDisabledByRepo: false,
      // As the real one: the writer is called with the session's address (T545 D7).
      messageTool: opts.messageTool
        ? (await opts.messageTool(`${opts.provider}:${nativeId}`)) !== undefined
        : false
    }
  }
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<string | null> => h.loginPath
}))

import type { SignalMonitor } from '../src/main/session-signal'

/** Any deadline the monitor is given; not a client's M (Antigravity's is ANTIGRAVITY_FIRST_EVENT_MS). */
const TEST_DEADLINE_MS = 30_000
let cwd: string
let stopSweep: () => void = () => {}
let pty: typeof import('../src/main/pty')
let monitor: SignalMonitor
/** Rows whose M was started, in order. */
const armed: string[] = []
/** Every `noteSubmit` the PTY host made, by row. */
const submits: string[] = []

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-first-prompt-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-first-prompt-cwd-'))
  pty = await import('../src/main/pty')
  const router = await import('../src/main/adapter-router')
  const signal = await import('../src/main/session-signal')
  let row = ''
  monitor = signal.createSignalMonitor({
    deadlineMs: () => TEST_DEADLINE_MS,
    countsFrom: (p) => (p === 'antigravity' ? 'first-prompt' : 'launch'),
    setTimer: () => {
      armed.push(row)
      return armed.length
    },
    clearTimer: () => {},
    onChange: () => {}
  })
  const noteSubmit = monitor.noteSubmit.bind(monitor)
  monitor.noteSubmit = (r: string): void => {
    submits.push(r)
    row = r
    noteSubmit(r)
  }
  signal.installSignalMonitor(monitor)
  router.addRouterSink((e) => {
    if (e.event.type === 'session.started') row = String(e.event.ref.harnuSessionId)
    monitor.observe(e)
  })
  stopSweep = pty.stopHibernationSweep
  const window = { webContents: { send: (): void => {} } }
  pty.registerPtyHandlers(() => window as never)
})

afterAll(async () => {
  stopSweep()
  ;(await import('../src/main/session-signal')).installSignalMonitor(null)
})

beforeEach(() => {
  armed.length = 0
  submits.length = 0
})

function create(opts: Record<string, unknown>): Promise<string> {
  const handler = h.handlers.get('pty:create')
  if (!handler) throw new Error('pty:create was not registered')
  return handler({}, { cwd, cols: 80, rows: 24, ...opts }) as Promise<string>
}

const write = (ptyId: string, data: string): void => {
  const fn = h.listeners.get('pty:write')
  if (!fn) throw new Error('pty:write was not registered')
  fn({}, ptyId, data)
}

/** The row the last launch announced. */
const lastRow = (): string => String(h.launches.at(-1)!.harnuSessionId)

describe('the first Enter starts M for a first-prompt client', () => {
  it('pty:write: keys arm nothing, the Enter arms the row once', async () => {
    const id = await create({ agent: { provider: 'antigravity' } })
    const row = lastRow()
    expect(armed).toEqual([])
    write(id, 'h')
    write(id, 'i')
    expect(armed).toEqual([])
    write(id, '\r')
    expect(submits).toEqual([row])
    expect(armed).toEqual([row])
    write(id, '\r')
    expect(armed).toEqual([row])
  })

  it('writeHarnuBytes: an Enter Harnu writes arms the row too', async () => {
    const id = await create({ agent: { provider: 'antigravity' } })
    const row = lastRow()
    pty.writeHarnuBytes(id, 'notice')
    expect(armed).toEqual([])
    pty.writeHarnuBytes(id, '\r')
    expect(submits).toEqual([row])
    expect(armed).toEqual([row])
  })

  it('a paste holding several lines counts once', async () => {
    const id = await create({ agent: { provider: 'antigravity' } })
    write(id, '\x1b[200~one\rtwo\rthree\x1b[201~\r')
    expect(submits).toEqual([lastRow()])
    expect(armed).toEqual([lastRow()])
  })

  it('a launch with its prompt on the command line was armed at spawn; an Enter adds nothing', async () => {
    h.promptSubmitted = true
    const id = await create({ agent: { provider: 'antigravity', prompt: 'say hi' } })
    h.promptSubmitted = false
    const row = lastRow()
    expect(armed).toEqual([row])
    write(id, '\r')
    expect(armed).toEqual([row])
  })
})

describe('a PTY of a client that counts from launch is never looked at', () => {
  it('Copilot: armed at launch, and neither writer reports an Enter', async () => {
    const id = await create({ agent: { provider: 'copilot' } })
    expect(armed).toHaveLength(1)
    write(id, 'ls\r')
    pty.writeHarnuBytes(id, '\r')
    expect(submits).toEqual([])
    expect(armed).toHaveLength(1)
  })

  it('Claude: neither writer reports an Enter', async () => {
    const id = await create({ kind: 'claude-new' })
    armed.length = 0
    write(id, 'hello\r')
    pty.writeHarnuBytes(id, '\r')
    expect(submits).toEqual([])
    expect(armed).toEqual([])
  })
})
