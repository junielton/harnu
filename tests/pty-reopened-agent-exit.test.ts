/**
 * BUG-24: an agent row is closed or parked and reopened before its old process exits. The old exit,
 * landing late, must not end the new session: no `session.ended`, its binding and buffered events
 * stay, and its pending approvals (a held hook call, an event row) stay.
 *
 * The real PTY handlers, `resolveAgentLaunch`, router, Approval Inbox and hook bridge. The clients are
 * fakes registered under Copilot's and Antigravity's ids (hook-shaped) and a server-shaped one (event
 * rows). node-pty is a fake whose exit the test fires.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  spawned: [] as Array<{ exit: (evt: { exitCode: number; signal?: number }) => void }>,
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

import type { AgentAdapter, CapabilityManifest, LaunchRequest } from '../src/shared/agent-adapter'
import { probeManifest, registerFactoryForTests } from '../src/main/adapter-registry'
import {
  adapterBindings,
  addRouterSink,
  bindHookIdentity,
  bufferedEvents,
  resetAdapterRouterForTests,
  routeAdapterEvent,
  type RoutedEvent
} from '../src/main/adapter-router'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { startHookServer } from '../src/main/hook-bridge'
import {
  askOperator,
  closeProviderApprovals,
  registerProviderApprovals
} from '../src/main/provider-approvals'
import {
  normalizeAntigravityHook,
  serializeAntigravityDecision
} from '../src/main/providers/antigravity/hook-events'
import {
  normalizeCopilotHook,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'
import {
  createSignalMonitor,
  installSignalMonitor,
  signalSnapshot
} from '../src/main/session-signal'
import {
  createServerApprovalsAdapter,
  SERVER_MANIFEST_DEFAULTS
} from './fakes/server-approvals-adapter'

const TOKEN = 'bug24-token'
const HOOK_CLIENTS = ['copilot', 'antigravity'] as const
/** The server-shaped client: returns its own id and asks over its own connection. */
const S = 'fake-server'

let dir: string
let stopSweep = (): void => {}
const routed: RoutedEvent[] = []
const undo: Array<() => void> = []
/** What the next launch or resume waits for; a rejection fails it. */
let gate: Promise<void> | undefined
let starts = 0
let minted = 0

/**
 * A client that launches like the real ones: it announces the row, and binds it at once when Harnu
 * minted the id (Copilot), a resume names it, or its own handshake returns it (`handshake`). A new
 * Antigravity session binds later, on its first hook.
 */
function client(provider: string, handshake: boolean): AgentAdapter {
  const base = createServerApprovalsAdapter()
  const start = async (req: LaunchRequest, nativeId: string | undefined) => {
    starts++
    const wait = gate
    gate = undefined
    const ref = { harnuSessionId: req.harnuSessionId }
    routeAdapterEvent(provider, {
      ref,
      at: 1,
      type: 'session.started',
      provider,
      cwd: req.cwd
    })
    if (wait) await wait
    const id = nativeId ?? (handshake ? `n-${++minted}` : undefined)
    if (id !== undefined)
      routeAdapterEvent(provider, {
        ref: { ...ref, nativeId: id },
        at: 1,
        type: 'identity.bound',
        harnuSessionId: req.harnuSessionId,
        nativeId: id
      })
    return {
      spec: { command: 'true', args: [], cwd: req.cwd, env: {}, secretEnv: [] },
      nativeId: id ?? null
    }
  }
  return Object.assign(base, {
    id: provider,
    probe: async () => manifestOf(provider),
    launch: (req: LaunchRequest) => start(req, req.nativeId),
    resume: (req: LaunchRequest & { nativeId: string }) => start(req, req.nativeId)
  }) as unknown as AgentAdapter
}

const manifestOf = (provider: string): CapabilityManifest => ({
  ...SERVER_MANIFEST_DEFAULTS,
  provider,
  cliVersion: '1',
  mintsSessionId: provider === 'copilot',
  toolCallGate: provider === S ? 'none' : 'per-call'
})

