import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realTmpdir } from './helpers/tmp'
import {
  runCreateSession,
  MATERIALIZE_DEADLINE_MS,
  type CreateSessionDeps,
  type Materialization
} from '../src/main/mcp/create-session-core'
import {
  tryReserveInFlight,
  attachSyntheticId,
  releaseInFlight,
  releaseIfCurrentHolder,
  _resetInFlightRegistry
} from '../src/main/mcp/agent-inflight-registry'

const h = vi.hoisted(() => ({
  userDataDir: '',
  open: '',
  spawnThrows: false,
  procs: [] as Array<{ exit(evt: { exitCode: number }): void }>,
  /** What the folder scan finds: a pane is only routed to a folder it knows. */
  scanned: [] as Array<{ path: string; sessions: unknown[] }>,
  handlers: new Map<string, (...args: unknown[]) => unknown>()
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
  Notification: class {},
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
    if (h.spawnThrows) throw new Error('spawn claude ENOENT')
    const proc = {
      pid: 4000 + h.procs.length,
      exit: (_evt: { exitCode: number }): void => {},
      onData: (): void => {},
      onExit: (cb: (evt: { exitCode: number }) => void): void => {
        proc.exit = cb
      },
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {}
    }
    h.procs.push(proc)
    return proc
  }
}))
// The environment probes around a Claude spawn, as in `pty-session-ended-routing.test.ts`.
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
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => h.scanned
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [{ path: h.open }] }),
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

