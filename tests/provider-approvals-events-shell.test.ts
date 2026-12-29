/**
 * T545 F2: the shell feeds event rows from the router and answers them through the adapter. The real
 * router and registry with a fake server-shaped client: its `approval.requested` opens a Needs you
 * row, the operator's click reaches its `answerApproval`, and the row leaves when the client settles
 * the request or the session ends. Nothing else ever calls the adapter.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => handlers.set(ch, fn),
    removeHandler: (ch: string) => handlers.delete(ch)
  }
}))

import type { AdapterEvent, AgentAdapter, CapabilityManifest } from '../src/shared/agent-adapter'
import {
  adapterFor,
  probeManifest,
  registerFactoryForTests,
  resetAdaptersForTests
} from '../src/main/adapter-registry'
import {
  releaseAdapterBinding,
  resetAdapterRouterForTests,
  routeAdapterEvent
} from '../src/main/adapter-router'
import {
  askOperator,
  closeProviderApprovals,
  registerProviderApprovals
} from '../src/main/provider-approvals'
import {
  createServerApprovalsAdapter,
  SERVER_MANIFEST_DEFAULTS,
  SERVER_PROVIDER_ID as P,
  type ServerApprovalsAdapter
} from './fakes/server-approvals-adapter'

let sent: Array<{ ch: string; payload: Record<string, unknown> }> = []
const win = {
  isDestroyed: () => false,
  webContents: {
    send: (ch: string, payload: Record<string, unknown>) => sent.push({ ch, payload })
  }
}
const on = (ch: string): Array<Record<string, unknown>> =>
  sent.filter((e) => e.ch === ch).map((e) => e.payload)
const pending = (): Array<Record<string, unknown>> => on('hook:approval:pending')
const resolved = (): Array<Record<string, unknown>> => on('hook:approval:resolved')
const respond = (payload: unknown): unknown => handlers.get('hook:respond')!({}, payload)
const listed = (): unknown[] => handlers.get('hook:approvals:list')!({}) as unknown[]

const bind = (row: string, nativeId: string): void => {
  routeAdapterEvent(P, {
    ref: { harnuSessionId: row, nativeId },
    at: 1,
    type: 'identity.bound',
    harnuSessionId: row,
    nativeId
  })
}
const requested = (row: string, nativeId: string, requestId: string): AdapterEvent => ({
  ref: { harnuSessionId: row, nativeId },
  at: 2,
  type: 'approval.requested',
  requestId,
  tool: 'shell',
  input: { command: 'ls' },
  options: ['allow-once', 'deny']
})
const settled = (
  nativeId: string,
  requestId: string,
  by: 'provider-ui' | 'cancelled'
): AdapterEvent => ({ ref: { nativeId }, at: 3, type: 'approval.resolved', requestId, by })

let undo: Array<() => void> = []
let fake: ServerApprovalsAdapter

beforeEach(async () => {
  resetAdapterRouterForTests()
  handlers.clear()
  sent = []
  undo = [
    registerFactoryForTests(P, {
      make: () => createServerApprovalsAdapter(),
      defaults: SERVER_MANIFEST_DEFAULTS
    })
  ]
  await probeManifest(P)
  fake = adapterFor(P) as ServerApprovalsAdapter
  registerProviderApprovals(() => win as never)
})

afterEach(() => {
  closeProviderApprovals()
  for (const f of undo.reverse()) f()
  resetAdapterRouterForTests()
})

describe('event rows from the router', () => {
  it('a fake client’s request shows a row and Allow reaches answerApproval with allow-once', async () => {
    bind('row-1', 't-1')
    routeAdapterEvent(P, requested('row-1', 't-1', '7'))
    expect(pending()).toHaveLength(1)
    // The window gets the row its sidebar shows, not the address (review of #528).
    expect(pending()[0]).toMatchObject({ sessionId: 'row-1', deadlineMs: null })
    const { requestId } = pending()[0]
    expect(await respond({ requestId, decision: 'allow' })).toEqual({ ok: true })
    expect(fake.calls).toEqual([
      [{ harnuSessionId: 'row-1', nativeId: 't-1' }, '7', 'allow-once', undefined]
    ])
  })

  it('answered in the client removes the row; a late answer is already-settled and no error', async () => {
    bind('row-1', 't-1')
    routeAdapterEvent(P, requested('row-1', 't-1', '7'))
    const first = pending()[0].requestId
    routeAdapterEvent(P, settled('t-1', '7', 'provider-ui'))
    expect(resolved()).toEqual([{ requestId: first, by: 'provider-ui' }])
    expect(listed()).toEqual([])
    expect(await respond({ requestId: first, decision: 'allow' })).toEqual({
      ok: false,
      reason: 'closed'
    })
    expect(fake.calls).toEqual([])

    fake.setOutcome('already-settled')
    routeAdapterEvent(P, requested('row-1', 't-1', '8'))
    const second = pending()[1].requestId
    expect(await respond({ requestId: second, decision: 'allow' })).toEqual({
      ok: false,
      reason: 'answered-in-client'
    })
  })

  it('session.ended or cancelled clears every row of that session', () => {
    bind('row-1', 't-1')
    bind('row-2', 't-2')
    routeAdapterEvent(P, requested('row-1', 't-1', '1'))
    routeAdapterEvent(P, requested('row-1', 't-1', '2'))
    routeAdapterEvent(P, requested('row-2', 't-2', '3'))
    const [a, b, c] = pending().map((w) => w.requestId)
    routeAdapterEvent(P, {
      ref: { harnuSessionId: 'row-1' },
      at: 4,
      type: 'session.ended',
      reason: 'natural'
    })
    expect(resolved()).toEqual([
      { requestId: a, by: 'cancelled' },
      { requestId: b, by: 'cancelled' }
    ])
    expect(listed()).toEqual([expect.objectContaining({ requestId: c })])
    routeAdapterEvent(P, settled('t-2', '3', 'cancelled'))
    expect(resolved().at(-1)).toEqual({ requestId: c, by: 'cancelled' })
    expect(listed()).toEqual([])
    expect(fake.calls).toEqual([])
  })

  /** The PTY host's own end: it names only the row (`pty.ts`). */
  const end = (row: string): void => {
    routeAdapterEvent(P, {
      ref: { harnuSessionId: row },
      at: 9,
      type: 'session.ended',
      reason: 'natural'
    })
  }
  const nativeOnly = (nativeId: string, requestId: string): AdapterEvent => ({
    ...requested('unused', nativeId, requestId),
    ref: { nativeId }
  })
  /** Every row is gone, and an Allow on it reaches nobody. */
  const expectClosed = async (ids: unknown[]): Promise<void> => {
    expect(listed()).toEqual([])
    for (const requestId of ids)
      expect(await respond({ requestId, decision: 'allow' })).toEqual({
        ok: false,
        reason: 'closed'
      })
    expect(fake.calls).toEqual([])
  }

  it('the end clears the rows after a re-key released the binding', async () => {
    bind('row-1', 't-1')
    routeAdapterEvent(P, nativeOnly('t-1', '1'))
    releaseAdapterBinding('row-1') // what `pty:rekey` does
    routeAdapterEvent(P, nativeOnly('t-1', '2'))
    expect(listed()).toHaveLength(2)
    end('row-1')
    await expectClosed(pending().map((w) => w.requestId))
  })

  it('a cancel that names only the row clears its request after a re-key', async () => {
    bind('row-1', 't-1')
    routeAdapterEvent(P, nativeOnly('t-1', '1'))
    releaseAdapterBinding('row-1')
    routeAdapterEvent(P, {
      ref: { harnuSessionId: 'row-1' },
      at: 3,
      type: 'approval.resolved',
      requestId: '1',
      by: 'cancelled'
    })
    await expectClosed([pending()[0].requestId])
  })

  it('the end of another session after a re-key leaves the row', () => {
    bind('row-1', 't-1')
    bind('row-2', 't-2')
    routeAdapterEvent(P, nativeOnly('t-1', '1'))
    releaseAdapterBinding('row-1')
    releaseAdapterBinding('row-2')
    end('row-2')
    expect(listed()).toHaveLength(1)
  })

  it('each re-keyed session ends its own rows, whichever was bound last', () => {
    for (const n of ['1', '2', '3']) {
      bind(`row-${n}`, `t-${n}`)
      routeAdapterEvent(P, nativeOnly(`t-${n}`, n))
      releaseAdapterBinding(`row-${n}`)
    }
    const open = (): unknown[] => (listed() as Array<{ sessionId: string }>).map((w) => w.sessionId)
    end('row-1')
    expect(open()).toEqual(['t-2', 't-3'])
    end('row-2')
    expect(open()).toEqual(['t-3'])
    end('row-3')
    expect(open()).toEqual([])
  })

  it('keeps the bound address of the last 4096 rows', () => {
    for (const n of ['1', '2']) {
      bind(`row-${n}`, `t-${n}`)
      routeAdapterEvent(P, nativeOnly(`t-${n}`, n))
      releaseAdapterBinding(`row-${n}`)
    }
    for (let i = 0; i < 4095; i++) {
      bind(`filler-${i}`, `f-${i}`)
      releaseAdapterBinding(`filler-${i}`)
    }
    end('row-1') // the 4097th newest: forgotten
    expect(listed()).toHaveLength(2)
    end('row-2') // the 4096th newest: kept
    expect(listed()).toEqual([expect.objectContaining({ sessionId: 't-1' })])
  })

  it('an event that names its native id never reads the row map', () => {
    // A row whose id equals another session's address, bound elsewhere.
    bind('fake-server:t-1', 't-2')
    routeAdapterEvent(P, nativeOnly('t-1', '1'))
    expect(listed()).toEqual([expect.objectContaining({ sessionId: 't-1' })])
    routeAdapterEvent(P, settled('t-1', '1', 'provider-ui'))
    expect(listed()).toEqual([])
  })

  it('a row bound to another session drops the old session’s rows; the same bind again drops none', async () => {
    bind('row-1', 't-1')
    routeAdapterEvent(P, nativeOnly('t-1', '1'))
    bind('row-1', 't-1')
    expect(listed()).toHaveLength(1)
    bind('row-1', 't-2')
    await expectClosed([pending()[0].requestId])
  })

  it('a held hook call waits out its own window when its re-keyed session ends or is rebound', async () => {
    undo.push(
      registerFactoryForTests(P, {
        make: () => createServerApprovalsAdapter(),
        defaults: SERVER_MANIFEST_DEFAULTS
      })
    )
    const probed = adapterFor(P)
    vi.spyOn(probed, 'probe').mockResolvedValue({
      ...SERVER_MANIFEST_DEFAULTS,
      toolCallGate: 'per-call',
      cliVersion: '1.0.0'
    })
    await probeManifest(P)
    vi.useFakeTimers()
    try {
      bind('row-1', 't-1')
      const answer = askOperator(P, {
        sessionId: 't-1',
        event: 'PreToolUse',
        gate: 'PreToolUse',
        body: { session_id: 'fake-server:t-1', tool_name: 'bash', tool_input: {} }
      })
      await vi.advanceTimersByTimeAsync(0)
      releaseAdapterBinding('row-1')
      end('row-1')
      bind('row-1', 't-2')
      expect(listed()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(3500)
      expect(await answer).toBeNull()
      expect(resolved()).toEqual([{ requestId: pending()[0].requestId, by: 'timeout' }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('an input that cannot be copied does not throw out of the router sink', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    routeAdapterEvent(P, {
      ...nativeOnly('t-1', '1'),
      input: { command: 'ls', run: () => {} }
    } as AdapterEvent)
    expect(log).not.toHaveBeenCalled()
    log.mockRestore()
    expect(listed()).toEqual([expect.objectContaining({ answers: ['deny'] })])
  })

  describe('a request that knew only its row before the identity was bound', () => {
    beforeEach(() => {
      routeAdapterEvent(P, { ...requested('row-9', 'x', '1'), ref: { harnuSessionId: 'row-9' } })
      expect(pending()[0]).toMatchObject({ sessionId: 'row-9' })
      bind('row-9', 't-9')
      expect(listed()).toEqual([expect.objectContaining({ sessionId: 'row-9' })])
    })

    it('leaves with the session', async () => {
      end('row-9')
      await expectClosed([pending()[0].requestId])
    })

    it('leaves with the session after a re-key too', async () => {
      releaseAdapterBinding('row-9')
      end('row-9')
      await expectClosed([pending()[0].requestId])
    })

    it('leaves when the client cancels it by its own id', async () => {
      routeAdapterEvent(P, settled('t-9', '1', 'cancelled'))
      await expectClosed([pending()[0].requestId])
    })
  })

  it('a reused request id shows the new call, and Allow on the old row reaches nobody', async () => {
    bind('row-1', 't-1')
    routeAdapterEvent(P, requested('row-1', 't-1', '7'))
    routeAdapterEvent(P, requested('row-1', 't-1', '7')) // a true replay
    expect(pending()).toHaveLength(1)
    routeAdapterEvent(P, {
      ...requested('row-1', 't-1', '7'),
      input: { command: 'rm -rf build' }
    } as AdapterEvent)
    expect(listed()).toEqual([expect.objectContaining({ summary: 'shell(rm -rf build)' })])
    expect(await respond({ requestId: pending()[0].requestId, decision: 'allow' })).toEqual({
      ok: false,
      reason: 'closed'
    })
    expect(fake.calls).toEqual([])
  })

  it('teardown drops the rows and calls no adapter', () => {
    bind('row-1', 't-1')
    routeAdapterEvent(P, requested('row-1', 't-1', '7'))
    closeProviderApprovals()
    expect(resolved()).toEqual([{ requestId: pending()[0].requestId, by: 'cancelled' }])
    expect(fake.calls).toEqual([])
  })

  describe('no row', () => {
    /** Swap the fake for a variant, probed first unless told otherwise. */
    const swap = async (
      over: Partial<AgentAdapter>,
      manifest: Partial<CapabilityManifest> = {},
      probe = true
    ): Promise<void> => {
      undo.pop()!()
      const base = createServerApprovalsAdapter()
      undo.push(
        registerFactoryForTests(P, {
          make: () => ({
            ...base,
            probe: async () => ({ ...(await base.probe()), ...manifest }),
            ...over
          }),
          defaults: SERVER_MANIFEST_DEFAULTS
        })
      )
      if (probe) await probeManifest(P)
    }
    const ask = (): void => {
      routeAdapterEvent(P, requested('row-1', 't-1', '7'))
    }

    it('for Claude, even with an adapter that takes answers', async () => {
      // Only the default-provider guard can refuse this one: the fake passes every other check.
      undo.push(
        registerFactoryForTests('claude', {
          make: () => createServerApprovalsAdapter(),
          defaults: SERVER_MANIFEST_DEFAULTS
        })
      )
      resetAdaptersForTests()
      await probeManifest('claude')
      expect(adapterFor('claude').answerApproval).toBeDefined()
      routeAdapterEvent('claude', requested('row-1', 't-1', '7'))
      expect(pending()).toEqual([])
    })

    it('for a client that is off', () => {
      // Probed while on (beforeEach), then off: only the flag stops it.
      undo.push(
        registerFactoryForTests(P, {
          make: () => createServerApprovalsAdapter(),
          defaults: SERVER_MANIFEST_DEFAULTS,
          experimental: true
        })
      )
      ask()
      expect(pending()).toEqual([])
    })

    it('for an adapter without answerApproval', async () => {
      await swap({ answerApproval: undefined })
      ask()
      expect(pending()).toEqual([])
    })

    it('for a manifest without answersApprovals', async () => {
      await swap({}, { answersApprovals: false })
      ask()
      expect(pending()).toEqual([])
    })

    it('and one that was refused opens none when the client takes answers later', async () => {
      await swap({}, { answersApprovals: false })
      ask()
      await swap({})
      routeAdapterEvent(P, requested('row-1', 't-1', '8'))
      bind('row-2', 't-2') // what waits is judged again
      expect(pending()).toHaveLength(1)
      expect(await respond({ requestId: pending()[0].requestId, decision: 'allow' })).toEqual({
        ok: true
      })
    })

    it('for a client not probed yet, and the sink never probes it', async () => {
      const probe = vi.fn(async () => {
        throw new Error('probed')
      })
      await swap({ probe }, {}, false)
      ask()
      expect(pending()).toEqual([])
      expect(probe).not.toHaveBeenCalled()
    })
  })

  describe('a request that comes before its client was probed (T545 F5)', () => {
    /** The client as at boot: on, and not probed yet. */
    const unprobed = (manifest: Partial<CapabilityManifest> = {}): void => {
      undo.push(
        registerFactoryForTests(P, {
          make: () => fake,
          defaults: SERVER_MANIFEST_DEFAULTS
        })
      )
      fake = createServerApprovalsAdapter()
      const probe = fake.probe.bind(fake)
      fake.probe = async () => ({ ...(await probe()), ...manifest })
      resetAdaptersForTests()
      bind('row-1', 't-1')
      routeAdapterEvent(P, requested('row-1', 't-1', '7'))
      expect(pending()).toEqual([])
    }

    it('opens its row once the probe says the client takes answers', async () => {
      unprobed()
      await probeManifest(P)
      expect(pending()).toHaveLength(1)
      expect(await respond({ requestId: pending()[0].requestId, decision: 'allow' })).toEqual({
        ok: true
      })
      expect(fake.calls).toHaveLength(1)
    })

    it('opens none when the probe says it does not', async () => {
      unprobed({ answersApprovals: false })
      await probeManifest(P)
      expect(pending()).toEqual([])
    })

    it.each([
      ['settled in the client', () => settled('t-1', '7', 'provider-ui')],
      [
        'whose session ended',
        (): AdapterEvent => ({
          ref: { nativeId: 't-1' },
          at: 3,
          type: 'session.ended',
          reason: 'natural'
        })
      ]
    ] as const)('opens none for one %s meanwhile', async (_, event) => {
      unprobed()
      routeAdapterEvent(P, event())
      await probeManifest(P)
      expect(pending()).toEqual([])
    })
  })

  it('an invalid hook:respond payload changes nothing', async () => {
    bind('row-1', 't-1')
    routeAdapterEvent(P, requested('row-1', 't-1', '7'))
    const { requestId } = pending()[0]
    expect(await respond({ requestId: 3 })).toEqual({ ok: false })
    expect(await respond({ requestId: 'x', decision: 'yes' })).toEqual({ ok: false })
    expect(await respond({ requestId, decision: 'yes' })).toEqual({ ok: false })
    expect(listed()).toHaveLength(1)
    expect(fake.calls).toEqual([])
  })

  it('an unknown id answers at once, with no reason', () => {
    expect(respond({ requestId: 'nope', decision: 'allow' })).toEqual({ ok: false })
  })

  it('the client’s own gate hooks are not parked as well', async () => {
    const hook = { sessionId: 't-1', event: 'PreToolUse', gate: 'PreToolUse' as const, body: {} }
    expect(await askOperator(P, hook)).toBeNull()
    expect(pending()).toEqual([])
  })
})