beforeAll(async () => {
  h.userDataDir = mkdtempSync(join(realTmpdir(), 'bug24-ud-'))
  dir = mkdtempSync(join(realTmpdir(), 'bug24-cwd-'))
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
  resetAdapterRouterForTests()
  await loadExperimentalClients(async () => [...HOOK_CLIENTS, S], {})
  for (const provider of [...HOOK_CLIENTS, S]) {
    const defaults = manifestOf(provider)
    undo.push(
      registerFactoryForTests(provider, {
        make: () => client(provider, provider === S),
        defaults
      })
    )
    await probeManifest(provider)
  }
  gate = undefined
  routed.length = 0
  addRouterSink((r) => routed.push(r))
  registerProviderApprovals(() => null)
})
afterEach(() => {
  closeProviderApprovals()
  installSignalMonitor(null)
  for (const f of undo.splice(0).reverse()) f()
  resetExperimentalClientsForTests()
  resetAdapterRouterForTests()
})

let seq = 0
/** A row id and a native id no other test used. */
const ids = (): { row: string; native: string } => {
  const n = String(++seq).padStart(12, '0')
  return { row: `synthetic-${n}`, native: `0f8fad5b-d9cb-469f-a165-${n}` }
}

interface Opened {
  id: string
  exit: (signal?: number) => void
}
async function open(
  provider: string,
  sessionKey: string,
  agent: Record<string, unknown> = {}
): Promise<Opened> {
  const id = (await h.handlers.get('pty:create')!(
    {},
    { cwd: dir, cols: 80, rows: 24, agent: { provider, ...agent }, sessionKey }
  )) as string
  const fake = h.spawned.at(-1)!
  return { id, exit: (signal) => fake.exit({ exitCode: 0, ...(signal ? { signal } : {}) }) }
}
const close = (p: Opened): void => h.listeners.get('pty:destroy')!({}, p.id)
const park = (key: string): unknown => h.handlers.get('pty:park')!({}, key)
const rekey = (from: string, to: string): void => h.listeners.get('pty:rekey')!({}, from, to)

/** Hold the next launch or resume; returns how to let it go and to know it is waiting. */
function holdNext(): { go: () => void; fail: () => void; waiting: () => Promise<void> } {
  let go!: () => void
  let fail!: () => void
  gate = new Promise<void>((resolve, reject) => {
    go = resolve
    fail = () => reject(new Error('the handshake failed'))
  })
  const before = starts
  return { go, fail, waiting: () => vi.waitFor(() => expect(starts).toBe(before + 1)) }
}

const ended = (): RoutedEvent[] => routed.filter((r) => r.event.type === 'session.ended')
const endedRows = (): Array<string | undefined> => ended().map((r) => r.event.ref.harnuSessionId)

const rows = (): Array<{ requestId: string; sessionId: string }> =>
  h.handlers.get('hook:approvals:list')!({}) as never
const click = async (requestId: string, decision: 'allow' | 'deny'): Promise<unknown> =>
  h.handlers.get('hook:respond')!({}, { requestId, decision })

/** An event row's request, the way a server-shaped client raises it. */
const ask = (nativeId: string, requestId: string): void => {
  routeAdapterEvent(S, {
    ref: { nativeId },
    at: 1,
    type: 'approval.requested',
    requestId,
    tool: 'shell',
    input: { command: `run ${requestId}` },
    options: ['allow-once', 'deny']
  })
}

/** One gate POSTed to the real bridge, as `provider`'s hook would. */
async function bridge(provider: (typeof HOOK_CLIENTS)[number], nativeId: string) {
  const srv = await startHookServer(() => {}, TOKEN, {
    agentHooks: (p: string) =>
      p === 'copilot'
        ? { normalizeHook: normalizeCopilotHook, serializeDecision: serializeCopilotDecision }
        : {
            normalizeHook: normalizeAntigravityHook,
            serializeDecision: serializeAntigravityDecision
          },
    askOperator
  } as never)
  const [path, body] =
    provider === 'copilot'
      ? [
          `/agent/copilot/${TOKEN}/preToolUse`,
          { sessionId: nativeId, toolName: 'bash', toolArgs: { command: 'ls' }, cwd: '/w' }
        ]
      : [
          `/agent/antigravity/${TOKEN}/PreToolUse`,
          {
            harnuRow: 'row',
            event: {
              conversationId: nativeId,
              toolCall: { name: 'run_command', args: { CommandLine: 'ls' } }
            }
          }
        ]
  let done = false
  const reply = new Promise<string>((resolve, reject) => {
    const r = request(
      {
        host: '127.0.0.1',
        port: srv.port,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/json' }
      },
      (m) => {
        let text = ''
        m.on('data', (c) => (text += c))
        m.on('end', () => {
          done = true
          resolve(text)
        })
      }
    )
    r.on('error', reject)
    r.end(JSON.stringify(body))
  })
  await vi.waitFor(() => expect(rows()).toHaveLength(1))
  return { reply, done: () => done, close: () => srv.close() }
}

