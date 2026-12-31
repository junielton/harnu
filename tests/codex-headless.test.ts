/**
 * T545 F9: the command line of a headless Codex run, and what it refuses. The flags are the
 * contract: `--sandbox read-only` alone lets an `allow` rule of the operator write (seen live on
 * 0.180.0), so the rules and an automatic reviewer are switched off for the run.
 */
import { describe, expect, it, vi } from 'vitest'
import { codexHeadlessArgs, validateCodexModel } from '../src/main/providers/codex/headless-args'
import { parseCodexHeadlessOutput } from '../src/main/providers/codex/headless-output'
import { CODEX_DECLARED_FLAGS } from '../src/main/providers/codex/contract/contract'
import { isCliNotInstalled } from '../src/main/cli-not-installed'
import type { HeadlessRequest, TickPlan } from '../src/shared/agent-adapter'
import { codexProber, fakeCodexAdapter } from './helpers/codex-harness'
import { FakeCodex } from './fakes/codex-server'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '0.0.0' } }))

const req = (over: Partial<HeadlessRequest> = {}): HeadlessRequest => ({
  cwd: '/work/example-web',
  model: 'gpt-5.6-sol',
  prompt: { at: 'end', text: 'look at the PRs' },
  ...over
})
const tick = (mode: 'observe' | 'act'): TickPlan => ({
  prompt: 'look',
  model: 'gpt-5.6-sol',
  effort: 'low',
  mode,
  tools: mode === 'observe' ? ['read', 'grep', 'glob', 'skill'] : []
})

describe('codexHeadlessArgs', () => {
  it('is a read-only run that keeps nothing and that nobody but the operator can widen', () => {
    expect(codexHeadlessArgs(req({ effort: 'low' }))).toEqual([
      'exec',
      '--json',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '--ignore-rules',
      '--approvals-reviewer',
      'user',
      '--skip-git-repo-check',
      '--model',
      'gpt-5.6-sol',
      '--effort',
      'low',
      '--',
      'look at the PRs'
    ])
  })

  it('leaves the effort to Codex when there is none', () => {
    expect(codexHeadlessArgs(req())).not.toContain('--effort')
  })

  it('a prompt is never read as a flag, and one from stdin is a dash', () => {
    const dashed = codexHeadlessArgs(req({ prompt: { at: 'print', text: '--trust' } }))
    expect(dashed.slice(-2)).toEqual(['--', '--trust'])
    expect(codexHeadlessArgs(req({ prompt: { at: 'stdin' } })).slice(-2)).toEqual(['--', '-'])
  })

  it.each(['observe', 'act'] as const)('refuses an automation run (%s)', (mode) => {
    expect(() => codexHeadlessArgs(req({ tick: tick(mode) }))).toThrow(/automation/)
  })

  it('refuses raw flags, which could widen the run', () => {
    expect(() => codexHeadlessArgs(req({ flags: ['--trust'] }))).toThrow(/flags/)
  })

  it('refuses a model Codex does not take', () => {
    expect(() => codexHeadlessArgs(req({ model: '--trust' }))).toThrow(/model/)
  })

  it('every flag it uses is declared in the contract, gating headless', () => {
    const declared = new Map(CODEX_DECLARED_FLAGS.map((f) => [f.flag, f.gates ?? []]))
    const args = codexHeadlessArgs(req({ effort: 'low' }))
    const flags = args.slice(0, args.indexOf('--')).filter((a) => a.startsWith('-'))
    for (const flag of flags) expect(declared.get(flag), flag).toContain('headless')
  })
})

describe('validateCodexModel', () => {
  it.each(['gpt-5.6-sol', 'o4-mini', 'openai/gpt-oss-20b', 'gpt-oss:20b', 'Custom_Model.1'])(
    'takes %s',
    (model) => expect(validateCodexModel(model)).toEqual({ ok: true })
  )

  it.each(['haiku', 'sonnet', 'opus', 'opusplan', 'default', 'fable'])(
    'refuses the Claude Code alias %s, never maps it',
    (model) => {
      const r = validateCodexModel(model)
      expect(r).toMatchObject({ ok: false })
      expect(!r.ok && r.reason).toContain('Claude Code')
    }
  )

  it.each(['', '-m', '--trust', 'two words', 'a\nb', 'x'.repeat(200)])('refuses %j', (model) => {
    expect(validateCodexModel(model).ok).toBe(false)
  })
})

describe('the adapter', () => {
  const adapter = fakeCodexAdapter(new FakeCodex())

  it('returns the command and starts nothing', async () => {
    expect(await adapter.runHeadless!(req())).toEqual({
      command: '/b/codex',
      args: codexHeadlessArgs(req()),
      cwd: '/work/example-web',
      env: {},
      secretEnv: []
    })
  })

  it.each(['observe', 'act'] as const)('has no run for an automation (%s)', async (mode) => {
    await expect(adapter.runHeadless!(req({ tick: tick(mode) }))).rejects.toThrow(/automation/)
  })

  it('says so when Codex is not installed', async () => {
    const none = fakeCodexAdapter(new FakeCodex(), {
      prober: { ...codexProber(), resolveCommand: async () => null }
    })
    const err = await none.runHeadless!(req()).catch((e: unknown) => e)
    expect(isCliNotInstalled(err)).toBe(true)
    expect(String(err)).toContain('npm install -g @openai/codex')
  })

  it('validates a model and reads its own runs', () => {
    expect(adapter.validateModel!('haiku').ok).toBe(false)
    expect(adapter.validateModel!('gpt-5.6-sol')).toEqual({ ok: true })
    for (const out of ['', '{"type":"turn.started"}\n{"type":"turn.completed"}\n'])
      expect(adapter.parseHeadlessOutput!(out)).toEqual(parseCodexHeadlessOutput(out))
  })
})
