/**
 * T545 D1: a hook from the provider route reaches the task-state hub under the session's address
 * and is folded by that provider's adapter, with the real registry and the experimental flag on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))

import { handleBridgeEvent } from '../src/main/hook-bridge'
import { getTaskState, resetHubForTests } from '../src/main/detect/task-state-hub'
import { resetAdaptersForTests } from '../src/main/adapter-registry'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

afterEach(() => {
  resetHubForTests()
  resetExperimentalClientsForTests()
  resetAdaptersForTests()
})

describe('a provider-route hook in the hub', () => {
  it('permissionRequest then agentStop: needs-input, then idle, under copilot:<id>', async () => {
    await loadExperimentalClients(async () => ['copilot'], {})
    const ev = { sessionId: `copilot:${ID}`, provider: 'copilot', nativeId: ID, ts: 1 }
    handleBridgeEvent({ ...ev, event: 'permissionRequest' }, () => null)
    expect(getTaskState(`copilot:${ID}`)).toBe('needs-input')
    expect(getTaskState(ID)).toBeUndefined()
    handleBridgeEvent({ ...ev, event: 'agentStop', ts: 2 }, () => null)
    expect(getTaskState(`copilot:${ID}`)).toBe('idle')
  })
})

describe('a Claude turn that fails', () => {
  it('tells the renderer why, and when the limit resets', () => {
    const sent: unknown[] = []
    const win = {
      isDestroyed: () => false,
      webContents: { send: (_: string, p: unknown) => sent.push(p) }
    }
    handleBridgeEvent(
      { sessionId: ID, event: 'StopFailure', ts: 5, failureReason: 'rate_limit', resetsAt: 99 },
      () => win as never
    )
    expect(sent).toEqual([
      expect.objectContaining({
        sessionId: ID,
        taskState: 'failed',
        failureReason: 'rate_limit',
        resetsAt: 99
      })
    ])
  })
})