import { registerCommandBridge } from '../src/main/command-bridge-ipc'
import { handleToolCall, registerMcpServer } from '../src/main/mcp/server'
import { releaseResolvedInflightReservations, WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { writeMcpAsk } from '../src/main/mcp/prefs'
import { _resetIdempotencyRegistry } from '../src/main/mcp/idempotency-registry'
import {
  _resetInflightRegistry,
  evictObservedSessions,
  listInflightSessions,
  INFLIGHT_TTL_MS
} from '../src/main/mcp/inflight-session-registry'
import { isInFlight } from '../src/main/mcp/agent-inflight-registry'
import * as pty from '../src/main/pty'

/**
 * ADR-0003 / this card: `create_session`'s `ok:true` must mean the session
 * MATERIALIZED, never merely "dispatched". `runCreateSession` is the pure
 * decision `createSessionHandler` (tool-handlers.ts, a thin shell) delegates
 * to — bridge/registry collaborators are injected here as plain fakes, no
 * Electron, no fake timers (per ADR-0001).
 */

function harness(overrides: Partial<CreateSessionDeps> = {}): {
  deps: CreateSessionDeps
  released: string[]
  attached: Array<{ folder: string; syntheticId: string }>
} {
  const released: string[] = []
  const attached: Array<{ folder: string; syntheticId: string }> = []
  const deps: CreateSessionDeps = {
    dispatchCreate: vi.fn(async () => ({ syntheticId: 'synthetic-1', correlationId: 'corr-1' })),
    awaitMaterialization: vi.fn(async () => null),
    tryReserve: vi.fn(() => true),
    attachSyntheticId: vi.fn((folder: string, syntheticId: string) => {
      attached.push({ folder, syntheticId })
    }),
    release: vi.fn((folder: string) => {
      released.push(folder)
    }),
    ...overrides
  }
  return { deps, released, attached }
}

function parse(result: Awaited<ReturnType<typeof runCreateSession>>): Record<string, unknown> {
  const first = result.content[0]
  expect(first.type).toBe('text')
  return JSON.parse((first as { text: string }).text)
}

describe('runCreateSession — materialization', () => {
  it('returns ok:false and holds the reservation when the spawn never materializes (BUG-58: does NOT release)', async () => {
    const { deps, released } = harness({
      awaitMaterialization: vi.fn(async () => null)
    })
    const result = await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    expect(result.isError).toBe(true)
    const payload = parse(result)
    expect(payload.error).toBe('SPAWN_NOT_MATERIALIZED')
    // BUG-58: a materialization timeout no longer releases the folder's
    // single-occupancy claim — the dispatched session may still land, and a
    // blind retry into a freed folder would race a second process into it.
    // Ownership of the eventual release transfers to the in-flight registry's
    // eviction path (materialize-late or TTL reap), not runCreateSession.
    expect(released).toEqual([])
  })

  it('carries the syntheticId in the timeout ACK so the caller can adopt/poll it (BUG-58)', async () => {
    const { deps } = harness({
      dispatchCreate: vi.fn(async () => ({ syntheticId: 'synthetic-timeout-1' })),
      awaitMaterialization: vi.fn(async () => null)
    })
    const result = await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    const payload = parse(result)
    expect(payload.error).toBe('SPAWN_NOT_MATERIALIZED')
    expect(payload.syntheticId).toBe('synthetic-timeout-1')
  })

  it('returns ok:true with the materialized sessionId when materialization lands in time', async () => {
    const mat: Materialization = {
      syntheticId: 'synthetic-1',
      sessionId: 'real-uuid-1',
      folder: '/home/u/repo'
    }
    const { deps } = harness({
      awaitMaterialization: vi.fn(async () => mat)
    })
    const result = await runCreateSession(
      '/home/u/repo',
      { folder: '/home/u/repo' },
      { effectiveModel: 'sonnet', effectiveEffort: 'high' },
      deps
    )
    expect(result.isError).toBeUndefined()
    const payload = parse(result)
    expect(payload.ok).toBe(true)
    expect(payload.effectiveModel).toBe('sonnet')
    expect((payload.result as Record<string, unknown>).sessionId).toBe('real-uuid-1')
  })

  it('never claims ok:true when the dispatch itself failed (e.g. FOLDER_NOT_FOUND) — never awaits materialization', async () => {
    const awaitMaterialization = vi.fn(async () => null)
    const { deps } = harness({
      dispatchCreate: vi.fn(async () => ({ error: 'FOLDER_ADOPT_TIMEOUT' })),
      awaitMaterialization
    })
    const result = await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    const payload = parse(result)
    expect(payload.ok).toBe(false)
    expect(awaitMaterialization).not.toHaveBeenCalled()
  })

  it('records the syntheticId against the folder before awaiting materialization (AC5 lookup wiring)', async () => {
    const { deps, attached } = harness({ awaitMaterialization: vi.fn(async () => null) })
    await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    expect(attached).toEqual([{ folder: '/home/u/repo', syntheticId: 'synthetic-1' }])
  })

  it('passes the configured deadline through to awaitMaterialization', async () => {
    const awaitMaterialization = vi.fn(async () => null)
    const { deps } = harness({ awaitMaterialization })
    await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps, 5_000)
    expect(awaitMaterialization).toHaveBeenCalledWith('synthetic-1', 5_000)
  })

  it('defaults the deadline to MATERIALIZE_DEADLINE_MS', async () => {
    const awaitMaterialization = vi.fn(async () => null)
    const { deps } = harness({ awaitMaterialization })
    await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    expect(awaitMaterialization).toHaveBeenCalledWith('synthetic-1', MATERIALIZE_DEADLINE_MS)
  })
})

describe('runCreateSession — single occupancy (AC3)', () => {
  it('refuses (steerable, never a silent queue) when the folder already has a spawn in flight', async () => {
    const dispatchCreate = vi.fn(async () => ({ syntheticId: 'synthetic-1' }))
    const { deps } = harness({
      tryReserve: vi.fn(() => false),
      dispatchCreate
    })
    const result = await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    expect(result.isError).toBe(true)
    const payload = parse(result)
    expect(payload.error).toBe('SESSION_ALREADY_IN_FLIGHT')
    // Never dispatched at all — the refusal happens before any renderer round trip.
    expect(dispatchCreate).not.toHaveBeenCalled()
  })

  it('always releases occupancy exactly once, even when dispatchCreate throws', async () => {
    const { deps, released } = harness({
      dispatchCreate: vi.fn(async () => {
        throw new Error('boom')
      })
    })
    await expect(
      runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    ).rejects.toThrow('boom')
    expect(released).toEqual(['/home/u/repo'])
  })
})

