/**
 * T545 F5: a request that is open when its row gets its client's id. Both sides are Harnu's own: what
 * the main process really sends (the Codex adapter, the router, the PTY host, the task-state hub, the
 * telemetry store and the Approval Inbox) is given to the renderer's real stores, and what they send
 * back goes to main. Only Codex, node-pty and Electron are fakes.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { realTmpdir } from './helpers/tmp'

type Fn = (...args: unknown[]) => unknown
const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  spawned: [] as Array<{ args: string[]; exit: (evt: { exitCode: number }) => void }>,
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
    handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
      void h.handlers.set(channel, fn),
    on: (channel: string, fn: (...args: unknown[]) => unknown) => void h.listeners.set(channel, fn)
  }
}))
vi.mock('node-pty', () => ({
  spawn: (_file: string, args: string[]): unknown => {
    const fake = {
      pid: 4000 + h.spawned.length,
      args,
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

import type { AgentAdapter, CapabilityManifest } from '../src/shared/agent-adapter'
import { probeManifest, registerFactoryForTests } from '../src/main/adapter-registry'
import { addRouterSink, routeAdapterEvent, sessionAddress } from '../src/main/adapter-router'
import { getTaskState, observeRouted } from '../src/main/detect/task-state-hub'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import {
  askOperator,
  closeProviderApprovals,
  registerProviderApprovals
} from '../src/main/provider-approvals'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { getTelemetryPayload, ingestAdapterTelemetry } from '../src/main/telemetry-store'
import type { FolderEntry } from '../src/preload'
import { replaceIdentityBindings } from '../src/renderer/src/lib/identity-claims'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { FakeCodex, type FakeServer } from './fakes/codex-server'
import { fakeCodexAdapter, script } from './helpers/codex-harness'

/** The renderer's subscriptions, by the channel the preload reads. */
const CHANNELS: Record<string, string> = {
  onHook: 'claude:hook',
  onApprovalPending: 'hook:approval:pending',
  onApprovalResolved: 'hook:approval:resolved',
  onIdentityBound: 'adapter:identity-bound',
  onFleetChanged: 'fleet:changed'
}
const page = new Map<string, Fn>()
/** Main to the page: a copy, as IPC makes. */
const toPage = (channel: string, payload: unknown): void =>
  void page.get(channel)?.(structuredClone(payload))
const win = (() => ({
  isDestroyed: () => false,
  webContents: { send: toPage }
})) as never
const invoke = async (channel: string, ...args: unknown[]): Promise<unknown> =>
  structuredClone(await h.handlers.get(channel)!({}, ...args))

let dir: string
let cwd: string
let pty: typeof import('../src/main/pty')
let codex: FakeCodex
let adapter: AgentAdapter
let store: ReturnType<typeof useSessionsStore>
let disk: string[]
let notify: ReturnType<typeof vi.fn>
const undo: Array<() => void> = []
let seq = 0
const uid = (): string => `0f8fad5b-d9cb-469f-a165-${String(++seq).padStart(12, '0')}`

const HOLDS_BY_HOOK = {
  ...CODEX_MANIFEST_DEFAULTS,
  provider: 'copilot',
  answersApprovals: true,
  toolCallGate: 'per-call'
} as CapabilityManifest

const listedRow = (provider: string, sessionId: string): FolderEntry['sessions'][number] =>
  ({
    sessionId,
    provider,
    fullPath: '',
    fileMtime: 1,
    firstPrompt: `Prompt of ${sessionId}`,
    summary: '',
    messageCount: 1,
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-01T00:00:00.000Z',
    gitBranch: '',
    projectPath: cwd,
    isSidechain: false,
    status: 'idle',
    agents: [],
    resumable: true
  }) as never

beforeAll(async () => {
  h.userDataDir = mkdtempSync(join(realTmpdir(), 'rekey-ud-'))
  dir = mkdtempSync(join(realTmpdir(), 'rekey-cwd-'))
  cwd = join(dir, 'example-web')
  mkdirSync(cwd)
  pty = await import('../src/main/pty')
  pty.registerPtyHandlers(win)
})
afterAll(() => {
  pty.stopHibernationSweep()
  for (const d of [h.userDataDir, dir]) rmSync(d, { recursive: true, force: true })
})

