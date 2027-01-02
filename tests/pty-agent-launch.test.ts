/**
 * T545 D1: the PTY host launches an experimental agent client through `resolveAgentLaunch`, spawns
 * exactly the spec its adapter built (with the adapter's env over the sanitized base), and routes
 * `session.ended` under the client's own provider when the process ends. The harness is
 * `pty-session-ended-routing.test.ts`'s; `resolveAgentLaunch` is replaced by a fake that announces
 * the row the way the Copilot adapter does.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'
import type { PtyNote } from '../src/main/pty-host/client'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  /** One killable fake per spawn, in spawn order. */
  spawned: [] as Array<{
    kill: ReturnType<typeof import('vitest').vi.fn>
    exit: (evt: { exitCode: number; signal?: number }) => void
    command: string
    args: string[]
    env: Record<string, string>
  }>,
  launches: [] as Array<Record<string, unknown>>,
  /** What the login-shell PATH capture returns; null is a failed capture. */
  loginPath: null as string | null,
  failLaunch: false,
  /** The armed sessions, by address. */
  armed: new Set<string>(),
  /** T545 E1: launch the way a client that returns its own id does (no native id at launch). */
  returnedId: false,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  userDataDir: '',
  /** Set to make the next `spawn` throw, as node-pty does when posix_spawnp fails. */
  failNextSpawn: false,
  /** Set to hold the next `resolveClaudeBootArgs` until the promise it returns resolves. */
  holdBootArgs: undefined as Promise<void> | undefined,
  /** What `pty.ts` does with a note of the PTY host: a write that went on the window's data port. */
  note: undefined as ((note: PtyNote) => void) | undefined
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
    spawn: (command: string, args: string[], opts: { env: Record<string, string> }): unknown => {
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
        command,
        args,
        env: opts.env,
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
  isArmed: async (id: string): Promise<boolean> => h.armed.has(id),
  arm: async (): Promise<void> => {},
  shouldArmAtSpawn: (): boolean => false
}))
vi.mock('../src/main/extensions/extensions-loader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModeContract: async (mode?: string): Promise<string> => (mode ? `CONTRACT-OF-${mode}` : '')
}))
vi.mock('../src/main/agent-launch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveAgentLaunch: async (opts: {
    provider: string
    harnuSessionId: string
    cwd: string
    messageTool?: (address: string) => Promise<string | undefined>
  }): Promise<unknown> => {
    h.launches.push(opts)
    if (h.failLaunch) {
      h.failLaunch = false
      throw new Error('CLIENT_DISABLED')
    }
    const { routeAdapterEvent } = await import('../src/main/adapter-router')
    if (h.returnedId) {
      routeAdapterEvent(opts.provider, {
        ref: { harnuSessionId: opts.harnuSessionId },
        at: Date.now(),
        type: 'session.started',
        provider: opts.provider,
        cwd: opts.cwd
      })
      return {
        spec: { command: '/opt/bin/returned', args: [], cwd: opts.cwd, env: {}, secretEnv: [] },
        nativeId: null,
        hooksDisabledByRepo: false,
        messageTool: false
      }
    }
    const nativeId = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const ref = { harnuSessionId: opts.harnuSessionId, nativeId }
    routeAdapterEvent(opts.provider, {
      ref,
      at: Date.now(),
      type: 'session.started',
      provider: opts.provider,
      cwd: opts.cwd
    })
    routeAdapterEvent(opts.provider, {
      ref,
      at: Date.now(),
      type: 'identity.bound',
      harnuSessionId: opts.harnuSessionId,
      nativeId
    })
    return {
      spec: {
        command: '/opt/bin/copilot',
        args: ['--session-id', nativeId, '--no-auto-update'],
        cwd: opts.cwd,
        env: { COPILOT_AUTO_UPDATE: 'false' },
        secretEnv: []
      },
      nativeId,
      hooksDisabledByRepo: false,
      // As the real one: the writer is called with the session's address (T545 D7).
      messageTool: opts.messageTool
        ? (await opts.messageTool(`${opts.provider}:${nativeId}`)) !== undefined
        : false
    }
  }
}))
vi.mock('../src/main/pty-host/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onNote: (listener: (note: PtyNote) => void): void => {
    h.note = listener
  }
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<string | null> => h.loginPath
}))

import type { RoutedEvent } from '../src/main/adapter-router'
import type { CapabilityManifest } from '../src/shared/agent-adapter'
import {
  createServerApprovalsAdapter,
  SERVER_MANIFEST_DEFAULTS,
  SERVER_PROVIDER_ID,
  type ServerApprovalsAdapter
} from './fakes/server-approvals-adapter'

const NATIVE = '0f8fad5b-d9cb-469f-a165-70867728950e'
let cwd: string
let stopSweep: () => void = () => {}
const routed: RoutedEvent[] = []

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-agent-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-agent-cwd-'))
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

function create(opts: Record<string, unknown>): Promise<string> {
  const handler = h.handlers.get('pty:create')
  if (!handler) throw new Error('pty:create was not registered')
  return handler({}, { cwd, cols: 80, rows: 24, ...opts }) as Promise<string>
}

