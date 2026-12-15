import { describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from '../helpers/tmp'
import {
  RETRY_WINDOW_MS,
  injectedPluginDirs,
  shouldRetryWithoutSideload,
  stripInjectedPluginDirs
} from '../../src/main/companion/sideload-retry-core'

// For the last case, which drives the real `pty.ts`.
const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  procs: [] as Array<{
    paused: number
    exit(evt: { exitCode: number }): void
  }>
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
    on: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    }
  }
}))
vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const proc = {
      pid: 4000 + h.procs.length,
      paused: 0,
      exit: (_evt: { exitCode: number }): void => {},
      onData: (): void => {},
      onExit: (cb: (evt: { exitCode: number }) => void): void => {
        proc.exit = cb
      },
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => void proc.paused++,
      resume: (): void => {}
    }
    h.procs.push(proc)
    return proc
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
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({})
}))
vi.mock('../../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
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

const base = { injected: true, exitCode: 1, livedMs: 800, helloSeen: false, retried: false }

describe('shouldRetryWithoutSideload', () => {
  it('retry truth table', () => {
    expect(shouldRetryWithoutSideload(base)).toBe(true)
    // flip any one input and it is false
    expect(shouldRetryWithoutSideload({ ...base, injected: false })).toBe(false)
    expect(shouldRetryWithoutSideload({ ...base, exitCode: 0 })).toBe(false)
    expect(shouldRetryWithoutSideload({ ...base, livedMs: RETRY_WINDOW_MS })).toBe(false)
    expect(shouldRetryWithoutSideload({ ...base, livedMs: 12_000 })).toBe(false)
    expect(shouldRetryWithoutSideload({ ...base, helloSeen: true })).toBe(false)
    expect(shouldRetryWithoutSideload({ ...base, retried: true })).toBe(false)
  })

  it('just under the window still retries; any non-zero code counts', () => {
    expect(shouldRetryWithoutSideload({ ...base, livedMs: RETRY_WINDOW_MS - 1 })).toBe(true)
    expect(shouldRetryWithoutSideload({ ...base, exitCode: 137 })).toBe(true)
  })
})

describe('injectedPluginDirs and stripInjectedPluginDirs', () => {
  const user = ['--model', 'x', '--plugin-dir', '/user/own']

  it('finds the directories Harnu added, not the user’s', () => {
    const after = [
      '--model',
      'x',
      '--plugin-dir',
      '/c',
      '--plugin-dir',
      '/user/own',
      '--plugin-dir',
      '/skills'
    ]
    expect(injectedPluginDirs(user, after)).toEqual(['/c', '/skills'])
    expect(injectedPluginDirs(user, user)).toEqual([])
  })

  it('strips only Harnu’s flags', () => {
    const argv = [
      '--model',
      'x',
      '--plugin-dir',
      '/c',
      '--plugin-dir',
      '/user/own',
      '--plugin-dir',
      '/skills',
      '--',
      'keep --plugin-dir /c in the prompt'
    ]
    expect(stripInjectedPluginDirs(argv, ['/c', '/skills'])).toEqual([
      '--model',
      'x',
      '--plugin-dir',
      '/user/own',
      '--',
      'keep --plugin-dir /c in the prompt'
    ])
  })

  it('strips the =<dir> spelling too and is a no-op with nothing injected', () => {
    expect(stripInjectedPluginDirs(['--plugin-dir=/c', '--x'], ['/c'])).toEqual(['--x'])
    const argv = ['--plugin-dir', '/u']
    expect(stripInjectedPluginDirs(argv, [])).toEqual(argv)
  })
})

describe('the replacement process (S-3b-1)', () => {
  it('a sideload replacement of a paused pty is paused again', async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-sideload-ud-'))
    const cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-sideload-cwd-'))
    const pty = await import('../../src/main/pty')
    pty.registerPtyHandlers(() => null)
    pty.setCompanionSpawnProvider(async () => ({
      pluginDir: path.join(cwd, 'companion'),
      mintToken: () => 'token'
    }))
    const id = (await h.handlers.get('pty:create')!(
      {},
      { kind: 'claude-new', sessionKey: 'synthetic-paused', cwd, cols: 80, rows: 24 }
    )) as string
    h.handlers.get('pty:flow:pause')!({}, id)
    expect(h.procs[0].paused).toBe(1)

    h.procs[0].exit({ exitCode: 1 })
    await vi.waitFor(() => expect(h.procs).toHaveLength(2))
    await vi.waitFor(() => expect(h.procs[1].paused).toBe(1))
    pty.stopHibernationSweep()
  })
})
