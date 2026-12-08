/**
 * T545 C2: the Claude adapter's commands that produce a process (ADR-0028 §4).
 *
 * `launch`, `resume` and `fork` return a ProcessSpec whose argv, for a request that carries only
 * the session identity, is exactly the base `createPty` has always spawned (the whole composed
 * command line is pinned by `launch-argv-characterization.test.ts`). `runHeadless` is `headlessArgv`
 * (B5) wrapped in a spec. Everything that crosses the interface is plain data.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import type { AdapterEvent, LaunchRequest } from '../src/shared/agent-adapter'
import {
  CLAUDE_MANIFEST_DEFAULTS,
  claudeSessionArgs,
  createClaudeAdapter,
  parseClaudeHeadlessOutput
} from '../src/main/providers/claude/adapter'
import { headlessArgv, headlessFlag } from '../src/main/claude-headless'
import { adapterFor } from '../src/main/adapter-registry'
import { BARE_MANIFEST, createFakeAdapter } from './helpers/fake-adapter'
import { claudeSurfaceSnapshot, helpRunnerFor } from './helpers/claude-help'

const ID = '0b9d2f64-6c1e-4a52-9d0e-3f6a8c1b7e21'
const CWD = '/work/example-web'
const REQ: LaunchRequest = { harnuSessionId: 'row-1', cwd: CWD }

const adapter = createClaudeAdapter({
  resolveCommand: async () => '/usr/bin/claude',
  resolveVersion: async () => ({
    raw: '2.1.292 (Claude Code)',
    major: 2,
    minor: 1,
    patch: 292,
    prerelease: null
  }),
  // The probe answers from the contract's snapshot and keeps nothing on disk (C7).
  runHelp: helpRunnerFor(claudeSurfaceSnapshot()),
  probeStore: { read: async () => null, write: async () => {} }
})

/** A value survives JSON unchanged: no function, class instance, handle or undefined slot. */
function isPlainData(v: unknown): boolean {
  return (
    JSON.stringify(JSON.parse(JSON.stringify(v))) === JSON.stringify(v) && typeof v === 'object'
  )
}

describe('launch, resume and fork return a process spec', () => {
  it('launch with a minted id: --session-id, and the id comes back', async () => {
    const r = await adapter.launch({ ...REQ, nativeId: ID })
    expect(r).toEqual({
      spec: {
        command: '/usr/bin/claude',
        args: ['--session-id', ID],
        cwd: CWD,
        env: {},
        secretEnv: []
      },
      nativeId: ID
    })
    expect(isPlainData(r)).toBe(true)
  })

  it('launch without an id: a bare claude, no id known', async () => {
    const r = await adapter.launch(REQ)
    expect(r.spec.args).toEqual([])
    expect(r.nativeId).toBeUndefined()
  })

  it('resume: --resume <id>', async () => {
    const r = await adapter.resume!({ ...REQ, nativeId: ID })
    expect(r.spec.args).toEqual(['--resume', ID])
    expect(r.nativeId).toBe(ID)
  })

  it('fork: --resume <id> --fork-session, the new id is not known at launch', async () => {
    const r = await adapter.fork!({ ...REQ, fromNativeId: ID })
    expect(r.spec.args).toEqual(['--resume', ID, '--fork-session'])
    expect(r.nativeId).toBeUndefined()
  })

  it('the identity argv is the one createPty spawns, and refuses a non-uuid with its message', () => {
    expect(claudeSessionArgs({ kind: 'new' })).toEqual([])
    expect(() => claudeSessionArgs({ kind: 'resume', nativeId: 'not-a-uuid' })).toThrow(
      'Invalid claudeSessionId (expected a session uuid)'
    )
    expect(() => claudeSessionArgs({ kind: 'fork', fromNativeId: 'claude:' + ID })).toThrow(
      'Invalid claudeSessionId'
    )
  })

  it('no claude installed: launch rejects with the message createPty shows', async () => {
    const none = createClaudeAdapter({
      resolveCommand: async () => null,
      resolveVersion: async () => null
    })
    await expect(none.launch(REQ)).rejects.toThrow('Could not find the `claude` CLI')
  })

  it('the registry hands out one Claude adapter for the default provider, and refuses an unknown one', () => {
    expect(adapterFor()).toBe(adapterFor(CLAUDE_MANIFEST_DEFAULTS.provider))
    expect(adapterFor().id).toBe(CLAUDE_MANIFEST_DEFAULTS.provider)
    expect(() => adapterFor('nope')).toThrow('No adapter for provider "nope"')
  })
})