describe('an experimental agent client in the PTY host', () => {
  it('never asks the Claude-only providers (MCP, preamble, hooks, skills, companion) — T545 D2', async () => {
    const pty = await import('../src/main/pty')
    const asked: string[] = []
    pty.setMcpArgsProvider(() => (asked.push('mcp'), []))
    pty.setScopedMcpArgsProvider(async () => (asked.push('scopedMcp'), []))
    pty.setHarnuPreambleProvider(() => (asked.push('preamble'), ''))
    pty.setHookSettingsProvider(() => (asked.push('hooks'), null))
    pty.setBundledSkillsArgsProvider(async () => (asked.push('skills'), []))
    pty.setCompanionSpawnProvider(async () => (asked.push('companion'), null))
    await create({ agent: { provider: 'copilot' } })
    expect(asked).toEqual([])
    // The same harness asks them for a Claude launch, so the empty list above is not vacuous.
    await create({ kind: 'claude-new' })
    expect(asked).toEqual(expect.arrayContaining(['preamble', 'skills']))
  })

  it('T545 D3: hands a new session its first prompt, and a resume none', async () => {
    await create({ agent: { provider: 'copilot', prompt: 'say hi' } })
    expect(h.launches.at(-1)).toMatchObject({ provider: 'copilot', prompt: 'say hi' })
    await create({ agent: { provider: 'copilot' } })
    expect(h.launches.at(-1)).not.toHaveProperty('prompt')
  })

  // T545 E8: the PTY host offers Harnu's environment doc to every agent launch as a function, so it is
  // read only when `resolveAgentLaunch` finds the client takes it (the test above pins no read here).
  it("T545 E8: offers Harnu's environment doc to the launch, outside argv and env", async () => {
    const pty = await import('../src/main/pty')
    pty.setHarnuPreambleProvider((own) => own ?? 'ENVIRONMENT-DOC')
    await create({ agent: { provider: 'copilot' } })
    const offered = h.launches.at(-1)!.instructions as (own?: string) => Promise<string>
    expect(await offered()).toBe('ENVIRONMENT-DOC')
    // A client that brings its own document has it composed by the same provider.
    expect(await offered('THE-CLIENT-DOC')).toBe('THE-CLIENT-DOC')
    expect(h.spawned.at(-1)!.args.join(' ')).not.toContain('ENVIRONMENT-DOC')
    expect(JSON.stringify(h.spawned.at(-1)!.env)).not.toContain('ENVIRONMENT-DOC')
    pty.setHarnuPreambleProvider(() => '')
  })

  it('T545 T122: a client with a text per kind of session gets the one for the verbs it has', async () => {
    const pty = await import('../src/main/pty')
    pty.setHarnuPreambleProvider((own) => own ?? 'ENVIRONMENT-DOC')
    const told = async (over: Record<string, unknown> = {}): Promise<string> => {
      await create({ agent: { provider: 'copilot' }, ...over })
      const offered = h.launches.at(-1)!.instructions as (own: unknown) => Promise<string>
      return offered((kind: string) => `TEXT-FOR-${kind}`)
    }
    expect(await told()).toBe('TEXT-FOR-all')
    expect(await told({ spawnedBy: 'agent' })).toBe('TEXT-FOR-messages')
    expect(await told({ readOnly: true })).toBe('TEXT-FOR-messages')
    const { registerPendingSpawn } = await import('../src/main/mcp/scope')
    const { rememberScopedSession } = await import('../src/main/mcp/scoped-sessions')
    const step = { role: 'worker', missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' } as const
    registerPendingSpawn(cwd, step)
    expect(await told({ spawnedBy: 'agent' })).toBe('TEXT-FOR-step')
    // Opened again by the operator it is still that step's, as its key is.
    await rememberScopedSession('copilot:step-1', step, cwd)
    expect(await told({ agent: { provider: 'copilot', resumeNativeId: 'step-1' } })).toBe(
      'TEXT-FOR-step'
    )
    pty.setHarnuPreambleProvider(() => '')
  })

  it("spawns the adapter's spec, with its env over the sanitized base", async () => {
    await create({ agent: { provider: 'copilot', model: 'gpt-5', posture: 'plan' } })
    expect(h.launches.at(-1)).toMatchObject({
      provider: 'copilot',
      cwd,
      model: 'gpt-5',
      posture: 'plan'
    })
    expect(String(h.launches.at(-1)!.harnuSessionId)).toMatch(/^synthetic-/)
    const fake = h.spawned.at(-1)!
    expect(fake.command).toBe('/opt/bin/copilot')
    expect(fake.args).toEqual(['--session-id', NATIVE, '--no-auto-update'])
    expect(fake.env.COPILOT_AUTO_UPDATE).toBe('false')
    expect(fake.env.PATH).toBeDefined()
  })

  // A Dock- or Finder-launched Harnu inherits launchd's minimal PATH. Copilot signs in through `gh`
  // (and its hooks run `bash` and `curl`), so it needs the login-shell PATH, as Claude gets it.
  it('gets the login-shell PATH ahead of the inherited one, as a Claude session does', async () => {
    const saved = process.env.PATH
    h.loginPath = '/opt/homebrew/bin:/Users/someone/.local/bin:/usr/bin'
    process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
    try {
      await create({ agent: { provider: 'copilot' } })
    } finally {
      process.env.PATH = saved
      h.loginPath = null
    }
    expect(h.spawned.at(-1)!.env.PATH).toBe(
      '/opt/homebrew/bin:/Users/someone/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
    )
  })

  it('routes session.ended for copilot:<id> when the process exits, and releases the binding', async () => {
    routed.length = 0
    await create({ agent: { provider: 'copilot' } })
    const harnuSessionId = String(h.launches.at(-1)!.harnuSessionId)
    const router = await import('../src/main/adapter-router')
    expect(router.adapterBindings().some((b) => b.harnuSessionId === harnuSessionId)).toBe(true)
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    const ended = routed.filter((r) => r.event.type === 'session.ended')
    expect(ended).toHaveLength(1)
    expect(ended[0]).toMatchObject({ provider: 'copilot', address: `copilot:${NATIVE}` })
    expect(ended[0].event).toMatchObject({ reason: 'natural', exitCode: 0 })
    expect(router.adapterBindings().some((b) => b.harnuSessionId === harnuSessionId)).toBe(false)
  })

  // T545 E8: the adapter may hold something for a session until it is used (Antigravity: the
  // environment doc, about 150 KB, 32 sessions at most), so a session that ends is released.
  it('releases the session at the adapter when its process ends, is closed, parked or fails', async () => {
    const clients = await import('../src/main/experimental-clients')
    await clients.loadExperimentalClients(async () => ['copilot'], {})
    const registry = await import('../src/main/adapter-registry')
    const release = vi.spyOn(registry.adapterFor('copilot'), 'release')
    const released = (): unknown[] => release.mock.calls.map(([ref, why]) => [ref, why])
    const last = (): string => String(h.launches.at(-1)!.harnuSessionId)

    await create({ agent: { provider: 'copilot' } })
    expect(released()).toEqual([])
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    expect(released()).toEqual([[{ harnuSessionId: last(), nativeId: NATIVE }, 'stop']])

    release.mockClear()
    const closed = await create({ agent: { provider: 'copilot' } })
    h.listeners.get('pty:destroy')!({}, closed)
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    expect(released()).toEqual([[{ harnuSessionId: last(), nativeId: NATIVE }, 'stop']])

    release.mockClear()
    await create({ agent: { provider: 'copilot' }, sessionKey: 'synthetic-e8-park' })
    h.handlers.get('pty:park')!({}, 'synthetic-e8-park')
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    expect(released()).toEqual([[{ harnuSessionId: last(), nativeId: NATIVE }, 'park']])

    release.mockClear()
    h.failNextSpawn = true
    await expect(create({ agent: { provider: 'copilot' } })).rejects.toThrow(/posix_spawnp/)
    expect(released()).toEqual([[{ harnuSessionId: last() }, 'stop']])
    release.mockRestore()
    clients.resetExperimentalClientsForTests()
  })

  // T545 E8: what the adapter holds under a row that runs again is the new process's.
  it('does not release a session whose row already runs again', async () => {
    const clients = await import('../src/main/experimental-clients')
    await clients.loadExperimentalClients(async () => ['copilot'], {})
    const registry = await import('../src/main/adapter-registry')
    const release = vi.spyOn(registry.adapterFor('copilot'), 'release')
    const first = await create({ agent: { provider: 'copilot' }, sessionKey: 'synthetic-e8-again' })
    const old = h.spawned.at(-1)!
    h.listeners.get('pty:destroy')!({}, first)
    await create({ agent: { provider: 'copilot' }, sessionKey: 'synthetic-e8-again' })
    expect(h.spawned.at(-1)).not.toBe(old)
    old.exit({ exitCode: 0 })
    expect(release).not.toHaveBeenCalled()
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    expect(release).toHaveBeenCalledTimes(1)
    release.mockRestore()
    clients.resetExperimentalClientsForTests()
  })

  it('a refused launch spawns nothing', async () => {
    const before = h.spawned.length
    h.failLaunch = true
    await expect(create({ agent: { provider: 'copilot' } })).rejects.toThrow(/CLIENT_DISABLED/)
    expect(h.spawned.length).toBe(before)
  })

  it('BUG-43: Codex on Windows is refused before a shelved worktree comes back or a launch begins', async () => {
    const restore = await import('../src/main/gc/shelve-restore-shell')
    const restored = vi.spyOn(restore, 'ensureShelvedRestored')
    const [spawned, launches] = [h.spawned.length, h.launches.length]
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      for (const extra of [{}, { resumeNativeId: NATIVE }, { forkFromNativeId: NATIVE }]) {
        await expect(create({ agent: { provider: 'codex', ...extra } })).rejects.toThrow(
          'Codex CLI does not run on Windows yet.'
        )
      }
      expect(restored).not.toHaveBeenCalled()
    } finally {
      platform.mockRestore()
      restored.mockRestore()
    }
    expect(h.spawned.length).toBe(spawned)
    expect(h.launches.length).toBe(launches)
  })

  it('a spawn that fails after the announcement routes session.ended failed under copilot', async () => {
    routed.length = 0
    h.failNextSpawn = true
    await expect(create({ agent: { provider: 'copilot' } })).rejects.toThrow(/posix_spawnp/)
    const ended = routed.filter((r) => r.event.type === 'session.ended')
    expect(ended).toHaveLength(1)
    expect(ended[0]).toMatchObject({ provider: 'copilot' })
    expect(ended[0].event).toMatchObject({ reason: 'failed' })
  })

  it('refuses an agent launch with a Claude kind', async () => {
    await expect(create({ agent: { provider: 'copilot' }, kind: 'claude-new' })).rejects.toThrow(
      /no Claude kind/
    )
  })

  // T545 D2: a sidebar row of another client opens under its own key, like a Claude row.
  it('T545 D7: an agent spawn gets the recipient credential and the stamp; an operator spawn neither', async () => {
    const pty = await import('../src/main/pty')
    const scopes: unknown[] = []
    pty.setRecipientConfigWriter(async (scope) => (scopes.push(scope), '/u/recipient.json'))
    await create({
      agent: { provider: 'copilot' },
      sessionKey: 'synthetic-d7-agent',
      spawnedBy: 'agent'
    })
    expect(scopes).toEqual([{ role: 'recipient', sessionId: `copilot:${NATIVE}`, folder: cwd }])
    expect(pty.launchedWithMessageTool('synthetic-d7-agent')).toBe(true)
    await create({ agent: { provider: 'copilot' }, sessionKey: 'synthetic-d7-operator' })
    expect(scopes).toHaveLength(1)
    expect(pty.launchedWithMessageTool('synthetic-d7-operator')).toBe(false)
  })

  // The window's keys reach the PTY host on its data port, never `pty:write`: the notice guard must
  // count them all the same.
  it('T545 D7: an operator key counts by either route; pointer motion by neither', async () => {
    const pty = await import('../src/main/pty')
    pty.setRecipientConfigWriter(async () => '/u/recipient.json')
    const id = await create({
      agent: { provider: 'copilot' },
      sessionKey: 'synthetic-d7-port',
      spawnedBy: 'agent'
    })
    const note = (data: string): void =>
      h.note!({ kind: 'write', id, data, operator: true, at: Date.now() })
    note('x')
    expect(pty.operatorWritesTo(id)).toBe(1)
    h.listeners.get('pty:write')!({}, id, 'y', true)
    expect(pty.operatorWritesTo(id)).toBe(2)
    note('\x1b[<35;40;12M')
    expect(pty.operatorWritesTo(id)).toBe(2)
  })

  // A walk or a comment of the operator's wakes a session the way a message does, and the row of a session
  // opened from the list names no origin.
  it.each([
    [
      'Copilot CLI',
      { agent: { provider: 'copilot' } },
      { agent: { provider: 'copilot', resumeNativeId: NATIVE } }
    ],
    ['Claude Code', { kind: 'claude-new' }, { kind: 'claude-resume', claudeSessionId: NATIVE }]
  ])('a parked session that is woken stays whose it was: %s', async (client, launch, resume) => {
    const pty = await import('../src/main/pty')
    const ownerAfterWake = async (first: string | undefined): Promise<unknown> => {
      const sessionKey = `synthetic-owner-${client}-${first}`
      await create({ ...launch, sessionKey, ...(first ? { spawnedBy: first } : {}) })
      h.handlers.get('pty:park')!({}, sessionKey)
      h.spawned.at(-1)!.exit({ exitCode: 0 })
      await create({ ...resume, sessionKey, wakeGesture: 'peer-message', spawnedBy: 'agent' })
      const owner = pty.spawnOriginForSession(sessionKey)
      h.spawned.at(-1)!.exit({ exitCode: 0 })
      return owner
    }
    expect(await ownerAfterWake('operator')).toBe('operator')
    expect(await ownerAfterWake(undefined)).toBe('operator')
    expect(await ownerAfterWake('agent')).toBe('agent')
  })

  // After a restart main knows of no session who started it, and only a start an agent asked for says so.
  it.each([
    ['Copilot CLI', { provider: 'copilot' }],
    ['Codex CLI', { provider: 'codex' }]
  ])(
    'a session nobody knows the origin of is the operator’s, on every path: %s',
    async (_, agent) => {
      const pty = await import('../src/main/pty')
      const again = { ...agent, resumeNativeId: NATIVE }
      const paths = {
        'a start': { agent },
        'a start with a prompt': { agent: { ...agent, prompt: 'hi' } },
        'a copy': { agent: { ...agent, forkFromNativeId: NATIVE } },
        'a click on its row': { agent: again, wakeGesture: 'select' },
        'a restart of it': { agent: again, wakeGesture: 'restart' },
        'a click on a notification': { agent: again, wakeGesture: 'notification-click' },
        'a walk, a comment, a button of a page or a message': {
          agent: again,
          wakeGesture: 'peer-message'
        },
        'the same, where the window says an agent': {
          agent: again,
          wakeGesture: 'peer-message',
          spawnedBy: 'agent'
        }
      }
      const whose: Record<string, unknown> = {}
      for (const [path, how] of Object.entries(paths)) {
        const sessionKey = `synthetic-unknown-${agent.provider}-${path}`
        await create({ ...how, sessionKey })
        whose[path] = [h.launches.at(-1)!.startedByAgent, pty.spawnOriginForSession(sessionKey)]
        h.spawned.at(-1)!.exit({ exitCode: 0 })
      }
      expect(whose).toEqual(
        Object.fromEntries(Object.keys(paths).map((path) => [path, [false, 'operator']]))
      )
    }
  )

  // What main knows of a session goes with its row: to the conversation's own id, and through a park.
  it.each(['agent', 'operator'])(
    'the origin is known by the row’s new id too: %s',
    async (whose) => {
      const pty = await import('../src/main/pty')
      const first = `synthetic-moves-${whose}`
      await create({ agent: { provider: 'codex' }, sessionKey: first, spawnedBy: whose })
      const now = pty.agentPtyIdentity(h.launches.at(-1)!.harnuSessionId)!.nativeId!
      h.listeners.get('pty:rekey')!({}, first, now)
      h.handlers.get('pty:park')!({}, now)
      h.spawned.at(-1)!.exit({ exitCode: 0 })
      for (const [sessionKey, owner] of [
        [now, whose],
        [first, 'operator']
      ]) {
        await create({
          agent: { provider: 'codex', resumeNativeId: NATIVE },
          sessionKey,
          wakeGesture: 'peer-message',
          spawnedBy: 'agent'
        })
        expect(pty.spawnOriginForSession(sessionKey)).toBe(owner)
        h.spawned.at(-1)!.exit({ exitCode: 0 })
      }
    }
  )

  // The operator opens one of theirs (`/resume`) or a new one (`/new`) in the terminal of an agent's session.
  it.each([
    ['one of its own first', true],
    ['it at once, before the agent’s is listed', false]
  ])(
    'whose a conversation is does not follow the terminal it is opened in: %s',
    async (how, ownFirst) => {
      const pty = await import('../src/main/pty')
      const { routeAdapterEvent } = await import('../src/main/adapter-router')
      const [row, own, theirs] = [`synthetic-goes-on-${how}`, `own-${how}`, `theirs-${how}`]
      h.returnedId = true // Codex makes the id, and its server tells it
      try {
        await create({ agent: { provider: 'codex' }, sessionKey: row, spawnedBy: 'agent' })
      } finally {
        h.returnedId = false
      }
      const { harnuSessionId } = h.launches.at(-1)!
      const onScreen = (nativeId: string): void =>
        routeAdapterEvent('codex', {
          ref: { harnuSessionId, nativeId },
          at: 1,
          type: 'identity.bound',
          harnuSessionId,
          nativeId
        })
      const rekey = (from: string, to: string): void => h.listeners.get('pty:rekey')!({}, from, to)
      onScreen(own)
      if (ownFirst) rekey(row, own)
      onScreen(theirs)
      rekey(ownFirst ? own : row, theirs)
      expect(pty.spawnOriginForSession(theirs)).toBe('operator')
      expect(pty.spawnOriginForSession(own)).toBe('agent')
      // Back on the agent's, it is the agent's.
      onScreen(own)
      rekey(theirs, own)
      expect(pty.spawnOriginForSession(own)).toBe('agent')
      onScreen(theirs)
      rekey(own, theirs)
      h.handlers.get('pty:park')!({}, theirs)
      h.spawned.at(-1)!.exit({ exitCode: 0 })
      for (const wakeGesture of ['peer-message', 'select', 'restart']) {
        await create({
          agent: { provider: 'codex', resumeNativeId: theirs },
          sessionKey: theirs,
          wakeGesture,
          spawnedBy: 'agent'
        })
        expect(h.launches.at(-1)!.startedByAgent).toBe(false)
        expect(pty.spawnOriginForSession(theirs)).toBe('operator')
        h.spawned.at(-1)!.exit({ exitCode: 0 })
      }
    }
  )

  it('an agent’s conversation opened in another terminal stays the agent’s, also once that one goes on', async () => {
    const pty = await import('../src/main/pty')
    const { routeAdapterEvent } = await import('../src/main/adapter-router')
    const rekey = (from: string, to: string): void => h.listeners.get('pty:rekey')!({}, from, to)
    const starts = async (who: string): Promise<string> => {
      h.returnedId = true // Codex makes the id, and its server tells it
      try {
        await create({
          agent: { provider: 'codex' },
          sessionKey: `synthetic-${who}`,
          spawnedBy: who
        })
      } finally {
        h.returnedId = false
      }
      const { harnuSessionId } = h.launches.at(-1)!
      onScreen(harnuSessionId, `own-${who}`)
      rekey(`synthetic-${who}`, `own-${who}`)
      return harnuSessionId
    }
    const onScreen = (harnuSessionId: string, nativeId: string): void => {
      const ref = { harnuSessionId, nativeId }
      routeAdapterEvent('codex', { ref, at: 1, type: 'identity.bound', ...ref })
    }
    const [agents, own] = ['own-agent', 'own-operator']
    await starts('agent')
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    const row = await starts('operator')
    for (const [from, to] of [
      [own, agents],
      [agents, own]
    ]) {
      onScreen(row, to)
      rekey(from, to)
      expect(pty.spawnOriginForSession(agents)).toBe('agent')
      expect(pty.spawnOriginForSession(own)).toBe('operator')
    }
    h.spawned.at(-1)!.exit({ exitCode: 0 })
  })

  // `/clear` in a Claude Code session gives its row a new id, and the session stays whose it was.
  it.each(['agent', 'operator'])(
    'a Claude Code row takes its origin along to its new ids: %s',
    async (whose) => {
      const pty = await import('../src/main/pty')
      const [row, first, cleared] = ['synthetic', 'first', 'cleared'].map((k) => `${k}-cl-${whose}`)
      await create({ kind: 'claude-new', sessionKey: row, spawnedBy: whose })
      for (const [from, to] of [
        [row, first],
        [first, cleared]
      ]) {
        h.listeners.get('pty:rekey')!({}, from, to)
        expect(pty.spawnOriginForSession(to)).toBe(whose)
        expect(pty.spawnOriginForSession(from)).toBeUndefined()
      }
      h.spawned.at(-1)!.exit({ exitCode: 0 })
    }
  )

  it('a Claude Code session woken after a restart is the operator’s too', async () => {
    const pty = await import('../src/main/pty')
    const resume = { kind: 'claude-resume', claudeSessionId: NATIVE, wakeGesture: 'peer-message' }
    for (const said of [{}, { spawnedBy: 'agent' }]) {
      const sessionKey = `unknown-${Object.keys(said).length}`
      await create({ ...resume, sessionKey, ...said })
      expect(pty.spawnOriginForSession(sessionKey)).toBe('operator')
      h.spawned.at(-1)!.exit({ exitCode: 0 })
    }
  })

  it('an armed session of another client is resumed with the orchestrator contract (T545 F6)', async () => {
    const { HARNU_ORCHESTRATOR_DOC } = await import('../src/main/harnu-orchestrator')
    const told = async (): Promise<string> => {
      await create({
        agent: { provider: 'copilot', resumeNativeId: 'armed-1' },
        sessionKey: `armed-${h.launches.length}`
      })
      return (h.launches.at(-1)!.instructions as () => Promise<string>)()
    }
    expect(await told()).not.toContain(HARNU_ORCHESTRATOR_DOC)
    h.armed.add('copilot:armed-1')
    expect(await told()).toContain(HARNU_ORCHESTRATOR_DOC)
    h.armed.clear()
  })

  it('T545 T122: a text per kind of session still takes the orchestrator contract and a mode’s', async () => {
    const pty = await import('../src/main/pty')
    const { HARNU_ORCHESTRATOR_DOC } = await import('../src/main/harnu-orchestrator')
    pty.setHarnuPreambleProvider((own) => own ?? 'ENVIRONMENT-DOC')
    await create({
      agent: { provider: 'copilot', resumeNativeId: 'armed-2' },
      sessionKey: 'armed-kind',
      mode: 'learning'
    })
    const offered = h.launches.at(-1)!.instructions as (own: unknown) => Promise<string>
    const byKind = (): string => 'SHORT-TEXT'
    expect(await offered(byKind)).toBe('SHORT-TEXT\n\nCONTRACT-OF-learning')
    h.armed.add('copilot:armed-2')
    expect(await offered(byKind)).toBe(
      `SHORT-TEXT\n\n${HARNU_ORCHESTRATOR_DOC}\n\nCONTRACT-OF-learning`
    )
    // A client whose text is one for all (Antigravity) gets that and nothing else, as before.
    expect(await offered('ITS-OWN')).toBe('ITS-OWN')
    h.armed.clear()
    pty.setHarnuPreambleProvider(() => '')
  })

  it('an agent may arm the session it started, by its address, and not the operator’s (T545 F6)', async () => {
    const { resolveAgentTarget } = await import('../src/main/mcp/target-scope')
    const row = { sessionId: NATIVE, provider: 'copilot', projectPath: cwd }
    const folders = [{ path: cwd, alias: 'w', sessions: [row] }] as never
    const target = (): string => resolveAgentTarget(`copilot:${NATIVE}`, folders)
    for (const earlier of h.spawned) earlier.exit({ exitCode: 0 }) // they share this native id
    for (const [spawnedBy, answer] of [
      ['agent', 'ok'],
      ['operator', 'operator_owned']
    ]) {
      await create({
        agent: { provider: 'copilot' },
        sessionKey: `synthetic-f6-${spawnedBy}`,
        spawnedBy
      })
      expect(target()).toBe(answer)
      h.spawned.at(-1)!.exit({ exitCode: 0 })
      expect(target()).toBe('not_harnu_spawned')
    }
  })

  it('a row key becomes the harnu session id, owns the session, and dedupes a second open', async () => {
    const pty = await import('../src/main/pty')
    const before = h.spawned.length
    const first = await create({
      agent: { provider: 'copilot', resumeNativeId: NATIVE },
      sessionKey: NATIVE
    })
    expect(h.launches.at(-1)).toMatchObject({ harnuSessionId: NATIVE, resumeNativeId: NATIVE })
    expect(pty.sessionOwnedByHarnu(NATIVE)).toBe(true)
    const second = await create({
      agent: { provider: 'copilot', resumeNativeId: NATIVE },
      sessionKey: NATIVE
    })
    expect(second).toBe(first)
    expect(h.spawned.length).toBe(before + 1)
  })
})