describe('runCreateSession — post-deadline commit guard (BUG-33 AC5)', () => {
  it('refuses to dispatch when the deadline already fired, without ever calling dispatchCreate', async () => {
    const dispatchCreate = vi.fn(async () => ({ syntheticId: 'synthetic-1' }))
    const { deps, released } = harness({ dispatchCreate, deadlineFired: () => true })
    const result = await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    expect(result.isError).toBe(true)
    expect((result.content[0] as { text: string }).text).toContain('DEADLINE_FIRED')
    expect(dispatchCreate).not.toHaveBeenCalled()
    // The occupancy claim is still released so a fresh retry is never
    // refused as a phantom duplicate (mirrors AC3's guarantee).
    expect(released).toEqual(['/home/u/repo'])
  })

  it('dispatches normally when no deadlineFired guard is supplied (backward compatible)', async () => {
    const dispatchCreate = vi.fn(async () => ({ syntheticId: 'synthetic-1' }))
    const { deps } = harness({ dispatchCreate, awaitMaterialization: vi.fn(async () => null) })
    await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    expect(dispatchCreate).toHaveBeenCalled()
  })

  it('dispatches normally when deadlineFired reports false', async () => {
    const dispatchCreate = vi.fn(async () => ({ syntheticId: 'synthetic-1' }))
    const { deps } = harness({
      dispatchCreate,
      deadlineFired: () => false,
      awaitMaterialization: vi.fn(async () => null)
    })
    await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    expect(dispatchCreate).toHaveBeenCalled()
  })
})

describe('runCreateSession — BUG-58: held reservation closes the double-spawn hole', () => {
  // Wires runCreateSession to the REAL agent-inflight-registry.ts (not the
  // mock harness) to prove the end-to-end contract: a timeout holds the
  // folder's occupancy claim, a retry into that same folder is refused, and
  // the claim is only released once the inflight registration resolves
  // (materializes late or is reaped) — exactly what tool-handlers.ts wires
  // via evictObservedSessions + releaseIfCurrentHolder.
  beforeEach(() => _resetInFlightRegistry())
  afterEach(() => _resetInFlightRegistry())

  function realDeps(overrides: Partial<CreateSessionDeps> = {}): CreateSessionDeps {
    return {
      dispatchCreate: vi.fn(async () => ({ syntheticId: 'synthetic-real-1' })),
      awaitMaterialization: vi.fn(async () => null),
      tryReserve: (f) => tryReserveInFlight(f),
      attachSyntheticId: (f, syntheticId) => attachSyntheticId(f, syntheticId),
      release: (f) => releaseInFlight(f),
      ...overrides
    }
  }

  it('a retry into the same folder is refused with SESSION_ALREADY_IN_FLIGHT after a timeout', async () => {
    const first = await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, realDeps())
    expect(parse(first).error).toBe('SPAWN_NOT_MATERIALIZED')

    const retry = await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, realDeps())
    expect(parse(retry).error).toBe('SESSION_ALREADY_IN_FLIGHT')
  })

  it('releases the reservation once the inflight registration resolves, allowing a fresh retry', async () => {
    const timedOut = await runCreateSession(
      '/home/u/repo',
      { folder: '/home/u/repo' },
      {},
      realDeps()
    )
    const syntheticId = parse(timedOut).syntheticId as string
    expect(syntheticId).toBe('synthetic-real-1')
    expect(tryReserveInFlight('/home/u/repo')).toBe(false) // still held

    // The moment the spawn is later observed on disk (or reaped), the SAME
    // release path tool-handlers.ts wires fires here directly.
    releaseIfCurrentHolder('/home/u/repo', syntheticId)

    expect(tryReserveInFlight('/home/u/repo')).toBe(true) // freed
    releaseInFlight('/home/u/repo') // cleanup for the next test
  })

  it('does NOT release a folder reservation belonging to a different (newer) syntheticId', async () => {
    // Simulate: the timed-out spawn's folder claim was already released by
    // some other path and re-reserved by a brand-new create_session before
    // the stale eviction runs.
    tryReserveInFlight('/home/u/repo')
    attachSyntheticId('/home/u/repo', 'synthetic-new')

    releaseIfCurrentHolder('/home/u/repo', 'synthetic-stale')

    expect(tryReserveInFlight('/home/u/repo')).toBe(false) // still held by the new spawn
  })
})