describe.each(HOOK_CLIENTS)('BUG-24, a late exit of a reopened %s row', (P) => {
  it.each(['closed', 'parked'] as const)(
    'opened by its id and %s: routes no end and keeps the held call',
    async (how) => {
      const { native } = ids()
      const old = await open(P, native, { resumeNativeId: native })
      if (how === 'closed') close(old)
      else park(native)
      const next = await open(P, native, { resumeNativeId: native })
      const call = await bridge(P, native)
      routed.length = 0
      old.exit(1)
      await new Promise((r) => setTimeout(r, 30))
      expect(ended()).toEqual([])
      expect(call.done()).toBe(false)
      expect(adapterBindings()).toEqual([{ provider: P, harnuSessionId: native, nativeId: native }])
      await click(rows()[0].requestId, 'deny')
      expect(await call.reply).toContain('deny')
      next.exit()
      expect(endedRows()).toEqual([native])
      await call.close()
    }
  )

  it('during the relaunch: routes no end and keeps the binding', async () => {
    const { native } = ids()
    const old = await open(P, native, { resumeNativeId: native })
    close(old)
    const held = holdNext()
    const reopening = open(P, native, { resumeNativeId: native })
    await held.waiting()
    routed.length = 0
    old.exit(1)
    expect(ended()).toEqual([])
    held.go()
    const next = await reopening
    expect(adapterBindings()).toEqual([{ provider: P, harnuSessionId: native, nativeId: native }])
    next.exit()
    expect(endedRows()).toEqual([native])
  })

  it('started new, re-keyed, closed, reopened by its id: routes no end', async () => {
    const { row, native } = ids()
    const old = await open(P, row)
    if (P === 'antigravity') bindHookIdentity(P, row, native)
    const id = adapterBindings()[0].nativeId
    rekey(row, id)
    close(old)
    const next = await open(P, id, { resumeNativeId: id })
    const call = await bridge(P, id)
    routed.length = 0
    old.exit(1)
    await new Promise((r) => setTimeout(r, 30))
    expect(ended()).toEqual([])
    expect(call.done()).toBe(false)
    await click(rows()[0].requestId, 'deny')
    await call.reply
    next.exit()
    expect(endedRows()).toEqual([id])
    await call.close()
  })
})

describe.each(HOOK_CLIENTS)('BUG-24, a %s relaunch that fails in its handshake', (P) => {
  it.each(['during', 'after'] as const)(
    'drops the dead process call at once when the old exit lands %s it',
    async (when) => {
      const { native } = ids()
      const old = await open(P, native, { resumeNativeId: native })
      const call = await bridge(P, native)
      close(old)
      const held = holdNext()
      const reopening = open(P, native, { resumeNativeId: native })
      await held.waiting()
      if (when === 'during') old.exit(1)
      held.fail()
      await expect(reopening).rejects.toThrow('the handshake failed')
      if (when === 'after') old.exit(1)
      // Not by the hook window's timeout, seconds later.
      expect(rows()).toEqual([])
      await call.reply
      await call.close()
    }
  )
})

describe.each(HOOK_CLIENTS)('BUG-24, every way a %s row ends still routes it once', (P) => {
  it.each(['exit', 'close', 'park'] as const)('%s', async (how) => {
    const { native } = ids()
    const p = await open(P, native, { resumeNativeId: native })
    if (how === 'close') close(p)
    if (how === 'park') park(native)
    p.exit()
    expect(ended().map((r) => [r.provider, r.address, r.event.ref.harnuSessionId])).toEqual([
      [P, `${P}:${native}`, native]
    ])
  })

  it('a re-keyed row', async () => {
    const { row } = ids()
    const p = await open(P, row)
    if (P === 'antigravity') bindHookIdentity(P, row, ids().native)
    rekey(row, adapterBindings()[0].nativeId)
    p.exit()
    expect(endedRows()).toEqual([row])
  })
})

