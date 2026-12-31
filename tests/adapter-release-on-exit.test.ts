/**
 * T545 F3: when an agent session's process ends, the PTY host tells its adapter to let go of what it holds
 * for that row. An adapter's holder is the row, so a reopened row's old process, exiting late, must not
 * release what the new one holds.
 *
 * The real PTY host, router and `resolveAgentLaunch`, with the fake server-shaped client and the real
 * server port. node-pty is a fake whose exit the test fires.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  spawned: [] as Array<{ exit: (evt: { exitCode: number; signal?: number }) => void }>,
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
    on: (channel: string, fn: (...args: unknown[]) => void): void => {
      h.listeners.set(channel, fn)
    }
  }
}))
vi.mock('node-pty', () => ({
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
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeBootArgs: async (_cwd: string | undefined, base: string[]) => ({
    args: [...base],
    env: {}
  }),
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

import type { ServerPort } from '../src/shared/agent-adapter'
import { listsOnlyOwnSessions, registerFactoryForTests } from '../src/main/adapter-registry'
import {
  addRouterSink,
  bindHookIdentity,
  bufferedEvents,
  resetAdapterRouterForTests,
  routeAdapterEvent,
  startAdapterRouter
} from '../src/main/adapter-router'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import {
  createOwnSessionLedger,
  OWN_LEDGER_FILE,
  recordOwnSessions
} from '../src/main/own-session-ledger'
import {
  ANTIGRAVITY_MANIFEST_DEFAULTS,
  createAntigravityAdapter
} from '../src/main/providers/antigravity/adapter'
import {
  createServerPort,
  realServerPortDeps,
  type ServerPortControl
} from '../src/main/server-port'
import {
  createServerShapedAdapter,
  SERVER_SHAPED_MANIFEST,
  SERVER_SHAPED_PROVIDER_ID,
  type ServerShapedAdapter,
  type ServerShapedOptions
} from './fakes/server-shaped-adapter'

const P = SERVER_SHAPED_PROVIDER_ID
const quiet = { info: () => {}, warn: () => {}, error: () => {} }
const GRACE_MS = 200

describe.skipIf(process.platform === 'win32')("an agent session's end releases its adapter", () => {
  let dir: string
  let port: ServerPort & ServerPortControl
  let adapter: ServerShapedAdapter
  let hold: Promise<void> | undefined
  /** How many launches reached their hold. */
  let held = 0
  let undo: Array<() => void>
  let stopSweep = (): void => {}

  beforeAll(async () => {
    h.userDataDir = mkdtempSync(join(realTmpdir(), 'srv-exit-ud-'))
    const pty = await import('../src/main/pty')
    pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
    stopSweep = pty.stopHibernationSweep
  })
  afterAll(() => {
    stopSweep()
    rmSync(h.userDataDir, { recursive: true, force: true })
  })

  async function setUp(opts: Partial<ServerShapedOptions> = {}): Promise<void> {
    adapter = createServerShapedAdapter({
      dir,
      hold: () => (held++, Promise.resolve(hold)),
      ...opts
    })
    undo.push(registerFactoryForTests(P, { make: () => adapter, defaults: SERVER_SHAPED_MANIFEST }))
    await startAdapterRouter([P], {
      dataDir: '',
      log: quiet,
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: port
    })
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(realTmpdir(), 'srv-x-'))
    resetAdapterRouterForTests()
    await loadExperimentalClients(async () => [P, 'antigravity'], {})
    port = createServerPort({ ...realServerPortDeps(), log: quiet, killGraceMs: GRACE_MS })
    hold = undefined
    undo = []
  })
  afterEach(() => {
    port.stopAllNow()
    for (const f of undo.reverse()) f()
    vi.restoreAllMocks()
    resetExperimentalClientsForTests()
    resetAdapterRouterForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  type Fake = (typeof h.spawned)[number]
  /** Open `sessionKey` in the PTY host; returns its fake process and its pty id. */
  async function open(
    sessionKey: string,
    agent: Record<string, unknown> = { provider: P }
  ): Promise<{ fake: Fake; id: string }> {
    const id = (await h.handlers.get('pty:create')!(
      {},
      { cwd: dir, cols: 80, rows: 24, agent, sessionKey }
    )) as string
    return { fake: h.spawned.at(-1)!, id }
  }
  const close = (id: string): void => h.listeners.get('pty:destroy')!({}, id)
  const releases = (): unknown[] => adapter.calls.filter((c) => c.command === 'release')
  /** Long enough for a wrongly released server to have been stopped. */
  const pastTheGrace = (): Promise<void> => new Promise((r) => setTimeout(r, GRACE_MS + 150))

  it('a natural exit releases the bound ref with stop', async () => {
    await setUp()
    const { fake } = await open('synthetic-1')
    fake.exit({ exitCode: 0 })
    expect(releases()).toEqual([
      { command: 'release', ref: { harnuSessionId: 'synthetic-1', nativeId: 'n-1' }, why: 'stop' }
    ])
    await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })
  })

  it('a park exit releases the bound ref with park', async () => {
    await setUp()
    const { fake } = await open('synthetic-1')
    h.handlers.get('pty:park')!({}, 'synthetic-1')
    expect(releases()).toEqual([]) // the process has not ended yet
    fake.exit({ exitCode: 0, signal: 1 })
    expect(releases()).toEqual([
      { command: 'release', ref: { harnuSessionId: 'synthetic-1', nativeId: 'n-1' }, why: 'park' }
    ])
  })

  it('a Claude row calls nothing', async () => {
    await setUp()
    const claude = vi.fn(async () => {})
    const { adapterFor } = await import('../src/main/adapter-registry')
    vi.spyOn(adapterFor('claude'), 'release').mockImplementation(claude)
    await h.handlers.get('pty:create')!(
      {},
      { cwd: dir, cols: 80, rows: 24, kind: 'claude-new', sessionKey: 'synthetic-c' }
    )
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    await Promise.resolve()
    expect(claude).not.toHaveBeenCalled()
    expect(releases()).toEqual([])
  })

  it('a rejecting release is logged, not thrown', async () => {
    await setUp()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    adapter.release = async () => {
      throw new Error('the socket is gone')
    }
    const { fake } = await open('synthetic-1')
    const ended: string[] = []
    undo.push(addRouterSink((r) => ended.push(r.event.type)))
    expect(() => fake.exit({ exitCode: 0 })).not.toThrow()
    expect(ended).toEqual(['session.ended'])
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        '[adapter-router] fake-srv release failed: the socket is gone'
      )
    )
  })

  it("a reopened row's old exit does not release", async () => {
    await setUp()
    const old = await open('synthetic-1')
    close(old.id)
    const next = await open('synthetic-1')
    expect(next.id).not.toBe(old.id)
    old.fake.exit({ exitCode: 0, signal: 1 })
    expect(releases()).toEqual([])
    await pastTheGrace()
    expect(port.servers()).toEqual([expect.objectContaining({ holders: 1 })])
    next.fake.exit({ exitCode: 0 })
    expect(releases()).toHaveLength(1)
  })

  it("an old exit during the reopen's launch does not release", async () => {
    await setUp()
    const old = await open('synthetic-1')
    close(old.id)
    let go = (): void => {}
    hold = new Promise((r) => (go = r))
    const reopening = open('synthetic-1')
    await vi.waitFor(() =>
      expect(adapter.calls.filter((c) => c.command === 'launch')).toHaveLength(2)
    )
    old.fake.exit({ exitCode: 0, signal: 1 })
    expect(releases()).toEqual([])
    go()
    await reopening
    await pastTheGrace()
    expect(port.servers()).toEqual([expect.objectContaining({ holders: 1 })])
  })

  it("a rekeyed row's old exit during a reopen still releases", async () => {
    await setUp()
    const old = await open('synthetic-x')
    h.listeners.get('pty:rekey')!({}, 'synthetic-x', 'real-x')
    close(old.id)
    let go = (): void => {}
    hold = new Promise((r) => (go = r))
    const reopening = open('real-x')
    await vi.waitFor(() =>
      expect(adapter.calls.filter((c) => c.command === 'launch')).toHaveLength(2)
    )
    old.fake.exit({ exitCode: 0, signal: 1 })
    expect(releases()).toEqual([
      { command: 'release', ref: { harnuSessionId: 'synthetic-x' }, why: 'stop' }
    ])
    go()
    await reopening
    await vi.waitFor(
      () =>
        expect(port.servers()).toEqual([
          expect.objectContaining({ key: 'srv-real-x', holders: 1 })
        ]),
      { timeout: 2000 }
    )
  })

  /** Start a launch of `row` that waits; returns how to settle it. */
  async function heldOpen(row: string) {
    let go!: () => void
    let fail!: () => void
    hold = new Promise<void>((resolve, reject) => {
      go = resolve
      fail = () => reject(new Error('the handshake failed'))
    })
    const before = held
    const done = open(row)
    done.catch(() => {})
    await vi.waitFor(() => expect(held).toBe(before + 1))
    hold = undefined
    return { done, go, fail }
  }

  // The PTY host starts a row once at a time: a second create awaits the launch in flight.
  it('two creates of a row share one launch and its server', async () => {
    await setUp()
    const first = await heldOpen('synthetic-two-0')
    const second = open('synthetic-two-0')
    const ended: string[] = []
    undo.push(addRouterSink((r) => r.event.type === 'session.ended' && ended.push(r.address)))
    first.go()
    const { fake, id } = await first.done
    expect((await second).id).toBe(id)
    await pastTheGrace()
    expect(port.servers()).toEqual([expect.objectContaining({ holders: 1 })])
    expect(ended).toEqual([])
    expect(releases()).toEqual([])
    fake.exit({ exitCode: 0 })
    expect(releases()).toHaveLength(1)
  })

  it('a create of a running row starts no other launch and releases nothing', async () => {
    await setUp()
    const first = await open('synthetic-two-1')
    const second = await open('synthetic-two-1')
    expect(second.id).toBe(first.id)
    expect(adapter.calls.filter((c) => c.command === 'launch')).toHaveLength(1)
    expect(releases()).toEqual([])
    await pastTheGrace()
    expect(port.servers()).toEqual([expect.objectContaining({ holders: 1 })])
  })

  it('two creates of a row whose launch fails release it once', async () => {
    await setUp()
    const first = await heldOpen('synthetic-two-2')
    const second = open('synthetic-two-2')
    first.fail()
    const settled = await Promise.allSettled([first.done, second])
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected'])
    expect(releases()).toHaveLength(1)
    await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })
  })

  it('two creates of a row whose spawn fails end and release it once', async () => {
    await setUp()
    const first = await heldOpen('synthetic-two-3')
    const second = open('synthetic-two-3')
    const ended: string[] = []
    undo.push(addRouterSink((r) => r.event.type === 'session.ended' && ended.push(r.address)))
    h.failNextSpawn = true
    first.go()
    const settled = await Promise.allSettled([first.done, second])
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected'])
    expect(ended).toHaveLength(1)
    expect(releases()).toHaveLength(1)
    await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })
  })

  it('a launch cancelled before it spawns releases its server and spawns nothing', async () => {
    await setUp()
    const spawnedBefore = h.spawned.length
    const first = await heldOpen('synthetic-cancelled')
    expect(port.servers()).toEqual([expect.objectContaining({ holders: 1 })])
    h.listeners.get('pty:cancelCreate')!({}, 'synthetic-cancelled')
    first.go()
    await expect(first.done).rejects.toThrow('closed before it started')
    expect(h.spawned).toHaveLength(spawnedBefore)
    expect(releases()).toHaveLength(1)
    await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })
  })

  // A re-keyed session still runs under its first name, so that name can be launched again beside it.
  it.each([
    ['whose client fails', true],
    ['whose spawn fails', false]
  ])(
    'a launch %s beside the re-keyed session of its row releases nothing',
    async (_name, atClient) => {
      await setUp()
      const old = await open('synthetic-x')
      h.listeners.get('pty:rekey')!({}, 'synthetic-x', 'real-x')
      const next = await heldOpen('synthetic-x')
      if (atClient) next.fail()
      else {
        h.failNextSpawn = true
        next.go()
      }
      await expect(next.done).rejects.toThrow()
      expect(releases()).toEqual([])
      await pastTheGrace()
      expect(port.servers()).toHaveLength(1)
      old.fake.exit({ exitCode: 0 })
      expect(releases()).toHaveLength(1)
      await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })
    }
  )

  it('a failed launch delivers the events it held for another session', async () => {
    await setUp()
    const first = await heldOpen('synthetic-two-4')
    const seen: string[] = []
    undo.push(addRouterSink((r) => r.event.type === 'state.changed' && seen.push(r.address)))
    routeAdapterEvent(P, {
      ref: { nativeId: 'elsewhere' },
      at: 1,
      type: 'state.changed',
      state: 'idle'
    })
    expect(seen).toEqual([])
    first.fail()
    await expect(first.done).rejects.toThrow('the handshake failed')
    expect(seen).toContain(`${P}:elsewhere`)
    expect(bufferedEvents(P)).toBe(0)
  })

  it('an Antigravity row bound in this run is still listed after its PTY exit', async () => {
    const native = '5a1e0c3e-0000-4000-8000-000000000002'
    const root = join(__dirname, 'fixtures/antigravity-home/.gemini/antigravity-cli/brain')
    const help = readFileSync(join(__dirname, 'fixtures/antigravity/1.5.30/help.txt'), 'utf8')
    let cache: string | null = null
    const agy = createAntigravityAdapter({
      prober: {
        resolveCommand: async () => '/u/.local/bin/agy',
        stamp: async (b) => `${b}|100|1`,
        readVersion: async () => '1.5.30',
        runHelp: async () => help,
        store: { read: async () => cache, write: async (t) => void (cache = t) }
      },
      storeRoot: () => root,
      log: () => {}
    })
    const release = vi.spyOn(agy, 'release')
    undo.push(
      registerFactoryForTests('antigravity', {
        make: () => agy,
        defaults: ANTIGRAVITY_MANIFEST_DEFAULTS
      })
    )
    mkdirSync(join(dir, 'ledger'))
    const ledger = createOwnSessionLedger({
      file: join(dir, 'ledger', OWN_LEDGER_FILE),
      ownOnly: listsOnlyOwnSessions
    })
    const loaded = ledger.load()
    recordOwnSessions(ledger, addRouterSink, listsOnlyOwnSessions, loaded)
    await loaded
    await startAdapterRouter(['antigravity'], { dataDir: '', log: quiet } as never, {
      ownSessions: (provider) => ledger.entries(provider)
    })
    const { fake } = await open('synthetic-agy', { provider: 'antigravity', prompt: 'hi' })
    bindHookIdentity('antigravity', 'synthetic-agy', native)
    const listed = async (): Promise<string[]> =>
      (await agy.listSessions!({})).sessions.map((s) => s.nativeId)
    await vi.waitFor(async () => expect(await listed()).toEqual([native]))
    fake.exit({ exitCode: 0 })
    expect(release).toHaveBeenCalledWith(
      { harnuSessionId: 'synthetic-agy', nativeId: native },
      'stop'
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(await listed()).toEqual([native])
    await ledger.flush()
  })
})