describe('runCreateSession — the proactive hint (Missions v4 S-34)', () => {
  const materialized = (): Partial<CreateSessionDeps> => ({
    awaitMaterialization: vi.fn(async (syntheticId: string): Promise<Materialization> => ({
      syntheticId,
      sessionId: 'real-session-1',
      folder: '/home/u/repo'
    }))
  })

  it('adds the fields `hint` returns to the ACK of a materialized session', async () => {
    const { deps } = harness({
      ...materialized(),
      hint: vi.fn(async () => ({ missionHint: 'call mission_create' }))
    })
    const ack = parse(await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps))
    expect(ack.ok).toBe(true)
    expect(ack.missionHint).toBe('call mission_create')
  })

  it('never lets a failing hint fail the ACK of a session that is alive', async () => {
    const { deps } = harness({
      ...materialized(),
      hint: vi.fn(async () => {
        throw new Error('records unreadable')
      })
    })
    const ack = parse(await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps))
    expect(ack.ok).toBe(true)
    expect(ack.missionHint).toBeUndefined()
  })

  it('does not run the hint for a spawn that did not materialize', async () => {
    const hint = vi.fn(async () => ({ missionHint: 'x' }))
    const { deps } = harness({ hint })
    await runCreateSession('/home/u/repo', { folder: '/home/u/repo' }, {}, deps)
    expect(hint).not.toHaveBeenCalled()
  })
})

/**
 * The whole path in main (spec 2026-12-09 typing path, S-3b-1; AC-11): the real verb, the real
 * command bridge and the real `pty:create`, with a fake window that opens the PTY as the renderer
 * does. A spawn that is known to have failed frees the folder; one that only timed out does not.
 */
