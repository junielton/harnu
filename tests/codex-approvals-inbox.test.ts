/**
 * T545 F5 (pull request 3): Codex's requests from its server to the operator's click and back, with
 * Harnu's real parts between: the adapter, the router, the PTY host, the task-state hub and the
 * Approval Inbox. Only Codex, node-pty and Electron are fakes.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  spawned: [] as Array<{ args: string[]; exit: (evt: { exitCode: number }) => void }>,
  sent: [] as Array<[string, unknown]>,
  userDataDir: ''
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => h.userDataDir,
    getAppPath: () => h.userDataDir,
    getVersion: () => '9.9.9'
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
vi.mock('node-pty', () => ({
  spawn: (_file: string, args: string[]): unknown => {
    const fake = {
      pid: 4000 + h.spawned.length,
      args,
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

import type { AgentAdapter } from '../src/shared/agent-adapter'
import { probeManifest, registerFactoryForTests } from '../src/main/adapter-registry'
import { addRouterSink, routeAdapterEvent } from '../src/main/adapter-router'
import type { PendingApprovalWire } from '../src/main/approval-parse'
import { getTaskStates, observeRouted } from '../src/main/detect/task-state-hub'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { closeProviderApprovals, registerProviderApprovals } from '../src/main/provider-approvals'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { decideQuitConfirm } from '../src/main/quit-guard'
import { FakeCodex, type FakeServer } from './fakes/codex-server'
import { fakeCodexAdapter, script, tick } from './helpers/codex-harness'

let dir: string
let stopSweep = (): void => {}
let codex: FakeCodex
let adapter: AgentAdapter
const undo: Array<() => void> = []
/** The router is the process-wide one, so no two tests share a thread or a row. */
let seq = 0
const uid = (): string => `0f8fad5b-d9cb-469f-a165-${String(++seq).padStart(12, '0')}`
const window = (() => ({
  isDestroyed: () => false,
  webContents: { send: (channel: string, payload: unknown) => void h.sent.push([channel, payload]) }
})) as never