beforeEach(async () => {
  page.clear()
  disk = []
  notify = vi.fn()
  codex = new FakeCodex()
  codex.on('thread/start', (c) => c.reply(codex.threadAnswer(uid())))
  await loadExperimentalClients(async () => ['codex', 'copilot'], {})
  adapter = fakeCodexAdapter(codex)
  await adapter.start({
    emit: (e) => routeAdapterEvent('codex', e),
    dataDir: h.userDataDir,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    runFile: async () => ({ stdout: '', stderr: '' }),
    servers: codex.servers
  })
  undo.push(
    registerFactoryForTests('codex', { make: () => adapter, defaults: CODEX_MANIFEST_DEFAULTS }),
    registerFactoryForTests('copilot', {
      make: () => ({ id: 'copilot', probe: async () => HOLDS_BY_HOOK }) as never,
      defaults: HOLDS_BY_HOOK
    }),
    // As `registerAdapterRouter` wires them.
    addRouterSink(({ provider, address, event }) => {
      if (event.type !== 'identity.bound') return
      toPage('adapter:identity-bound', {
        harnuSessionId: pty.resolveSessionAlias(event.harnuSessionId),
        nativeId: event.nativeId,
        address: address || sessionAddress(provider, event.nativeId),
        idFromClient: provider === 'codex'
      })
    }),
    addRouterSink((r) => observeRouted(r, win, pty.resolveSessionAlias)),
    addRouterSink(({ provider, address, event }) => {
      if (provider !== 'codex') return
      const row = event.ref.harnuSessionId
      ingestAdapterTelemetry(row !== undefined ? pty.resolveSessionAlias(row) : address, event)
    })
  )
  await Promise.all([probeManifest('codex'), probeManifest('copilot')])
  registerProviderApprovals(win)

  const api: Record<string, unknown> = {
    approvalsList: () => invoke('hook:approvals:list'),
    hookRespond: (requestId: string, decision: string) =>
      invoke('hook:respond', { requestId, decision }),
    hooksStateFor: async (id: string) => getTaskState(id) ?? null,
    ptyRekey: (from: string, to: string) => void h.listeners.get('pty:rekey')!({}, from, to),
    foldersLoad: async () => [
      {
        path: cwd,
        alias: 'example-web',
        gitBranch: '',
        sessions: disk.map((id) => listedRow(id.split(':')[0], id.split(':')[1]))
      }
    ],
    userProjectsList: async () => ({ projects: [], hiddenPaths: [] }),
    orchestratorListArmed: async () => [],
    notify
  }
  ;(globalThis as unknown as { window: unknown }).window = {
    api: new Proxy(api, {
      get: (t, key: string) => {
        if (key in t) return t[key]
        if (!/^on[A-Z]/.test(key)) return async () => null
        return (fn: Fn) => {
          if (CHANNELS[key]) page.set(CHANNELS[key], fn)
          return () => {}
        }
      }
    })
  }
  setActivePinia(createPinia())
  store = useSessionsStore()
  await store.init()
  // The terminal's owner tells main (`moveLiveTerminal` in lib/session-host.ts).
  store.registerMigrateHandler((from, to) => window.api.ptyRekey(from, to))
})
afterEach(async () => {
  closeProviderApprovals()
  for (const p of h.spawned.splice(0)) p.exit({ exitCode: 0 })
  await adapter.dispose()
  for (const f of undo.splice(0).reverse()) f()
  resetExperimentalClientsForTests()
  replaceIdentityBindings([])
  delete (globalThis as unknown as { window?: unknown }).window
})

interface Open {
  row: string
  thread: string
  ptyId: string
  server: FakeServer
  s: ReturnType<typeof script>
}
/** The operator's "New Codex session", up to its terminal. */
async function open(): Promise<Open> {
  const row = store.createNewSession(cwd, undefined, undefined, { provider: 'codex' })!
  const ptyId = (await invoke('pty:create', {
    cwd,
    cols: 80,
    rows: 24,
    sessionKey: row,
    agent: { provider: 'codex' }
  })) as string
  const server = codex.started.at(-1)!
  return { row, ptyId, server, thread: h.spawned.at(-1)!.args.at(-1)!, s: script(server) }
}
/** The client lists these sessions from now on. */
async function lists(...ids: string[]): Promise<void> {
  disk = ids
  toPage('fleet:changed', { version: 2, slugs: [], full: true })
  const last = ids.at(-1)!.split(':')[1]
  await vi.waitFor(() => {
    expect(store.findSessionById(last)).toBeTruthy()
    expect(store.allSessions.filter((s) => s.synthetic)).toEqual([])
  })
}
/** Codex asks, and the request is on the page. */
async function ask(p: Open, id = 3, thread = p.thread): Promise<void> {
  const before = store.pendingApprovalCount
  p.s.askCommand(id, thread, { cwd })
  await vi.waitFor(() => expect(store.pendingApprovalCount).toBe(before + 1))
}
const held = (): unknown[] =>
  store.pendingApprovalList.map((a) => [a.sessionId, a.folderAlias, a.sessionSummary])
const at = (id: string): unknown[] => [id, 'example-web', `Prompt of ${id}`]

