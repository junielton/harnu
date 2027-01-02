/**
 * T545 D7 (review of #563): the delivery core's order, retry and expiry, over fake deps.
 */
import { describe, expect, it } from 'vitest'
import type { DeliveryResult, SessionState } from '../src/shared/agent-adapter'
import type { MessageEnvelope } from '../src/shared/message-envelope'
import {
  MESSAGE_RETRY_MS,
  createMessageDelivery,
  type DeliveryNotice
} from '../src/main/message-delivery'
import type { NoticeHoldReason } from '../src/main/message-notice-guard'
import { createMessageStore } from '../src/main/message-store'
import { MESSAGE_QUEUE_MAX_WAIT_MS } from '../src/main/message-queue-core'

const R = 'copilot:0f8fad5b-d9cb-469f-a165-70867728950e'

function env(n: number): MessageEnvelope {
  return { kind: 'peer', title: `t${n}`, origin: 'an agent session', id: `msg-0000000${n}` }
}

function harness() {
  let now = 0
  let state: SessionState | undefined = 'idle'
  let hold: NoticeHoldReason | undefined
  let heldAt = 0
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = []
  const delivered: string[] = []
  const notices: DeliveryNotice[] = []
  /** Answers for the next deliver calls, in order; then `delivered`. */
  const answers: Array<DeliveryResult | Promise<DeliveryResult>> = []
  const store = createMessageStore({ now: () => now })
  const d = createMessageDelivery({
    now: () => now,
    store,
    deliver: async (_ref, envelope) => {
      const a = await (answers.shift() ?? { outcome: 'delivered' as const })
      if (a.outcome === 'delivered') delivered.push(envelope.id)
      return a
    },
    stateOf: () => state,
    holdOf: (_recipient, since = 0) => (heldAt >= since ? hold : undefined),
    report: (n) => void notices.push(n),
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn, live: true }
      timers.push(t)
      return t
    },
    clearTimer: (h) => void ((h as { live: boolean }).live = false)
  })
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  const advance = async (ms: number): Promise<void> => {
    const end = now + ms
    for (;;) {
      const next = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      next.live = false
      now = next.at
      next.fn()
      await flush()
    }
    now = end
  }
  const send = (n: number, over: { recipient?: string; parked?: boolean } = {}) =>
    d.send({
      recipient: R,
      ref: { harnuSessionId: R },
      envelope: env(n),
      body: `body ${n}`,
      folder: '/w',
      label: 'w · 0f8fad5b',
      parked: false,
      ...over
    })
  return {
    d,
    store,
    delivered,
    notices,
    answers,
    send,
    advance,
    flush,
    setState: (s: SessionState | undefined) => (state = s),
    setHold(h: NoticeHoldReason | undefined): void {
      hold = h
      heldAt = now
    },
    setNow: (v: number) => (now = v)
  }
}

