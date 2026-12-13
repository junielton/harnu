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
import { realTmpdir } from './helpers/tmp'
import { mkdtempSync, mkdirSync, writeFileSync, promises as fsPromises } from 'node:fs'
import { dirname, join } from 'node:path'

const ID = '0b9d2f64-6c1e-4a52-9d0e-3f6a8c1b7e21'
const ID2 = '5e1c7a90-2b4d-4f13-8a6e-9c0d1b2e3f45'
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

  it('fork with a minted id: --session-id after --fork-session, and the id comes back (C4)', async () => {
    const r = await adapter.fork!({ ...REQ, fromNativeId: ID, nativeId: ID2 })
    expect(r.spec.args).toEqual(['--resume', ID, '--fork-session', '--session-id', ID2])
    expect(r.nativeId).toBe(ID2)
    expect(() =>
      claudeSessionArgs({ kind: 'fork', fromNativeId: ID, nativeId: 'not-a-uuid' })
    ).toThrow('Invalid claudeSessionId')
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
      answersApprovals: false,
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

  it('leaves the approval and tool-policy commands unrouted on purpose', () => {
    // Harnu never answers Claude's permission prompts (T545 stp-18), so the manifest says so; the
    // tool gate stays per call for the orchestrator guard. Adding a command here means routing it:
    // update the file header of `providers/claude/adapter.ts` with it.
    expect(CLAUDE_MANIFEST_DEFAULTS.answersApprovals).toBe(false)
    expect(CLAUDE_MANIFEST_DEFAULTS.toolCallGate).toBe('per-call')
    expect(adapter.answerApproval).toBeUndefined()
    expect(adapter.applyToolPolicy).toBeUndefined()
  })

  it('delivers a message through the peer socket (T545 D7)', () => {
    expect(CLAUDE_MANIFEST_DEFAULTS.receivesMessages).toBe(true)
    expect(typeof adapter.deliverMessage).toBe('function')
  })
})

describe('the fake adapter', () => {
  it('has an optional command exactly when its manifest says so', () => {
    // Every capability on, `answersApprovals` included (Claude's own manifest has it off, stp-18).
    const full = createFakeAdapter({
      ...CLAUDE_MANIFEST_DEFAULTS,
      answersApprovals: true,
      cliVersion: '1'
    })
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

describe('the Claude adapter announces the identity it minted (C4, ADR-0028 §2)', () => {
  const ctxFor = (seen: AdapterEvent[]) => ({
    emit: (e: AdapterEvent) => seen.push(e),
    dataDir: '/tmp/x',
    log: { info: () => {}, warn: () => {}, error: () => {} },
    runFile: async () => ({ stdout: '', stderr: '' })
  })
  const fresh = () =>
    createClaudeAdapter({
      resolveCommand: async () => '/usr/bin/claude',
      resolveVersion: async () => null
    })

  it('launch, resume and fork each emit session.started then identity.bound', async () => {
    const a = fresh()
    const seen: AdapterEvent[] = []
    await a.start(ctxFor(seen))
    await a.launch({ ...REQ, nativeId: ID })
    await a.resume!({ ...REQ, harnuSessionId: 'row-2', nativeId: ID })
    await a.fork!({ ...REQ, harnuSessionId: 'row-3', fromNativeId: ID, nativeId: ID2 })
    expect(seen.map((e) => [e.type, e.ref.harnuSessionId, e.ref.nativeId])).toEqual([
      ['session.started', 'row-1', ID],
      ['identity.bound', 'row-1', ID],
      ['session.started', 'row-2', ID],
      ['identity.bound', 'row-2', ID],
      ['session.started', 'row-3', ID2],
      ['identity.bound', 'row-3', ID2]
    ])
    expect(isPlainData(seen)).toBe(true)
  })

  it('announces nothing without a known id, before start, or after dispose', async () => {
    const a = fresh()
    const seen: AdapterEvent[] = []
    await a.launch({ ...REQ, nativeId: ID })
    await a.start(ctxFor(seen))
    await a.launch(REQ)
    await a.fork!({ ...REQ, fromNativeId: ID })
    await a.dispose()
    await a.launch({ ...REQ, nativeId: ID })
    expect(seen).toEqual([])
  })

  it('reads hooks: foldHook runs the task-state fold, forgetHook drops its memory', () => {
    const a = fresh()
    const evs = a.foldHook({ sessionId: ID, event: 'UserPromptSubmit', ts: 7 })
    expect(evs).toEqual([{ ref: { nativeId: ID }, at: 7, type: 'state.changed', state: 'working' }])
    a.forgetHook(ID)
  })
})

describe('sessionExists answers from the transcripts on disk (C6)', () => {
  function at(root: string): ReturnType<typeof createClaudeAdapter> {
    return createClaudeAdapter({
      resolveCommand: async () => '/usr/bin/claude',
      resolveVersion: async () => null,
      probeStore: { read: async () => null, write: async () => {} },
      projectsRoot: () => root
    })
  }

  function rootWith(rel: string[]): string {
    const root = mkdtempSync(join(realTmpdir(), 'claude-adapter-projects-'))
    for (const r of rel) {
      mkdirSync(dirname(join(root, r)), { recursive: true })
      writeFileSync(join(root, r), '{}\n', 'utf8')
    }
    return root
  }

  it('true with a transcript at any depth, false without', async () => {
    const a = at(rootWith([`-work-example-web/${ID}.jsonl`]))
    expect(await a.sessionExists!({ nativeId: ID })).toBe(true)
    expect(await a.sessionExists!({ nativeId: ID2 })).toBe(false)
    const nested = at(rootWith([`x/y/${ID2}.jsonl`]))
    expect(await nested.sessionExists!({ harnuSessionId: 'r', nativeId: ID2 })).toBe(true)
  })

  it('falls back to the row id when the ref has no native id', async () => {
    const a = at(rootWith([`p/${ID}.jsonl`]))
    expect(await a.sessionExists!({ harnuSessionId: ID })).toBe(true)
  })

  it("'unknown' when the root cannot be read", async () => {
    const a = at(join(realTmpdir(), 'claude-adapter-no-such-root', 'nested'))
    expect(await a.sessionExists!({ nativeId: ID })).toBe('unknown')
  })

  it('concurrent calls share one scan, a later call scans again', async () => {
    const root = rootWith([`p/${ID}.jsonl`])
    const a = at(root)
    const spy = vi.spyOn(fsPromises, 'readdir')
    try {
      const answers = await Promise.all([
        a.sessionExists!({ nativeId: ID }),
        a.sessionExists!({ nativeId: ID2 }),
        a.sessionExists!({ nativeId: ID })
      ])
      expect(answers).toEqual([true, false, true])
      expect(spy).toHaveBeenCalledTimes(1)
      writeFileSync(join(root, 'p', `${ID2}.jsonl`), '{}\n', 'utf8')
      expect(await a.sessionExists!({ nativeId: ID2 })).toBe(true)
      expect(spy).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
  })
})
