/** T545 F5: what Harnu asks of Codex when it starts or resumes a thread. */
import { describe, expect, it } from 'vitest'
import {
  threadForkParams,
  threadName,
  threadResumeParams,
  threadStartParams
} from '../src/main/providers/codex/thread-params'
import type { LaunchRequest, Posture } from '../src/shared/agent-adapter'

const req = (over: Partial<LaunchRequest> = {}): LaunchRequest => ({
  harnuSessionId: 'row-1',
  cwd: '/work/example-web',
  ...over
})

describe('thread/start', () => {
  it('without choices it names the folder only, so Codex’s own settings decide', () => {
    expect(threadStartParams(req())).toEqual({ cwd: '/work/example-web' })
  })

  it.each([
    ['ask', 'on-request', 'workspace-write'],
    ['read-only', 'on-request', 'read-only'],
    ['bypass', 'never', 'danger-full-access']
  ] as const)('posture %s is %s in a %s sandbox', (posture, approvalPolicy, sandbox) => {
    expect(threadStartParams(req({ posture }))).toEqual({
      cwd: '/work/example-web',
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
      model: 'gpt-6-sol'
    })
    expect(threadStartParams(req({ effort: 'high' }))).toEqual({
      cwd: '/work/example-web',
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
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      model: 'gpt-6-sol'
    })
  })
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
    expect(threadStartParams(req({ instructions: '' }))).toEqual({ cwd: '/work/example-web' })
  })
})
