/**
 * T545 F2: event rows in the Approval Inbox core. A client that asks over its own protocol holds the
 * request itself, so its row has no Harnu timer: it leaves on the operator's click, when the client
 * says the request is settled, or with its session. Only the click ever reaches `deps.answer`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createApprovalInbox,
  type ApprovalInbox,
  type ApprovalInboxDeps,
  type EventApproval
} from '../src/main/provider-approvals-core'

const E: EventApproval = {
  provider: 'fake-server',
  address: 'fake-server:t-1',
  ref: { nativeId: 't-1' },
  adapterRequestId: '7',
  tool: 'shell',
  input: { command: 'touch x', cwd: '/w' },
  options: ['allow-once', 'deny']
}
const HOOK = { session_id: 'copilot:s', tool_name: 'bash', tool_input: { command: 'ls' } }
const RESOLVED = 'hook:approval:resolved'

type Answer = NonNullable<ApprovalInboxDeps['answer']>

let sent: Array<[string, unknown]>
let answerDep: ReturnType<typeof vi.fn<Answer>>
let inbox: ApprovalInbox

const resolved = (): unknown[] => sent.filter(([ch]) => ch === RESOLVED).map(([, p]) => p)

function make(answer: Answer | undefined): ApprovalInbox {
  let n = 0
  return createApprovalInbox({
    send: (ch, payload) => sent.push([ch, payload]),
    newId: () => `r-${++n}`,
    answer
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  answerDep = vi.fn<Answer>(async () => 'allowed')
  inbox = make(answerDep)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('event rows', () => {
  it('opens a row with no timer', () => {
    expect(inbox.open(E)).toBe('r-1')
    expect(sent).toEqual([
      ['hook:approval:pending', expect.objectContaining({ requestId: 'r-1', deadlineMs: null })]
    ])
    vi.advanceTimersByTime(60_000)
    expect(sent).toHaveLength(1)
    expect(inbox.list().map((w) => w.requestId)).toEqual(['r-1'])
  })

  it('the adapter request id never reaches the renderer', () => {
    inbox.open({ ...E, adapterRequestId: 'secret-rpc-id' })
    expect(JSON.stringify([sent, inbox.list()])).not.toContain('secret-rpc-id')
  })

  it('the same client request opens one row', () => {
    inbox.open(E)
    expect(inbox.open(E)).toBeNull()
    expect(inbox.list()).toHaveLength(1)
  })

  it('Allow answers allow-once and the row leaves first', async () => {
    let finish: (v: 'allowed') => void = () => {}
    answerDep.mockImplementation(() => new Promise((r) => (finish = r)))
    inbox.open(E)
    const outcome = inbox.answer('r-1', 'allow')
    expect(resolved()).toEqual([{ requestId: 'r-1', by: 'harnu' }])
    expect(inbox.list()).toEqual([])
    finish('allowed')
    expect(await outcome).toEqual({ ok: true })
    expect(answerDep.mock.calls).toEqual([['fake-server', E.ref, '7', 'allow-once']])
  })

  it('Deny answers deny', async () => {
    answerDep.mockResolvedValue('denied')
    inbox.open(E)
    expect(await inbox.answer('r-1', 'deny')).toEqual({ ok: true })
    expect(answerDep.mock.calls).toEqual([['fake-server', E.ref, '7', 'deny']])
  })

  it('already-settled reads as answered in the client', async () => {
    answerDep.mockResolvedValue('already-settled')
    inbox.open(E)
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'answered-in-client' })
  })

  it('expired reads as expired', async () => {
    answerDep.mockResolvedValue('expired')
    inbox.open(E)
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'expired' })
  })

  it('a failing adapter answers nothing and says so', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    answerDep.mockRejectedValue(new Error('socket closed'))
    inbox.open(E)
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'failed' })
    expect(log).toHaveBeenCalledTimes(1)
    const logged = log.mock.calls[0].map(String).join(' ')
    expect(logged).not.toContain('touch x')
    expect(logged).not.toContain('/w')
    expect(inbox.list()).toEqual([])
  })

  it('an adapter that throws synchronously fails the same way', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    answerDep.mockImplementation(() => {
      throw new Error('no adapter')
    })
    inbox.open(E)
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'failed' })
  })

  it('no deps.answer: failed', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    inbox = make(undefined)
    inbox.open(E)
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'failed' })
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('a button the row does not offer', async () => {
    inbox.open({ ...E, options: ['deny'] })
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'not-offered' })
    expect(answerDep).not.toHaveBeenCalled()
    expect(inbox.list()).toHaveLength(1)
    expect(resolved()).toEqual([])
  })

  it('the client settled it', async () => {
    inbox.open(E)
    expect(inbox.settledByClient(E.address, '7', 'provider-ui')).toBe(true)
    expect(resolved()).toEqual([{ requestId: 'r-1', by: 'provider-ui' }])
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'closed' })

    inbox.open(E)
    inbox.cancelFor(E.address)
    expect(await inbox.answer('r-2', 'allow')).toEqual({ ok: false, reason: 'closed' })

    inbox.open(E)
    inbox.close()
    expect(await inbox.answer('r-3', 'allow')).toEqual({ ok: false, reason: 'closed' })
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('a second click on an answered row calls the adapter once', async () => {
    inbox.open(E)
    const first = inbox.answer('r-1', 'allow')
    expect(await inbox.answer('r-1', 'deny')).toEqual({ ok: false, reason: 'closed' })
    expect(await first).toEqual({ ok: true })
    expect(answerDep).toHaveBeenCalledTimes(1)
  })

  it('an unknown id is expired, not closed', async () => {
    expect(await inbox.answer('nope', 'allow')).toEqual({ ok: false, reason: 'expired' })
  })

  it('closedEvents keeps the last 200', async () => {
    for (let i = 0; i < 201; i++) {
      inbox.open({ ...E, adapterRequestId: String(i) })
      inbox.settledByClient(E.address, String(i), 'provider-ui')
    }
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'expired' })
    expect(await inbox.answer('r-2', 'allow')).toEqual({ ok: false, reason: 'closed' })
  })

  it('cancelled (turnTransition) is forwarded as cancelled', () => {
    inbox.open(E)
    inbox.settledByClient(E.address, '7', 'cancelled')
    expect(resolved()).toEqual([{ requestId: 'r-1', by: 'cancelled' }])
  })

  it('settled twice, or never opened', () => {
    inbox.open(E)
    inbox.settledByClient(E.address, '7', 'provider-ui')
    sent.length = 0
    expect(inbox.settledByClient(E.address, '7', 'provider-ui')).toBe(false)
    expect(inbox.settledByClient(E.address, 'never', 'provider-ui')).toBe(false)
    expect(sent).toEqual([])
  })

  it('the session ended', () => {
    inbox.open(E)
    expect(inbox.cancelFor(E.address)).toBe(1)
    expect(resolved()).toEqual([{ requestId: 'r-1', by: 'cancelled' }])
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('teardown drops event rows without answering', async () => {
    const hook = inbox.park('copilot', HOOK)
    inbox.open(E)
    inbox.close()
    expect(await hook).toBeNull()
    expect(resolved()).toEqual([
      { requestId: 'r-1', by: 'timeout' },
      { requestId: 'r-2', by: 'cancelled' }
    ])
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('a hook row through answer() keeps today’s meaning', async () => {
    const first = inbox.park('copilot', HOOK)
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: true })
    expect(await first).toBe('allow')
    const second = inbox.park('copilot', HOOK)
    vi.advanceTimersByTime(3500)
    expect(await second).toBeNull()
    expect(await inbox.answer('r-2', 'allow')).toEqual({ ok: false, reason: 'expired' })
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('respond never answers an event row', () => {
    inbox.open(E)
    expect(inbox.respond('r-1', 'allow')).toBe(false)
    expect(inbox.list()).toHaveLength(1)
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('isEventRow names open and recently closed event rows only', () => {
    void inbox.park('copilot', HOOK)
    inbox.open(E)
    expect(inbox.isEventRow('r-1')).toBe(false)
    expect(inbox.isEventRow('r-2')).toBe(true)
    inbox.settledByClient(E.address, '7', 'provider-ui')
    expect(inbox.isEventRow('r-2')).toBe(true)
    expect(inbox.isEventRow('nope')).toBe(false)
  })
})