describe('BUG-24, event rows of a server-shaped client', () => {
  /** A new session of `S` on `row`; returns its process and the id its handshake returned. */
  async function start(row: string): Promise<Opened & { native: string }> {
    const p = await open(S, row)
    const native = adapterBindings().find((b) => b.harnuSessionId === row)!.nativeId
    return { ...p, native }
  }

  it('a re-keyed session restarted keeps the row the new one raised', async () => {
    const { row } = ids()
    const old = await start(row)
    rekey(row, old.native)
    close(old)
    await open(S, old.native, { resumeNativeId: old.native })
    ask(old.native, '1')
    expect(rows()).toHaveLength(1)
    old.exit(1)
    expect(rows().map((r) => r.sessionId)).toEqual([old.native])
  })

  it('a row reopened as a new session keeps its binding, request and end', async () => {
    const { row } = ids()
    const old = await start(row)
    ask(old.native, 'old')
    close(old)
    const next = await start(row)
    ask(next.native, 'new')
    routed.length = 0
    old.exit(1)
    expect(ended()).toEqual([])
    expect(rows().map((r) => r.sessionId)).toEqual([row])
    expect(adapterBindings().map((b) => b.nativeId)).toEqual([next.native])
    next.exit()
    expect(rows()).toEqual([])
  })

  it('an exit during the relaunch leaves the buffered events of the new session', async () => {
    const { row } = ids()
    const old = await start(row)
    close(old)
    const held = holdNext()
    const reopening = open(S, row)
    await held.waiting()
    const coming = `n-${minted + 1}`
    ask(coming, 'early')
    expect(bufferedEvents(S)).toBe(1)
    old.exit(1)
    ask(coming, 'after the old exit')
    expect(bufferedEvents(S)).toBe(2)
    held.go()
    await reopening
    expect(rows().map((r) => r.sessionId)).toEqual([row, row])
  })

  it('delivers the end it held back when the reopen fails', async () => {
    const { row } = ids()
    const old = await start(row)
    ask(old.native, '1')
    close(old)
    const held = holdNext()
    const reopening = open(S, row, { resumeNativeId: old.native })
    await held.waiting()
    old.exit(1)
    expect(rows()).toHaveLength(1)
    held.fail()
    await expect(reopening).rejects.toThrow('the handshake failed')
    expect(rows()).toEqual([])
    expect(adapterBindings()).toEqual([])
  })

  it('drops the held end once the reopen wires', async () => {
    const { row } = ids()
    const old = await start(row)
    close(old)
    const held = holdNext()
    const reopening = open(S, row, { resumeNativeId: old.native })
    await held.waiting()
    old.exit(1)
    held.go()
    close(await reopening)
    routed.length = 0
    const failing = holdNext()
    const third = open(S, row, { resumeNativeId: old.native })
    await failing.waiting()
    failing.fail()
    await expect(third).rejects.toThrow('the handshake failed')
    expect(ended()).toEqual([])
  })

  it("lets go of a re-keyed old row's own signal state", async () => {
    const monitor = createSignalMonitor({
      deadlineMs: () => 1,
      setTimer: (fn) => setTimeout(fn, 1),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      onChange: () => {}
    })
    installSignalMonitor(monitor)
    addRouterSink((r) => monitor.observe(r))
    const { row } = ids()
    const old = await start(row)
    await vi.waitFor(() => expect(signalSnapshot().map((s) => s.harnuSessionId)).toEqual([row]))
    rekey(row, old.native)
    close(old)
    await open(S, old.native, { resumeNativeId: old.native })
    old.exit(1)
    expect(signalSnapshot().map((s) => s.harnuSessionId)).not.toContain(row)
  })
})

describe('BUG-24, an Antigravity row reopened as a new session', () => {
  const P = 'antigravity'

  it('binds on its first hook', async () => {
    const { row, native } = ids()
    const old = await open(P, row)
    bindHookIdentity(P, row, native)
    close(old)
    await open(P, row)
    old.exit(1)
    const fresh = ids().native
    expect(bindHookIdentity(P, row, fresh)).not.toEqual([])
    expect(adapterBindings().map((b) => b.nativeId)).toEqual([fresh])
  })

  it('drops the binding a re-keyed old row got after its re-key', async () => {
    const { row, native } = ids()
    const old = await open(P, row)
    rekey(row, native)
    bindHookIdentity(P, row, native)
    close(old)
    await open(P, native, { resumeNativeId: native })
    old.exit(1)
    expect(adapterBindings().map((b) => b.harnuSessionId)).toEqual([native])
  })

  it('stops awaiting a re-keyed old row that never bound', async () => {
    const { row, native } = ids()
    const old = await open(P, row)
    rekey(row, native)
    close(old)
    await open(P, native, { resumeNativeId: native })
    old.exit(1)
    routeAdapterEvent(P, {
      ref: { nativeId: ids().native },
      at: 1,
      type: 'state.changed',
      state: 'idle'
    })
    expect(bufferedEvents(P)).toBe(0)
  })
})

