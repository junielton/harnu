/**
 * T545 C4, PR #484 review: the PTY host routes `session.ended` for a Claude session however its
 * process ends — naturally, by the operator's close, or by a park. Electron's `ipcMain` and
 * `node-pty`'s `spawn` are mocked; each fake keeps its `onExit` callback so the test fires the
 * exit itself, after the close or park has already run.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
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
  }>,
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
    spawn: (): unknown => {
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

import type { RoutedEvent } from '../src/main/adapter-router'

const CLOSED = '33333333-3333-4333-8333-333333333333'
const PARKED = '44444444-4444-4444-8444-444444444444'
const NATURAL = '55555555-5555-4555-8555-555555555555'
const FAILED = '66666666-6666-4666-8666-666666666666'
const REOPENED_CLOSE = '77777777-7777-4777-8777-777777777777'
const REOPENED_PARK = '88888888-8888-4888-8888-888888888888'
const REOPENING = '99999999-9999-4999-8999-999999999999'
const CANCELLED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UNTOUCHED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const QUITTING = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const SETTLED = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SETTLED_FAILED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'

let cwd: string
let stopSweep: () => void = () => {}
const routed: RoutedEvent[] = []

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ended-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ended-cwd-'))
  const pty = await import('../src/main/pty')
  const router = await import('../src/main/adapter-router')
  router.addRouterSink((e) => routed.push(e))
  stopSweep = pty.stopHibernationSweep
  const window = { webContents: { send: (): void => {} } }
  pty.registerPtyHandlers(() => window as never)
})

afterAll(() => {
  stopSweep()
})

/** Start a resumed Claude session under `sessionKey`; returns its fake and its pty id. */
async function startSession(
  sessionKey: string
): Promise<{ fake: (typeof h.spawned)[number]; id: string }> {
  const create = h.handlers.get('pty:create')
  if (!create) throw new Error('pty:create was not registered')
  const id = (await create(
    {},
    { cwd, cols: 80, rows: 24, kind: 'claude-resume', claudeSessionId: sessionKey, sessionKey }
  )) as string
  return { fake: h.spawned[h.spawned.length - 1], id }
}

const endedFor = (key: string): Array<{ reason: string }> =>
  routed
    .filter((r) => r.event.type === 'session.ended' && r.event.ref.harnuSessionId === key)
    .map((r) => r.event as unknown as { reason: string })

/**
 * PR #484 review: `destroyPty` and `hibernateSession` drop the session index entry before the
 * async `onExit` runs, so a close or a park must still route `session.ended` (and release the
 * router binding) under the key the session had when it was killed.
 */
describe('session.ended on every way a Claude PTY ends', () => {
  it('routes it on a natural exit', async () => {
    const { fake } = await startSession(NATURAL)
    fake.exit({ exitCode: 0 })
    expect(endedFor(NATURAL).map((e) => e.reason)).toEqual(['natural'])
  })

  it('routes it when the operator closes the session (pty:destroy)', async () => {
    const { fake, id } = await startSession(CLOSED)
    const destroy = h.listeners.get('pty:destroy')
    if (!destroy) throw new Error('pty:destroy was not registered')
    destroy({}, id)
    expect(fake.kill).toHaveBeenCalled()
    fake.exit({ exitCode: 0, signal: 1 })
    expect(endedFor(CLOSED).map((e) => e.reason)).toEqual(['natural'])
  })

  it('routes it with reason park when the session is parked', async () => {
    const { fake } = await startSession(PARKED)
    const park = h.handlers.get('pty:park')
    if (!park) throw new Error('pty:park was not registered')
    park({}, PARKED)
    expect(fake.kill).toHaveBeenCalled()
    fake.exit({ exitCode: 0, signal: 1 })
    expect(endedFor(PARKED).map((e) => e.reason)).toEqual(['park'])
  })
})

/**
 * PR #479 review: a row closed or parked and reopened before the old process exits has a new PTY
 * under the same key, so the old exit must not route `session.ended` for it: that would release
 * the new launch's binding. The new PTY's own exit still routes it.
 */
describe('session.ended when the session reopens before the old process exits', () => {
  it('skips the old exit after a close and reopen', async () => {
    const { fake: old, id } = await startSession(REOPENED_CLOSE)
    const destroy = h.listeners.get('pty:destroy')
    if (!destroy) throw new Error('pty:destroy was not registered')
    destroy({}, id)
    const { fake: next } = await startSession(REOPENED_CLOSE)
    old.exit({ exitCode: 0, signal: 1 })
    expect(endedFor(REOPENED_CLOSE)).toEqual([])
    next.exit({ exitCode: 0 })
    expect(endedFor(REOPENED_CLOSE).map((e) => e.reason)).toEqual(['natural'])
  })

  it('skips the old exit after a park and reopen', async () => {
    const { fake: old } = await startSession(REOPENED_PARK)
    const park = h.handlers.get('pty:park')
    if (!park) throw new Error('pty:park was not registered')
    park({}, REOPENED_PARK)
    const { fake: next } = await startSession(REOPENED_PARK)
    old.exit({ exitCode: 0, signal: 1 })
    expect(endedFor(REOPENED_PARK)).toEqual([])
    next.exit({ exitCode: 0 })
    expect(endedFor(REOPENED_PARK).map((e) => e.reason)).toEqual(['natural'])
  })
})

