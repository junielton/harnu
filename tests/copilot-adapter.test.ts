/**
 * T545 D1: the Copilot CLI adapter (ADR-0028). PR 1 covers its manifest: the static defaults the
 * plan and the ADR's Copilot column fix, the probe that turns a capability off when the installed
 * CLI no longer lists what it depends on (cached per CLI version, P12), and the commands it must
 * not claim to have.
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { realTmpdir } from './helpers/tmp'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import type { AdapterEvent, AgentAdapter } from '../src/shared/agent-adapter'
import {
  COPILOT_MANIFEST_DEFAULTS,
  COPILOT_PROVIDER_ID,
  copilotLaunchArgs,
  createCopilotAdapter,
  type CopilotAdapterDeps
} from '../src/main/providers/copilot/adapter'
import { copilotHome } from '../src/main/providers/copilot/paths'
import {
  compareCopilotVersions,
  parseCopilotVersion,
  withinCopilotRange
} from '../src/main/providers/copilot/version'

const TOP = readFileSync(join(__dirname, 'fixtures/copilot/help-1.0.124.txt'), 'utf8')
const PLUGIN = readFileSync(join(__dirname, 'fixtures/copilot/help-plugin-1.0.124.txt'), 'utf8')

function memoryStore(): { read(): Promise<string | null>; write(t: string): Promise<void> } {
  let text: string | null = null
  return {
    read: async () => text,
    write: async (t) => {
      text = t
    }
  }
}

function deps(over: Partial<CopilotAdapterDeps> = {}): CopilotAdapterDeps & { runs: string[][] } {
  const runs: string[][] = []
  return {
    runs,
    resolveCommand: async () => '/usr/local/bin/copilot',
    resolveVersion: async () => '1.0.124',
    runHelp: async (_bin, args) => {
      runs.push(args)
      if (args.join(' ') === '--help') return TOP
      if (args.join(' ') === 'plugin --help') return PLUGIN
      throw new Error(`unexpected copilot ${args.join(' ')}`)
    },
    probeStore: memoryStore(),
    log: () => undefined,
    ...over
  }
}

describe('the Copilot manifest defaults', () => {
  it('declare what D1 delivers, and no more', () => {
    expect(COPILOT_PROVIDER_ID).toBe('copilot')
    expect(COPILOT_MANIFEST_DEFAULTS).toEqual({
      provider: 'copilot',
      testedRange: { min: '1.0.124', max: '1.0.124' },
      withinTestedRange: true,
      mintsSessionId: true,
      resume: true,
      fork: false,
      transcriptTruth: false,
      usage: 'none',
      toolRestriction: 'allowlist',
      toolRestrictionExact: true,
      toolCallGate: 'per-call',
      instructionInjection: 'none',
      mcpRegistration: 'none',
      headless: false,
      answersApprovals: true,
      externalSessions: 'all',
      receivesMessages: false,
      subagents: 'none',
      liveness: { firstEventMs: 60_000 },
      launch: { models: 'free-text', effort: true, postures: ['ask', 'plan', 'bypass'] },
      extensions: []
    })
  })
})

describe('probe', () => {
  it('with no CLI installed: the defaults, cliVersion null, nothing run', async () => {
    const d = deps({ resolveVersion: async () => null, resolveCommand: async () => null })
    const m = await createCopilotAdapter(d).probe()
    expect(m.cliVersion).toBeNull()
    expect(m.answersApprovals).toBe(true)
    expect(d.runs).toEqual([])
  })

  it('1.0.124 is within the tested range and keeps every capability', async () => {
    const m = await createCopilotAdapter(deps()).probe()
    expect(m.cliVersion).toBe('1.0.124')
    expect(m.withinTestedRange).toBe(true)
    expect(m).toEqual({ ...COPILOT_MANIFEST_DEFAULTS, cliVersion: '1.0.124' })
  })

  it('1.0.125 is outside the tested range', async () => {
    const m = await createCopilotAdapter(deps({ resolveVersion: async () => '1.0.125' })).probe()
    expect(m.withinTestedRange).toBe(false)
  })

  it('a CLI that no longer lists --plugin-dir loses approvals and the per-call gate', async () => {
    const topWithout = TOP.split('\n')
      .filter((l) => !/^\s+--plugin-dir\b/.test(l))
      .join('\n')
    const m = await createCopilotAdapter(
      deps({ runHelp: async (_b, a) => (a[0] === '--help' ? topWithout : PLUGIN) })
    ).probe()
    expect(m.answersApprovals).toBe(false)
    expect(m.toolCallGate).toBe('none')
    expect(m.resume).toBe(true)
  })

  it('a CLI that no longer lists --resume loses resume only', async () => {
    const topWithout = TOP.split('\n')
      .filter((l) => !/--resume\b/.test(l))
      .join('\n')
    const m = await createCopilotAdapter(
      deps({ runHelp: async (_b, a) => (a[0] === '--help' ? topWithout : PLUGIN) })
    ).probe()
    expect(m.resume).toBe(false)
    expect(m.answersApprovals).toBe(true)
  })

  it('runs the help pages once per CLI version, across adapters sharing a store', async () => {
    const store = memoryStore()
    const first = deps({ probeStore: store })
    await createCopilotAdapter(first).probe()
    await createCopilotAdapter(first).probe()
    expect(first.runs).toEqual([['--help'], ['plugin', '--help']])
    const second = deps({ probeStore: store })
    await createCopilotAdapter(second).probe()
    expect(second.runs).toEqual([])
  })

  it('a help page it cannot read falls back to the defaults and is not stored', async () => {
    const store = memoryStore()
    const m = await createCopilotAdapter(
      deps({ probeStore: store, runHelp: async () => 'garbage\n' })
    ).probe()
    expect(m).toEqual({ ...COPILOT_MANIFEST_DEFAULTS, cliVersion: '1.0.124' })
    expect(await store.read()).toBeNull()
  })
})

describe('the adapter claims only what it has', () => {
  const a = createCopilotAdapter(deps())

  it('is the copilot provider', () => {
    expect(a.id).toBe('copilot')
    expect(a.displayName).toBe('Copilot CLI')
  })

  it('has no fork, answerApproval, applyToolPolicy, deliverMessage or headless run', () => {
    const r = a as unknown as Record<string, unknown>
    for (const k of [
      'fork',
      'answerApproval',
      'applyToolPolicy',
      'deliverMessage',
      'runHeadless',
      'parseHeadlessOutput'
    ])
      expect(r[k]).toBeUndefined()
  })
})

describe('Copilot versions and paths', () => {
  it('parses copilot --version', () => {
    expect(
      parseCopilotVersion('GitHub Copilot CLI 1.0.124.\nRun `copilot update` to check.\n')
    ).toBe('1.0.124')
    expect(parseCopilotVersion('nothing')).toBeNull()
  })

  it('compares versions, a prerelease before its release', () => {
    expect(compareCopilotVersions('1.0.124', '1.0.125')).toBeLessThan(0)
    expect(compareCopilotVersions('1.1.0', '1.0.999')).toBeGreaterThan(0)
    expect(compareCopilotVersions('1.0.125-0', '1.0.125')).toBeLessThan(0)
    expect(withinCopilotRange('1.0.124', { min: '1.0.124', max: '1.0.124' })).toBe(true)
  })

  it('copilotHome honours COPILOT_HOME, else ~/.copilot', () => {
    expect(copilotHome({ COPILOT_HOME: '/tmp/x' }, '/home/u')).toBe('/tmp/x')
    expect(copilotHome({}, '/home/u')).toBe('/home/u/.copilot')
  })
})

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const HARNU = 'synthetic-1'

async function started(
  over: Partial<CopilotAdapterDeps> = {}
): Promise<{ a: AgentAdapter; events: AdapterEvent[] }> {
  const events: AdapterEvent[] = []
  const a = createCopilotAdapter(deps({ sessionStateExists: async () => false, ...over }))
  await a.start({
    emit: (e) => events.push(e),
    dataDir: '/tmp/harnu',
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    runFile: async () => ({ stdout: '', stderr: '' })
  })
  return { a, events }
}

describe('launch and resume', () => {
  it('launch mints: args start with --session-id <id> and emit session.started then identity.bound', async () => {
    const { a, events } = await started()
    const r = await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    expect(r.nativeId).toBe(ID)
    expect(r.spec.command).toBe('/usr/local/bin/copilot')
    expect(r.spec.cwd).toBe('/w')
    expect(r.spec.args.slice(0, 3)).toEqual(['--session-id', ID, '--no-auto-update'])
    expect(events.map((e) => e.type)).toEqual(['session.started', 'identity.bound'])
    expect(events[1]).toMatchObject({ harnuSessionId: HARNU, nativeId: ID })
  })

  it('with the bridge listening: --plugin-dir <dir> and HARNU_COPILOT_ENDPOINT, the path only', async () => {
    const { a } = await started({
      hookLaunch: async () => ({
        pluginDir: '/ud/copilot/harnu-plugin',
        endpointFile: '/ud/hook-endpoint'
      })
    })
    for (const r of [
      await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID }),
      await a.resume!({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    ]) {
      const i = r.spec.args.indexOf('--plugin-dir')
      expect(r.spec.args[i + 1]).toBe('/ud/copilot/harnu-plugin')
      expect(r.spec.env).toEqual({
        COPILOT_AUTO_UPDATE: 'false',
        HARNU_COPILOT_ENDPOINT: '/ud/hook-endpoint'
      })
      // The env var names a file; the port and token are not secrets in the spec.
      expect(r.spec.secretEnv).toEqual([])
    }
  })

  it('with no bridge: no --plugin-dir and no endpoint env, and the launch still goes ahead', async () => {
    const { a } = await started({ hookLaunch: async () => null })
    const r = await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    expect(r.spec.args).not.toContain('--plugin-dir')
    expect(r.spec.env).toEqual({ COPILOT_AUTO_UPDATE: 'false' })
  })

  it('launch without a nativeId throws', async () => {
    const { a } = await started()
    await expect(a.launch({ harnuSessionId: HARNU, cwd: '/w' })).rejects.toThrow(/minted/)
  })

  it('launch refuses a nativeId whose session-state folder exists', async () => {
    const { a, events } = await started({ sessionStateExists: async () => true })
    await expect(a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })).rejects.toThrow(
      /already exists/
    )
    expect(events).toEqual([])
  })

  it('resume passes --resume <id>', async () => {
    const { a } = await started()
    const r = await a.resume!({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    expect(r.spec.args.slice(0, 3)).toEqual(['--resume', ID, '--no-auto-update'])
    expect(r.nativeId).toBe(ID)
  })

  it('a non-uuid id throws', async () => {
    const { a } = await started()
    await expect(
      a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: '--allow-all' })
    ).rejects.toThrow(/not a session id/)
    await expect(a.resume!({ harnuSessionId: HARNU, cwd: '/w', nativeId: '../x' })).rejects.toThrow(
      /not a session id/
    )
  })

  it('maps model, effort and the three postures; extra args come last', () => {
    const base = { harnuSessionId: HARNU, cwd: '/w' }
    const start = { kind: 'new' as const, nativeId: ID }
    expect(
      copilotLaunchArgs(
        start,
        { ...base, model: 'gpt-5', effort: 'high', posture: 'plan', extraArgs: ['--x'] },
        null
      )
    ).toEqual([
      '--session-id',
      ID,
      '--no-auto-update',
      '--model',
      'gpt-5',
      '--reasoning-effort',
      'high',
      '--plan',
      '--x'
    ])
    expect(copilotLaunchArgs(start, { ...base, posture: 'bypass' }, null)).toContain('--allow-all')
    expect(copilotLaunchArgs(start, { ...base, posture: 'ask' }, null)).toEqual([
      '--session-id',
      ID,
      '--no-auto-update'
    ])
  })

  it('posture read-only, accept-edits and auto throw', () => {
    for (const posture of ['read-only', 'accept-edits', 'auto'] as const) {
      expect(() =>
        copilotLaunchArgs(
          { kind: 'new', nativeId: ID },
          { harnuSessionId: HARNU, cwd: '/w', posture },
          null
        )
      ).toThrow(/posture/)
    }
  })

  it('req.instructions, req.mcp and req.toolPolicy throw', () => {
    const start = { kind: 'new' as const, nativeId: ID }
    const base = { harnuSessionId: HARNU, cwd: '/w' }
    expect(() => copilotLaunchArgs(start, { ...base, instructions: 'x' }, null)).toThrow(
      /instructions/
    )
    expect(() =>
      copilotLaunchArgs(
        start,
        { ...base, mcp: { name: 'harnu', url: 'http://x', headers: {} } },
        null
      )
    ).toThrow(/MCP/)
    expect(() => copilotLaunchArgs(start, { ...base, toolPolicy: { rules: [] } }, null)).toThrow(
      /tool policy/
    )
  })

  it('spec.env holds COPILOT_AUTO_UPDATE=false and never a token', async () => {
    const { a } = await started()
    const r = await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    expect(r.spec.env).toEqual({ COPILOT_AUTO_UPDATE: 'false' })
    expect(r.spec.secretEnv).toEqual([])
  })

  it('with no copilot installed, launch says so', async () => {
    const { a } = await started({ resolveCommand: async () => null })
    await expect(a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })).rejects.toThrow(
      /Copilot CLI/
    )
  })
})

describe('the boot signal (no hook until the first prompt)', () => {
  async function bootFixture(): Promise<{ root: string; log: string }> {
    const { mkdtempSync, mkdirSync } = await import('node:fs')
    const { join } = await import('node:path')
    const root = join(mkdtempSync(join(realTmpdir(), 'harnu-copilot-boot-')), 'session-state')
    mkdirSync(root, { recursive: true })
    return { root, log: join(root, ID, 'events.jsonl') }
  }
  const until = async (cond: () => boolean, ms = 2000): Promise<void> => {
    const t0 = Date.now()
    while (!cond() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 5))
  }
  const bootDeps = (root: string): Partial<CopilotAdapterDeps> => ({
    sessionStateRoot: () => root,
    bootSignal: { pollMs: 5, timeoutMs: 1000 }
  })

  it('a new session that writes its event log at boot reports idle, with no prompt typed', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    const { root, log } = await bootFixture()
    const { a, events } = await started(bootDeps(root))
    await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await new Promise((r) => setTimeout(r, 30))
    expect(events.map((e) => e.type)).toEqual(['session.started', 'identity.bound'])
    mkdirSync(dirname(log), { recursive: true })
    writeFileSync(log, '{"type":"session.start"}\n')
    await until(() => events.length > 2)
    expect(events[2]).toMatchObject({
      type: 'state.changed',
      state: 'idle',
      ref: { harnuSessionId: HARNU, nativeId: ID }
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(events).toHaveLength(3)
  })

  it('a resumed session signals when its existing log grows, not because it exists', async () => {
    const { mkdirSync, writeFileSync, appendFileSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    const { root, log } = await bootFixture()
    mkdirSync(dirname(log), { recursive: true })
    writeFileSync(log, '{"type":"session.start"}\n')
    const { a, events } = await started(bootDeps(root))
    await a.resume!({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await new Promise((r) => setTimeout(r, 40))
    expect(events).toHaveLength(2)
    appendFileSync(log, '{"type":"session.resume"}\n')
    await until(() => events.length > 2)
    expect(events[2]).toMatchObject({ type: 'state.changed', state: 'idle' })
  })

  it('a hook first: the boot signal stays quiet', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    const { root, log } = await bootFixture()
    const { a, events } = await started(bootDeps(root))
    await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    ;(a as unknown as { foldHook: (i: object) => unknown }).foldHook({
      sessionId: ID,
      event: 'userPromptSubmitted',
      ts: 1
    })
    mkdirSync(dirname(log), { recursive: true })
    writeFileSync(log, '{}\n')
    await new Promise((r) => setTimeout(r, 60))
    expect(events.map((e) => e.type)).toEqual(['session.started', 'identity.bound'])
  })

  it('released, or never written within the timeout: no event, and the watch stops', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    const { root, log } = await bootFixture()
    const { a, events } = await started({
      sessionStateRoot: () => root,
      bootSignal: { pollMs: 5, timeoutMs: 40 }
    })
    await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await new Promise((r) => setTimeout(r, 80))
    mkdirSync(dirname(log), { recursive: true })
    writeFileSync(log, '{}\n')
    await new Promise((r) => setTimeout(r, 40))
    expect(events).toHaveLength(2)

    const second = await started(bootDeps(root))
    const other = '0f8fad5b-d9cb-469f-a165-70867728950f'
    await second.a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: other })
    await second.a.release({ nativeId: other }, 'stop')
    mkdirSync(join(root, other), { recursive: true })
    writeFileSync(join(root, other, 'events.jsonl'), '{}\n')
    await new Promise((r) => setTimeout(r, 40))
    expect(second.events).toHaveLength(2)
  })
})