/** A new session of `S` on `row`; returns its process and the id its handshake returned. */
async function startServer(row: string): Promise<Opened & { native: string }> {
  const p = await open(S, row)
  const native = adapterBindings().find((b) => b.harnuSessionId === row)!.nativeId
  return { ...p, native }
}

/** What each open row asks to run (`ask`): two sessions of one row show the same row key. */
const asked = (): unknown[] =>
  rows().map((r) => (r as unknown as { toolInput: { command: string } }).toolInput.command)

describe('BUG-24, the event rows of the session a row held before', () => {
  /** A session re-keyed `times` times, with a request pending, then closed or parked. */
  async function leave(times: 1 | 2, how: 'closed' | 'parked') {
    const { row } = ids()
    const old = await startServer(row)
    rekey(row, old.native)
    let key = old.native
    if (times === 2) {
      rekey(key, `${old.native}-again`)
      key = `${old.native}-again`
    }
    ask(old.native, 'old')
    const oldRequest = rows()[0].requestId
    if (how === 'closed') close(old)
    else park(key)
    return { old, key, oldRequest }
  }

  const shapes = ([1, 2] as const).flatMap((times) =>
    (['closed', 'parked'] as const).map((how) => [times, how] as const)
  )

  it.each(shapes)(
    're-keyed %i time(s) and %s, reopened by another id: the old row goes',
    async (times, how) => {
      const { old, key, oldRequest } = await leave(times, how)
      const other = ids().native
      await open(S, key, { resumeNativeId: other })
      ask(other, 'new')
      old.exit(1)
      expect(asked()).toEqual(['run new'])
      expect(await click(oldRequest, 'allow')).toMatchObject({ ok: false })
    }
  )

  it.each(shapes)(
    're-keyed %i time(s) and %s, reopened as new: the old row goes',
    async (times, how) => {
      const { old, key } = await leave(times, how)
      const next = await startServer(key)
      ask(next.native, 'new')
      old.exit(1)
      expect(asked()).toEqual(['run new'])
    }
  )

  it('goes when the old process exits during a relaunch as another session', async () => {
    const { old, key } = await leave(1, 'closed')
    const held = holdNext()
    const reopening = open(S, key, { resumeNativeId: ids().native })
    await held.waiting()
    old.exit(1)
    expect(rows()).toEqual([])
    held.go()
    await reopening
  })

  it('stays while a session that holds its address is still relaunching', async () => {
    const { old, key } = await leave(1, 'closed')
    const held = holdNext()
    const reopening = open(S, key, { resumeNativeId: old.native })
    await held.waiting()
    old.exit(1)
    expect(asked()).toEqual(['run old'])
    held.go()
    await reopening
  })

  it('goes once an earlier resume of its address has settled', async () => {
    const { native } = ids()
    const old = await open(S, native, { resumeNativeId: native })
    rekey(native, `${native}-again`)
    ask(native, 'old')
    close(old)
    const next = await startServer(`${native}-again`)
    old.exit(1)
    expect(asked()).not.toContain('run old')
    expect(adapterBindings().map((b) => b.nativeId)).toEqual([next.native])
  })

  it('leaves a held hook call of the old session alone', async () => {
    const { row, native } = ids()
    const old = await open('copilot', row)
    const bound = adapterBindings()[0].nativeId
    rekey(row, bound)
    const call = await bridge('copilot', bound)
    close(old)
    await open('copilot', bound, { resumeNativeId: native })
    old.exit(1)
    await new Promise((r) => setTimeout(r, 30))
    expect(call.done()).toBe(false)
    await click(rows()[0].requestId, 'deny')
    await call.reply
    await call.close()
  })
})

describe('BUG-24, a launch without an id that fails when its process starts', () => {
  it('delivers the events it held', async () => {
    const P = 'antigravity'
    const held = holdNext()
    const failing = open(P, ids().row)
    await held.waiting()
    const other = ids().native
    routeAdapterEvent(P, { ref: { nativeId: other }, at: 1, type: 'turn.started' })
    expect(bufferedEvents(P)).toBe(1)
    h.failNextSpawn = true
    held.go()
    await expect(failing).rejects.toThrow('posix_spawnp failed.')
    expect(routed.map((r) => r.address)).toContain(`${P}:${other}`)
    expect(bufferedEvents(P)).toBe(0)
  })
})

