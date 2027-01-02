/**
 * T545 F5, task 4.1: the row of a running agent session gets its client's id once the client lists it.
 * Its dot and its numbers move with it, before the renderer asks for them, and it stays bound to the
 * conversation its terminal went on with meanwhile.
 *
 * The real PTY host, router, hub and telemetry store, with the fake server-shaped client. node-pty is a
 * fake whose exit the test fires.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, describe, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  spawned: [] as Array<{ exit: (evt: { exitCode: number }) => void }>,
  userDataDir: ''
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.userDataDir, getAppPath: () => h.userDataDir },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => unknown) => void h.handlers.set(name, fn),
    on: (name: string, fn: (...args: unknown[]) => void) => void h.listeners.set(name, fn)
  }
}))
vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const fake = {
      pid: 4000 + h.spawned.length,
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

import type { AdapterEvent } from '../src/shared/agent-adapter'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import {
  adapterBindings,
  addRouterSink,
  resetAdapterRouterForTests,
  routeAdapterEvent,
  startAdapterRouter
} from '../src/main/adapter-router'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { getTaskState, observeRouted } from '../src/main/detect/task-state-hub'
import { getTelemetryPayload, ingestAdapterTelemetry } from '../src/main/telemetry-store'
import { createSignalMonitor, installSignalMonitor } from '../src/main/session-signal'
import { createServerPort, realServerPortDeps } from '../src/main/server-port'
import {
  createServerShapedAdapter,
  SERVER_SHAPED_MANIFEST,
  SERVER_SHAPED_PROVIDER_ID as P
} from './fakes/server-shaped-adapter'

const quiet = { info: () => {}, warn: () => {}, error: () => {} }

describe.skipIf(process.platform === 'win32')('a running agent session gets its own row', () => {
  let dir: string
  let undo: Array<() => void> = []
  let pty: typeof import('../src/main/pty')
  let bound: string[]
  let port: ReturnType<typeof createServerPort>

  beforeAll(async () => {
    h.userDataDir = mkdtempSync(join(realTmpdir(), 'rekey-ud-'))
    dir = mkdtempSync(join(realTmpdir(), 'rekey-'))
    // The host's own router sink is added on import, so the router is not reset after it.
    pty = await import('../src/main/pty')
    pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
    await loadExperimentalClients(async () => [P], {})
    port = createServerPort({ ...realServerPortDeps(), log: quiet, killGraceMs: 200 })
    const adapter = createServerShapedAdapter({ dir })
    undo = [
      registerFactoryForTests(P, { make: () => adapter, defaults: SERVER_SHAPED_MANIFEST }),
      // As `registerAdapterRouter` wires them.
      addRouterSink((r) => observeRouted(r, () => null, pty.resolveSessionAlias)),
      addRouterSink(({ event }) => {
        const row = event.ref.harnuSessionId
        if (row !== undefined) ingestAdapterTelemetry(pty.resolveSessionAlias(row), event)
      }),
      addRouterSink(({ event }) => {
        if (event.type !== 'identity.bound') return
        bound.push(`${pty.resolveSessionAlias(event.harnuSessionId)}>${event.nativeId}`)
      })
    ]
    await startAdapterRouter([P], {
      dataDir: '',
      log: quiet,
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: port
    })
  }, 20_000)
  beforeEach(() => void (bound = []))
  afterEach(() => {
    for (const p of h.spawned.splice(0)) p.exit({ exitCode: 0 })
  })
  afterAll(() => {
    pty.stopHibernationSweep()
    port.stopAllNow()
    for (const f of undo.reverse()) f()
    resetExperimentalClientsForTests()
    resetAdapterRouterForTests()
    for (const d of [dir, h.userDataDir]) rmSync(d, { recursive: true, force: true })
  })

  /** A new session's row, bound to `id`: resumed there, so that each test names its own. */
  const open = (sessionKey: string, resumeNativeId?: string): Promise<unknown> =>
    h.handlers.get('pty:create')!(
      {},
      {
        cwd: dir,
        cols: 80,
        rows: 24,
        sessionKey,
        agent: { provider: P, ...(resumeNativeId ? { resumeNativeId } : {}) }
      }
    ) as Promise<unknown>
  const rekey = (from: string, to: string): void => h.listeners.get('pty:rekey')!({}, from, to)
  const say = (row: string, nativeId: string, body: Record<string, unknown>): void =>
    routeAdapterEvent(P, {
      ref: { harnuSessionId: row, nativeId },
      at: Date.now(),
      ...body
    } as AdapterEvent)
  const works = (row: string, id: string): void =>
    say(row, id, { type: 'state.changed', state: 'working' })
  const uses = (row: string, id: string, sessionTokens: number): void =>
    say(row, id, { type: 'telemetry.updated', telemetry: { sessionTokens } })
  const moves = (row: string, to: string): void =>
    say(row, to, { type: 'identity.bound', harnuSessionId: row, nativeId: to })
  const numbers = (): Record<string, number | undefined> =>
    Object.fromEntries(getTelemetryPayload().perSession.map((t) => [t.sessionId, t.turnTokens]))

  it('its dot and its token count stay through the move', async () => {
    await open('synthetic-1', 'n-1a')
    uses('synthetic-1', 'n-1a', 0)
    works('synthetic-1', 'n-1a')
    uses('synthetic-1', 'n-1a', 1200)
    rekey('synthetic-1', 'n-1a')
    // The renderer asks `hooks:stateFor` right after it sent the re-key.
    expect(getTaskState('n-1a')).toBe('working')
    expect(getTaskState('synthetic-1')).toBeUndefined()
    expect(numbers()).toEqual({ 'n-1a': 1200 })
    uses('synthetic-1', 'n-1a', 1500)
    expect(numbers()).toEqual({ 'n-1a': 1500 })
  })

  it('goes with the terminal to a second conversation, and back', async () => {
    await open('synthetic-2', 'n-2a')
    rekey('synthetic-2', 'n-2a')
    moves('synthetic-2', 'n-2b')
    expect(bound.at(-1)).toBe('n-2a>n-2b')
    rekey('n-2a', 'n-2b')
    // Spent, though the router knows it by the row it was launched as.
    expect(adapterBindings()).toEqual([])
    works('synthetic-2', 'n-2b')
    expect([getTaskState('n-2a'), getTaskState('n-2b')]).toEqual([undefined, 'working'])
    moves('synthetic-2', 'n-2a')
    rekey('n-2b', 'n-2a')
    works('synthetic-2', 'n-2a')
    expect([getTaskState('n-2a'), getTaskState('n-2b')]).toEqual(['working', undefined])
  })

  it('its warning goes with it, and leaves the row of the conversation before (stp-10)', async () => {
    const marked = new Set<string>()
    const monitor = createSignalMonitor({
      deadlineMs: () => 1e6,
      setTimer: () => 0,
      clearTimer: () => {},
      onChange({ harnuSessionId, nativeId, modelAnswers }) {
        const row = harnuSessionId && pty.resolveSessionAlias(harnuSessionId)
        for (const id of [row, nativeId]) if (id) marked[modelAnswers ? 'add' : 'delete'](id)
      }
    })
    installSignalMonitor(monitor)
    const off = addRouterSink((r) => monitor.observe(r))
    try {
      await open('synthetic-5', 'n-5a')
      say('synthetic-5', 'n-5a', { type: 'session.started', provider: P, cwd: dir })
      rekey('synthetic-5', 'n-5a')
      say('synthetic-5', 'n-5a', {
        type: 'session.metadata.updated',
        metadata: { requestsAnsweredBy: 'model' }
      })
      expect([...marked]).toEqual(['n-5a'])
      moves('synthetic-5', 'n-5b')
      rekey('n-5a', 'n-5b')
      expect([...marked]).toEqual(['n-5b'])
    } finally {
      off()
      installSignalMonitor(null)
    }
  })

  it('a conversation it went on with before the row had its id is told again, at the new row', async () => {
    await open('synthetic-3', 'n-3a')
    moves('synthetic-3', 'n-3b')
    rekey('synthetic-3', 'n-3a')
    expect(bound.at(-1)).toBe('n-3a>n-3b')
    expect(adapterBindings()).toMatchObject([{ harnuSessionId: 'synthetic-3', nativeId: 'n-3b' }])
  })

  it('a past conversation opened again after its terminal ended speaks for itself', async () => {
    await open('n-4a', 'n-4a')
    moves('n-4a', 'n-4b')
    rekey('n-4a', 'n-4b')
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    await open('n-4a', 'n-4a')
    works('n-4a', 'n-4a')
    expect([getTaskState('n-4a'), getTaskState('n-4b')]).toEqual(['working', undefined])
  })
})
