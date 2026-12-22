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

import { realTmpdir } from './helpers/tmp'
import type { AdapterEvent, AgentAdapter } from '../src/shared/agent-adapter'
import {
  COPILOT_MANIFEST_DEFAULTS,
  COPILOT_PROVIDER_ID,
  copilotLaunchArgs,
  COPILOT_PROMPT_ARGV_MAX_CHARS,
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
      // T545 D6: Scheduler observe ticks.
      headless: true,
      answersApprovals: true,
      externalSessions: 'all',
      // T545 D7: a notice at an idle prompt, the body read through message_read.
      receivesMessages: true,
      subagents: 'none',
      liveness: { firstEventMs: 10_000 },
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

  it('with no CLI installed: unchecked, and no exact allowlist is claimed (T545 D6)', async () => {
    const d = deps({ resolveVersion: async () => null, resolveCommand: async () => null })
    const m = await createCopilotAdapter(d).probe()
    expect(m.unchecked).toBe('not-installed')
    expect(m.toolRestrictionExact).toBe(false)
  })

  it('a version but no binary path: unchecked, no exact allowlist (T545 D6)', async () => {
    const d = deps({ resolveCommand: async () => null })
    const m = await createCopilotAdapter(d).probe()
    expect(m.unchecked).toBe('probe-failed')
    expect(m.toolRestrictionExact).toBe(false)
  })

  it('a probe that throws: unchecked, no exact allowlist, and the next probe tries again (T545 D6)', async () => {
    let fail = true
    const d = deps()
    const ok = d.runHelp
    d.runHelp = async (b, a) => {
      if (fail) throw new Error('timed out')
      return ok(b, a)
    }
    const adapter = createCopilotAdapter(d)
    const failed = await adapter.probe()
    expect(failed.unchecked).toBe('probe-failed')
    expect(failed.toolRestrictionExact).toBe(false)
    fail = false
    const checked = await adapter.probe()
    expect(checked.unchecked).toBeUndefined()
    expect(checked.toolRestrictionExact).toBe(true)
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

  it('a CLI that no longer lists --additional-mcp-config cannot receive messages (T545 D7)', async () => {
    const topWithout = TOP.split('\n')
      .filter((l) => !/--additional-mcp-config\b/.test(l))
      .join('\n')
    const m = await createCopilotAdapter(
      deps({ runHelp: async (_b, a) => (a[0] === '--help' ? topWithout : PLUGIN) })
    ).probe()
    expect(m.receivesMessages).toBe(false)
    expect(m.answersApprovals).toBe(true)
  })

  it('a CLI that no longer lists --plugin-dir cannot receive messages either: no hook says idle', async () => {
    const topWithout = TOP.split('\n')
      .filter((l) => !/^\s+--plugin-dir\b/.test(l))
      .join('\n')
    const m = await createCopilotAdapter(
      deps({ runHelp: async (_b, a) => (a[0] === '--help' ? topWithout : PLUGIN) })
    ).probe()
    expect(m.receivesMessages).toBe(false)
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

  it('a help page it cannot read falls back to the defaults, unchecked and not exact, and is not stored', async () => {
    const store = memoryStore()
    const m = await createCopilotAdapter(
      deps({ probeStore: store, runHelp: async () => 'garbage\n' })
    ).probe()
    expect(m).toEqual({
      ...COPILOT_MANIFEST_DEFAULTS,
      cliVersion: '1.0.124',
      toolRestrictionExact: false,
      unchecked: 'probe-failed'
    })
    expect(await store.read()).toBeNull()
  })
})

describe('a CLI removed after its version was read (verification of E7)', () => {
  it('is not installed any more, although the version is cached for the process', async () => {
    let there = true
    const adapter = createCopilotAdapter(deps({ binaryExists: async () => there }))
    expect((await adapter.probe()).cliVersion).toBe('1.0.124')
    there = false
    const m = await adapter.probe()
    expect(m.unchecked).toBe('not-installed')
    expect(m.cliVersion).toBeNull()
  })

  it('keeps the cached version while the binary is still there', async () => {
    const m = await createCopilotAdapter(deps({ binaryExists: async () => true })).probe()
    expect(m.cliVersion).toBe('1.0.124')
  })
})

describe('the adapter claims only what it has', () => {
  const a = createCopilotAdapter(deps())

  it('is the copilot provider', () => {
    expect(a.id).toBe('copilot')
    expect(a.displayName).toBe('Copilot CLI')
  })

  it('has no fork, answerApproval or applyToolPolicy', () => {
    const r = a as unknown as Record<string, unknown>
    for (const k of ['fork', 'answerApproval', 'applyToolPolicy']) expect(r[k]).toBeUndefined()
  })

  it('delivers a message as a notice at an idle prompt (T545 D7)', () => {
    expect(typeof a.deliverMessage).toBe('function')
  })

  it('runs a Scheduler tick headless (T545 D6)', () => {
    expect(typeof a.runHeadless).toBe('function')
    expect(typeof a.validateModel).toBe('function')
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
    // The platform's own separator: `\\home\\u\\.copilot` on Windows.
    expect(copilotHome({}, '/home/u')).toBe(join('/home/u', '.copilot'))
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

  it('T545 D7: the message tool adds its config and its allow rule, and nothing else does', () => {
    const base = { harnuSessionId: HARNU, cwd: '/w' }
    const start = { kind: 'new' as const, nativeId: ID }
    const withTool = copilotLaunchArgs(
      start,
      { ...base, messageTool: { configPath: '/u/mcp-scoped/recipient-x.json' } },
      null
    )
    expect(withTool).toEqual([
      '--session-id',
      ID,
      '--no-auto-update',
      '--additional-mcp-config',
      '@/u/mcp-scoped/recipient-x.json',
      '--allow-tool',
      'harnu(message_read)'
    ])
    expect(copilotLaunchArgs(start, base, null)).not.toContain('--additional-mcp-config')
    expect(
      copilotLaunchArgs(
        { kind: 'resume', nativeId: ID },
        { ...base, messageTool: { configPath: '/c' } },
        null
      )
    ).toContain('--additional-mcp-config')
  })

  it('T545 D3: a first prompt goes last as one --interactive value, even when it starts with a dash', () => {
    const base = { harnuSessionId: HARNU, cwd: '/w' }
    const start = { kind: 'new' as const, nativeId: ID }
    expect(copilotLaunchArgs(start, { ...base, prompt: 'hi' }, null).slice(-1)).toEqual([
      '--interactive=hi'
    ])
    expect(copilotLaunchArgs(start, { ...base, prompt: '--allow-all please' }, null)).toEqual([
      '--session-id',
      ID,
      '--no-auto-update',
      '--interactive=--allow-all please'
    ])
    expect(copilotLaunchArgs(start, { ...base, prompt: '' }, null)).not.toContain('--interactive=')
  })

  it('T545 D3: a prompt over the argv budget is refused PROMPT_TOO_LARGE (Copilot has no file form)', () => {
    const start = { kind: 'new' as const, nativeId: ID }
    expect(() =>
      copilotLaunchArgs(
        start,
        { harnuSessionId: HARNU, cwd: '/w', prompt: 'x'.repeat(COPILOT_PROMPT_ARGV_MAX_CHARS + 1) },
        null
      )
    ).toThrow(/^PROMPT_TOO_LARGE/)
    expect(() =>
      copilotLaunchArgs(
        start,
        { harnuSessionId: HARNU, cwd: '/w', prompt: 'x'.repeat(COPILOT_PROMPT_ARGV_MAX_CHARS) },
        null
      )
    ).not.toThrow()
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

describe('the boot signal and the first-prompt check', () => {
  // Live, 1.0.124: at spawn Copilot claims session-state/<id>/ with an inuse.<pid>.lock, signed in
  // or not; no hook and no events.jsonl come until the first prompt, then both within ~250 ms.
  async function fixture(): Promise<{ root: string; dir: string }> {
    const { mkdtempSync, mkdirSync } = await import('node:fs')
    const root = join(mkdtempSync(join(realTmpdir(), 'harnu-copilot-boot-')), 'session-state')
    mkdirSync(root, { recursive: true })
    return { root, dir: join(root, ID) }
  }
  const until = async (cond: () => boolean, ms = 2000): Promise<void> => {
    const t0 = Date.now()
    while (!cond() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 5))
  }
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const deps = (root: string, over: Partial<{ timeoutMs: number; promptHookMs: number }> = {}) => ({
    sessionStateRoot: () => root,
    bootSignal: { pollMs: 5, timeoutMs: 1000, promptPollMs: 5, promptHookMs: 60, ...over }
  })
  const boot = async (dir: string, pid = 4242): Promise<void> => {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'workspace.yaml'), `id: ${ID}\n`)
    writeFileSync(join(dir, `inuse.${pid}.lock`), '')
  }
  const types = (events: AdapterEvent[]): string[] =>
    events.map((e) => (e.type === 'state.changed' ? `state:${e.state}` : e.type))

  it('a new session that boots reports idle, with no prompt typed', async () => {
    const { root, dir } = await fixture()
    const { a, events } = await started(deps(root))
    await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await sleep(30)
    expect(types(events)).toEqual(['session.started', 'identity.bound'])
    await boot(dir)
    await until(() => events.length > 2)
    expect(events[2]).toMatchObject({
      type: 'state.changed',
      state: 'idle',
      ref: { harnuSessionId: HARNU, nativeId: ID }
    })
    await a.dispose()
  })

  it('a resumed session signals on a new lock, not on the files a past run left', async () => {
    const { appendFileSync, writeFileSync } = await import('node:fs')
    const { root, dir } = await fixture()
    await boot(dir, 1111) // a stale lock from a crashed run
    writeFileSync(join(dir, 'events.jsonl'), '{"type":"session.start"}\n')
    const { a, events } = await started(deps(root))
    await a.resume!({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await sleep(40)
    expect(types(events)).toEqual(['session.started', 'identity.bound'])
    await boot(dir, 2222)
    await until(() => events.length > 2)
    expect(types(events)).toEqual(['session.started', 'identity.bound', 'state:idle'])
    // A prompt grows the existing log; a hook answers it: nothing more to say.
    appendFileSync(join(dir, 'events.jsonl'), '{"type":"user.message"}\n')
    a.foldHook({ sessionId: ID, event: 'userPromptSubmitted', ts: 1 })
    await sleep(120)
    expect(types(events)).toEqual(['session.started', 'identity.bound', 'state:idle'])
    await a.dispose()
  })

  it('a first prompt that no hook answers: unknown, because the hooks are dark', async () => {
    const { writeFileSync } = await import('node:fs')
    const { root, dir } = await fixture()
    const { a, events } = await started(deps(root))
    await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await boot(dir)
    await until(() => events.length > 2)
    writeFileSync(join(dir, 'events.jsonl'), '{"type":"session.start"}\n')
    await sleep(30)
    expect(types(events)).toEqual(['session.started', 'identity.bound', 'state:idle'])
    await until(() => events.length > 3)
    expect(types(events)).toEqual([
      'session.started',
      'identity.bound',
      'state:idle',
      'state:unknown'
    ])
    await a.dispose()
  })

  it('the CLI exits (its lock gone) after flushing its log at shutdown: no unknown', async () => {
    const { rmSync, writeFileSync } = await import('node:fs')
    const { root, dir } = await fixture()
    const { a, events } = await started(deps(root))
    await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await boot(dir)
    await until(() => events.length > 2)
    // Live: on exit Copilot writes session.start … session.shutdown, then drops its lock.
    writeFileSync(
      join(dir, 'events.jsonl'),
      '{"type":"session.start"}\n{"type":"session.shutdown"}\n'
    )
    rmSync(join(dir, 'inuse.4242.lock'))
    await sleep(150)
    expect(types(events)).toEqual(['session.started', 'identity.bound', 'state:idle'])
    await a.dispose()
  })

  it('a hook before the boot lock is seen: the watch stops, nothing is added', async () => {
    const { writeFileSync } = await import('node:fs')
    const { root, dir } = await fixture()
    const { a, events } = await started(deps(root))
    await a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    a.foldHook({ sessionId: ID, event: 'sessionStart', ts: 1 })
    await boot(dir)
    writeFileSync(join(dir, 'events.jsonl'), '{}\n')
    await sleep(150)
    expect(types(events)).toEqual(['session.started', 'identity.bound'])
    await a.dispose()
  })

  it('released, or never booted within the timeout: no event, and the watch stops', async () => {
    const { root, dir } = await fixture()
    const one = await started(deps(root, { timeoutMs: 40 }))
    await one.a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await sleep(80)
    await boot(dir)
    await sleep(40)
    expect(one.events).toHaveLength(2)

    const { root: root2, dir: dir2 } = await fixture()
    const two = await started(deps(root2))
    await two.a.launch({ harnuSessionId: HARNU, cwd: '/w', nativeId: ID })
    await two.a.release({ nativeId: ID }, 'stop')
    await boot(dir2)
    await sleep(40)
    expect(two.events).toHaveLength(2)
  })
})

describe('sessions on disk', () => {
  it('listSessions and sessionExists read the session-state root; release resolves and does nothing', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const root = join(mkdtempSync(join(realTmpdir(), 'harnu-copilot-adapter-')), 'session-state')
    mkdirSync(join(root, ID), { recursive: true })
    writeFileSync(join(root, ID, 'workspace.yaml'), `id: ${ID}\ncwd: /work/example-web\n`)
    writeFileSync(join(root, ID, 'events.jsonl'), '{}\n')
    const { a } = await started({ sessionStateRoot: () => root })
    const page = await a.listSessions!({})
    expect(page.sessions.map((s) => [s.nativeId, s.cwd, s.resumable])).toEqual([
      [ID, '/work/example-web', true]
    ])
    expect(await a.sessionExists!({ nativeId: ID })).toBe(true)
    expect(await a.sessionExists!({ harnuSessionId: HARNU })).toBe(false)
    await expect(a.release({ nativeId: ID }, 'stop')).resolves.toBeUndefined()
  })
})