describe('createMessageDelivery', () => {
  it('what waits behind a refused message is retried while the session stays idle', async () => {
    const h = harness()
    h.answers.push({ outcome: 'queued' }, { outcome: 'refused', reason: 'x' })
    await h.send(1)
    await h.send(2)
    await h.advance(MESSAGE_RETRY_MS) // 1 is refused; no edge follows
    expect(h.notices.map((n) => n.messageId)).toEqual(['msg-00000001'])
    await h.advance(MESSAGE_RETRY_MS)
    expect(h.delivered).toEqual(['msg-00000002'])
  })

  it('a message that queued behind an attempt that then failed is retried too', async () => {
    const h = harness()
    let release!: (r: DeliveryResult) => void
    h.answers.push(new Promise<DeliveryResult>((r) => (release = r)))
    const first = h.send(1)
    await h.flush()
    await h.send(2)
    release({ outcome: 'refused', reason: 'x' })
    await first
    await h.advance(MESSAGE_RETRY_MS)
    expect(h.delivered).toEqual(['msg-00000002'])
  })

  it.each([
    ['idle', 'not-empty', 'prompt-not-empty'],
    ['idle', 'unreadable', 'prompt-unreadable'],
    ['idle', undefined, 'prompt-busy'],
    [undefined, undefined, 'unknown'],
    ['working', 'not-empty', 'working']
  ] as const)('state %s, hold %s: waitingFor %s', async (state, hold, waitingFor) => {
    const h = harness()
    h.setState(state)
    h.setHold(hold)
    h.answers.push({ outcome: 'queued' })
    expect(await h.send(1)).toMatchObject({ status: 'queued', waitingFor })
  })

  it('waitingFor names no reason from long before the message, and the one its own try found', async () => {
    const h = harness()
    h.setHold('not-empty')
    await h.advance(2 * MESSAGE_RETRY_MS + 1)
    h.answers.push({ outcome: 'queued' })
    expect(await h.send(1)).toMatchObject({ status: 'queued', waitingFor: 'prompt-busy' })
    await h.advance(MESSAGE_RETRY_MS)

    let answer = (_: DeliveryResult): void => {}
    h.answers.push(new Promise((resolve) => (answer = resolve)))
    const sent = h.send(2)
    await h.advance(1_000)
    h.setHold('unreadable')
    answer({ outcome: 'queued' })
    expect(await sent).toMatchObject({ status: 'queued', waitingFor: 'prompt-unreadable' })
  })

  it('waitingFor names no reason from long before the message, also when another queued during its try', async () => {
    const h = harness()
    h.setHold('not-empty')
    await h.advance(2 * MESSAGE_RETRY_MS + 1)
    let answer = (_: DeliveryResult): void => {}
    h.answers.push(new Promise((resolve) => (answer = resolve)))
    const first = h.send(1)
    expect(await h.send(2)).toMatchObject({ status: 'queued', waitingFor: 'prompt-busy' })
    answer({ outcome: 'queued' })
    expect(await first).toMatchObject({ status: 'queued', waitingFor: 'prompt-busy' })
  })

  it.each(['not-empty', 'unreadable'] as const)(
    'waitingFor of a message behind a stuck one names what the last tries found: %s',
    async (why) => {
      const h = harness()
      h.answers.push({ outcome: 'queued' })
      const first = h.send(1)
      h.setHold(why)
      await first
      // As long as a try is under way or late, the reason of the one before it counts.
      await h.advance(MESSAGE_RETRY_MS - 1)
      expect(await h.send(2)).toMatchObject({ status: 'queued', waitingFor: `prompt-${why}` })
      h.setNow(2 * MESSAGE_RETRY_MS)
      expect(await h.send(3)).toMatchObject({ status: 'queued', waitingFor: `prompt-${why}` })
      h.setNow(2 * MESSAGE_RETRY_MS + 1)
      expect(await h.send(4)).toMatchObject({ status: 'queued', waitingFor: 'prompt-busy' })
    }
  )

  it('a notice refused as busy while the session stays idle is retried on a timer', async () => {
    const h = harness()
    h.answers.push({ outcome: 'queued' }) // the operator had a draft
    expect((await h.send(1)).status).toBe('queued')
    expect(h.delivered).toEqual([])
    await h.advance(MESSAGE_RETRY_MS)
    expect(h.delivered).toEqual(['msg-00000001'])
  })

  it('no retry timer for a session that is not idle: its idle edge flushes it', async () => {
    const h = harness()
    h.setState('working')
    h.answers.push({ outcome: 'queued' })
    await h.send(1)
    await h.advance(MESSAGE_RETRY_MS * 3)
    expect(h.delivered).toEqual([])
    h.setState('idle')
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    expect(h.delivered).toEqual(['msg-00000001'])
  })

  it('an immediate paste that falls back to the queue stays ahead of what queued meanwhile', async () => {
    const h = harness()
    let release!: (r: DeliveryResult) => void
    h.answers.push(new Promise<DeliveryResult>((r) => (release = r)))
    const first = h.send(1)
    await h.flush()
    await h.send(2) // queued behind the attempt in flight
    release({ outcome: 'queued' })
    await first
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    expect(h.delivered).toEqual(['msg-00000001', 'msg-00000002'])
  })

  it('an expired item is reported, never pasted, and the next one goes', async () => {
    const h = harness()
    h.setState('working')
    h.answers.push({ outcome: 'queued' }) // the adapter: not idle
    await h.send(1)
    h.setNow(MESSAGE_QUEUE_MAX_WAIT_MS - 1000)
    await h.send(2)
    // Past the first one's deadline, before its timer ran.
    h.setNow(MESSAGE_QUEUE_MAX_WAIT_MS + 1)
    h.setState('idle')
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    expect(h.delivered).toEqual(['msg-00000002'])
    expect(h.notices.map((n) => [n.messageId, n.outcome])).toContainEqual([
      'msg-00000001',
      'expired'
    ])
  })
})

describe('one try at a time per session', () => {
  const held = (h: ReturnType<typeof harness>) => {
    let settle!: (r: DeliveryResult) => void
    h.answers.push(new Promise<DeliveryResult>((r) => (settle = r)))
    return settle
  }

  it('a second idle edge starts no second try while a queued message is on its way', async () => {
    const h = harness()
    await h.send(1, { parked: true })
    await h.send(2, { parked: true })
    const settle = held(h)
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    expect(h.delivered).toEqual([])
    expect(h.d.queued(R)).toBe(1)
    settle({ outcome: 'delivered' })
    await h.flush()
    expect(h.delivered).toEqual([env(1).id])
  })

  it('nor while the first try of a new message is on its way', async () => {
    const h = harness()
    const settle = held(h)
    const first = h.send(1)
    await h.flush()
    await h.send(2)
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    expect(h.delivered).toEqual([])
    expect(h.d.queued(R)).toBe(1)
    settle({ outcome: 'delivered' })
    expect(await first).toEqual({ status: 'delivered' })
    expect(h.delivered).toEqual([env(1).id])
  })
})

describe('a queued notice the adapter refuses', () => {
  it('is reported with its reason, not as a session that ended', async () => {
    const h = harness()
    h.setState('working')
    h.answers.push({ outcome: 'queued' })
    await h.send(1)
    h.answers.push({ outcome: 'refused', reason: 'the notice may still be at the prompt' })
    h.setState('idle')
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    const n = h.notices.find((x) => x.messageId === 'msg-00000001')
    expect(n).toMatchObject({
      outcome: 'expired',
      why: 'refused',
      reason: 'the notice may still be at the prompt'
    })
  })
})