/**
 * PR #479 review: the reopen announces and binds the row at the adapter call, before its PTY is in
 * the session index, so an old exit landing while the launch is still awaiting must not route
 * `session.ended` either.
 */
describe('session.ended when the old process exits while the reopen is still launching', () => {
  it('skips the old exit mid-launch, and the new PTY still routes its own end', async () => {
    const { fake: old, id } = await startSession(REOPENING)
    const destroy = h.listeners.get('pty:destroy')
    if (!destroy) throw new Error('pty:destroy was not registered')
    destroy({}, id)
    let release: () => void = () => {}
    h.holdBootArgs = new Promise<void>((resolve) => {
      release = resolve
    })
    const reopening = startSession(REOPENING)
    await vi.waitFor(() => expect(h.holdBootArgs).toBeUndefined())
    old.exit({ exitCode: 0, signal: 1 })
    expect(endedFor(REOPENING)).toEqual([])
    release()
    const { fake: next } = await reopening
    next.exit({ exitCode: 0 })
    expect(endedFor(REOPENING).map((e) => e.reason)).toEqual(['natural'])
  })
})

/**
 * PR #492 review: the adapter announces `session.started` while the argv is still being built, so a
 * launch that fails after it (here node-pty's own spawn) must route `session.ended`, or the signal
 * monitor flags a row that has no process as "no signal" and never lets it go.
 */
describe('session.ended when the launch fails after session.started', () => {
  it('routes it with reason failed and still rejects the create', async () => {
    h.failNextSpawn = true
    await expect(startSession(FAILED)).rejects.toThrow('posix_spawnp failed.')
    expect(endedFor(FAILED).map((e) => e.reason)).toEqual(['failed'])
  })
})

/** Start a launch and stop it where it awaits its boot args, before anything is spawned. */
async function heldLaunch(
  key: string
): Promise<{ done: Promise<unknown>; release: () => void; spawnedBefore: number }> {
  let release: () => void = () => {}
  h.holdBootArgs = new Promise<void>((resolve) => {
    release = resolve
  })
  const spawnedBefore = h.spawned.length
  const done = startSession(key)
  done.catch(() => {})
  await vi.waitFor(() => expect(h.holdBootArgs).toBeUndefined())
  return { done, release, spawnedBefore }
}

/** A close while the launch is still being prepared: the row is gone, so nothing may start. */
describe('a launch cancelled before it spawns', () => {
  const cancel = (key: string): void => {
    const listener = h.listeners.get('pty:cancelCreate')
    if (!listener) throw new Error('pty:cancelCreate was not registered')
    listener({}, key)
  }

  it('spawns nothing and ends the row it had announced', async () => {
    const { done, release, spawnedBefore } = await heldLaunch(CANCELLED)

    cancel(CANCELLED)
    release()

    await expect(done).rejects.toThrow('closed before it started')
    expect(h.spawned).toHaveLength(spawnedBefore)
    expect(endedFor(CANCELLED).map((e) => e.reason)).toEqual(['failed'])
  })

  it('does not touch a launch of another row, or a later one of the same row', async () => {
    const { done, release, spawnedBefore } = await heldLaunch(UNTOUCHED)

    cancel(CANCELLED)
    release()
    await done
    await startSession(CANCELLED)

    expect(h.spawned).toHaveLength(spawnedBefore + 2)
  })

  it('keeps nothing of a launch once it settles, spawned, refused or failed', async () => {
    const { preparingLaunchCount } = await import('../src/main/pty')
    const { done, release } = await heldLaunch(SETTLED)
    expect(preparingLaunchCount()).toBe(1)
    release()
    await done
    expect(preparingLaunchCount()).toBe(0)

    h.failNextSpawn = true
    await expect(startSession(SETTLED_FAILED)).rejects.toThrow('posix_spawnp failed.')
    expect(preparingLaunchCount()).toBe(0)
  })

  // Last: it kills every PTY of this file.
  it('quitting stops a launch that is still being prepared', async () => {
    const { done, release, spawnedBefore } = await heldLaunch(QUITTING)
    const { killAllPtys } = await import('../src/main/pty')

    killAllPtys()
    release()

    await expect(done).rejects.toThrow('closed before it started')
    expect(h.spawned).toHaveLength(spawnedBefore)
  })
})
