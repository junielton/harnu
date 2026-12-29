import { describe, expect, it } from 'vitest'
import { resolveSpawnSpec } from '../src/renderer/src/components/spawn-spec'
import type { Session } from '../src/renderer/src/stores/sessions'

const ID = '0b8f2c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
function row(over: Partial<Session> = {}): Session {
  return {
    sessionId: ID,
    fullPath: '',
    fileMtime: 0,
    firstPrompt: '',
    summary: '',
    messageCount: 0,
    created: '',
    modified: '',
    gitBranch: '',
    projectPath: '/w/example-web',
    isSidechain: false,
    resumable: true,
    ...over
  } as Session
}

describe('resolveSpawnSpec for another client (T545 D2)', () => {
  it("a real row of another client resumes through that client's adapter, never claude --resume", () => {
    expect(resolveSpawnSpec(row({ provider: 'copilot' }), ID)).toEqual({
      kind: 'shell',
      agent: { provider: 'copilot', resumeNativeId: ID }
    })
  })
  it('keeps the recorded spawn origin', () => {
    expect(resolveSpawnSpec(row({ provider: 'copilot', spawnedBy: 'agent' }), ID)).toMatchObject({
      spawnedBy: 'agent'
    })
  })
  it('a default-client row is unchanged', () => {
    expect(resolveSpawnSpec(row({ provider: 'claude' }), ID).kind).toBe('claude-resume')
    expect(resolveSpawnSpec(row(), ID).kind).toBe('claude-resume')
  })
})

describe('resolveSpawnSpec for a new session of another client (T545 D3)', () => {
  const SYN = 'synthetic-0b8f2c4e'
  it('launches through the adapter with the model, effort and first prompt of its boot override', () => {
    expect(
      resolveSpawnSpec(
        row({
          sessionId: SYN,
          synthetic: true,
          provider: 'copilot',
          bootOverride: { model: 'gpt-5', effort: 'high', prePrompt: 'say hi' }
        }),
        SYN
      )
    ).toEqual({
      kind: 'shell',
      agent: { provider: 'copilot', model: 'gpt-5', effort: 'high', prompt: 'say hi' }
    })
  })
  it('the dialog posture rides along as a posture; a Claude-only mode does not (T545 D4)', () => {
    const spec = (permissionMode: string) =>
      resolveSpawnSpec(
        row({
          sessionId: SYN,
          synthetic: true,
          provider: 'copilot',
          bootOverride: { permissionMode }
        }),
        SYN
      )
    expect(spec('plan')).toEqual({ kind: 'shell', agent: { provider: 'copilot', posture: 'plan' } })
    expect(spec('bypassPermissions')).toEqual({ kind: 'shell', agent: { provider: 'copilot' } })
  })
  it("carries the New session dialog's one-shot launch options as a plain object (T545 D5)", () => {
    const options = { addDirs: ['/x'], posture: 'plan' }
    const spec = resolveSpawnSpec(
      row({ sessionId: SYN, synthetic: true, provider: 'copilot', clientOptions: options }),
      SYN
    )
    expect(spec).toEqual({ kind: 'shell', agent: { provider: 'copilot', options } })
    expect(spec.agent?.options).not.toBe(options)
  })
  it('a bare new session carries only its provider', () => {
    expect(
      resolveSpawnSpec(row({ sessionId: SYN, synthetic: true, provider: 'copilot' }), SYN)
    ).toEqual({ kind: 'shell', agent: { provider: 'copilot' } })
  })
  it('a Claude synthetic still launches claude', () => {
    expect(resolveSpawnSpec(row({ sessionId: SYN, synthetic: true }), SYN).kind).toBe('claude-new')
    expect(
      resolveSpawnSpec(row({ sessionId: SYN, synthetic: true, provider: 'claude' }), SYN).kind
    ).toBe('claude-new')
  })
})

describe('a new session whose client named it, opened again (T545 F5)', () => {
  const SYN = 'synthetic-0b8f2c4e'
  const ended = (over: Partial<Session> = {}): Session =>
    row({
      sessionId: SYN,
      synthetic: true,
      provider: 'codex',
      boundNativeId: 'thr-1',
      bootOverride: { effort: 'high', permissionMode: 'bypass', prePrompt: 'migrate the database' },
      ...over
    })

  it('resumes that session under the same posture, and never sends the first prompt again', () => {
    expect(resolveSpawnSpec(ended(), SYN, { returnsOwnId: true })).toEqual({
      kind: 'shell',
      agent: { provider: 'codex', effort: 'high', posture: 'bypass', resumeNativeId: 'thr-1' }
    })
  })
  it('one that never got its id starts as new', () => {
    const agent = resolveSpawnSpec(ended({ boundNativeId: undefined }), SYN, {
      returnsOwnId: true
    }).agent
    expect(agent).toMatchObject({ prompt: 'migrate the database' })
    expect(agent).not.toHaveProperty('resumeNativeId')
  })
  it('a client that takes the id Harnu chose starts as before: the id may name no session yet', () => {
    const agent = resolveSpawnSpec(ended({ provider: 'copilot' }), SYN).agent
    expect(agent).toMatchObject({ provider: 'copilot', prompt: 'migrate the database' })
    expect(agent).not.toHaveProperty('resumeNativeId')
  })
})