describe('a client that returns its own session id in the PTY host (T545 E1)', () => {
  it('holds a record with no native id until identity.bound fills it, then routes its end under the address', async () => {
    const pty = await import('../src/main/pty')
    const router = await import('../src/main/adapter-router')
    h.returnedId = true
    try {
      await create({ agent: { provider: 'fake-returned', prompt: 'hi' } })
    } finally {
      h.returnedId = false
    }
    const row = String(h.launches.at(-1)!.harnuSessionId)
    expect(pty.agentPtyIdentity(row)).toEqual({
      provider: 'fake-returned',
      harnuSessionId: row,
      nativeId: null
    })
    router.routeAdapterEvent('fake-returned', {
      ref: { harnuSessionId: row, nativeId: 'conv-1' },
      at: Date.now(),
      type: 'identity.bound',
      harnuSessionId: row,
      nativeId: 'conv-1'
    })
    expect(pty.agentPtyIdentity(row)?.nativeId).toBe('conv-1')
    routed.length = 0
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    const ended = routed.filter((r) => r.event.type === 'session.ended')
    expect(ended).toHaveLength(1)
    expect(ended[0]).toMatchObject({ provider: 'fake-returned', address: 'fake-returned:conv-1' })
    expect(pty.agentPtyIdentity(row)).toBeNull()
  })

  it('an identity.bound for another row leaves the record alone', async () => {
    const pty = await import('../src/main/pty')
    const router = await import('../src/main/adapter-router')
    h.returnedId = true
    try {
      await create({ agent: { provider: 'fake-returned', prompt: 'hi' } })
    } finally {
      h.returnedId = false
    }
    const row = String(h.launches.at(-1)!.harnuSessionId)
    router.routeAdapterEvent('fake-returned', {
      ref: { harnuSessionId: 'synthetic-someone-else', nativeId: 'conv-2' },
      at: Date.now(),
      type: 'identity.bound',
      harnuSessionId: 'synthetic-someone-else',
      nativeId: 'conv-2'
    })
    expect(pty.agentPtyIdentity(row)?.nativeId).toBeNull()
    h.spawned.at(-1)!.exit({ exitCode: 0 })
  })
})

