/**
 * T545 F5, task 3.4: the connection refuses an answer (`stale`) while its row still stands. The operator
 * must be told that nothing was allowed.
 */
import { describe, expect, it } from 'vitest'
import { createSessionApprovals } from '../src/main/providers/codex/session-approvals'
import type { CodexAnswerSent } from '../src/main/providers/codex/rpc-client'
import type { AdapterEvent } from '../src/shared/agent-adapter'

async function oneRow(respond: () => CodexAnswerSent) {
  const events: AdapterEvent[] = []
  const asking: boolean[] = []
  const approvals = createSessionApprovals({
    own: () => ({ threadId: 'thr-1', ref: { harnuSessionId: 'row-1', nativeId: 'thr-1' } }),
    cwd: '/work/example-web',
    parentOf: async () => null,
    respond,
    emit: (e) => events.push(...e),
    asking: (on) => asking.push(on),
    now: () => 1
  })
  await approvals.asked({
    id: 0,
    token: 1,
    method: 'item/commandExecution/requestApproval',
    params: { threadId: 'thr-1', turnId: 't1', command: 'ls', cwd: '/work/example-web' }
  })
  expect(events).toHaveLength(1)
  return { approvals, asking }
}

describe('an answer the connection did not send', () => {
  it.each(['allow-once', 'deny'] as const)(
    '%s is told as expired, and the wait is over',
    async (a) => {
      const { approvals, asking } = await oneRow(() => 'stale')
      expect(approvals.answer('1', a)).toBe('expired')
      expect(asking).toEqual([true, false])
    }
  )

  it('one that was sent is told as what it was', async () => {
    const { approvals } = await oneRow(() => 'sent')
    expect(approvals.answer('1', 'allow-once')).toBe('allowed')
  })
})
