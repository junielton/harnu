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
  it('says that create_session made it, as for a Claude session', () => {
    const made = { sessionId: SYN, synthetic: true, provider: 'codex' }
    expect(resolveSpawnSpec(row({ ...made, agentControlled: true }), SYN).agentControlled).toBe(
      true
    )
    expect(resolveSpawnSpec(row(made), SYN)).not.toHaveProperty('agentControlled')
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

describe('a new session of another client, opened again (T545 F5)', () => {
  const SYN = 'synthetic-0b8f2c4e'
  const ended = (over: Partial<Session> = {}): Session =>
    row({
      sessionId: SYN,
      synthetic: true,
      provider: 'codex',
      launched: true,
      boundNativeId: 'thr-1',
      idFromClient: true,
      bootOverride: { effort: 'high', permissionMode: 'bypass', prePrompt: 'migrate the database' },
      ...over
    })

  it('resumes the session its client named, under the same posture, and never sends the first prompt again', () => {
    expect(resolveSpawnSpec(ended(), SYN)).toEqual({
      kind: 'shell',
      agent: { provider: 'codex', effort: 'high', posture: 'bypass', resumeNativeId: 'thr-1' }
    })
  })
  it('one that ran and never got an id starts as new, without the prompt: it may have run', () => {
    const { agent } = resolveSpawnSpec(
      ended({ boundNativeId: undefined, idFromClient: undefined }),
      SYN
    )
    expect(agent).toEqual({ provider: 'codex', effort: 'high', posture: 'bypass' })
  })
  it('one whose terminal never started still has its prompt to send', () => {
    const { agent } = resolveSpawnSpec(
      ended({ boundNativeId: undefined, idFromClient: undefined, launched: undefined }),
      SYN
    )
    expect(agent).toMatchObject({ prompt: 'migrate the database' })
    expect(agent).not.toHaveProperty('resumeNativeId')
  })
  it('one bound to its session whose terminal never opened resumes it, with the prompt still to send', () => {
    const { agent } = resolveSpawnSpec(ended({ launched: undefined }), SYN)
    expect(agent).toMatchObject({ resumeNativeId: 'thr-1', prompt: 'migrate the database' })
  })
  it('a client that takes the id Harnu chose starts as before: the id may name no session yet', () => {
    const { agent } = resolveSpawnSpec(ended({ provider: 'copilot', idFromClient: false }), SYN)
    expect(agent).toMatchObject({ provider: 'copilot', prompt: 'migrate the database' })
    expect(agent).not.toHaveProperty('resumeNativeId')
  })
})

describe('a listed session of another client (T545 F5)', () => {
  const T1 = '0b8f2c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f'
  it('opens the conversation its terminal went on with, while that one has no row', () => {
    const moved = row({ sessionId: T1, provider: 'codex', boundNativeId: 'T2', idFromClient: true })
    expect(resolveSpawnSpec(moved, T1)).toEqual({
      kind: 'shell',
      agent: { provider: 'codex', resumeNativeId: 'T2' }
    })
  })
  it('else its own', () => {
    const own = resolveSpawnSpec(row({ sessionId: T1, provider: 'codex' }), T1)
    expect(own.agent).toEqual({ provider: 'codex', resumeNativeId: T1 })
  })
})

describe('a fork of another client’s session (T545 F5)', () => {
  const fork = { synthetic: true, provider: 'codex', forkSourceId: 'src-1' } as const
  it('is made from its source, by its client', () => {
    expect(resolveSpawnSpec(row({ ...fork, spawnedBy: 'operator' }), ID)).toEqual({
      kind: 'shell',
      agent: { provider: 'codex', forkFromNativeId: 'src-1' },
      spawnedBy: 'operator'
    })
  })
  it('opened again it goes on; it is not made a second time', () => {
    const made = row({ ...fork, boundNativeId: 'copy-1', idFromClient: true, launched: true })
    expect(resolveSpawnSpec(made, ID).agent).toEqual({
      provider: 'codex',
      resumeNativeId: 'copy-1'
    })
  })
  it('of the default client is as it was', () => {
    expect(resolveSpawnSpec(row({ synthetic: true, forkSourceId: 'src-1' }), ID)).toMatchObject({
      kind: 'claude-fork',
      claudeSessionId: 'src-1'
    })
  })
})