/**
 * A restart replaces the process of a row. The old one can end after the new one runs: that end is
 * not the row's, so the new launch keeps its binding and what Harnu knows of it.
 */
describe('the end of a replaced agent process', () => {
  it.each(['copilot', 'antigravity'])('%s: leaves the new launch alone', async (provider) => {
    const router = await import('../src/main/adapter-router')
    const { createSignalMonitor } = await import('../src/main/session-signal')
    const monitor = createSignalMonitor({
      deadlineMs: () => 60_000,
      setTimer: () => 0,
      clearTimer: () => {},
      onChange: () => {}
    })
    const stopMonitor = router.addRouterSink((routedEvent) => monitor.observe(routedEvent))
    const key = `synthetic-replaced-${provider}`
    const first = await create({ agent: { provider }, sessionKey: key })
    const old = h.spawned.at(-1)!
    h.listeners.get('pty:destroy')!({}, first)
    await create({ agent: { provider }, sessionKey: key })
    router.routeAdapterEvent(provider, {
      ref: { harnuSessionId: key },
      at: Date.now(),
      type: 'session.metadata.updated',
      metadata: { approvals: 'client' }
    })
    routed.length = 0

    old.exit({ exitCode: 0, signal: 1 })

    expect(routed.filter((r) => r.event.type === 'session.ended')).toEqual([])
    expect(monitor.snapshot()).toMatchObject([{ harnuSessionId: key, approvalsInClient: true }])
    expect(router.adapterBindings().some((b) => b.harnuSessionId === key)).toBe(true)
    h.spawned.at(-1)!.exit({ exitCode: 0 })
    expect(routed.filter((r) => r.event.type === 'session.ended')).toHaveLength(1)
    expect(monitor.snapshot()).toEqual([])
    stopMonitor()
  })
})

