/**
 * Automations P6 S-3: what `pty:create` and a park do for a worker's session. The harness is the one
 * of `pty-session-ended-routing.test.ts`: Electron and `node-pty` are fakes, the rest is real.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { noteWorkerSpawn } from '../src/main/automations/tick-sessions'
import { getTaskStates, ingest } from '../src/main/detect/task-state-hub'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  /** One killable fake per spawn, in spawn order. */
  spawned: [] as Array<{
    kill: ReturnType<typeof import('vitest').vi.fn>
    exit: (evt: { exitCode: number; signal?: number }) => void
  }>,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  /** The argv of each spawn, in the same order as `spawned`. */
  argv: [] as string[][],
  userDataDir: '',
  /** Set to make the next `spawn` throw, as node-pty does when posix_spawnp fails. */
  failNextSpawn: false,
  /** Set to hold the next `resolveClaudeBootArgs` until the promise it returns resolves. */
  holdBootArgs: undefined as Promise<void> | undefined,
  /** While on, the host port is asynchronous: messages wait here until the test delivers them. */
  deferPort: false,
  portQueue: [] as Array<() => void>
}))

// The port to the host, synchronous unless a test turns `deferPort` on (as a process boundary is).
vi.mock('../src/main/pty-host/protocol', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/pty-host/protocol')>()
  return {
    ...real,
    createPortPair: () =>
      real.createPortPair((deliver) => (h.deferPort ? void h.portQueue.push(deliver) : deliver()))
  }
})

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
    spawn: (_file: string, args: string[]): unknown => {
      h.argv.push(args)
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
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

let cwd: string
let stopSweep: () => void = () => {}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-worker-pty-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-worker-pty-cwd-'))
  const pty = await import('../src/main/pty')
  stopSweep = pty.stopHibernationSweep
  pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
})

afterAll(() => {
  stopSweep()
})

/** The spawn of a dispatched row, as the window asks for it. */
async function createRow(row: string, prePrompt: string): Promise<string> {
  const create = h.handlers.get('pty:create')
  if (!create) throw new Error('pty:create was not registered')
  return (await create(
    {},
    {
      cwd,
      cols: 80,
      rows: 24,
      kind: 'claude-new',
      sessionKey: row,
      spawnedBy: 'agent',
      bootOverride: { prePrompt }
    }
  )) as string
}

const UUID = /^[0-9a-f-]{36}$/

describe("a worker's first spawn", () => {
  it('answers the start with the id it was spawned under', async () => {
    const note = noteWorkerSpawn('first prompt A')
    note.bind('synthetic-a')
    await createRow('synthetic-a', 'first prompt A')

    const sessionId = await note.spawned
    expect(sessionId).toMatch(UUID)
    expect(h.argv.at(-1)).toContain(sessionId)
    expect(h.spawned.at(-1)!.kill).not.toHaveBeenCalled()
  })

  it('spawns nothing for a start that was given up', async () => {
    const note = noteWorkerSpawn('first prompt B')
    note.bind('synthetic-b')
    note.refuse()
    const before = h.spawned.length

    await expect(createRow('synthetic-b', 'first prompt B')).rejects.toThrow(/nothing was started/)
    expect(h.spawned).toHaveLength(before)
  })

  it('ends a process whose start was given up while it was being made', async () => {
    const note = noteWorkerSpawn('first prompt C')
    note.bind('synthetic-c')
    let release = (): void => {}
    h.holdBootArgs = new Promise<void>((r) => (release = r))
    const creating = createRow('synthetic-c', 'first prompt C')
    await vi.waitFor(() => expect(h.holdBootArgs).toBeUndefined())
    note.refuse()
    release()
    await creating

    expect(h.spawned.at(-1)!.kill).toHaveBeenCalled()
  })
})

describe('a park of a dispatched row', () => {
  it('forgets the task state held under the id minted for it', async () => {
    const note = noteWorkerSpawn('first prompt D')
    note.bind('synthetic-d')
    await createRow('synthetic-d', 'first prompt D')
    const sessionId = (await note.spawned) as string
    ingest({ sessionId, event: 'UserPromptSubmit', ts: Date.now(), source: 'hook' }, () => null)
    expect(getTaskStates().get(sessionId)).toBe('working')

    h.handlers.get('pty:park')!({}, 'synthetic-d')
    expect(getTaskStates().has(sessionId)).toBe(false)
  })
})