describe('create_session over a spawn that did not work', () => {
  const create = WIRED_TOOLS.find((t) => t.op === 'create_session')!
  let bridge: ReturnType<typeof registerCommandBridge>
  /** What the fake window does when it is asked for a session. */
  let opensPty: 'before the ack' | 'never'
  const keys: string[] = []

  function fakeWindow(): unknown {
    const send = (channel: string, message: { requestId: string; command: string }): void => {
      if (channel !== 'renderer:command' || message.command !== 'session.create') return
      const key = `synthetic-${keys.length + 1}-${Math.random().toString(36).slice(2, 8)}`
      keys.push(key)
      void (async () => {
        // An answer over IPC never arrives inside the send.
        await new Promise((resolve) => setImmediate(resolve))
        if (opensPty === 'before the ack') {
          await (
            h.handlers.get('pty:create')!(
              {},
              { kind: 'claude-new', sessionKey: key, cwd: h.open, cols: 80, rows: 24 }
            ) as Promise<string>
          ).catch(() => {})
        }
        h.handlers.get('renderer:command:ack')!(
          {},
          { requestId: message.requestId, result: { syntheticId: key } }
        )
      })()
    }
    return { isDestroyed: (): boolean => false, webContents: { send } }
  }

  const call = async (): Promise<Record<string, unknown>> => {
    const res: CallToolResult = await handleToolCall(create, { folder: h.open })
    const text = (res.content[0] as { text: string }).text
    try {
      return JSON.parse(text)
    } catch {
      return { error: text }
    }
  }

  const reserved = (): boolean => isInFlight(h.open)

  beforeAll(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ack-ud-'))
    h.open = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ack-open-'))
    pty.registerPtyHandlers(() => null)
  })

  beforeEach(async () => {
    h.spawnThrows = false
    h.procs.length = 0
    keys.length = 0
    opensPty = 'before the ack'
    _resetInFlightRegistry()
    _resetInflightRegistry()
    _resetIdempotencyRegistry()
    const window = fakeWindow()
    bridge = registerCommandBridge(() => window as never)
    bridge.markReady()
    pty.onSpawnFailures(bridge.spawnFailures)
    await registerMcpServer(() => null, {
      bridge: bridge.bridge,
      confirm: createConfirmCore({
        send: () => true,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        now: () => Date.now()
      })
    })
    await writeMcpAsk(false)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('a failed spawn releases the folder at once', async () => {
    h.spawnThrows = true
    const answer = await call()
    expect(JSON.stringify(answer)).toContain('spawn claude ENOENT')
    expect(JSON.stringify(answer)).not.toContain('SPAWN_NOT_MATERIALIZED')
    expect(reserved()).toBe(false)
    expect(listInflightSessions()).toEqual([])
  })

  /** Runs the verb to its 60 s answer, with the window never reporting a transcript. */
  async function timesOut(): Promise<Record<string, unknown>> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const answer = call()
    await vi.waitFor(() => expect(listInflightSessions()).toHaveLength(1))
    // Past the sideload retry window too, if one is running.
    await vi.advanceTimersByTimeAsync(MATERIALIZE_DEADLINE_MS)
    return answer
  }

  it('a failed spawn releases the folder at once, when the verb had already timed out', async () => {
    opensPty = 'never'
    expect(JSON.stringify(await timesOut())).toContain('SPAWN_NOT_MATERIALIZED')
    expect(reserved()).toBe(true)

    bridge.spawnFailures.failed(keys[0], 'pty.hostDown')

    expect(reserved()).toBe(false)
    expect(listInflightSessions()).toEqual([])
  })

  it('a sideload retry that is still booting keeps the folder reserved', async () => {
    pty.setCompanionSpawnProvider(async () => ({
      pluginDir: path.join(h.open, 'companion'),
      mintToken: () => 'token'
    }))
    try {
      const failed = vi.spyOn(bridge.spawnFailures, 'failed')
      const answered = timesOut()
      await vi.waitFor(() => expect(h.procs).toHaveLength(1))
      // Dies at once without the mod saying hello: the retry takes its place.
      h.procs[0].exit({ exitCode: 1 })
      await vi.waitFor(() => expect(h.procs).toHaveLength(2))
      expect(JSON.stringify(await answered)).toContain('SPAWN_NOT_MATERIALIZED')
      expect(failed).not.toHaveBeenCalled()
      expect(reserved()).toBe(true)
    } finally {
      pty.setCompanionSpawnProvider(async () => null)
    }
  })

  it('an unconfirmed spawn keeps its folder past the reservation ttl', async () => {
    opensPty = 'never'
    await timesOut()
    bridge.spawnFailures.unconfirmed(keys[0])

    const later = Date.now() + INFLIGHT_TTL_MS + 60_000
    releaseResolvedInflightReservations(evictObservedSessions([], later))
    expect(reserved()).toBe(true)
    expect(listInflightSessions({ now: later }).map((e) => e.syntheticId)).toEqual([keys[0]])

    bridge.spawnFailures.failed(keys[0], 'pty.hostDown')
    expect(reserved()).toBe(false)
    expect(listInflightSessions()).toEqual([])
  })
})

