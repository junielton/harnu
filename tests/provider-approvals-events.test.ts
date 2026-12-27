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

  it('a replay is the same request, whatever its key order or ref', async () => {
    inbox.open(E)
    const replay = {
      ...E,
      ref: { harnuSessionId: 'row-1', nativeId: 't-1' },
      input: { cwd: '/w', command: 'touch x' },
      options: ['deny', 'allow-once'] as EventApproval['options']
    }
    expect(inbox.open(replay)).toBeNull()
    expect(inbox.list().map((w) => w.requestId)).toEqual(['r-1'])
    expect(sent).toHaveLength(1)
  })

  it.each([
    ['input', { input: { command: 'rm -rf /', cwd: '/w' } }],
    ['an argument the summary does not show', { input: { command: 'touch x', cwd: '/etc' } }],
    ['tool', { tool: 'powershell' }],
    ['options', { options: ['deny'] as EventApproval['options'] }]
  ])('a reused id with a different %s closes the old row and opens a new one', async (_n, over) => {
    inbox.open(E)
    expect(inbox.open({ ...E, ...over })).toBe('r-2')
    expect(resolved()).toEqual([{ requestId: 'r-1', by: 'superseded' }])
    expect(inbox.list().map((w) => w.requestId)).toEqual(['r-2'])
    // Allow on the text that is gone reaches nobody.
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'closed' })
    expect(answerDep).not.toHaveBeenCalled()
    // The new row is the one the client's settle finds.
    expect(inbox.settledByClient(E.address, '7', 'provider-ui')).toBe(true)
    expect(inbox.list()).toEqual([])
  })

  it('an input the client changes in place is a new request, not a replay', async () => {
    const input = { command: 'ls', env: { A: '1' } }
    inbox.open({ ...E, input })
    expect(inbox.open({ ...E, input })).toBeNull()
    input.env.A = '2'
    expect(inbox.open({ ...E, input })).not.toBeNull()
    input.command = 'rm -rf /'
    inbox.open({ ...E, input })
    expect(inbox.list().map((w) => w.summary)).toEqual(['shell(rm -rf /)'])
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'closed' })
    expect(answerDep).not.toHaveBeenCalled()
  })

  it.each([
    ['holds a function', () => ({ command: 'ls', run: () => {} })],
    [
      'throws when read',
      () =>
        Object.defineProperty({}, 'command', {
          enumerable: true,
          get: () => {
            throw new Error('unreadable')
          }
        })
    ]
  ])('an input that cannot be copied (%s) opens a row without Allow', async (_n, input) => {
    expect(inbox.open({ ...E, input: input() })).toBe('r-1')
    expect(inbox.list()).toEqual([
      expect.objectContaining({ summary: 'shell', toolInput: {}, answers: ['deny'] })
    ])
    expect(inbox.open({ ...E, input: input() })).toBeNull()
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'not-offered' })
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('rebind onto an address that already holds the request leaves one row', () => {
    inbox.open({ ...E, address: 'row-9', ref: { harnuSessionId: 'row-9' } })
    inbox.open({ ...E, address: 'fake-server:t-9' })
    inbox.rebind('row-9', 'fake-server:t-9')
    expect(resolved()).toEqual([{ requestId: 'r-2', by: 'superseded' }])
    expect(inbox.list().map((w) => w.requestId)).toEqual(['r-1'])
    expect(inbox.settledByClient('fake-server:t-9', '7', 'provider-ui')).toBe(true)
    expect(inbox.list()).toEqual([])
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('cancelEventsFor closes the event rows of an address and leaves its hook rows', () => {
    void inbox.park('fake-server', { ...HOOK, session_id: E.address })
    inbox.open(E)
    inbox.open({ ...E, address: 'fake-server:t-2' })
    expect(inbox.cancelEventsFor(E.address)).toBe(1)
    expect(resolved()).toEqual([{ requestId: 'r-2', by: 'cancelled' }])
    expect(inbox.list().map((w) => w.requestId)).toEqual(['r-1', 'r-3'])
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('an input the row cannot show takes no Allow', async () => {
    inbox.open({ ...E, input: 'rm -rf /' })
    expect(await inbox.answer('r-1', 'allow')).toEqual({ ok: false, reason: 'not-offered' })
    expect(answerDep).not.toHaveBeenCalled()
    expect(await inbox.answer('r-1', 'deny')).toEqual({ ok: true })
  })

  it('rebind moves a row that knew only its Harnu row to the bound address', () => {
    inbox.open({ ...E, address: 'row-9', ref: { harnuSessionId: 'row-9' } })
    inbox.rebind('row-9', 'fake-server:t-9')
    expect(inbox.list()).toEqual([
      expect.objectContaining({ requestId: 'r-1', sessionId: 'fake-server:t-9' })
    ])
    // The renderer replaces the row in place: same Inbox id, new session.
    expect(sent.at(-1)).toEqual([
      'hook:approval:pending',
      expect.objectContaining({ requestId: 'r-1', sessionId: 'fake-server:t-9' })
    ])
    // A replay under the bound address is still the same request.
    expect(inbox.open({ ...E, address: 'fake-server:t-9' })).toBeNull()
    expect(inbox.settledByClient('fake-server:t-9', '7', 'cancelled')).toBe(true)
    expect(inbox.list()).toEqual([])
    expect(answerDep).not.toHaveBeenCalled()
  })

  it('rebind leaves hook rows and other sessions alone', () => {
    void inbox.park('copilot', { ...HOOK, session_id: 'row-9' })
    inbox.open(E)
    sent.length = 0
    inbox.rebind('row-9', 'fake-server:t-9')
    expect(sent).toEqual([])
    expect(inbox.list().map((w) => w.sessionId)).toEqual(['row-9', E.address])
  })

  it('no timer ever answers an event row', async () => {
    inbox.open(E)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(answerDep).not.toHaveBeenCalled()
    expect(inbox.list()).toHaveLength(1)
  })

  it.each(['allow', 'deny'] as const)(
    'an adapter error on %s is never retried, now or later',
    async (decision) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      answerDep.mockRejectedValue(new Error('socket closed'))
      inbox.open(E)
      expect(await inbox.answer('r-1', decision)).toEqual({ ok: false, reason: 'failed' })
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(answerDep.mock.calls.map((c) => c[3])).toEqual([
        decision === 'allow' ? 'allow-once' : 'deny'
      ])
    }
  )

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