describe('a notice that may still be at the prompt (third review of #563, 5)', () => {
  const STRANDED = { outcome: 'refused', reason: 'may still be there', keepBody: true } as const

  it('keeps the body readable when the first try strands it', async () => {
    const h = harness()
    h.answers.push(STRANDED)
    expect(await h.send(1)).toMatchObject({ status: 'refused' })
    expect(h.store.has('msg-00000001')).toBe(true)
  })

  it('keeps the body readable when a queued try strands it', async () => {
    const h = harness()
    h.setState('working')
    h.answers.push({ outcome: 'queued' })
    await h.send(1)
    h.answers.push(STRANDED)
    h.setState('idle')
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    expect(h.store.has('msg-00000001')).toBe(true)
  })

  it('drops the body on any other refusal', async () => {
    const h = harness()
    h.answers.push({ outcome: 'refused', reason: 'no delivery path' })
    await h.send(1)
    expect(h.store.has('msg-00000001')).toBe(false)
  })
})

describe('the body store', () => {
  it('never overwrites a message held under the same id', () => {
    const s = createMessageStore({ now: () => 0 })
    const m = { envelope: env(1), recipient: R, body: 'first', sentAt: 0 }
    s.put(m)
    expect(s.has('msg-00000001')).toBe(true)
    expect(() => s.put({ ...m, body: 'second' })).toThrow(/collision/)
    expect(s.read('msg-00000001', R)).toMatchObject({ body: 'first' })
  })
})

describe('the session ends while its notice is on the way', () => {
  const wait = () => {
    let settle!: (r: DeliveryResult) => void
    const answer = new Promise<DeliveryResult>((r) => (settle = r))
    return { answer, settle }
  }

  it('a queued one that did not go is reported now, and does not wait on', async () => {
    const h = harness()
    h.setState('working')
    h.answers.push({ outcome: 'queued' })
    await h.send(1)
    const { answer, settle } = wait()
    h.answers.push(answer)
    h.setState('idle')
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    h.d.onSessionEnd(R)
    settle({ outcome: 'queued' })
    await h.flush()
    expect(h.notices).toMatchObject([{ outcome: 'expired', why: 'session-ended' }])
    expect(h.d.queued(R)).toBe(0)
    expect(h.store.has(env(1).id)).toBe(false)
  })

  it('a first try that did not go is refused, not queued', async () => {
    const h = harness()
    const { answer, settle } = wait()
    h.answers.push(answer)
    const sent = h.send(1)
    await h.flush()
    h.d.onSessionEnd(R)
    settle({ outcome: 'queued' })
    expect(await sent).toMatchObject({ status: 'refused', reason: expect.stringMatching(/ended/) })
    expect(h.d.queued(R)).toBe(0)
    expect(h.store.has(env(1).id)).toBe(false)
  })

  it('an end from before counts for no later message', async () => {
    const h = harness()
    h.d.onSessionEnd(R)
    h.answers.push({ outcome: 'queued' })
    expect(await h.send(1)).toMatchObject({ status: 'queued' })
  })
})

describe('Harnu quits', () => {
  it('reports every message that waits, once, and keeps no body', () => {
    const h = harness()
    const other = 'codex:7c9e6679-7425-40de-944b-e07fc1f90ae7'
    h.setState('working')
    h.answers.push({ outcome: 'queued' })
    const parked = h.send(1, { parked: true })
    const working = h.send(2, { recipient: other, parked: true })
    return Promise.all([parked, working]).then(() => {
      h.d.onQuit()
      h.d.onSessionEnd(other)
      expect(h.notices).toMatchObject([
        { messageId: env(1).id, recipient: R, outcome: 'expired', why: 'quit' },
        { messageId: env(2).id, recipient: other, outcome: 'expired', why: 'quit' }
      ])
      expect(h.store.has(env(1).id)).toBe(false)
      expect(h.store.has(env(2).id)).toBe(false)
    })
  })

  it('a queued one on its way that did not go is reported too', async () => {
    const h = harness()
    await h.send(1, { parked: true })
    let settle!: (r: DeliveryResult) => void
    h.answers.push(new Promise<DeliveryResult>((r) => (settle = r)))
    h.d.onTaskEvent({ sessionId: R, taskState: 'idle' })
    await h.flush()
    h.d.onQuit()
    expect(h.notices).toEqual([])
    settle({ outcome: 'queued' })
    await h.flush()
    expect(h.notices).toMatchObject([{ messageId: env(1).id, outcome: 'expired', why: 'quit' }])
    expect(h.d.queued(R)).toBe(0)
  })

  it('a message sent after that is refused, not stored', async () => {
    const h = harness()
    h.d.onQuit()
    expect(await h.send(1, { parked: true })).toMatchObject({ status: 'refused' })
    expect(h.store.has(env(1).id)).toBe(false)
    expect(h.d.queued(R)).toBe(0)
  })
})