// A new client's row moves to its real id once the transcript is listed, and a restart launches it
// under that one. What the first launch left under the old name still goes with its process. It routes
// no `session.ended` (BUG-24): the old name can still lead to the session the new process runs.
it('a replaced process of a row that moved to its real id still clears its old name', async () => {
  const router = await import('../src/main/adapter-router')
  const { createSignalMonitor, installSignalMonitor } = await import('../src/main/session-signal')
  const { adapterFor } = await import('../src/main/adapter-registry')
  const monitor = createSignalMonitor({
    deadlineMs: () => 60_000,
    setTimer: () => 0,
    clearTimer: () => {},
    onChange: () => {}
  })
  installSignalMonitor(monitor)
  const stopMonitor = router.addRouterSink((routedEvent) => monitor.observe(routedEvent))
  const release = vi.spyOn(adapterFor('copilot'), 'release')
  const first = await create({ agent: { provider: 'copilot' }, sessionKey: 'synthetic-moved' })
  const old = h.spawned.at(-1)!
  router.routeAdapterEvent('copilot', {
    ref: { harnuSessionId: 'synthetic-moved' as never },
    at: Date.now(),
    type: 'session.metadata.updated',
    metadata: { approvals: 'client' }
  })
  h.listeners.get('pty:rekey')!({}, 'synthetic-moved', 'copilot:moved')
  h.listeners.get('pty:destroy')!({}, first)
  await create({ agent: { provider: 'copilot' }, sessionKey: 'copilot:moved' })
  const named = (row: string): boolean =>
    monitor.snapshot().some((s) => s.harnuSessionId === row) ||
    router.adapterBindings().some((b) => b.harnuSessionId === row)
  expect(named('synthetic-moved')).toBe(true)
  routed.length = 0

  old.exit({ exitCode: 0, signal: 1 })
  await Promise.resolve()

  expect(routed.filter((r) => r.event.type === 'session.ended')).toEqual([])
  expect(named('synthetic-moved')).toBe(false)
  expect(release.mock.calls.map(([ref, why]) => [ref.harnuSessionId, why])).toEqual([
    ['synthetic-moved', 'stop']
  ])
  expect(router.adapterBindings().some((b) => b.harnuSessionId === 'copilot:moved')).toBe(true)
  h.spawned.at(-1)!.exit({ exitCode: 0 })
  release.mockRestore()
  stopMonitor()
  installSignalMonitor(null)
})

