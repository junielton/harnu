/**
 * Tabs shell S-2, AC-7, main side: the real parking sweep never parks a session the renderer
 * reported on screen (`pty:setOnScreen`), and still parks a cold one that is not.
 *
 * `tests/visible-sessions.test.ts` pins `OnScreenSessions` and `evaluateFleet` as pure pieces.
 * This suite drives the wiring between them inside `pty.ts`: electron's `ipcMain` and
 * `node-pty`'s `spawn` are mocked, the sessions are created through the real `pty:create`
 * handler, and the 60 s sweep interval `registerPtyHandlers` installs is what parks them.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  /** One killable fake per spawn, in spawn order. */
  spawned: [] as Array<{ kill: ReturnType<typeof import('vitest').vi.fn> }>,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  userDataDir: ''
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
    spawn: (): unknown => {
      const fake = {
        pid: 4000 + h.spawned.length,
        onData: (): void => {},
        onExit: (): void => {},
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

// A short hard-idle threshold and a ceiling the two sessions never reach, so only the sweep
// can park anything.
vi.mock('../src/main/monitor/policy-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPolicy: () => ({ maxLive: 50, lruIdleMs: 60_000, hardIdleMs: 60_000 })
}))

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
  ): Promise<{ args: string[]; env: Record<string, string> }> => ({ args: [...base], env: {} }),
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

/** Sample session uuids: the one the renderer shows and a cold one it does not. */
const ON = '11111111-1111-4111-8111-111111111111'
const OFF = '22222222-2222-4222-8222-222222222222'

let cwd: string
let stopSweep: () => void = () => {}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-onscreen-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-onscreen-cwd-'))
  // Fake only the interval and the clock: the sweep timer and `Date.now()` move together,
  // while the spawn path's own awaits run for real.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  const pty = await import('../src/main/pty')
  stopSweep = pty.stopHibernationSweep
  const window = {
    webContents: {
      send: (channel: string, payload: unknown): void => {
        h.sent.push({ channel, payload })
      }
    }
  }
  pty.registerPtyHandlers(() => window as never)
})

afterAll(() => {
  stopSweep()
  vi.useRealTimers()
})

/** Start a resumed Claude session under `sessionKey` through the real `pty:create`. */
async function startSession(sessionKey: string): Promise<{ kill: ReturnType<typeof vi.fn> }> {
  const create = h.handlers.get('pty:create')
  if (!create) throw new Error('pty:create was not registered')
  const before = h.spawned.length
  await create(
    {},
    { cwd, cols: 80, rows: 24, kind: 'claude-resume', claudeSessionId: sessionKey, sessionKey }
  )
  expect(h.spawned.length).toBe(before + 1)
  return h.spawned[h.spawned.length - 1]
}

const parkedKeys = (): string[] =>
  h.sent
    .filter((m) => m.channel === 'pty:hibernated')
    .map((m) => (m.payload as { sessionKey: string }).sessionKey)

describe('the parking sweep and the sessions on screen (AC-7, main side)', () => {
  it('never parks a session on screen and still parks a cold one that is not', async () => {
    const onScreen = await startSession(ON)
    const offScreen = await startSession(OFF)

    const setOnScreen = h.listeners.get('pty:setOnScreen')
    if (!setOnScreen) throw new Error('pty:setOnScreen was not registered')
    setOnScreen({}, [ON])

    // Both go cold past the hard-idle threshold; the 60 s sweep runs twice.
    vi.advanceTimersByTime(2 * 60_000 + 1_000)

    expect(parkedKeys()).toEqual([OFF])
    expect(offScreen.kill).toHaveBeenCalled()
    expect(onScreen.kill).not.toHaveBeenCalled()

    // Once the renderer takes it off screen, the next sweep may park it.
    setOnScreen({}, [])
    vi.advanceTimersByTime(60_000)
    expect(parkedKeys()).toEqual([OFF, ON])
    expect(onScreen.kill).toHaveBeenCalled()
  })
})