beforeAll(async () => {
  h.userDataDir = mkdtempSync(join(realTmpdir(), 'codex-ud-'))
  dir = mkdtempSync(join(realTmpdir(), 'codex-cwd-'))
  mkdirSync(join(dir, 'proj'))
  mkdirSync(join(dir, 'other'))
  const pty = await import('../src/main/pty')
  pty.registerPtyHandlers(window)
  stopSweep = pty.stopHibernationSweep
})
afterAll(() => {
  stopSweep()
  rmSync(h.userDataDir, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(async () => {
  codex = new FakeCodex()
  codex.on('thread/start', (c) => c.reply(codex.threadAnswer(uid())))
  await loadExperimentalClients(async () => ['codex'], {})
  adapter = fakeCodexAdapter(codex)
  await adapter.start({
    emit: (e) => routeAdapterEvent('codex', e),
    dataDir: h.userDataDir,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    runFile: async () => ({ stdout: '', stderr: '' }),
    servers: codex.servers
  })
  undo.push(
    registerFactoryForTests('codex', { make: () => adapter, defaults: CODEX_MANIFEST_DEFAULTS })
  )
  await probeManifest('codex')
  undo.push(addRouterSink((r) => observeRouted(r, window, (row) => row)))
  h.sent.length = 0
  registerProviderApprovals(window)
})
afterEach(async () => {
  closeProviderApprovals()
  await adapter.dispose()
  for (const f of undo.splice(0).reverse()) f()
  resetExperimentalClientsForTests()
})

interface Open {
  row: string
  thread: string
  ptyId: string
  server: FakeServer
  s: ReturnType<typeof script>
  exit(): void
}
async function open(row = `synthetic-${uid()}`, resumeNativeId?: string): Promise<Open> {
  const ptyId = (await h.handlers.get('pty:create')!(
    {},
    {
      cwd: join(dir, 'proj'),
      cols: 80,
      rows: 24,
      sessionKey: row,
      agent: { provider: 'codex', ...(resumeNativeId ? { resumeNativeId } : {}) }
    }
  )) as string
  const server = codex.started.at(-1)!
  const { args, exit } = h.spawned.at(-1)!
  return {
    row,
    ptyId,
    server,
    thread: args.at(-1)!,
    s: script(server),
    exit: () => exit({ exitCode: 0 })
  }
}
const close = (p: Open): void => {
  h.listeners.get('pty:destroy')!({}, p.ptyId)
  p.exit()
}
const list = (): PendingApprovalWire[] =>
  h.handlers.get('hook:approvals:list')!({}) as PendingApprovalWire[]
const shown = async (n: number): Promise<PendingApprovalWire[]> => {
  await vi.waitFor(() => expect(list()).toHaveLength(n))
  return list()
}
const click = (requestId: string, decision: 'allow' | 'deny'): Promise<unknown> =>
  Promise.resolve(h.handlers.get('hook:respond')!({}, { requestId, decision }))
const own = (): { cwd: string } => ({ cwd: join(dir, 'proj') })
/** The start of a session that dies before its terminal can open it. */
async function failLaunch(): Promise<void> {
  codex.on('thread/start', (c) => c.fail('nope'))
  await expect(open()).rejects.toThrow()
  codex.on('thread/start', (c) => c.reply(codex.threadAnswer(uid())))
}

describe('the operator’s click', () => {
  it.each([
    ['allow', 'accept'],
    ['deny', 'decline']
  ] as const)('%s reaches Codex once, as %s', async (decision, sent) => {
    const p = await open()
    p.s.askCommand(3, p.thread, own())
    const [row] = await shown(1)
    expect(row).toMatchObject({
      sessionId: p.row,
      summary: 'shell(touch a.txt)',
      view: 'whole'
    })
    expect(p.s.answers()).toEqual([])
    expect(await click(row.requestId, decision)).toMatchObject({ ok: true })
    await click(row.requestId, decision)
    expect(p.s.answers()).toEqual([[3, { decision: sent }]])
    expect(list()).toEqual([])
  })

  it('on a command in another folder: the row needs the full call first', async () => {
    const p = await open()
    p.s.askCommand(3, p.thread, { cwd: join(dir, 'other') })
    expect((await shown(1))[0]).toMatchObject({ view: 'part', cwd: join(dir, 'other') })
  })

  it('on a plain command: the row says it may run without the sandbox, with Allow at once', async () => {
    const p = await open()
    p.s.askCommand(3, p.thread, own())
    expect((await shown(1))[0]).toMatchObject({
      view: 'whole',
      answers: ['allow', 'deny'],
      mayLeaveSandbox: true
    })
  })

  // BUG-37: Allow gave the command network access that the row did not name.
  it('on a command that asks for more access: the row names it, and Allow is once', async () => {
    const p = await open()
    const fileSystem = { read: null, write: [join(dir, 'other')] }
    const additionalPermissions = { network: { enabled: true }, fileSystem }
    p.s.askCommand(3, p.thread, { ...own(), additionalPermissions })
    const [row] = await shown(1)
    expect(row).toMatchObject({
      view: 'part',
      access: [{ kind: 'network' }, { kind: 'write', path: join(dir, 'other') }]
    })
    expect(row).not.toHaveProperty('mayLeaveSandbox')
    expect(await click(row.requestId, 'allow')).toMatchObject({ ok: true })
    expect(p.s.answers()).toEqual([[3, { decision: 'accept' }]])
  })

  it('cannot allow access Harnu cannot read, also when the click comes anyway', async () => {
    const p = await open()
    p.s.askCommand(3, p.thread, { ...own(), additionalPermissions: { camera: true } })
    const [row] = await shown(1)
    expect(row).toMatchObject({ access: 'unreadable', answers: ['deny'] })
    expect(await click(row.requestId, 'allow')).toMatchObject({ ok: false })
    expect(p.s.answers()).toEqual([])
    expect(await click(row.requestId, 'deny')).toMatchObject({ ok: true })
    expect(p.s.answers()).toEqual([[3, { decision: 'decline' }]])
  })

  it('cannot allow a file change nobody can see', async () => {
    const p = await open()
    p.server.ask(3, 'item/fileChange/requestApproval', {
      threadId: p.thread,
      turnId: 't1',
      itemId: 'i',
      startedAtMs: 1
    })
    const [row] = await shown(1)
    expect(row).toMatchObject({ view: 'unreadable', answers: ['deny'] })
    expect(await click(row.requestId, 'allow')).toMatchObject({ ok: false })
    expect(p.s.answers()).toEqual([])
  })
})

describe('a row goes, and no click answers it', () => {
  const ways: Array<[string, (p: Open) => unknown]> = [
    ['answered in Codex', (p) => p.s.resolved(3, p.thread)],
    ['its turn ended', (p) => p.s.endTurn(p.thread, 't1', 'interrupted')],
    ['the connection was lost', (p) => p.server.dropConnections()],
    ['the server died', (p) => codex.crash(p.server)],
    ['the session was closed', (p) => close(p)],
    ['the terminal went to a new thread', (p) => p.s.threadStarted(uid())]
  ]
  it.each(ways)('%s', async (_, way) => {
    const p = await open()
    p.s.askCommand(3, p.thread, own())
    const [row] = await shown(1)
    way(p)
    expect(list()).toEqual([])
    expect(await click(row.requestId, 'allow')).toMatchObject({ ok: false })
    await tick(20)
    expect(p.s.answers()).toEqual([])
  })

  it.each(ways)('a subagent’s too, after another launch failed: %s', async (_, way) => {
    const p = await open()
    await failLaunch()
    const kid = uid()
    p.server.notify('item/started', {
      threadId: p.thread,
      turnId: 't1',
      item: { type: 'subAgentActivity', id: 'c', agentThreadId: kid }
    })
    p.s.askCommand(3, kid, { ...own(), turnId: 'k1' })
    const [row] = await shown(1)
    expect(row.sessionId).toBe(p.row)
    if (way === ways[1][1]) p.s.endTurn(kid, 'k1')
    else way(p)
    expect(list()).toEqual([])
    expect(await click(row.requestId, 'allow')).toMatchObject({ ok: false })
    expect(p.s.answers()).toEqual([])
  })
})

describe('a session restarted with a request open', () => {
  /** The host starts the session again before the old terminal has told its end. */
  it.each([
    ['while the new one opens', true],
    ['once the new one runs', false]
  ])('its row goes, the old terminal ending %s', async (_, early) => {
    const p = await open()
    p.s.askCommand(3, p.thread, own())
    const [row] = await shown(1)
    h.listeners.get('pty:destroy')!({}, p.ptyId)
    const again = open(p.row, p.thread)
    if (early) p.exit()
    const next = await again
    p.exit()
    await tick(20)
    expect(list()).toEqual([])
    expect(await click(row.requestId, 'allow')).toMatchObject({ ok: false })
    expect(p.s.answers()).toEqual([])
    // And the new one's request is its own.
    next.s.askCommand(3, next.thread, own())
    const [fresh] = await shown(1)
    expect(await click(fresh.requestId, 'deny')).toMatchObject({ ok: true })
    expect(next.s.answers()).toEqual([[3, { decision: 'decline' }]])
    expect(p.s.answers()).toEqual([])
  })
})

describe('/new in the terminal', () => {
  it('its requests open rows at this session, and the click goes to them', async () => {
    const p = await open()
    await failLaunch()
    const next = uid()
    p.s.threadStarted(next)
    p.s.askCommand(5, next, own())
    const [row] = await shown(1)
    expect(row.sessionId).toBe(p.row)
    expect(await click(row.requestId, 'allow')).toMatchObject({ ok: true })
    expect(p.s.answers()).toEqual([[5, { decision: 'accept' }]])
  })

  it('closing the session takes the new thread’s row', async () => {
    const p = await open()
    const next = uid()
    p.s.threadStarted(next)
    p.s.askCommand(5, next, own())
    await shown(1)
    close(p)
    expect(list()).toEqual([])
  })

  it('quitting asks first while the new thread works, and not once it is idle', async () => {
    const asks = (): boolean =>
      decideQuitConfirm({ taskStates: getTaskStates(), confirmEnabled: true, reason: 'user' })
        .confirm
    const p = await open()
    const next = uid()
    p.s.threadStarted(next)
    expect(asks()).toBe(false)
    p.s.startTurn(next, 'n1')
    expect(getTaskStates().get(p.row)).toBe('working')
    expect(asks()).toBe(true)
    p.s.endTurn(next, 'n1')
    expect(asks()).toBe(false)
  })

  it('opened again, the row runs the new thread, with its approvals', async () => {
    const p = await open()
    const next = uid()
    p.s.threadStarted(next)
    close(p)
    await tick()
    const again = await open(p.row, next)
    expect(again.thread).toBe(next)
    again.s.askCommand(6, next, own())
    const [row] = await shown(1)
    expect(await click(row.requestId, 'deny')).toMatchObject({ ok: true })
    expect(again.s.answers()).toEqual([[6, { decision: 'decline' }]])
  })
})
