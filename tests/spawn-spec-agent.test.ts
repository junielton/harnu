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