describe('a request that is open when its Codex row gets its id', () => {
  it('keeps its folder and its name, and the session is not shown again as a question', async () => {
    const p = await open()
    p.s.startTurn(p.thread, 't1')
    await ask(p)
    expect(held()).toEqual([[p.row, 'example-web', expect.any(String)]])
    expect(store.needsYouQuestionList).toEqual([])
    await lists(`codex:${p.thread}`)
    await vi.waitFor(() =>
      expect(store.findSessionById(p.thread)).toMatchObject({ taskState: 'needs-input' })
    )
    expect(held()).toEqual([at(p.thread)])
    expect(store.needsYouQuestionList).toEqual([])
    expect(store.inboxCount).toBe(1)
  })

  it('so does a second one, and one that comes after', async () => {
    const p = await open()
    p.s.startTurn(p.thread, 't1')
    await ask(p, 3)
    await ask(p, 4)
    await lists(`codex:${p.thread}`)
    await ask(p, 5)
    expect(held()).toEqual([at(p.thread), at(p.thread), at(p.thread)])
    const [first, second] = store.pendingApprovalList
    await store.resolveApproval(first.requestId, 'allow')
    await store.resolveApproval(second.requestId, 'deny')
    expect(p.s.answers()).toEqual([
      [3, { decision: 'accept' }],
      [4, { decision: 'decline' }]
    ])
    expect(held()).toEqual([at(p.thread)])
  })

  it('is at the row again after the page reloads', async () => {
    const p = await open()
    await ask(p)
    await lists(`codex:${p.thread}`)
    const [wire] = (await window.api.approvalsList()) as unknown as Array<{ sessionId: string }>
    expect(wire.sessionId).toBe(p.thread)
  })

  it('answered in Codex, or its session ended: it goes', async () => {
    const p = await open()
    await ask(p, 3)
    await ask(p, 4)
    await lists(`codex:${p.thread}`)
    p.s.resolved(3, p.thread)
    await vi.waitFor(() => expect(store.pendingApprovalCount).toBe(1))
    expect(held()).toEqual([at(p.thread)])
    h.listeners.get('pty:destroy')!({}, p.ptyId)
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    expect(held()).toEqual([])
  })

  it('goes with a terminal that went on with a new conversation', async () => {
    const p = await open()
    await lists(`codex:${p.thread}`)
    const next = uid()
    p.s.threadStarted(next)
    p.s.startTurn(next, 'n1')
    await ask(p, 5, next)
    expect(held()).toEqual([at(p.thread)])
    await lists(`codex:${p.thread}`, `codex:${next}`)
    expect(held()).toEqual([at(next)])
    expect(store.needsYouQuestionList).toEqual([])
  })
})

describe('what else is open then', () => {
  it('a request notifies once: Codex says itself that it waits', async () => {
    const p = await open()
    p.s.startTurn(p.thread, 't1')
    await ask(p)
    await vi.waitFor(() =>
      expect(store.findSessionById(p.row)).toMatchObject({ taskState: 'needs-input' })
    )
    expect(notify.mock.calls.map(([n]) => n.sessionId)).toEqual([p.row])
  })

  it('a file change, which Codex asks for with nothing to show', async () => {
    const p = await open()
    p.server.ask(3, 'item/fileChange/requestApproval', {
      threadId: p.thread,
      turnId: 't1',
      itemId: 'i',
      startedAtMs: 1
    })
    await vi.waitFor(() => expect(store.pendingApprovalCount).toBe(1))
    await lists(`codex:${p.thread}`)
    expect(held()).toEqual([at(p.thread)])
    expect(store.pendingApprovalList[0]).toMatchObject({ view: 'unreadable', answers: ['deny'] })
  })

  it('the dot, the tokens and the urgency are at the new row', async () => {
    const p = await open()
    p.s.tokens(p.thread, 100)
    p.s.startTurn(p.thread, 't1')
    p.s.tokens(p.thread, 1300)
    await ask(p)
    await lists(`codex:${p.thread}`)
    await vi.waitFor(() =>
      expect(store.findSessionById(p.thread)).toMatchObject({ taskState: 'needs-input' })
    )
    expect(getTelemetryPayload().perSession.map((t) => [t.sessionId, t.turnTokens])).toContainEqual(
      [p.thread, 1200]
    )
    expect([...store.fleetUrgency.keys()]).toEqual([p.thread])
    p.s.resolved(3, p.thread)
    await vi.waitFor(() =>
      expect(store.findSessionById(p.thread)).toMatchObject({ taskState: 'working' })
    )
    expect([...store.fleetUrgency.keys()]).toEqual([])
  })
})

describe('a call a client’s hook holds (Copilot, Antigravity)', () => {
  it('keeps its folder and its name too', async () => {
    const row = store.createNewSession(cwd, undefined, undefined, { provider: 'copilot' })!
    const nativeId = uid()
    routeAdapterEvent('copilot', {
      ref: { harnuSessionId: row, nativeId },
      at: 1,
      type: 'identity.bound',
      harnuSessionId: row,
      nativeId
    })
    const answer = askOperator('copilot', {
      sessionId: `copilot:${nativeId}`,
      event: 'preToolUse',
      gate: 'PreToolUse',
      body: { session_id: `copilot:${nativeId}`, tool_name: 'bash', tool_input: { command: 'ls' } }
    } as never)
    await vi.waitFor(() => expect(held()).toEqual([[row, 'example-web', expect.any(String)]]))
    await lists(`copilot:${nativeId}`)
    expect(held()).toEqual([at(nativeId)])
    await store.resolveApproval(store.pendingApprovalList[0].requestId, 'allow')
    expect(await answer).toMatchObject({ permissionDecision: 'allow' })
    // Its hook says nothing of a wait, so the request itself is what notifies.
    expect(notify.mock.calls.map(([n]) => n.sessionId)).toEqual([row])
  })
})