describe('both verbs while the terminal process is down (AC-11)', () => {
  // The real verbs over the real supervisor. The switch is read at import, so each case has a
  // module graph of its own.
  let forks = 0
  let hostStarts = false
  let skew = 0
  let asked: string[] = []
  let stop: () => void = () => {}
  let call: (op: string) => Promise<string>
  let reservedFolder: () => boolean

  beforeAll(async () => {
    h.userDataDir ||= await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ack-ud-'))
    h.open ||= await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ack-open-'))
  })

  beforeEach(async () => {
    forks = 0
    hostStarts = false
    skew = 0
    asked = []
    h.scanned = [{ path: h.open, sessions: [] }]
    h.spawnThrows = false
    h.procs.length = 0
    const real = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => real() + skew)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('HARNU_PTY_HOST', '1')
    vi.resetModules()
    const [ptyModule, client, protocol, entry, server, handlers, bridgeIpc, prefs, confirm, held] =
      await Promise.all([
        import('../src/main/pty'),
        import('../src/main/pty-host/client'),
        import('../src/main/pty-host/protocol'),
        import('../src/main/pty-host/entry'),
        import('../src/main/mcp/server'),
        import('../src/main/mcp/tool-handlers'),
        import('../src/main/command-bridge-ipc'),
        import('../src/main/mcp/prefs'),
        import('../src/main/mcp/confirm-core'),
        import('../src/main/mcp/agent-inflight-registry')
      ])
    // Four forks that throw: the host is down before the first call.
    client.startPtyHost({
      fork: () => {
        forks++
        if (!hostStarts) throw new Error('no host')
        // Answers on a later turn, as a process of its own always does.
        const pair = protocol.createPortPair((deliver) => void setImmediate(deliver))
        return {
          postMessage: (message): void => pair.main.postMessage(message),
          onMessage: (listener): void => {
            pair.main.onMessage(listener)
            entry.runPtyHost(pair.host, { loopDelayMs: () => 0 })
          },
          onExit: (): void => {},
          kill: (): void => {}
        }
      }
    })
    stop = client.stopPtyHost

    const send = (channel: string, message: { requestId: string; command: string }): void => {
      if (channel !== 'renderer:command') return
      asked.push(message.command)
      void (async () => {
        await new Promise((resolve) => setImmediate(resolve))
        if (message.command === 'session.create') {
          await (
            h.handlers.get('pty:create')!(
              {},
              { kind: 'claude-new', sessionKey: 'synthetic-down', cwd: h.open, cols: 80, rows: 24 }
            ) as Promise<string>
          ).catch(() => {})
        }
        h.handlers.get('renderer:command:ack')!(
          {},
          { requestId: message.requestId, result: { syntheticId: 'synthetic-down' } }
        )
      })()
    }
    const window = { isDestroyed: (): boolean => false, webContents: { send } }
    ptyModule.registerPtyHandlers(() => window as never)
    const bridge = bridgeIpc.registerCommandBridge(() => window as never)
    bridge.markReady()
    ptyModule.onSpawnFailures(bridge.spawnFailures)
    await server.registerMcpServer(() => null, {
      bridge: bridge.bridge,
      confirm: confirm.createConfirmCore({
        send: () => true,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        now: () => Date.now()
      })
    })
    await prefs.writeMcpAsk(false)
    call = async (op) => {
      const tool = handlers.WIRED_TOOLS.find((t) => t.op === op)!
      const res: CallToolResult = await server.handleToolCall(tool, { folder: h.open })
      return (res.content[0] as { text: string }).text
    }
    reservedFolder = () => held.isInFlight(h.open)
  })

  afterEach(() => {
    h.scanned = []
    stop()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  const RETRY_HINT = 'Wait a minute, then call again, once.'

  it.each(['create_session', 'spawn_terminal'])(
    '%s is refused at once with what to do, and starts nothing',
    async (op) => {
      expect(forks).toBe(4)

      const answer = await call(op)

      expect(answer).toContain('pty.hostDown')
      expect(answer).toContain(RETRY_HINT)
      // The window was never asked, no shell started and no other host was tried.
      expect(asked).toEqual([])
      expect(h.procs).toHaveLength(0)
      expect(forks).toBe(4)
      expect(reservedFolder()).toBe(false)
    }
  )

  it('spawn_terminal a minute later restarts the host and opens the terminal', async () => {
    skew = 61_000
    hostStarts = true

    const answer = JSON.parse(await call('spawn_terminal'))

    expect(answer).toMatchObject({ ok: true, op: 'spawn_terminal', state: 'running' })
    expect(forks).toBe(5)
    expect(h.procs).toHaveLength(1)
  })

  it('create_session a minute later tries one restart, and a failed one refuses the next at once', async () => {
    skew = 61_000

    expect(await call('create_session')).toContain('pty.hostDown')
    expect(forks).toBe(5)
    expect(asked).toEqual(['session.create'])
    expect(reservedFolder()).toBe(false)

    expect(await call('create_session')).toContain(RETRY_HINT)
    expect(forks).toBe(5)
    expect(asked).toEqual(['session.create'])
  })
})
