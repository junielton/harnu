/**
 * T545 F5 (pull request 1): the orders that could leave an Inbox row the operator's Allow still
 * answers after the session behind it is gone, or lose a running session's own row.
 *
 * The real PTY handlers, `resolveAgentLaunch`, router and Approval Inbox. The client is a fake
 * server-shaped one: it returns its own id from its handshake and asks over its own connection, so a
 * test can raise a request for any session at any time, as a shared server that outlives a launch
 * would. node-pty is a fake whose exit the test fires.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  spawned: [] as Array<{ exit: (evt: { exitCode: number }) => void }>,
  failNextSpawn: false,
  userDataDir: ''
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
      exit: (_evt: { exitCode: number }): void => {},
      onData: (): void => {},
      onExit: (fn: (evt: { exitCode: number }) => void): void => {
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

import type { AgentAdapter, CapabilityManifest, LaunchRequest } from '../src/shared/agent-adapter'
import { probeManifest, registerFactoryForTests } from '../src/main/adapter-registry'
import {
  adapterBindings,
  addRouterSink,
  bufferedEvents,
  droppedEarlyEvents,
  routeAdapterEvent,
  type RoutedEvent
} from '../src/main/adapter-router'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { closeProviderApprovals, registerProviderApprovals } from '../src/main/provider-approvals'
import {
  createServerApprovalsAdapter,
  SERVER_MANIFEST_DEFAULTS,
  type ServerApprovalsAdapter
} from './fakes/server-approvals-adapter'

/** The client under test; a new id per test, since the router is the process-wide one. */
let S = ''
let dir: string
let stopSweep = (): void => {}
let fake: ServerApprovalsAdapter
const routed: RoutedEvent[] = []
const undo: Array<() => void> = []
let seq = 0
const uid = (): string => `0f8fad5b-d9cb-469f-a165-${String(++seq).padStart(12, '0')}`

/** One handshake, driven by the test: `bind` emits the id, then `go` or `fail` settles the launch. */
interface Handshake {
  row: string
  native: string
  bind: () => void
  go: () => void
  fail: () => void
}
/** Set: the next launch or resume waits here instead of finishing by itself. */
let onHandshake: ((hs: Handshake) => void) | undefined
/** Set: the next launch returns no id; the test binds the row later. */
let unboundNext = false

async function handshake(req: LaunchRequest & { nativeId?: string }): Promise<unknown> {
  const row = req.harnuSessionId
  const native = req.nativeId ?? uid()
  routeAdapterEvent(S, {
    ref: { harnuSessionId: row, ...(req.nativeId ? { nativeId: req.nativeId } : {}) },
    at: 1,
    type: 'session.started',
    provider: S,
    cwd: req.cwd
  })
  const unbound = unboundNext
  unboundNext = false
  let bound = false
  const bind = (): void => {
    bound = true
    routeAdapterEvent(S, {
      ref: { harnuSessionId: row, nativeId: native },
      at: 1,
      type: 'identity.bound',
      harnuSessionId: row,
      nativeId: native
    })
  }
  const waiting = onHandshake
  onHandshake = undefined
  if (waiting) {
    await new Promise<void>((resolve, reject) =>
      waiting({ row, native, bind, go: resolve, fail: () => reject(new Error('handshake failed')) })
    )
  }
  if (!bound && !unbound) bind()
  return {
    spec: { command: 'true', args: [], cwd: req.cwd, env: {}, secretEnv: [] },
    nativeId: unbound ? null : native
  }
}

const manifest = (): CapabilityManifest => ({
  ...SERVER_MANIFEST_DEFAULTS,
  provider: S,
  cliVersion: '1'
})