describe('the launch request maps onto Claude flags', () => {
  it('model, effort, posture and instructions, then extra args verbatim', async () => {
    const r = await adapter.launch({
      ...REQ,
      nativeId: ID,
      model: 'sonnet',
      effort: 'high',
      posture: 'accept-edits',
      instructions: 'Harnu doc',
      extraArgs: ['--verbose', '--name=x y']
    })
    expect(r.spec.args).toEqual([
      '--session-id',
      ID,
      '--model',
      'sonnet',
      '--effort',
      'high',
      '--permission-mode',
      'acceptEdits',
      '--append-system-prompt',
      'Harnu doc',
      '--verbose',
      '--name=x y'
    ])
  })

  it.each([
    ['ask', 'manual'],
    ['auto', 'auto'],
    ['plan', 'plan'],
    ['bypass', 'bypassPermissions']
  ] as const)('posture %s is --permission-mode %s', async (posture, mode) => {
    expect((await adapter.launch({ ...REQ, posture })).spec.args).toEqual([
      '--permission-mode',
      mode
    ])
  })

  it('read-only is plan plus the denied write tools', async () => {
    expect(
      (await adapter.resume!({ ...REQ, nativeId: ID, posture: 'read-only' })).spec.args
    ).toEqual([
      '--resume',
      ID,
      '--permission-mode',
      'plan',
      '--disallowedTools',
      'Edit',
      'Write',
      'NotebookEdit'
    ])
  })

  it('refuses what it does not apply yet, instead of dropping it', async () => {
    await expect(
      adapter.launch({ ...REQ, mcp: { name: 'harnu', url: 'http://127.0.0.1:1', headers: {} } })
    ).rejects.toThrow('LaunchRequest.mcp')
    await expect(adapter.launch({ ...REQ, toolPolicy: { rules: [] } })).rejects.toThrow(
      'LaunchRequest.toolPolicy'
    )
    await expect(
      adapter.launch({ ...REQ, posture: 'read-only', extraArgs: ['--permission-mode', 'auto'] })
    ).rejects.toThrow('A read-only launch takes no extra arguments.')
  })
})

describe('headless', () => {
  it('runHeadless is headlessArgv in a spec', async () => {
    const req = {
      cwd: CWD,
      model: 'haiku',
      effort: 'low',
      prompt: { at: 'end' as const, text: '--help' },
      flags: [...headlessFlag.noSessionPersistence(), ...headlessFlag.outputFormat('json')]
    }
    const spec = await adapter.runHeadless!(req)
    expect(spec).toEqual({
      command: '/usr/bin/claude',
      args: headlessArgv(req),
      cwd: CWD,
      env: {},
      secretEnv: []
    })
    expect(spec.args).toEqual([
      '-p',
      '--model',
      'haiku',
      '--effort',
      'low',
      '--no-session-persistence',
      '--output-format',
      'json',
      '--',
      '--help'
    ])
  })

  it('parseHeadlessOutput reads the last line of the json envelope', () => {
    expect(
      parseClaudeHeadlessOutput(
        'noise\n{"is_error":false,"result":"done","total_cost_usd":0.01,"usage":{"input_tokens":3,"output_tokens":4,"cache_read_input_tokens":5,"cache_creation_input_tokens":6}}\n'
      )
    ).toEqual({
      ok: true,
      isError: false,
      text: 'done',
      usage: {
        scope: 'session',
        inputTokens: 3,
        outputTokens: 4,
        cacheReadTokens: 5,
        cacheWriteTokens: 6,
        costUsd: 0.01
      }
    })
    expect(parseClaudeHeadlessOutput('{"is_error":true,"result":"boom"}')).toEqual({
      ok: true,
      isError: true,
      text: 'boom'
    })
    expect(parseClaudeHeadlessOutput('not json')).toEqual({ ok: false, reason: 'unparseable' })
    expect(parseClaudeHeadlessOutput('[1]')).toEqual({ ok: false, reason: 'unparseable' })
    // A JSON object that is not the envelope (a stray log line) is not a successful empty run.
    expect(parseClaudeHeadlessOutput('{}')).toEqual({ ok: false, reason: 'unparseable' })
    expect(parseClaudeHeadlessOutput('done\n{"level":"info","msg":"bye"}')).toEqual({
      ok: false,
      reason: 'unparseable'
    })
  })
})

