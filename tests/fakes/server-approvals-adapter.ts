/**
 * A fake server-shaped client for tests (T545 F2, ADR-0028 §3): it asks for approvals over its own
 * connection (`approval.requested`) and takes the answer back through `answerApproval`, so it has no
 * hook gate. It records every answer it was given and returns the outcome a test scripts. It never
 * launches or spawns anything.
 */
import { vi, type Mock } from 'vitest'
import type { AgentAdapter, CapabilityManifest } from '../../src/shared/agent-adapter'
import { COPILOT_MANIFEST_DEFAULTS } from '../../src/main/providers/copilot/adapter'

export const SERVER_PROVIDER_ID = 'fake-server'

export const SERVER_MANIFEST_DEFAULTS: Omit<CapabilityManifest, 'cliVersion'> = {
  ...COPILOT_MANIFEST_DEFAULTS,
  provider: SERVER_PROVIDER_ID,
  answersApprovals: true,
  toolCallGate: 'none',
  mintsSessionId: false
}

type AnswerApproval = NonNullable<AgentAdapter['answerApproval']>
type Outcome = Awaited<ReturnType<AnswerApproval>>

export interface ServerApprovalsAdapter extends AgentAdapter {
  answerApproval: Mock<AnswerApproval>
  /** Every answer given: `[ref, requestId, answer, message]`. */
  readonly calls: Array<Parameters<AnswerApproval>>
  setOutcome(outcome: Outcome): void
}

export function createServerApprovalsAdapter(): ServerApprovalsAdapter {
  const calls: ServerApprovalsAdapter['calls'] = []
  let outcome: Outcome = 'allowed'
  return {
    id: SERVER_PROVIDER_ID,
    displayName: 'Fake server client',
    calls,
    setOutcome(o) {
      outcome = o
    },
    answerApproval: vi.fn<AnswerApproval>(async (ref, requestId, answer, message) => {
      calls.push([ref, requestId, answer, message])
      return outcome
    }),
    async probe() {
      return { ...structuredClone(SERVER_MANIFEST_DEFAULTS), cliVersion: '1.0.0' }
    },
    start: async () => undefined,
    dispose: async () => undefined,
    async launch() {
      throw new Error('fake: no launch')
    },
    release: async () => undefined
  }
}
