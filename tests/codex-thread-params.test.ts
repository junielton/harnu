/** T545 F5: what Harnu asks of Codex when it starts or resumes a thread. */
import { describe, expect, it } from 'vitest'
import {
  threadForkParams,
  threadName,
  threadResumeParams,
  threadStartParams,
  type ThreadRequest
} from '../src/main/providers/codex/thread-params'
import type { LaunchRequest, Posture } from '../src/shared/agent-adapter'

const req = (over: Partial<LaunchRequest> = {}): LaunchRequest => ({
  harnuSessionId: 'row-1',
  cwd: '/work/example-web',
  ...over
})

describe('thread/start', () => {
  it('without choices it names the folder and who is asked, so Codex’s own settings decide the rest', () => {
    expect(threadStartParams(req())).toEqual({
      cwd: '/work/example-web',
      approvalsReviewer: 'user'
    })
  })

  it.each([
    ['ask', 'on-request', 'workspace-write'],
    ['read-only', 'on-request', 'read-only'],
    ['bypass', 'never', 'danger-full-access']
  ] as const)('posture %s is %s in a %s sandbox', (posture, approvalPolicy, sandbox) => {
    expect(threadStartParams(req({ posture }))).toEqual({
      cwd: '/work/example-web',
      approvalsReviewer: 'user',
      approvalPolicy,
      sandbox
    })
  })

  it.each(['accept-edits', 'auto', 'plan', 'toString'] as Posture[])(
    'posture %s is refused: Codex has none',
    (posture) => {
      expect(() => threadStartParams(req({ posture }))).toThrow(
        `Codex CLI has no "${posture}" posture`
      )
    }
  )

  it('sends the model and the effort only when set', () => {
    expect(threadStartParams(req({ model: 'gpt-6-sol' }))).toEqual({
      cwd: '/work/example-web',
      approvalsReviewer: 'user',
      model: 'gpt-6-sol'
    })
    expect(threadStartParams(req({ effort: 'high' }))).toEqual({
      cwd: '/work/example-web',
      approvalsReviewer: 'user',
      config: { model_reasoning_effort: 'high' }
    })
  })
})

describe('thread/resume', () => {
  it('names the thread, takes the same choices, and asks for no history', () => {
    expect(
      threadResumeParams({ ...req({ posture: 'ask', model: 'gpt-6-sol' }), nativeId: 'thr-1' })
    ).toEqual({
      threadId: 'thr-1',
      excludeTurns: true,
      cwd: '/work/example-web',
      approvalsReviewer: 'user',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      model: 'gpt-6-sol'
    })
  })
})

describe('who is asked (stp-10)', () => {
  it.each([undefined, 'ask', 'read-only', 'bypass'] as const)(
    'is the operator on start, resume and fork, with posture %s',
    (posture) => {
      const r = req(posture ? { posture } : {})
      for (const params of [
        threadStartParams(r),
        threadResumeParams({ ...r, nativeId: 'thr-1' }),
        threadForkParams({ ...r, fromNativeId: 'thr-1' })
      ]) {
        expect(params).toMatchObject({ approvalsReviewer: 'user' })
      }
    }
  )
})

describe('the thread’s name', () => {
  it('is the first line of the first prompt that says something', () => {
    expect(threadName(req({ prompt: '\n  Add the search box  \nwith tests' }))).toBe(
      'Add the search box'
    )
  })

  it('is cut to 60 characters, never inside one', () => {
    expect(threadName(req({ prompt: 'a'.repeat(61) }))).toBe('a'.repeat(60))
    expect(threadName(req({ prompt: '🙂'.repeat(61) }))).toBe('🙂'.repeat(60))
  })

  it('is the folder’s name without a prompt', () => {
    expect(threadName(req())).toBe('example-web')
    expect(threadName(req({ prompt: ' \n ' }))).toBe('example-web')
    expect(threadName(req({ cwd: '/' }))).toBe('/')
  })
})

describe('Harnu’s instructions (task 4.3)', () => {
  const told = req({ instructions: 'You run inside Harnu.' })
  it.each([
    ['thread/start', threadStartParams(told)],
    ['thread/resume', threadResumeParams({ ...told, nativeId: 'thr-1' })],
    ['thread/fork', threadForkParams({ ...told, fromNativeId: 'thr-1' })]
  ])('go beside Codex’s own on %s, never in their place', (_, params) => {
    expect(params).toMatchObject({ developerInstructions: 'You run inside Harnu.' })
    expect(params).not.toHaveProperty('baseInstructions')
  })
  it('are left out when there are none', () => {
    expect(threadStartParams(req({ instructions: '' }))).not.toHaveProperty('developerInstructions')
  })
})

// Codex 0.180.0 forgets that a thread was read-only when a resume or a fork names this table, whole or by
// key, and the config's sandbox counts (`sandbox-table-forgets` in the contract).
describe('what a thread opened again or copied never names', () => {
  const auto = { policy: 'mine', reviewer: 'auto_review' } as const
  const mcp = { name: 'harnu', url: 'http://127.0.0.1:1/mcp', headers: {} }
  const full = { harnuSessionId: 'h', cwd: '/w', model: 'm', effort: 'high', instructions: 'i' }
  const guard = [{ hooks: [{ type: 'command' as const, command: 'true' }] }]
  const requests = ([undefined, 'ask', 'read-only', 'bypass'] as const).flatMap((posture) =>
    [undefined, auto].map((a) => ({
      ...full,
      mcp,
      registerMcp: true,
      guard,
      ...(posture ? { posture } : {}),
      ...(a ? { auto: a } : {})
    }))
  ) as unknown as ThreadRequest[]
  const names = (params: Record<string, unknown>): string[] =>
    Object.keys(params.config as object).filter((k) => k.startsWith('sandbox'))

  it('is the sandbox’s table in its config', () => {
    for (const req of requests) {
      expect(names(threadResumeParams({ ...req, nativeId: 'thr-1' }))).toEqual([])
      expect(names(threadForkParams({ ...req, fromNativeId: 'thr-1' }))).toEqual([])
    }
    expect(names(threadStartParams(requests[1]))).toEqual(['sandbox_workspace_write'])
  })
})
