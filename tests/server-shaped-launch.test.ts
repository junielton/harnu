/**
 * T545 F3: the two-phase launch of a server-shaped client. Its native id comes from its own handshake,
 * before the TUI exists, so the router's buffer is armed before `launch` runs, and a launch that fails
 * waits for nothing and holds nothing.
 *
 * The real router, the real server port (the runner in-process) and the real `resolveAgentLaunch`, with
 * the fake client of `tests/fakes/server-shaped-adapter.ts`. Only node-pty is a fake.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  userDataDir: '',
  failNextSpawn: false
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.userDataDir, getAppPath: () => h.userDataDir },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    if (h.failNextSpawn) {
      h.failNextSpawn = false
      throw new Error('posix_spawnp failed.')
    }
    throw new Error('no PTY in this test')
  }
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

import type { ServerPort } from '../src/shared/agent-adapter'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import {
  adapterBindings,
  addRouterSink,
  bufferedEvents,
  cancelAdapterLaunch,
  droppedEarlyEvents,
  noteAdapterLaunch,
  releaseAdapterSession,
  resetAdapterRouterForTests,
  routeAdapterEvent,
  startAdapterRouter
} from '../src/main/adapter-router'
import {
  resolveAgentLaunch,
  type AgentLaunch,
  type AgentLaunchDeps
} from '../src/main/agent-launch'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { handleBridgeEvent, startHookServer } from '../src/main/hook-bridge'
import {
  createServerPort,
  realServerPortDeps,
  type ServerPortControl
} from '../src/main/server-port'
import {
  createReturnedIdAdapter,
  RETURNED_MANIFEST,
  RETURNED_PROVIDER_ID,
  RETURNED_ROW_ENV,
  returnedHookBody
} from './fakes/returned-id-adapter'
import {
  createServerShapedAdapter,
  SERVER_SHAPED_MANIFEST,
  SERVER_SHAPED_PROVIDER_ID,
  type ServerShapedAdapter,
  type ServerShapedOptions
} from './fakes/server-shaped-adapter'

const P = SERVER_SHAPED_PROVIDER_ID
const quiet = { info: () => {}, warn: () => {}, error: () => {} }

describe.skipIf(process.platform === 'win32')('a server-shaped launch', () => {
  let dir: string
  let port: ServerPort & ServerPortControl
  let adapter: ServerShapedAdapter
  let routed: Array<[string, string]>
  let undo: Array<() => void>
  let stopSweep = (): void => {}

  beforeAll(async () => {
    h.userDataDir = mkdtempSync(join(realTmpdir(), 'srv-launch-ud-'))
    const pty = await import('../src/main/pty')
    pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
    stopSweep = pty.stopHibernationSweep
  })
  afterAll(() => {
    stopSweep()
    rmSync(h.userDataDir, { recursive: true, force: true })
  })

  async function setUp(
    opts: Partial<ServerShapedOptions> = {},
    probe?: () => Promise<never>
  ): Promise<void> {
    adapter = createServerShapedAdapter({ dir, ...opts })
    if (probe) adapter.probe = probe
    undo.push(registerFactoryForTests(P, { make: () => adapter, defaults: SERVER_SHAPED_MANIFEST }))
    await startAdapterRouter([P], {
      dataDir: '',
      log: quiet,
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: port
    })
    undo.push(addRouterSink((r) => routed.push([r.event.type, r.address])))
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(realTmpdir(), 'srv-l-'))
    resetAdapterRouterForTests()
    await loadExperimentalClients(async () => [P, RETURNED_PROVIDER_ID], {})
    port = createServerPort({ ...realServerPortDeps(), log: quiet, killGraceMs: 200 })
    routed = []
    undo = []
  })
  afterEach(() => {
    port.stopAllNow()
    for (const f of undo.reverse()) f()
    resetExperimentalClientsForTests()
    resetAdapterRouterForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  const launch = (
    harnuSessionId: string,
    over: { provider?: string; resumeNativeId?: string } = {},
    deps?: AgentLaunchDeps
  ): Promise<AgentLaunch> =>
    resolveAgentLaunch({ provider: P, cwd: dir, harnuSessionId, ...over }, deps)

  const stateOf = (nativeId: string): ReturnType<typeof routeAdapterEvent> =>
    routeAdapterEvent(P, {
      ref: { nativeId },
      at: Date.now(),
      type: 'state.changed',
      state: 'working'
    })

  it('a returned-id launch binds from its own handshake and the raced event is replayed in order, zero drops', async () => {
    await setUp()
    const out = await launch('synthetic-1')
    expect(routed).toEqual([
      ['identity.bound', 'fake-srv:n-1'],
      ['state.changed', 'fake-srv:n-1']
    ])
    expect(droppedEarlyEvents(P)).toBe(0)
    expect(bufferedEvents(P)).toBe(0)
    expect(out.nativeId).toBe('n-1')
    expect(adapterBindings()).toEqual([
      { provider: P, harnuSessionId: 'synthetic-1', nativeId: 'n-1' }
    ])
    expect(port.servers()).toEqual([
      expect.objectContaining({ key: 'srv-synthetic-1', holders: 1 })
    ])
  })

  /** The real router calls, with a log of their order against the adapter's `launch`. */
  function spied(): { order: string[]; deps: AgentLaunchDeps } {
    const order: string[] = []
    const watched = {
      ...adapter,
      launch: (req: never) => (order.push('launch'), adapter.launch(req)),
      resume: (req: never) => (order.push('resume'), adapter.resume!(req))
    }
    return {
      order,
      deps: {
        hasAdapter: () => true,
        isClientEnabled: () => true,
        adapterFor: () => watched as never,
        repoDisablesHooks: async () => false,
        warn: () => {},
        mintsSessionId: () => false,
        noteLaunch: (p, row) => (order.push(`note ${p} ${row}`), noteAdapterLaunch(p, row)),
        cancelLaunch: (p, row) => (order.push(`cancel ${p} ${row}`), cancelAdapterLaunch(p, row)),
        releaseLaunch: (p, row) => (
          order.push(`release ${p} ${row}`),
          releaseAdapterSession(p, { harnuSessionId: row }, 'stop')
        )
      }
    }
  }

  it('the buffer is armed before launch is called', async () => {
    await setUp()
    const { order, deps } = spied()
    await launch('synthetic-1', {}, deps)
    expect(order).toEqual(['note fake-srv synthetic-1', 'launch'])
  })

  it('resume does not arm the buffer', async () => {
    await setUp()
    const { order, deps } = spied()
    const out = await launch('row-1', { resumeNativeId: 'n-old' }, deps)
    expect(order).toEqual(['resume'])
    expect(out.nativeId).toBe('n-old')
  })

  it('a provider whose static defaults say mintsSessionId: false is buffered with no probe landed', async () => {
    let probed = false
    await setUp({}, () => {
      probed = true
      return new Promise<never>(() => {})
    })
    expect(probed).toBe(true)
    noteAdapterLaunch(P, 'synthetic-1')
    expect(stateOf('n-early')).toEqual([])
    expect(bufferedEvents(P)).toBe(1)
    expect(routed).toEqual([])
  })

  it('a failed launch disarms the row and releases its server', async () => {
    await setUp({ failLaunch: true })
    await expect(launch('synthetic-1')).rejects.toThrow('the handshake failed')
    // Nothing awaits an identity any more, so an unbound native id is delivered at once.
    expect(stateOf('n-other')).toHaveLength(1)
    expect(adapter.calls).toContainEqual({
      command: 'release',
      ref: { harnuSessionId: 'synthetic-1' },
      why: 'stop'
    })
    await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })
  })

  it('a failed launch cancels before it releases, and a failed resume only releases', async () => {
    await setUp({ failLaunch: true })
    const a = spied()
    await launch('synthetic-1', {}, a.deps).catch(() => {})
    expect(a.order).toEqual([
      'note fake-srv synthetic-1',
      'launch',
      'cancel fake-srv synthetic-1',
      'release fake-srv synthetic-1'
    ])
    const b = spied()
    adapter.resume = async () => {
      throw new Error('no such session')
    }
    await expect(launch('row-1', { resumeNativeId: 'n-old' }, b.deps)).rejects.toThrow('no such')
    expect(b.order).toEqual(['resume', 'release fake-srv row-1'])
  })

  it('a launch that throws before it reaches the adapter is released too', async () => {
    // An older process of the row may have ended meanwhile, its own release skipped for this launch.
    await setUp()
    const { order, deps } = spied()
    deps.launchDefaults = async () => {
      throw new Error('unreadable config')
    }
    await expect(launch('synthetic-1', {}, deps)).rejects.toThrow('unreadable config')
    // It armed nothing, so it disarms nothing (another launch of the row may be waiting).
    expect(order).toEqual(['release fake-srv synthetic-1'])
  })

  it('a failed PTY spawn releases the server', async () => {
    await setUp()
    h.failNextSpawn = true
    const create = h.handlers.get('pty:create')!
    await expect(
      create(
        {},
        { cwd: dir, cols: 80, rows: 24, agent: { provider: P }, sessionKey: 'synthetic-1' }
      )
    ).rejects.toThrow('posix_spawnp failed.')
    expect(routed.map(([type]) => type)).toEqual([
      'identity.bound',
      'state.changed',
      'session.ended'
    ])
    expect(adapter.calls.filter((c) => c.command === 'release')).toEqual([
      { command: 'release', ref: { harnuSessionId: 'synthetic-1' }, why: 'stop' }
    ])
    await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })
  })

  it('two sessions sharing a fake server: parking one leaves the server running', async () => {
    await setUp({ shared: true })
    await launch('row-1')
    await launch('row-2')
    const [{ pid }] = port.servers()
    expect(port.servers()).toEqual([
      expect.objectContaining({ key: 'srv-shared', pid, holders: 2 })
    ])
    releaseAdapterSession(P, { harnuSessionId: 'row-1' }, 'park')
    await new Promise((r) => setTimeout(r, 350)) // past the grace period
    expect(port.servers()).toEqual([expect.objectContaining({ pid, holders: 1 })])
    expect(() => process.kill(pid, 0)).not.toThrow()
    releaseAdapterSession(P, { harnuSessionId: 'row-2' }, 'park')
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 2000 })
    expect(port.servers()).toEqual([])
  })

  it('a hook-shaped returned-id client still binds from its first hook', async () => {
    const hooked = createReturnedIdAdapter()
    undo.push(
      registerFactoryForTests(RETURNED_PROVIDER_ID, {
        make: () => hooked,
        defaults: RETURNED_MANIFEST
      })
    )
    await startAdapterRouter([RETURNED_PROVIDER_ID], { dataDir: '', log: quiet } as never)
    const token = 'server-shaped-token'
    const server = await startHookServer((ev) => handleBridgeEvent(ev, () => null), token, {
      getMode: () => 'off',
      agentHooks: (provider) => (provider === RETURNED_PROVIDER_ID ? hooked : null)
    })
    try {
      const out = await launch('synthetic-hook', { provider: RETURNED_PROVIDER_ID })
      expect(out.nativeId).toBeNull()
      expect(adapterBindings()).toEqual([])
      const body = JSON.stringify(returnedHookBody('conv-1', out.spec.env[RETURNED_ROW_ENV]))
      const status = await new Promise<number>((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: server.port,
            path: `/agent/${RETURNED_PROVIDER_ID}/${token}/SessionStart`,
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(body)
            }
          },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode ?? 0))
          }
        )
        req.on('error', reject)
        req.end(body)
      })
      expect(status).toBe(200)
      expect(adapterBindings()).toEqual([
        { provider: RETURNED_PROVIDER_ID, harnuSessionId: 'synthetic-hook', nativeId: 'conv-1' }
      ])
    } finally {
      await server.close()
    }
  })
})