// T545 F2: the Approval Inbox behind the real pty:create, pty:rekey, pty:destroy and exit.
describe('Inbox rows when a row is closed and reopened before its old process exits', () => {
  type Row = { requestId: string; sessionId: string }
  const list = (): Row[] => h.handlers.get('hook:approvals:list')!({}) as Row[]
  const destroy = (id: string): void => h.listeners.get('pty:destroy')!({}, id)

  /** Ship the fake server client as `provider`, with the Inbox registered. */
  async function inboxFor(provider: string, over: Partial<CapabilityManifest> = {}) {
    const reg = await import('../src/main/adapter-registry')
    const approvals = await import('../src/main/provider-approvals')
    const defaults = { ...SERVER_MANIFEST_DEFAULTS, provider, ...over }
    const undo = reg.registerFactoryForTests(provider, {
      make: () => ({
        ...createServerApprovalsAdapter(),
        id: provider,
        probe: async () => ({ ...defaults, cliVersion: '1.0.0' })
      }),
      defaults
    })
    await reg.probeManifest(provider)
    approvals.registerProviderApprovals(() => null)
    return {
      fake: reg.adapterFor(provider) as ServerApprovalsAdapter,
      askOperator: approvals.askOperator,
      close: () => {
        approvals.closeProviderApprovals()
        undo()
      }
    }
  }

  it('an event row of the old session leaves when the row is bound to another one', async () => {
    const router = await import('../src/main/adapter-router')
    const P = SERVER_PROVIDER_ID
    const inbox = await inboxFor(P)
    const key = 'synthetic-f2-reopen'
    const open = async (nativeId: string, requestId: string): Promise<string> => {
      const id = await create({ agent: { provider: P }, sessionKey: key })
      const ref = { harnuSessionId: key, nativeId }
      router.routeAdapterEvent(P, {
        ref,
        at: 1,
        type: 'identity.bound',
        harnuSessionId: key,
        nativeId
      })
      router.routeAdapterEvent(P, {
        ref: { nativeId },
        at: 2,
        type: 'approval.requested',
        requestId,
        tool: 'shell',
        input: { command: `call of ${nativeId}` },
        options: ['allow-once', 'deny']
      })
      return id
    }
    h.returnedId = true
    try {
      const first = await open('old', '1')
      const oldProcess = h.spawned.at(-1)!
      const oldRow = list()[0].requestId
      destroy(first)
      await open('new', '2')
      expect(list().map((r) => r.sessionId)).toEqual([key])
      oldProcess.exit({ exitCode: 0 })
      h.spawned.at(-1)!.exit({ exitCode: 0 })
      expect(list()).toEqual([])
      const click = h.handlers.get('hook:respond')!({}, { requestId: oldRow, decision: 'allow' })
      expect(await click).toEqual({ ok: false, reason: 'closed' })
      expect(inbox.fake.calls).toEqual([])
    } finally {
      h.returnedId = false
      inbox.close()
    }
  })

  it.each(['copilot', 'antigravity'])(
    'the late exit of a re-keyed %s session leaves the held call of the reopened one',
    async (provider) => {
      const inbox = await inboxFor(provider, { toolCallGate: 'per-call' })
      const key = `synthetic-f2-late-${provider}`
      try {
        const first = await create({ agent: { provider }, sessionKey: key })
        const oldProcess = h.spawned.at(-1)!
        h.listeners.get('pty:rekey')!({}, key, NATIVE)
        destroy(first)
        await create({ agent: { provider, resumeNativeId: NATIVE }, sessionKey: NATIVE })
        const answer = inbox.askOperator(provider, {
          sessionId: NATIVE,
          event: 'PreToolUse',
          gate: 'PreToolUse',
          body: { session_id: `${provider}:${NATIVE}`, tool_name: 'bash', tool_input: {} }
        })
        await vi.waitFor(() => expect(list()).toHaveLength(1))
        oldProcess.exit({ exitCode: 0 })
        expect(list()).toHaveLength(1)
        h.handlers.get('hook:respond')!({}, { requestId: list()[0].requestId, decision: 'deny' })
        expect(await answer).toMatchObject({ permissionDecision: 'deny' })
        h.spawned.at(-1)!.exit({ exitCode: 0 })
      } finally {
        inbox.close()
      }
    }
  )
})
