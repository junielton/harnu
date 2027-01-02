/**
 * T545 D3: `create_session` starts a session on a chosen client. An unknown client, an experimental
 * one that is off, a mission step on a client without Harnu's verbs and an effort the client does not
 * take are refused before anything is reserved or dispatched. No `provider` (or `claude`) is today's
 * call, byte for byte.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
  ALL_OFF_MANIFEST,
  DEFAULT_CLIENT_BEFORE_LOAD,
  capabilityGates,
  type CapabilityGates
} from '../src/shared/capability-gates'

const h = vi.hoisted(() => ({
  userDataDir: '',
  folder: '',
  enabled: [] as string[],
  gates: new Map<string, unknown>(),
  restore: vi.fn(async (): Promise<unknown> => ({ status: 'not-shelved' }))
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
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/experimental-clients', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isClientEnabled: (p: string): boolean => h.enabled.includes(p)
}))
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Claude's own global/folder boot config: a client's ACK must not echo it.
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({
    model: 'opus',
    effort: 'high'
  })
}))
vi.mock('../src/main/gc/shelve-restore-shell', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureShelvedRestored: (...a: unknown[]): unknown => h.restore(...a)
}))
vi.mock('../src/main/session-gates', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  gatesForProvider: (p: string): unknown => h.gates.get(p)
}))

import {
  checkClient,
  CLIENT_PROMPT_MAX_CHARS,
  runCreateSession,
  type ClientCheckDeps,
  type CreateSessionDeps
} from '../src/main/mcp/create-session-core'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { realTmpdir } from './helpers/tmp'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import { createReturnedIdAdapter, RETURNED_MANIFEST } from './fakes/returned-id-adapter'

const OFF = capabilityGates(ALL_OFF_MANIFEST)
const CLAUDE = capabilityGates(DEFAULT_CLIENT_BEFORE_LOAD)
const COPILOT: CapabilityGates = {
  ...OFF,
  effortField: { on: true },
  modelChoices: { on: true }
}
const NATIVE = '0f8fad5b-d9cb-469f-a165-70867728950e'

function body(res: CallToolResult): Record<string, unknown> {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  return JSON.parse(first.text)
}

describe('checkClient', () => {
  const deps = (over: Partial<ClientCheckDeps> = {}): ClientCheckDeps => ({
    hasAdapter: (p) => p === 'claude' || p === 'copilot',
    isEnabled: (p) => p === 'claude' || p === 'copilot',
    displayName: (p) => (p === 'copilot' ? 'Copilot CLI' : 'Claude Code'),
    gates: (p) => (p === 'copilot' ? COPILOT : CLAUDE),
    known: () => ['claude', 'copilot'],
    registersMcp: (p) => p === 'claude',
    ...over
  })
  const refusal = (r: ReturnType<typeof checkClient>): Record<string, unknown> => {
    if (r.ok) throw new Error('expected a refusal')
    return body(r.result)
  }

  it('no provider and claude are the default client, unstamped', () => {
    expect(checkClient(undefined, {}, deps())).toEqual({ ok: true })
    expect(checkClient('claude', { bootOverride: { effort: 'high' } }, deps())).toEqual({
      ok: true
    })
  })

  it('an enabled client is named', () => {
    expect(checkClient('copilot', { bootOverride: { effort: 'high' } }, deps())).toEqual({
      ok: true,
      provider: 'copilot'
    })
  })

  it('UNKNOWN_PROVIDER names the clients Harnu has', () => {
    const out = refusal(checkClient('codex', {}, deps()))
    expect(out.error).toBe('UNKNOWN_PROVIDER')
    expect(out.message).toBe('Harnu has no client named "codex". Known: claude, copilot')
  })

  it('CLIENT_DISABLED says the operator turns it on in Settings → Clients', () => {
    const out = refusal(checkClient('copilot', {}, deps({ isEnabled: (p) => p === 'claude' })))
    expect(out.error).toBe('CLIENT_DISABLED')
    expect(out.message).toBe(
      'Copilot CLI is an experimental client and is off. The operator turns it on in Settings → Clients and restarts Harnu'
    )
  })

  it('CLIENT_NO_MCP refuses a mission step on a client without Harnu verbs', () => {
    const out = refusal(checkClient('copilot', { missionId: 'mnt-0a1b2c3d' }, deps()))
    expect(out.error).toBe('CLIENT_NO_MCP')
  })

  // T545 F5: a step's session is one an agent starts, and Harnu gives such a session no verbs there.
  it('T545 F7: a mission step starts on a client that takes Harnu’s server when it starts', () => {
    const takes = deps({ registersMcp: () => true })
    expect(checkClient('copilot', { missionId: 'mnt-0a1b2c3d' }, takes)).toEqual({
      ok: true,
      provider: 'copilot'
    })
  })

  it('PROMPT_TOO_LARGE refuses a first prompt another client could only get pasted after boot', () => {
    const long = 'x'.repeat(CLIENT_PROMPT_MAX_CHARS + 1)
    expect(refusal(checkClient('copilot', { prePrompt: long }, deps())).error).toBe(
      'PROMPT_TOO_LARGE'
    )
    expect(
      checkClient('copilot', { prePrompt: 'x'.repeat(CLIENT_PROMPT_MAX_CHARS) }, deps()).ok
    ).toBe(true)
    // The default client pastes a long one after boot, as it always did.
    expect(checkClient(undefined, { prePrompt: long }, deps()).ok).toBe(true)
  })

  describe('FIRST_PROMPT_REQUIRED (T545 E1, plan D-3)', () => {
    const returned = deps({
      hasAdapter: (p) => p === 'claude' || p === 'fake-returned',
      isEnabled: () => true,
      displayName: (p) => (p === 'fake-returned' ? 'Fake returned-id client' : 'Claude Code'),
      known: () => ['claude', 'fake-returned'],
      mintsSessionId: (p) => p !== 'fake-returned'
    })

    it('refuses a client that returns its own id when the caller sends no first prompt', () => {
      const out = refusal(checkClient('fake-returned', { hasFirstPrompt: false }, returned))
      expect(out.error).toBe('FIRST_PROMPT_REQUIRED')
      expect(out.message).toBe(
        'Fake returned-id client names its session only when its first prompt runs, so a session started without one would never be bound'
      )
      expect(out.nextActions).toEqual([
        {
          do: 'Send a prePrompt with the first thing the session should do.',
          why: 'Harnu learns the session id from the hook its first prompt fires.'
        }
      ])
    })

    it('a first prompt passes; so does a caller that always sends one (a card dispatch)', () => {
      expect(checkClient('fake-returned', { hasFirstPrompt: true }, returned)).toEqual({
        ok: true,
        provider: 'fake-returned'
      })
      expect(checkClient('fake-returned', {}, returned).ok).toBe(true)
    })

    it('a minting client, and the default one, never need a first prompt', () => {
      expect(checkClient('copilot', { hasFirstPrompt: false }, deps()).ok).toBe(true)
      expect(checkClient(undefined, { hasFirstPrompt: false }, returned).ok).toBe(true)
    })
  })

  it('INVALID_BOOT_OVERRIDE refuses an effort the client does not take', () => {
    const noEffort = deps({ gates: () => OFF })
    const out = refusal(checkClient('copilot', { bootOverride: { effort: 'high' } }, noEffort))
    expect(out.error).toBe('INVALID_BOOT_OVERRIDE')
    expect(checkClient('copilot', { bootOverride: { model: 'gpt-5' } }, noEffort).ok).toBe(true)
  })
})

describe('runCreateSession on another client', () => {
  const deps = (): CreateSessionDeps => ({
    dispatchCreate: vi.fn(async () => ({ syntheticId: 'synthetic-1', correlationId: 'c-1' })),
    awaitMaterialization: vi.fn(async () => ({
      syntheticId: 'synthetic-1',
      sessionId: NATIVE,
      folder: '/w'
    })),
    tryReserve: vi.fn(() => true),
    attachSyntheticId: vi.fn(),
    release: vi.fn()
  })

  it('the ACK names the client and the qualified id copilot:<id>', async () => {
    const out = body(
      await runCreateSession('/w', { folder: '/w' }, { provider: 'copilot' }, deps())
    )
    expect(out.ok).toBe(true)
    expect(out.provider).toBe('copilot')
    expect(out.result).toMatchObject({ sessionId: NATIVE, qualifiedId: `copilot:${NATIVE}` })
  })

  it('the default client ACK is unchanged', async () => {
    const out = body(await runCreateSession('/w', { folder: '/w' }, {}, deps()))
    expect(out).not.toHaveProperty('provider')
    expect(out.result).toMatchObject({ qualifiedId: `claude:${NATIVE}` })
  })
})

describe('the create_session handler', () => {
  const createSession = WIRED_TOOLS.find((t) => t.op === 'create_session')!.handler!
  type Ctx = Parameters<typeof createSession>[1]
  const dispatch = vi.fn()
  const ctx = (): Ctx =>
    ({
      folder: h.folder,
      folders: [{ path: h.folder, alias: path.basename(h.folder), sessions: [] }],
      denyFolders: [],
      bridge: { dispatch, awaitMaterialization: vi.fn(async () => null) }
    }) as unknown as Ctx

  beforeAll(async () => {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-cs-provider-ud-'))
    h.folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-cs-provider-folder-'))
  })
  beforeEach(() => {
    h.enabled = ['copilot']
    h.gates = new Map<string, unknown>([
      ['claude', CLAUDE],
      ['copilot', COPILOT]
    ])
    dispatch.mockReset()
    dispatch.mockImplementation(async () => ({ error: 'NO_WINDOW' }))
  })

  const sent = (): Record<string, unknown> => dispatch.mock.calls[0]![1] as Record<string, unknown>

  it('no provider dispatches exactly the payload it did before', async () => {
    await createSession({ prePrompt: 'hi' }, ctx())
    expect(Object.keys(sent()).sort()).toEqual(['folder', 'prePrompt'])
  })

  it('provider claude is the same call as no provider', async () => {
    await createSession({ prePrompt: 'hi', provider: 'claude' }, ctx())
    expect(Object.keys(sent()).sort()).toEqual(['folder', 'prePrompt'])
  })

  it('provider copilot rides on the dispatch', async () => {
    await createSession({ prePrompt: 'hi', provider: 'copilot' }, ctx())
    expect(sent()).toMatchObject({ folder: h.folder, prePrompt: 'hi', provider: 'copilot' })
  })

  it('each refusal dispatches nothing and holds no folder', async () => {
    h.enabled = []
    for (const args of [
      { provider: 'codex' },
      { provider: 'copilot' },
      { provider: 'copilot', bootOverride: { effort: 'high' } }
    ]) {
      if (args.bootOverride) {
        h.enabled = ['copilot']
        h.gates.set('copilot', OFF)
      }
      const res = await createSession(args, ctx())
      expect(res.isError, JSON.stringify(args)).toBe(true)
    }
    expect(dispatch).not.toHaveBeenCalled()
    // The folder was never reserved: a plain call right after goes through.
    h.gates.set('copilot', COPILOT)
    await createSession({}, ctx())
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('T545 E1: a client that returns its own id, with no prompt (or a blank one), is refused FIRST_PROMPT_REQUIRED and starts nothing', async () => {
    const unregister = registerFactoryForTests('fake-returned', {
      make: () => createReturnedIdAdapter(),
      defaults: RETURNED_MANIFEST
    })
    try {
      h.enabled = ['fake-returned']
      h.gates.set('fake-returned', OFF)
      h.restore.mockClear()
      for (const args of [{}, { prePrompt: '   ' }]) {
        const res = await createSession({ ...args, provider: 'fake-returned' }, ctx())
        expect(body(res).error, JSON.stringify(args)).toBe('FIRST_PROMPT_REQUIRED')
      }
      expect(dispatch).not.toHaveBeenCalled()
      expect(h.restore).not.toHaveBeenCalled()
      await createSession({ provider: 'fake-returned', prePrompt: 'go' }, ctx())
      expect(sent()).toMatchObject({ prePrompt: 'go', provider: 'fake-returned' })
    } finally {
      unregister()
    }
  })

  it('T545 F7: Codex, with no first prompt or a blank one, is refused FIRST_PROMPT_REQUIRED and starts nothing', async () => {
    h.enabled = ['codex']
    h.gates.set('codex', COPILOT)
    h.restore.mockClear()
    const step = { missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' }
    for (const args of [{}, { prePrompt: '  ' }, step]) {
      const res = await createSession({ ...args, provider: 'codex' }, ctx())
      expect(body(res).error, JSON.stringify(args)).toBe('FIRST_PROMPT_REQUIRED')
    }
    expect(dispatch).not.toHaveBeenCalled()
    expect(h.restore).not.toHaveBeenCalled()
    await createSession({ provider: 'codex', prePrompt: 'go' }, ctx())
    expect(sent()).toMatchObject({ prePrompt: 'go', provider: 'codex' })
  })

  it('T545 F7: Codex, off, is refused CLIENT_DISABLED and starts nothing', async () => {
    h.enabled = []
    const res = body(await createSession({ provider: 'codex', prePrompt: 'go' }, ctx()))
    expect(res).toMatchObject({
      error: 'CLIENT_DISABLED',
      message:
        'Codex CLI is an experimental client and is off. The operator turns it on in Settings → Clients and restarts Harnu'
    })
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('a refused client restores no shelved worktree', async () => {
    h.enabled = []
    h.restore.mockClear()
    const res = await createSession({ provider: 'copilot' }, ctx())
    expect(body(res).error).toBe('CLIENT_DISABLED')
    expect(h.restore).not.toHaveBeenCalled()
  })

  it("a client's ACK echoes only what it was given, never Claude's boot config", async () => {
    dispatch.mockImplementation(async () => ({ syntheticId: 'synthetic-1', correlationId: 'c-1' }))
    const done = { syntheticId: 'synthetic-1', sessionId: NATIVE, folder: h.folder }
    const okCtx = (): Ctx =>
      ({ ...ctx(), bridge: { dispatch, awaitMaterialization: vi.fn(async () => done) } }) as Ctx
    const copilot = body(await createSession({ provider: 'copilot' }, okCtx()))
    expect(copilot).toMatchObject({ ok: true, effectiveModel: null, effectiveEffort: null })
    const given = body(
      await createSession({ provider: 'copilot', bootOverride: { model: 'gpt-5' } }, okCtx())
    )
    expect(given).toMatchObject({ effectiveModel: 'gpt-5', effectiveEffort: null })
    const claude = body(await createSession({}, okCtx()))
    expect(claude).toMatchObject({ effectiveModel: 'opus', effectiveEffort: 'high' })
  })

  it('a mission step on a client without Harnu verbs is refused before the mission is read', async () => {
    const res = await createSession(
      { provider: 'copilot', missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' },
      ctx()
    )
    expect(body(res).error).toBe('CLIENT_NO_MCP')
    expect(dispatch).not.toHaveBeenCalled()
  })
})