describe('the manifest', () => {
  it('probe returns the ADR-0028 §9 Claude column with the installed version', async () => {
    const m = await adapter.probe()
    // 2.1.292 is older than the contract's tested range (C7): flagged, every capability kept.
    expect(m).toEqual({
      ...CLAUDE_MANIFEST_DEFAULTS,
      cliVersion: '2.1.292',
      withinTestedRange: false
    })
    expect(m).toMatchObject({
      mintsSessionId: true,
      resume: true,
      fork: true,
      transcriptTruth: true,
      usage: 'history',
      toolRestriction: 'allowlist',
      toolRestrictionExact: true,
      toolCallGate: 'per-call',
      answersApprovals: true,
      externalSessions: 'all',
      receivesMessages: true,
      subagents: 'children',
      instructionInjection: 'append',
      liveness: { firstEventMs: 30_000 }
    })
    expect(isPlainData(m)).toBe(true)
  })

  it('no claude installed: cliVersion is null', async () => {
    const none = createClaudeAdapter({
      resolveCommand: async () => null,
      resolveVersion: async () => null
    })
    expect((await none.probe()).cliVersion).toBeNull()
  })

  it('the Claude adapter has every command its manifest promises in C2', () => {
    expect(typeof adapter.resume).toBe('function')
    expect(typeof adapter.fork).toBe('function')
    expect(typeof adapter.runHeadless).toBe('function')
    expect(typeof adapter.parseHeadlessOutput).toBe('function')
  })
})

describe('the fake adapter', () => {
  it('has an optional command exactly when its manifest says so', () => {
    const full = createFakeAdapter({ ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: '1' })
    const bare = createFakeAdapter(BARE_MANIFEST)
    for (const cmd of [
      'resume',
      'fork',
      'answerApproval',
      'applyToolPolicy',
      'runHeadless',
      'deliverMessage'
    ] as const) {
      expect(typeof full[cmd], cmd).toBe('function')
      expect(bare[cmd], cmd).toBeUndefined()
    }
  })

  it('emits through the context it was started with, as plain data', async () => {
    const fake = createFakeAdapter(BARE_MANIFEST)
    const seen: AdapterEvent[] = []
    await fake.start({
      emit: (e) => seen.push(e),
      dataDir: '/tmp/x',
      log: { info: () => {}, warn: () => {}, error: () => {} },
      runFile: async () => ({ stdout: '', stderr: '' })
    })
    const events: AdapterEvent[] = [
      { ref: { nativeId: 'n-1' }, at: 1, type: 'session.started', provider: fake.id, cwd: CWD },
      {
        ref: { nativeId: 'n-1' },
        at: 2,
        type: 'identity.bound',
        harnuSessionId: 'row-1',
        nativeId: 'n-1'
      },
      { ref: { harnuSessionId: 'row-1' }, at: 3, type: 'state.changed', state: 'unknown' },
      {
        ref: { harnuSessionId: 'row-1' },
        at: 4,
        type: 'turn.completed',
        usage: { scope: 'session', costUsd: 1 }
      },
      {
        ref: { harnuSessionId: 'row-1' },
        at: 5,
        type: 'session.ended',
        reason: 'natural',
        exitCode: 0
      }
    ]
    for (const e of events) fake.emit(e)
    expect(seen).toEqual(events)
    expect(isPlainData(seen)).toBe(true)
    await fake.dispose()
    expect(() => fake.emit(events[0])).toThrow('emit before start')
    expect(fake.calls.map((c) => c.command)).toEqual(['start', 'dispose'])
  })
})
