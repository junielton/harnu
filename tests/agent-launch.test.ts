/**
 * T545 D1: the PTY host's door to a non-Claude client. It refuses a client the flag leaves off
 * before asking any adapter, mints the session id, and notices a repo that switches every hook off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import type { AgentAdapter, LaunchRequest, Posture } from '../src/shared/agent-adapter'
import { COPILOT_LAUNCH_CATALOG } from '../src/main/providers/copilot/launch-catalog'
import { CODEX_LAUNCH_CATALOG } from '../src/main/providers/codex/launch-catalog'
import { COPILOT_MANIFEST_DEFAULTS } from '../src/main/providers/copilot/adapter'
import { declaresInstructionInjection } from '../src/main/adapter-registry'
import { capabilityGates } from '../src/shared/capability-gates'
import type { ClientLaunchConfig } from '../src/shared/client-settings'
import {
  AgentLaunchError,
  repoDisablesHooks,
  resolveAgentLaunch,
  type AgentLaunchDeps
} from '../src/main/agent-launch'
import {
  createReturnedIdAdapter,
  RETURNED_PROVIDER_ID,
  RETURNED_ROW_ENV
} from './fakes/returned-id-adapter'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function fakeAdapter(calls: Array<{ op: string; req: LaunchRequest }>): AgentAdapter {
  const spec = (req: LaunchRequest) => ({
    command: '/bin/copilot',
    args: ['--x', req.nativeId ?? ''],
    cwd: req.cwd,
    env: { A: '1' },
    secretEnv: []
  })
  return {
    id: 'copilot',
    displayName: 'Copilot CLI',
    probe: vi.fn(),
    start: vi.fn(),
    dispose: vi.fn(),
    release: vi.fn(),
    async launch(req) {
      calls.push({ op: 'launch', req })
      return { spec: spec(req), nativeId: req.nativeId }
    },
    async resume(req) {
      calls.push({ op: 'resume', req })
      return { spec: spec(req), nativeId: req.nativeId }
    }
  } as unknown as AgentAdapter
}

function deps(over: Partial<AgentLaunchDeps> = {}): AgentLaunchDeps & {
  calls: Array<{ op: string; req: LaunchRequest }>
  warnings: string[]
} {
  const calls: Array<{ op: string; req: LaunchRequest }> = []
  const warnings: string[] = []
  return {
    calls,
    warnings,
    hasAdapter: (p) => p === 'copilot',
    isClientEnabled: () => true,
    adapterFor: () => fakeAdapter(calls),
    repoDisablesHooks: async () => false,
    warn: (m) => warnings.push(m),
    ...over
  }
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('resolveAgentLaunch', () => {
  it('flag off: throws CLIENT_DISABLED and calls no adapter', async () => {
    const d = deps({ isClientEnabled: () => false })
    const err = await resolveAgentLaunch(
      { provider: 'copilot', cwd: '/w', harnuSessionId: 'h' },
      d
    ).catch((e) => e)
    expect(err).toBeInstanceOf(AgentLaunchError)
    expect(err.code).toBe('CLIENT_DISABLED')
    expect(d.calls).toEqual([])
  })

  it('a provider Harnu has no adapter for: UNKNOWN_PROVIDER', async () => {
    const err = await resolveAgentLaunch(
      { provider: 'codex', cwd: '/w', harnuSessionId: 'h' },
      deps()
    ).catch((e) => e)
    expect(err.code).toBe('UNKNOWN_PROVIDER')
  })

  it("flag on: returns the adapter's spec and a minted uuid", async () => {
    const d = deps()
    const r = await resolveAgentLaunch(
      { provider: 'copilot', cwd: '/w', harnuSessionId: 'h', model: 'm', posture: 'plan' },
      d
    )
    expect(r.nativeId).toMatch(UUID)
    expect(r.spec.args).toEqual(['--x', r.nativeId])
    expect(r.hooksDisabledByRepo).toBe(false)
    expect(d.calls).toEqual([
      {
        op: 'launch',
        req: { harnuSessionId: 'h', cwd: '/w', nativeId: r.nativeId, model: 'm', posture: 'plan' }
      }
    ])
  })

  describe("an agent's session and its message tool (T545 D7)", () => {
    it('writes the credential for the minted address and passes its path to the launch', async () => {
      const d = deps({ receivesMessages: () => true })
      const written: string[] = []
      const r = await resolveAgentLaunch(
        {
          provider: 'copilot',
          cwd: '/w',
          harnuSessionId: 'h',
          messageTool: async (address) => {
            written.push(address)
            return '/u/recipient.json'
          }
        },
        d
      )
      expect(written).toEqual([`copilot:${r.nativeId}`])
      expect(d.calls[0]!.req.messageTool).toEqual({ configPath: '/u/recipient.json' })
      expect(r.messageTool).toBe(true)
    })

    it('a resume gets it for the resumed id', async () => {
      const d = deps({ receivesMessages: () => true })
      const written: string[] = []
      await resolveAgentLaunch(
        {
          provider: 'copilot',
          cwd: '/w',
          harnuSessionId: 'h',
          resumeNativeId: '0f8fad5b-d9cb-469f-a165-70867728950e',
          messageTool: async (a) => (written.push(a), '/u/r.json')
        },
        d
      )
      expect(written).toEqual(['copilot:0f8fad5b-d9cb-469f-a165-70867728950e'])
      expect(d.calls[0]!.op).toBe('resume')
    })

    it('the control server off: no file, no flag, and the stamp is false', async () => {
      const d = deps({ receivesMessages: () => true })
      const r = await resolveAgentLaunch(
        { provider: 'copilot', cwd: '/w', harnuSessionId: 'h', messageTool: async () => undefined },
        d
      )
      expect(d.calls[0]!.req.messageTool).toBeUndefined()
      expect(r.messageTool).toBe(false)
    })

    it('a client whose manifest cannot receive is never given one', async () => {
      const d = deps({ receivesMessages: () => false })
      let asked = false
      const r = await resolveAgentLaunch(
        {
          provider: 'copilot',
          cwd: '/w',
          harnuSessionId: 'h',
          messageTool: async () => ((asked = true), '/u/r.json')
        },
        d
      )
      expect(asked).toBe(false)
      expect(r.messageTool).toBe(false)
    })

    it('an operator-opened session (no writer passed) launches as before', async () => {
      const d = deps({ receivesMessages: () => true })
      const r = await resolveAgentLaunch({ provider: 'copilot', cwd: '/w', harnuSessionId: 'h' }, d)
      expect(d.calls[0]!.req.messageTool).toBeUndefined()
      expect(r.messageTool).toBe(false)
    })
  })

  describe("Harnu's environment doc (T545 E8)", () => {
    const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const sent = async (
      over: Partial<AgentLaunchDeps>,
      opts: { doc?: string; resumeNativeId?: string }
    ): Promise<{ op: string; req: LaunchRequest; reads: number }> => {
      const d = deps(over)
      let reads = 0
      const { doc, ...rest } = opts
      await resolveAgentLaunch(
        {
          provider: 'copilot',
          cwd: '/w',
          harnuSessionId: 'h',
          ...rest,
          ...(doc !== undefined ? { instructions: () => (reads++, doc) } : {})
        },
        d
      )
      return { ...d.calls[0]!, reads }
    }

    it('is read once and forwarded to a client that injects instructions', async () => {
      const asked: string[] = []
      const call = await sent({ injectsInstructions: (p) => (asked.push(p), true) }, { doc: 'DOC' })
      expect(call.req.instructions).toBe('DOC')
      expect(call.reads).toBe(1)
      expect(asked).toEqual(['copilot'])
    })

    it.each([
      ['a client that does not inject them', { injectsInstructions: () => false }],
      ['nothing saying the client injects them', {}]
    ])('is neither read nor forwarded for %s', async (_name, over) => {
      const call = await sent(over, { doc: 'DOC' })
      expect(call.req).not.toHaveProperty('instructions')
      expect(call.reads).toBe(0)
    })

    it('is neither read nor forwarded on a resume', async () => {
      const call = await sent(
        { injectsInstructions: () => true },
        { doc: 'DOC', resumeNativeId: ID }
      )
      expect(call.op).toBe('resume')
      expect(call.req).not.toHaveProperty('instructions')
      expect(call.reads).toBe(0)
    })

    it('empty text is not forwarded', async () => {
      const call = await sent({ injectsInstructions: () => true }, { doc: '' })
      expect(call.req).not.toHaveProperty('instructions')
    })
  })

  describe("a client's saved launch defaults (T545 D5)", () => {
    const saved = (
      resolved: Record<string, unknown>,
      postures: Posture[] = ['ask', 'plan', 'bypass']
    ): Partial<AgentLaunchDeps> => ({
      launchDefaults: async (_p, _cwd, oneShot) => ({
        catalog: COPILOT_LAUNCH_CATALOG,
        resolved: {
          ...resolved,
          ...((oneShot as Record<string, unknown>) ?? {})
        } as ClientLaunchConfig,
        postures
      })
    })

    it('fills model, effort, posture, options and extra arguments from the saved defaults', async () => {
      const d = deps(
        saved({
          model: 'gpt-5',
          effort: 'high',
          posture: 'plan',
          addDirs: ['/x'],
          extraArgs: '--debug "a b"'
        })
      )
      await resolveAgentLaunch({ provider: 'copilot', cwd: '/w', harnuSessionId: 'h' }, d)
      expect(d.calls[0].req).toMatchObject({
        model: 'gpt-5',
        effort: 'high',
        posture: 'plan',
        options: { addDirs: ['/x'] },
        extraArgs: ['--debug', 'a b']
      })
    })

    it('lets an explicit model, effort and posture win over the saved ones', async () => {
      const d = deps(saved({ model: 'gpt-5', effort: 'high', posture: 'plan' }))
      await resolveAgentLaunch(
        {
          provider: 'copilot',
          cwd: '/w',
          harnuSessionId: 'h',
          model: 'm',
          effort: 'low',
          posture: 'ask'
        },
        d
      )
      expect(d.calls[0].req).toMatchObject({ model: 'm', effort: 'low', posture: 'ask' })
    })

    it('launches with no posture when the saved one is gone from the manifest', async () => {
      const d = deps(saved({ posture: 'plan' }, ['ask', 'bypass']))
      await resolveAgentLaunch({ provider: 'copilot', cwd: '/w', harnuSessionId: 'h' }, d)
      expect(d.calls[0].req.posture).toBeUndefined()
    })

    it('a saved Read only the client no longer has starts nothing (T545 F8)', async () => {
      const d = deps({
        launchDefaults: async () => ({
          catalog: CODEX_LAUNCH_CATALOG,
          resolved: { posture: 'read-only' } as ClientLaunchConfig,
          postures: []
        })
      })
      await expect(
        resolveAgentLaunch({ provider: 'copilot', cwd: '/w', harnuSessionId: 'h' }, d)
      ).rejects.toThrow(/cannot start this version of Copilot CLI read-only, as you chose/)
      expect(d.calls).toEqual([])
    })

    it('drops saved effort and tool rules the manifest gates off (review finding 1)', async () => {
      const m = structuredClone(COPILOT_MANIFEST_DEFAULTS)
      m.launch.effort = false
      m.toolRestriction = 'none'
      const base = saved({ effort: 'high', toolAllow: ['shell'], addDirs: ['/x'] })
      const d = deps({
        launchDefaults: async (p, c, o) => ({
          ...(await base.launchDefaults!(p, c, o))!,
          gates: capabilityGates(m)
        })
      })
      await resolveAgentLaunch({ provider: 'copilot', cwd: '/w', harnuSessionId: 'h' }, d)
      expect(d.calls[0].req.effort).toBeUndefined()
      expect(d.calls[0].req.options).toEqual({ addDirs: ['/x'] })
    })

    describe('what a client marks as a new session’s alone (T545 F8)', () => {
      const CODEX = (resolved: Record<string, unknown>): Partial<AgentLaunchDeps> => ({
        hasAdapter: (p) => p === 'codex',
        launchDefaults: async () => ({
          catalog: CODEX_LAUNCH_CATALOG,
          resolved: resolved as ClientLaunchConfig,
          postures: ['ask', 'read-only', 'bypass']
        })
      })
      const all = { model: 'm', effort: 'high', posture: 'bypass', noAltScreen: true }
      const row = { provider: 'codex', cwd: '/w', harnuSessionId: 'h' }

      it('a new session has all of it', async () => {
        const d = deps(CODEX(all))
        await resolveAgentLaunch(row, d)
        expect(d.calls[0].req).toMatchObject({ model: 'm', effort: 'high', posture: 'bypass' })
      })

      it('one opened again keeps its own: a saved Bypass does not widen a read-only one', async () => {
        const d = deps(CODEX(all))
        await resolveAgentLaunch({ ...row, resumeNativeId: 'thr-1' }, d)
        expect(d.calls[0].op).toBe('resume')
        expect(d.calls[0].req).not.toHaveProperty('model')
        expect(d.calls[0].req).not.toHaveProperty('effort')
        expect(d.calls[0].req).not.toHaveProperty('posture')
        expect(d.calls[0].req.options).toEqual({ noAltScreen: true })
      })

      it('nor does what its row was started with, which the operator may have changed since', async () => {
        const d = deps(CODEX({}))
        const started = { model: 'm', effort: 'high', posture: 'bypass' } as const
        await resolveAgentLaunch({ ...row, ...started, resumeNativeId: 'thr-1' }, d)
        for (const key of ['model', 'effort', 'posture'])
          expect(d.calls[0].req).not.toHaveProperty(key)
      })

      it('nor does it widen a copy', async () => {
        const d = deps(CODEX(all))
        d.adapterFor = () => ({
          ...fakeAdapter(d.calls),
          fork: async (req) => {
            d.calls.push({ op: 'launch', req })
            return { nativeId: 'thr-2', spec: { command: 'c', args: [], cwd: '/w', env: {} } }
          }
        })
        await resolveAgentLaunch({ ...row, forkFromNativeId: 'thr-1' }, d)
        expect(d.calls[0].req).not.toHaveProperty('posture')
      })

      it('a session an agent starts does not get a saved Bypass, but does get a saved Read only', async () => {
        const wide = deps(CODEX(all))
        await resolveAgentLaunch({ ...row, startedByAgent: true }, wide)
        expect(wide.calls[0].req).not.toHaveProperty('posture')
        expect(wide.calls[0].req).toMatchObject({ model: 'm', effort: 'high' })
        const narrow = deps(CODEX({ posture: 'read-only' }))
        await resolveAgentLaunch({ ...row, startedByAgent: true }, narrow)
        expect(narrow.calls[0].req.posture).toBe('read-only')
      })

      it('the start Harnu makes for an agent is told apart (T545 stp-11)', async () => {
        const told = async (opts: object): Promise<unknown> => {
          const d = deps(CODEX({}))
          d.adapterFor = () => ({
            ...fakeAdapter(d.calls),
            fork: async (req) => {
              d.calls.push({ op: 'launch', req })
              return { nativeId: 'thr-2', spec: { command: 'c', args: [], cwd: '/w', env: {} } }
            }
          })
          await resolveAgentLaunch({ ...row, ...opts }, d)
          const { unattended, askedByAgent } = d.calls[0].req
          return unattended ? 'a model' : askedByAgent ? 'the operator, for an agent' : undefined
        }
        const again = { resumeNativeId: 'thr-1' }
        const agents = { startedByAgent: true, unattended: true }
        expect(await told(agents)).toBe('a model')
        expect(await told({ startedByAgent: true })).toBe('the operator, for an agent')
        expect(await told({ unattended: true })).toBeUndefined()
        expect(await told({ ...agents, ...again })).toBeUndefined()
        expect(await told({ ...agents, forkFromNativeId: 'thr-1' })).toBeUndefined()
        expect(await told({})).toBeUndefined()
        expect(await told(again)).toBeUndefined()
      })

      it('the saved settings are read as an agent’s session has them (T545 stp-11)', async () => {
        const asked: unknown[] = []
        for (const startedByAgent of [true, undefined]) {
          const d = deps({
            ...CODEX({}),
            launchDefaults: async (...args) => {
              asked.push(args[3])
              return null
            }
          })
          await resolveAgentLaunch({ ...row, ...(startedByAgent ? { startedByAgent } : {}) }, d)
        }
        expect(asked).toEqual([true, false])
      })

      it('Copilot, which marks nothing, resumes with its saved posture as before', async () => {
        const d = deps(saved({ posture: 'plan' }))
        const opts = { provider: 'copilot', cwd: '/w', harnuSessionId: 'h', startedByAgent: true }
        await resolveAgentLaunch({ ...opts, resumeNativeId: 'n-1' }, d)
        expect(d.calls[0].req.posture).toBe('plan')
      })
    })

    it('passes a one-shot override from the New session dialog on top', async () => {
      const d = deps(saved({ addDirs: ['/x'] }))
      await resolveAgentLaunch(
        { provider: 'copilot', cwd: '/w', harnuSessionId: 'h', options: { agent: 'reviewer' } },
        d
      )
      expect(d.calls[0].req.options).toEqual({ addDirs: ['/x'], agent: 'reviewer' })
    })
  })

  it('resume passes the native id through', async () => {
    const d = deps()
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const r = await resolveAgentLaunch(
      { provider: 'copilot', cwd: '/w', harnuSessionId: 'h', resumeNativeId: id },
      d
    )
    expect(r.nativeId).toBe(id)
    expect(d.calls[0].op).toBe('resume')
  })

  it('a prompt on a resume reaches the adapter, which decides (T545 E3)', async () => {
    const d = deps()
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
    await resolveAgentLaunch(
      { provider: 'copilot', cwd: '/w', harnuSessionId: 'h', resumeNativeId: id, prompt: 'go' },
      d
    )
    expect(d.calls[0]).toMatchObject({ op: 'resume', req: { nativeId: id, prompt: 'go' } })
  })

  it('a repo with disableAllHooks true sets hooksDisabledByRepo and warns once, naming the folder', async () => {
    const d = deps({ repoDisablesHooks: async () => true })
    const r = await resolveAgentLaunch(
      { provider: 'copilot', cwd: '/w/repo', harnuSessionId: 'h' },
      d
    )
    expect(r.hooksDisabledByRepo).toBe(true)
    expect(d.warnings).toHaveLength(1)
    expect(d.warnings[0]).toContain('/w/repo')
  })

  // The adapter says what a row is as it launches it, and the PTY host takes the launch as the row's
  // only when this answers: a file read between the two is a turn an older process can end in.
  it.each([
    ['launch', undefined],
    ['resume', '0f8fad5b-d9cb-469f-a165-70867728950e']
  ])("on a %s, reads the repository's settings before it calls the adapter", async (op, resume) => {
    const order: string[] = []
    const d = deps()
    d.repoDisablesHooks = async () => {
      order.push('settings')
      return false
    }
    const adapterFor = d.adapterFor
    d.adapterFor = (p) => {
      const adapter = adapterFor(p)
      return {
        ...adapter,
        launch: async (req) => (order.push('launch'), adapter.launch(req)),
        resume: async (req) => (order.push('resume'), adapter.resume!(req))
      }
    }

    await resolveAgentLaunch(
      {
        provider: 'copilot',
        cwd: '/w',
        harnuSessionId: 'h',
        ...(resume ? { resumeNativeId: resume } : {})
      },
      d
    )

    expect(order).toEqual(['settings', op])
  })
})

describe('repoDisablesHooks', () => {
  function repo(files: Record<string, string>): string {
    const dir = mkRealTmp('harnu-agent-launch-')
    dirs.push(dir)
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(join(dir, rel, '..'), { recursive: true })
      writeFileSync(join(dir, rel), body)
    }
    return dir
  }

  it('no settings file: false', async () => {
    expect(await repoDisablesHooks(repo({}))).toBe(false)
  })

  it('disableAllHooks true in .github/copilot/settings.json: true', async () => {
    const dir = repo({ '.github/copilot/settings.json': '{"disableAllHooks": true}' })
    expect(await repoDisablesHooks(dir)).toBe(true)
  })

  it('disableAllHooks true in .claude/settings.json: true', async () => {
    const dir = repo({ '.claude/settings.json': '{"disableAllHooks": true}' })
    expect(await repoDisablesHooks(dir)).toBe(true)
  })

  it('malformed JSON or a non-true value: false', async () => {
    expect(await repoDisablesHooks(repo({ '.claude/settings.json': '{nope' }))).toBe(false)
    expect(
      await repoDisablesHooks(
        repo({ '.github/copilot/settings.json': '{"disableAllHooks": "yes"}' })
      )
    ).toBe(false)
  })
})

describe('resolveAgentLaunch: a client that returns its own session id (T545 E1)', () => {
  const returned = (over: Partial<AgentLaunchDeps> = {}) => {
    const fake = createReturnedIdAdapter()
    const messageTool = vi.fn(async () => '/tmp/tool.json')
    return {
      fake,
      messageTool,
      deps: deps({
        hasAdapter: (p) => p === RETURNED_PROVIDER_ID,
        adapterFor: () => fake,
        mintsSessionId: (p) => p !== RETURNED_PROVIDER_ID,
        receivesMessages: () => true,
        ...over
      })
    }
  }

  it('a new launch mints no id: the adapter gets none and the launch reports nativeId null', async () => {
    const { fake, deps: d } = returned()
    const out = await resolveAgentLaunch(
      {
        provider: RETURNED_PROVIDER_ID,
        cwd: '/w',
        harnuSessionId: 'synthetic-row-1',
        prompt: 'hi'
      },
      d
    )
    expect(out.nativeId).toBeNull()
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0].command).toBe('launch')
    expect(fake.calls[0].req.nativeId).toBeUndefined()
    expect(fake.calls[0].req.prompt).toBe('hi')
    // The row id reaches the spec's environment through the adapter, for its first hook to return.
    expect(out.spec.env[RETURNED_ROW_ENV]).toBe('synthetic-row-1')
  })

  it('a new launch gets no message tool: its address is not known until it binds', async () => {
    const { messageTool, deps: d } = returned()
    const out = await resolveAgentLaunch(
      {
        provider: RETURNED_PROVIDER_ID,
        cwd: '/w',
        harnuSessionId: 'synthetic-row-1',
        prompt: 'hi',
        messageTool
      },
      d
    )
    expect(messageTool).not.toHaveBeenCalled()
    expect(out.messageTool).toBe(false)
  })

  it('a resume names its id at launch, as on the minted path', async () => {
    const { fake, messageTool, deps: d } = returned()
    const out = await resolveAgentLaunch(
      {
        provider: RETURNED_PROVIDER_ID,
        cwd: '/w',
        harnuSessionId: 'row-2',
        resumeNativeId: 'conv-9',
        messageTool
      },
      d
    )
    expect(out.nativeId).toBe('conv-9')
    expect(fake.calls[0]).toMatchObject({ command: 'resume', req: { nativeId: 'conv-9' } })
    expect(messageTool).toHaveBeenCalledWith(`${RETURNED_PROVIDER_ID}:conv-9`)
  })

  it('a minting client is unchanged: the id is a fresh uuid handed to the adapter', async () => {
    const d = deps({ mintsSessionId: () => true })
    const out = await resolveAgentLaunch({ provider: 'copilot', cwd: '/w', harnuSessionId: 'h' }, d)
    expect(out.nativeId).toMatch(UUID)
    expect(d.calls[0].req.nativeId).toBe(out.nativeId)
  })
})

describe('resolveAgentLaunch: a failed launch with no `endsRow` (BUG-24)', () => {
  it('disarms the row and releases it', async () => {
    const released: string[] = []
    const cancelled: string[] = []
    const d = deps({
      hasAdapter: (p) => p === 'antigravity',
      adapterFor: () =>
        ({
          ...fakeAdapter([]),
          id: 'antigravity',
          launch: async () => {
            throw new Error('the handshake failed')
          }
        }) as AgentAdapter,
      mintsSessionId: () => false,
      noteLaunch: () => {},
      cancelLaunch: (_p, row) => void cancelled.push(row),
      releaseLaunch: (_p, row) => void released.push(row)
    })
    await expect(
      resolveAgentLaunch({ provider: 'antigravity', cwd: '/w', harnuSessionId: 'h' }, d)
    ).rejects.toThrow('the handshake failed')
    expect(cancelled).toEqual(['h'])
    expect(released).toEqual(['h'])
  })
})

describe('forking a session of another client (T545 F5, task 4.2)', () => {
  const opts = {
    provider: 'copilot',
    cwd: '/w',
    harnuSessionId: 'h',
    model: 'm',
    forkFromNativeId: 'src-1'
  }
  const forking = (d: ReturnType<typeof deps>, result: { nativeId?: string } = {}): AgentAdapter =>
    ({
      ...fakeAdapter(d.calls),
      fork: async (req: LaunchRequest) => {
        d.calls.push({ op: 'fork', req })
        return { spec: { command: 'c', args: [], cwd: '/w', env: {}, secretEnv: [] }, ...result }
      }
    }) as AgentAdapter

  it('goes to the adapter with the source, and binds what a client that names its own returned', async () => {
    const noted: string[] = []
    const d = deps({ mintsSessionId: () => false, noteLaunch: (_p, row) => noted.push(row) })
    d.adapterFor = () => forking(d, { nativeId: 'copy-1' })
    expect((await resolveAgentLaunch(opts, d)).nativeId).toBe('copy-1')
    expect(d.calls).toEqual([
      { op: 'fork', req: { harnuSessionId: 'h', cwd: '/w', model: 'm', fromNativeId: 'src-1' } }
    ])
    expect(noted).toEqual(['h'])
  })

  it('a client whose ids Harnu mints gets one for the copy', async () => {
    const d = deps()
    d.adapterFor = () => forking(d)
    const { nativeId } = await resolveAgentLaunch(opts, d)
    expect(nativeId).toMatch(UUID)
    expect(d.calls[0].req).toMatchObject({ fromNativeId: 'src-1', nativeId })
  })

  it('a client that cannot fork is told so; nothing is launched in its place', async () => {
    const d = deps()
    const err = await resolveAgentLaunch(opts, d).catch((e) => e)
    expect(err.code).toBe('NO_FORK')
    expect(d.calls).toEqual([])
  })
})

describe('Harnu’s instructions for another client (T545 F5, task 4.3)', () => {
  const opts = (asked: string[]) => ({
    provider: 'copilot',
    cwd: '/w',
    harnuSessionId: 'h',
    instructions: async () => {
      asked.push('instructions')
      return 'You run inside Harnu.'
    }
  })

  it('reach a client that takes them, new and resumed', async () => {
    const d = deps({ injectsInstructions: () => true })
    d.adapterFor = () => ({ ...fakeAdapter(d.calls), instructionsOnResume: true })
    await resolveAgentLaunch(opts([]), d)
    await resolveAgentLaunch({ ...opts([]), resumeNativeId: 'n-1' }, d)
    expect(d.calls.map((c) => [c.op, c.req.instructions])).toEqual([
      ['launch', 'You run inside Harnu.'],
      ['resume', 'You run inside Harnu.']
    ])
  })

  it('a client that takes none is launched as before, and nobody composes them', async () => {
    const asked: string[] = []
    const d = deps({ injectsInstructions: () => false })
    const { nativeId } = await resolveAgentLaunch(opts(asked), d)
    expect(d.calls).toEqual([{ op: 'launch', req: { harnuSessionId: 'h', cwd: '/w', nativeId } }])
    expect(asked).toEqual([])
  })

  it('switched off in Settings, there is nothing to send', async () => {
    const d = deps({ injectsInstructions: () => true })
    await resolveAgentLaunch({ ...opts([]), instructions: async () => '' }, d)
    expect(d.calls[0].req).not.toHaveProperty('instructions')
  })

  it('Codex and Antigravity (E8) take them; Copilot launches as it did', () => {
    expect(declaresInstructionInjection('codex')).toBe(true)
    expect(declaresInstructionInjection('antigravity')).toBe(true)
    expect(declaresInstructionInjection('copilot')).toBe(false)
    expect(declaresInstructionInjection('nobody')).toBe(false)
  })
})