// The PTY host runs one launch of a row at a time: a second open awaits the first, or the live PTY.
describe.each(HOOK_CLIENTS)('BUG-24, two opens of one %s row', (P) => {
  async function held(key: string, resume: string) {
    const gateOf = holdNext()
    const opening = open(P, key, { resumeNativeId: resume })
    opening.catch(() => {})
    await gateOf.waiting()
    return { ...gateOf, opening }
  }

  /** A session opened by its id and closed, so its exit is still to come. */
  async function closed() {
    const { native } = ids()
    const p = await open(P, native, { resumeNativeId: native })
    close(p)
    return { p, native }
  }

  /** A session re-keyed away from its first row id, then closed. */
  async function rekeyedAndClosed() {
    const { row, native } = ids()
    const p = await open(P, row)
    if (P === 'antigravity') bindHookIdentity(P, row, native)
    const id = adapterBindings()[0].nativeId
    rekey(row, id)
    close(p)
    return { p, row, native: id }
  }

  it('a re-keyed row whose relaunch fails ends only once it has failed', async () => {
    const { p, native } = await rekeyedAndClosed()
    const next = await held(native, native)
    routed.length = 0
    p.exit(1)
    expect(ended()).toEqual([])
    next.fail()
    await expect(next.opening).rejects.toThrow()
    expect(ended()).not.toEqual([])
  })

  it('share one launch: its exit ends it once', async () => {
    const { native } = ids()
    const one = await held(native, native)
    const two = open(P, native, { resumeNativeId: native })
    one.go()
    const a = await one.opening
    expect((await two).id).toBe(a.id)
    routed.length = 0
    a.exit()
    expect(endedRows()).toEqual([native])
  })

  it('share a relaunch that fails: the end held back is routed once, at the failure', async () => {
    const { p, native } = await closed()
    const one = await held(native, native)
    const two = open(P, native, { resumeNativeId: native })
    routed.length = 0
    p.exit(1)
    expect(ended()).toEqual([])
    one.fail()
    const settled = await Promise.allSettled([one.opening, two])
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected'])
    const reasons = ended().map((r) => (r.event as { reason: string }).reason)
    expect(reasons.filter((r) => r !== 'failed')).toHaveLength(1)
  })

  it('share a relaunch that wires: the end held back is never routed', async () => {
    const { p, native } = await closed()
    const one = await held(native, native)
    const two = open(P, native, { resumeNativeId: native })
    routed.length = 0
    p.exit(1)
    expect(ended()).toEqual([])
    one.go()
    await Promise.all([one.opening, two])
    expect(ended()).toEqual([])
  })

  it('two ends held back are both routed, and only once', async () => {
    const { p, native } = await closed()
    const second = await open(P, native, { resumeNativeId: native })
    close(second)
    routed.length = 0
    const first = await held(native, native)
    p.exit(1)
    second.exit(1)
    first.fail()
    await expect(first.opening).rejects.toThrow()
    expect(ended()).toHaveLength(2)
    const again = await held(native, native)
    again.fail()
    await expect(again.opening).rejects.toThrow()
    expect(ended()).toHaveLength(2)
  })

  it.each([
    ['opened by its id', closed, (s: { native: string }) => s.native],
    ['re-keyed', rekeyedAndClosed, (s: { native: string }) => s.native],
    ['reopened under its first row id', rekeyedAndClosed, (s: { row?: string }) => s.row!]
  ] as const)('%s, once one has wired no old end is held', async (_name, leave, keyOf) => {
    const s = await leave()
    const key = keyOf(s)
    const one = await held(key, s.native)
    one.go()
    const a = await one.opening
    routed.length = 0
    s.p.exit(1)
    close(a)
    const two = await held(key, s.native)
    a.exit(1)
    two.fail()
    await expect(two.opening).rejects.toThrow()
    expect(ended()).toHaveLength(1)
  })

  it('a second open keeps the binding the first got before it settled', async () => {
    const { row, native } = ids()
    const one = holdNext()
    const first = open(P, row)
    await one.waiting()
    routeAdapterEvent(P, {
      ref: { harnuSessionId: row, nativeId: native },
      at: 1,
      type: 'identity.bound',
      harnuSessionId: row,
      nativeId: native
    })
    const second = open(P, row)
    expect(adapterBindings().map((b) => b.nativeId)).toContain(native)
    one.go()
    const [a, b] = await Promise.all([first, second])
    expect(b.id).toBe(a.id)
  })
})
