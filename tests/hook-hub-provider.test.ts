/**
 * T545 D1: a hook from the provider route reaches the task-state hub under the session's address
 * and is folded by that provider's adapter, with the real registry and the experimental flag on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))

import { handleBridgeEvent } from '../src/main/hook-bridge'
import {
  getTaskState,
  getTaskStates,
  moveTaskState,
  pruneTaskState,
  resetHubForTests,
  taskStatesOfLive
} from '../src/main/detect/task-state-hub'
import { releaseAdapterBinding, routeAdapterEvent } from '../src/main/adapter-router'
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
  it('permissionRequest then agentStop: needs-input, then idle, for the address and the row', async () => {
    await loadExperimentalClients(async () => ['copilot'], {})
    const ev = { sessionId: `copilot:${ID}`, provider: 'copilot', nativeId: ID, ts: 1 }
    handleBridgeEvent({ ...ev, event: 'permissionRequest' }, () => null)
    expect(getTaskState(`copilot:${ID}`)).toBe('needs-input')
    // The row Harnu resumed (or listed) is keyed by the bare native id (review of #528).
    expect(getTaskState(ID)).toBe('needs-input')
    handleBridgeEvent({ ...ev, event: 'agentStop', ts: 2 }, () => null)
    expect(getTaskState(`copilot:${ID}`)).toBe('idle')
  })
})

/** A window that records what the renderer receives. */
function fakeWindow(): { sent: Array<Record<string, unknown>>; get: () => never } {
  const sent: Array<Record<string, unknown>> = []
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, payload: Record<string, unknown>) => {
        if (channel === 'claude:hook') sent.push(payload)
      }
    }
  }
  return { sent, get: () => win as never }
}

describe('from the hook to the row (review of #528)', () => {
  const ROW = `synthetic-${ID}`
  const hook = { sessionId: `copilot:${ID}`, provider: 'copilot', nativeId: ID }

  const bindRow = (): void => {
    routeAdapterEvent('copilot', {
      ref: { harnuSessionId: ROW, nativeId: ID },
      at: 0,
      type: 'identity.bound',
      harnuSessionId: ROW,
      nativeId: ID
    })
  }

  it('names the row the sidebar and the PTY know: the launch id, then the native id', async () => {
    await loadExperimentalClients(async () => ['copilot'], {})
    bindRow()
    const w = fakeWindow()
    handleBridgeEvent({ ...hook, event: 'permissionRequest', ts: 1 }, w.get)
    expect(w.sent.at(-1)).toMatchObject({ sessionId: ROW, taskState: 'needs-input' })
    expect([...getTaskStates()]).toEqual([[ROW, 'needs-input']])
    expect(getTaskState(`copilot:${ID}`)).toBe('needs-input')

    // `pty:rekey`: the row reached its transcript, and its binding is spent.
    moveTaskState(ROW, ID)
    releaseAdapterBinding(ROW)
    expect(getTaskState(ID)).toBe('needs-input')
    expect(getTaskState(`copilot:${ID}`)).toBe('needs-input')
    handleBridgeEvent({ ...hook, event: 'agentStop', ts: 2 }, w.get)
    expect(w.sent.at(-1)).toMatchObject({ sessionId: ID, taskState: 'idle' })
    expect([...getTaskStates()]).toEqual([[ID, 'idle']])
  })

  it('gives a live row its state under both its key and its address, and none once it is gone', async () => {
    await loadExperimentalClients(async () => ['copilot'], {})
    bindRow()
    handleBridgeEvent({ ...hook, event: 'permissionRequest', ts: 1 }, () => null)
    expect(taskStatesOfLive(new Set([ROW]))).toEqual({
      [ROW]: 'needs-input',
      [`copilot:${ID}`]: 'needs-input'
    })
    expect(taskStatesOfLive(new Set())).toEqual({})
    pruneTaskState(ROW)
    expect(getTaskState(`copilot:${ID}`)).toBeUndefined()
    expect(getTaskStates().size).toBe(0)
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