beforeAll(async () => {
  h.userDataDir = mkdtempSync(join(realTmpdir(), 'holds-ud-'))
  dir = mkdtempSync(join(realTmpdir(), 'holds-cwd-'))
  const pty = await import('../src/main/pty')
  pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
  stopSweep = pty.stopHibernationSweep
})
afterAll(() => {
  stopSweep()
  rmSync(h.userDataDir, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(async () => {
  S = `fake-server-${++seq}`
  await loadExperimentalClients(async () => [S], {})
  fake = createServerApprovalsAdapter()
  const adapter = Object.assign(fake, {
    id: S,
    probe: async () => manifest(),
    launch: handshake,
    resume: handshake
  }) as unknown as AgentAdapter
  undo.push(registerFactoryForTests(S, { make: () => adapter, defaults: manifest() }))
  await probeManifest(S)
  onHandshake = undefined
  unboundNext = false
  routed.length = 0
  undo.push(addRouterSink((r) => routed.push(r)))
  registerProviderApprovals(() => null)
})
afterEach(() => {
  closeProviderApprovals()
  vi.useRealTimers()
  for (const f of undo.splice(0).reverse()) f()
  resetExperimentalClientsForTests()
})

interface Opened {
  id: string
  native: string
  exit: () => void
}
const createPty = (key: string, resume?: string): Promise<string> =>
  h.handlers.get('pty:create')!(
    {},
    {
      cwd: dir,
      cols: 80,
      rows: 24,
      sessionKey: key,
      agent: { provider: S, ...(resume ? { resumeNativeId: resume } : {}) }
    }
  ) as Promise<string>
const proc = (id: string, native: string): Opened => {
  const p = h.spawned.at(-1)!
  return { id, native, exit: () => p.exit({ exitCode: 0 }) }
}
/** Open a session and let its handshake finish. */
async function open(key: string, resume?: string): Promise<Opened> {
  const id = await createPty(key, resume)
  return proc(id, bindingOf(key)!)
}
/** Start a session and stop inside its handshake. */
async function start(key: string, resume?: string) {
  const arrived = new Promise<Handshake>((resolve) => {
    onHandshake = resolve
  })
  const opening = createPty(key, resume)
  opening.catch(() => {})
  const hs = await arrived
  return {
    ...hs,
    wire: async (): Promise<Opened> => {
      hs.go()
      return proc(await opening, hs.native)
    },
    /** Fail in the handshake, or once the adapter has answered and the process cannot start. */
    failAt: async (at: 'handshake' | 'spawn'): Promise<void> => {
      if (at === 'spawn') {
        h.failNextSpawn = true
        hs.go()
      } else hs.fail()
      await expect(opening).rejects.toThrow()
    }
  }
}
const close = (p: Opened): void => h.listeners.get('pty:destroy')!({}, p.id)
const rekey = (from: string, to: string): void => h.listeners.get('pty:rekey')!({}, from, to)
const newRow = (): string => `synthetic-${uid()}`

const bindingOf = (row: string): string | undefined =>
  adapterBindings().find((b) => b.harnuSessionId === row)?.nativeId
type Row = { requestId: string; sessionId: string; summary: string }
const rows = (): Row[] => h.handlers.get('hook:approvals:list')!({}) as Row[]
/** The requests the Inbox shows, by their command. */
const shown = (): string[] => rows().map((r) => r.summary.replace(/^shell\(|\)$/g, ''))
const click = async (row: Row): Promise<unknown> =>
  h.handlers.get('hook:respond')!({}, { requestId: row.requestId, decision: 'allow' })

type Ref =
  { nativeId: string } | { harnuSessionId: string } | { harnuSessionId: string; nativeId: string }
const askAs = (ref: Ref, command: string): void => {
  routeAdapterEvent(S, {
    ref: ref as never,
    at: 1,
    type: 'approval.requested',
    requestId: command,
    tool: 'shell',
    input: { command },
    options: ['allow-once', 'deny']
  })
}
const ask = (nativeId: string, command: string): void => askAs({ nativeId }, command)
const cancel = (nativeId: string, command: string): void => {
  routeAdapterEvent(S, {
    ref: { nativeId },
    at: 1,
    type: 'approval.resolved',
    requestId: command,
    by: 'cancelled'
  })
}

/** No row shows any of `commands`, and nothing the operator could click reaches the client. */
async function expectNoneAnswerable(...commands: string[]): Promise<void> {
  expect(shown().filter((c) => commands.includes(c))).toEqual([])
  for (const row of rows()) await click(row)
  expect(fake.calls.map((c) => c[1]).filter((id) => commands.includes(id))).toEqual([])
}

describe('late request: the old process asks after its row was bound to another session', () => {
  const names: Array<[string, (row: string, native: string) => Ref]> = [
    ['its native id', (_row, nativeId) => ({ nativeId })],
    ['its row and native id', (harnuSessionId, nativeId) => ({ harnuSessionId, nativeId })],
    ['only its row', (harnuSessionId) => ({ harnuSessionId })]
  ]
  const orders = names.flatMap(([name, ref]) =>
    (['before', 'after'] as const).flatMap((when) =>
      [false, true].flatMap((rekeyed) =>
        (['new', 'another id'] as const).map((as) => ({ name, ref, when, rekeyed, as }))
      )
    )
  )
  it.each(orders)(
    'naming $name, $when its exit, re-keyed: $rekeyed, reopened as $as',
    async ({ ref, when, rekeyed, as }) => {
      const row = newRow()
      const old = await open(row)
      const key = rekeyed ? old.native : row
      if (rekeyed) rekey(row, old.native)
      close(old)
      const next = await open(key, as === 'new' ? undefined : uid())
      ask(next.native, 'running')
      if (when === 'before') askAs(ref(row, old.native), 'late')
      old.exit()
      if (when === 'after') askAs(ref(row, old.native), 'late')
      expect(shown()).toEqual(['running'])
      await expectNoneAnswerable('late')
    }
  )

  it.each(['before', 'after'] as const)(
    'a closed session that was not reopened, %s its exit',
    async (when) => {
      const old = await open(newRow())
      close(old)
      if (when === 'before') ask(old.native, 'late')
      old.exit()
      if (when === 'after') ask(old.native, 'late')
      await expectNoneAnswerable('late')
    }
  )

  it('a session its own client moved to another id', async () => {
    const row = newRow()
    const p = await open(row)
    const moved = uid()
    routeAdapterEvent(S, {
      ref: { harnuSessionId: row, nativeId: moved },
      at: 1,
      type: 'identity.bound',
      harnuSessionId: row,
      nativeId: moved
    })
    ask(p.native, 'late')
    ask(moved, 'running')
    expect(shown()).toEqual(['running'])
  })

  it('a session reopened by its own id asks again', async () => {
    const row = newRow()
    const old = await open(row)
    rekey(row, old.native)
    close(old)
    old.exit()
    await open(old.native, old.native)
    ask(old.native, 'running')
    expect(shown()).toEqual(['running'])
  })
})

describe('lost cancel: a re-keyed session while another one of its client is starting', () => {
  async function rekeyed(): Promise<Opened> {
    const row = newRow()
    const p = await open(row)
    ask(p.native, 'pending')
    rekey(row, p.native)
    return p
  }

  it('its cancel closes the row at once', async () => {
    const p = await rekeyed()
    await start(newRow())
    cancel(p.native, 'pending')
    await expectNoneAnswerable('pending')
  })

  it('its new request opens a row at once', async () => {
    const p = await rekeyed()
    await start(newRow())
    ask(p.native, 'second')
    expect(shown()).toEqual(['pending', 'second'])
  })

  it('nothing of it is held, so nothing is dropped 30 s later', async () => {
    const p = await rekeyed()
    const other = await start(newRow())
    routed.length = 0
    routeAdapterEvent(S, { ref: { nativeId: p.native }, at: 1, type: 'turn.completed' })
    expect(bufferedEvents(S)).toBe(0)
    expect(routed.map((r) => r.event.type)).toEqual(['turn.completed'])
    vi.useFakeTimers({ now: Date.now() + 31_000, toFake: ['Date'] })
    other.bind()
    expect(droppedEarlyEvents(S)).toBe(0)
  })

  it('nor of a session being resumed, which Harnu has listed but not run yet', async () => {
    const native = uid()
    await start(newRow())
    await start(native, native)
    routeAdapterEvent(S, { ref: { nativeId: native }, at: 1, type: 'turn.started' })
    expect(bufferedEvents(S)).toBe(0)
  })
})

describe('failed launch: its own early request', () => {
  const orders = (['handshake', 'spawn'] as const).flatMap((at) =>
    (['native id', 'row and native id', 'row'] as const).flatMap((name) =>
      [false, true].map((bound) => ({ at, name, bound }))
    )
  )
  const refOf = (name: string, hs: { row: string; native: string }): Ref =>
    name === 'row'
      ? { harnuSessionId: hs.row }
      : name === 'native id'
        ? { nativeId: hs.native }
        : { harnuSessionId: hs.row, nativeId: hs.native }

  it.each(orders)(
    'fails at its $at, named by its $name, id bound first: $bound',
    async ({ at, name, bound }) => {
      const failing = await start(newRow())
      if (bound) failing.bind()
      askAs(refOf(name, failing), 'early')
      await failing.failAt(at)
      await expectNoneAnswerable('early')
      expect(bindingOf(failing.row)).toBeUndefined()
    }
  )

  it.each(orders)(
    'and its shared server still asks after it: $at, $name, $bound',
    async ({ at, name, bound }) => {
      const failing = await start(newRow())
      if (bound) failing.bind()
      await failing.failAt(at)
      askAs(refOf(name, failing), 'after')
      await expectNoneAnswerable('after')
    }
  )

  it('leaves a running session of the client alone', async () => {
    const running = await open(newRow())
    ask(running.native, 'running')
    const failing = await start(newRow())
    ask(failing.native, 'early')
    await failing.failAt('handshake')
    ask(running.native, 'running 2')
    expect(shown()).toEqual(['running', 'running 2'])
  })

  it('a failed resume of a session Harnu had not run yet', async () => {
    const native = uid()
    const failing = await start(native, native)
    ask(native, 'early')
    await failing.failAt('handshake')
    ask(native, 'after')
    await expectNoneAnswerable('early', 'after')
  })

  it('a launch that succeeds shows its early request once it runs', async () => {
    const starting = await start(newRow())
    ask(starting.native, 'early')
    const p = await starting.wire()
    expect(shown()).toEqual(['early'])
    await click(rows()[0])
    expect(fake.calls.map((c) => c[1])).toEqual(['early'])
    p.exit()
  })

  it('an early request its client cancelled never shows', async () => {
    const starting = await start(newRow())
    starting.bind()
    ask(starting.native, 'early')
    cancel(starting.native, 'early')
    await starting.wire()
    expect(shown()).toEqual([])
  })
})

// The PTY host runs one launch of a session key at a time: a second open awaits it, or returns the live
// PTY. A second launch of one row beside another process of it needs a re-key: the row's first name is
// then free, while the process it was started for still carries it.
describe('two opens of one row share its launch', () => {
  it.each(['handshake', 'spawn'] as const)(
    'it fails at the %s after it got its id: neither leaves a request or a binding',
    async (at) => {
      const row = newRow()
      const one = await start(row)
      const second = createPty(row)
      second.catch(() => {})
      one.bind()
      ask(one.native, 'of the failed one')
      await one.failAt(at)
      await expect(second).rejects.toThrow()
      expect(bindingOf(row)).toBeUndefined()
      ask(one.native, 'of the failed one, later')
      await expectNoneAnswerable('of the failed one', 'of the failed one, later')
    }
  )

  it('it wires: both get the one session, with its requests', async () => {
    const row = newRow()
    const one = await start(row)
    const second = createPty(row)
    one.bind()
    ask(one.native, 'mine')
    const running = await one.wire()
    expect(await second).toBe(running.id)
    expect(bindingOf(row)).toBe(running.native)
    expect(shown()).toEqual(['mine'])
    running.exit()
    expect(rows()).toEqual([])
  })
})

describe('a launch of a row beside the re-keyed process it once started, failing after it got its id', () => {
  it.each(['handshake', 'spawn'] as const)(
    'the running session keeps its rows and gets no second binding, fails at the %s',
    async (at) => {
      const row = newRow()
      const running = await open(row)
      ask(running.native, 'pending')
      rekey(row, running.native)
      const two = await start(row)
      two.bind()
      ask(two.native, 'of the failed one')
      ask(running.native, 'meanwhile')
      await two.failAt(at)
      expect(adapterBindings().filter((b) => b.provider === S)).toEqual([])
      ask(running.native, 'later')
      expect(shown()).toEqual(['pending', 'meanwhile', 'later'])
      ask(two.native, 'of the failed one, later')
      await expectNoneAnswerable('of the failed one', 'of the failed one, later')
      running.exit()
      expect(rows()).toEqual([])
      // A re-keyed row's end goes out under the name it was started with.
      expect(routed.at(-1)).toMatchObject({ address: row, event: { type: 'session.ended' } })
    }
  )

  it('the failed one never bound, and asked while the other ran', async () => {
    const row = newRow()
    const running = await open(row)
    rekey(row, running.native)
    const two = await start(row)
    ask(two.native, 'of the failed one')
    ask(running.native, 'mine')
    await two.failAt('handshake')
    expect(shown()).toEqual(['mine'])
  })
})

describe('failed resume during an exit (R2-2)', () => {
  /** A re-keyed session with a request pending, closed, whose process has not exited. */
  async function leftBehind(): Promise<Opened & { key: string }> {
    const row = newRow()
    const old = await open(row)
    rekey(row, old.native)
    ask(old.native, 'old')
    close(old)
    return { ...old, key: old.native }
  }

  it.each(['handshake', 'spawn'] as const)(
    "the row runs another session and another row's resume of the old id fails at the %s",
    async (at) => {
      const old = await leftBehind()
      const other = await start(newRow(), old.native)
      await open(old.key, uid())
      old.exit()
      await other.failAt(at)
      await expectNoneAnswerable('old')
    }
  )

  it('a relaunch of the row fails, the next one wires as another session', async () => {
    const old = await leftBehind()
    const failing = await start(old.key, old.native)
    old.exit()
    await failing.failAt('handshake')
    const running = await open(old.key, uid())
    ask(running.native, 'running')
    expect(shown()).toEqual(['running'])
    await expectNoneAnswerable('old')
  })
})

describe('two rows that run one session', () => {
  it('the end of one leaves the other its requests', async () => {
    const native = uid()
    const one = await open(newRow(), native)
    const two = await open(newRow(), native)
    ask(native, 'pending')
    one.exit()
    expect(shown()).toEqual(['pending'])
    two.exit()
    expect(rows()).toEqual([])
  })

  it('one moving to another session leaves the other its requests', async () => {
    const native = uid()
    const row = newRow()
    const one = await open(row, native)
    await open(newRow(), native)
    ask(native, 'pending')
    close(one)
    await open(row, uid())
    one.exit()
    expect(shown()).toEqual(['pending'])
  })

  it('one moving to another session leaves the other its requests while it still starts', async () => {
    const row = newRow()
    const { native } = await open(row)
    ask(native, 'pending')
    const other = await start(newRow(), native)
    // As its client does when the operator opens another conversation in its terminal.
    const nativeId = uid()
    routeAdapterEvent(S, {
      ref: { harnuSessionId: row, nativeId },
      at: 1,
      type: 'identity.bound',
      harnuSessionId: row,
      nativeId
    })
    expect(shown()).toEqual(['pending'])
    const two = await other.wire()
    expect(shown()).toEqual(['pending'])
    two.exit()
    expect(rows()).toEqual([])
  })
})

describe('a session whose id Harnu learns only after its process started', () => {
  /** A running session with no id yet; `native` is the one its client will report. */
  async function unbound() {
    const row = newRow()
    unboundNext = true
    const starting = await start(row)
    return { ...(await starting.wire()), row, bind: starting.bind }
  }

  it.each(['its native id', 'its row and native id'] as const)(
    'its request, by %s, shows once the id is bound',
    async (name) => {
      const p = await unbound()
      askAs(
        name === 'its native id'
          ? { nativeId: p.native }
          : { harnuSessionId: p.row, nativeId: p.native },
        'early'
      )
      p.bind()
      expect(shown()).toEqual(['early'])
      p.exit()
      expect(rows()).toEqual([])
    }
  )

  it.each(['before the close', 'before the exit', 'after the exit'] as const)(
    'it ends with no id, and asks %s',
    async (when) => {
      const p = await unbound()
      const ref = { harnuSessionId: p.row, nativeId: p.native }
      if (when === 'before the close') askAs(ref, 'stray')
      close(p)
      if (when === 'before the exit') askAs(ref, 'stray')
      p.exit()
      if (when === 'after the exit') askAs(ref, 'stray')
      ask(p.native, 'stray, by its id')
      await expectNoneAnswerable('stray', 'stray, by its id')
    }
  )
})

describe('a row started again, whose new process has no id yet', () => {
  /** The row runs a process that has reported no id; `bind` reports it. */
  async function startAgain(row: string) {
    unboundNext = true
    const starting = await start(row)
    return { ...(await starting.wire()), row, bind: starting.bind }
  }
  const names = ['native id', 'row and native id', 'row'] as const
  const refOf = (name: (typeof names)[number], row: string, nativeId: string): Ref =>
    name === 'row'
      ? { harnuSessionId: row }
      : name === 'native id'
        ? { nativeId }
        : { harnuSessionId: row, nativeId }

  it.each(
    names.flatMap((name) => (['closed', 'exited'] as const).map((previous) => ({ name, previous })))
  )('its previous session ($previous) asks, by its $name', async ({ name, previous }) => {
    const row = newRow()
    const old = await open(row)
    close(old)
    if (previous === 'exited') old.exit()
    const p = await startAgain(row)
    askAs(refOf(name, row, old.native), 'late')
    await expectNoneAnswerable('late')
    p.bind()
    ask(p.native, 'running')
    expect(shown()).toEqual(['running'])
    await expectNoneAnswerable('late')
  })

  it.each(
    names.flatMap((name) =>
      (['handshake', 'spawn'] as const).flatMap((at) =>
        [false, true].map((bound) => ({ name, at, bound }))
      )
    )
  )(
    'its failed launch asks, by its $name, failed at its $at, id bound first: $bound',
    async ({ name, at, bound }) => {
      const failing = await start(newRow())
      if (bound) failing.bind()
      await failing.failAt(at)
      const p = await startAgain(failing.row)
      askAs(refOf(name, failing.row, failing.native), 'late')
      await expectNoneAnswerable('late')
      p.bind()
      ask(p.native, 'running')
      expect(shown()).toEqual(['running'])
      await expectNoneAnswerable('late')
    }
  )

  it('its failed launch asks by its row once the new process has its id', async () => {
    const failing = await start(newRow())
    await failing.failAt('handshake')
    const p = await open(failing.row)
    askAs({ harnuSessionId: failing.row }, 'late')
    ask(p.native, 'running')
    expect(shown()).toEqual(['running'])
    await expectNoneAnswerable('late')
  })

  it('its previous process ended with no id and asks by its row', async () => {
    const row = newRow()
    const old = await startAgain(row)
    close(old)
    old.exit()
    await startAgain(row)
    askAs({ harnuSessionId: row }, 'late')
    await expectNoneAnswerable('late')
  })

  it("its id comes while another row's resume of that session is in flight, which then fails", async () => {
    const p = await startAgain(newRow())
    const failing = await start(newRow(), p.native)
    p.bind()
    ask(p.native, 'mine')
    await failing.failAt('handshake')
    ask(p.native, 'mine, later')
    expect(shown()).toEqual(['mine', 'mine, later'])
    // Every launch that settles looks at the open rows again.
    await (await start(newRow())).failAt('handshake')
    expect(shown()).toEqual(['mine', 'mine, later'])
    p.exit()
    expect(rows()).toEqual([])
  })
})

describe('requests that wait for a launch', () => {
  it('a closed session resumed by another row shows what it asked while it started', async () => {
    const old = await open(newRow())
    close(old)
    old.exit()
    const resuming = await start(newRow(), old.native)
    ask(old.native, 'early')
    expect(shown()).toEqual([])
    await resuming.wire()
    expect(shown()).toEqual(['early'])
  })

  it('a cancel takes only the request it names', async () => {
    const starting = await start(newRow())
    starting.bind()
    ask(starting.native, 'cancelled')
    ask(starting.native, 'kept')
    cancel(starting.native, 'cancelled')
    await starting.wire()
    expect(shown()).toEqual(['kept'])
  })
})

describe('two processes of one row that both run', () => {
  it('the end of one leaves the other its requests', async () => {
    const row = newRow()
    const first = await open(row)
    rekey(row, first.native)
    const second = await open(row)
    ask(first.native, 'first')
    ask(second.native, 'second')
    expect(shown()).toEqual(['first', 'second'])
    second.exit()
    expect(shown()).toEqual(['first'])
    first.exit()
    expect(rows()).toEqual([])
  })
})

it('a session its client ended while it was starting leaves no request', async () => {
  const starting = await start(newRow())
  starting.bind()
  ask(starting.native, 'early')
  routeAdapterEvent(S, {
    ref: { nativeId: starting.native },
    at: 1,
    type: 'session.ended',
    reason: 'natural'
  })
  await starting.wire()
  expect(shown()).toEqual([])
})

it('a session its client ended while its process still runs leaves no request', async () => {
  const p = await open(newRow())
  ask(p.native, 'pending')
  routeAdapterEvent(S, {
    ref: { nativeId: p.native },
    at: 1,
    type: 'session.ended',
    reason: 'natural'
  })
  await expectNoneAnswerable('pending')
})
