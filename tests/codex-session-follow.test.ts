/**
 * T545 F5, task 3.6: the terminal moves to another thread (`/new`, `/clear`, `/fork`, `/resume`) and its
 * row goes with it. The shapes are the ones recorded on 0.180.0 (`evals/t545-codex/recheck.mjs`, R9).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTelemetryStore } from '../src/main/telemetry-store'
import type { FakeCall, FakeServer } from './fakes/codex-server'
import { codexHarness, launchReq, script, tick, type CodexHarness } from './helpers/codex-harness'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const CWD = '/work/example-web'
let h: CodexHarness
let server: FakeServer
let s: ReturnType<typeof script>
/** What `thread/read` says of a thread; absent: Codex does not know it. */
let known: Record<string, Record<string, unknown>>

beforeEach(async () => {
  h = await codexHarness()
  known = {}
  h.codex.on('thread/read', (c) => {
    const id = String(c.params.threadId)
    if (!known[id]) return c.fail('thread not found')
    c.reply({
      thread: { id, parentThreadId: null, ephemeral: false, status: { type: 'idle' }, ...known[id] }
    })
  })
  // As Codex does: whoever joins a thread is told its goal, right after the answer.
  h.codex.on('thread/resume', (c) => {
    const id = String(c.params.threadId)
    c.reply(h.codex.threadAnswer(id, known[id]?.status ?? { type: 'idle' }))
    script(c.server).opened(id)
  })
  await h.adapter.launch(launchReq('row-1', CWD, { prompt: 'first prompt' }))
  server = h.codex.started[0]
  s = script(server)
})
afterEach(() => h.adapter.dispose())

const boundTo = (): string[] => h.of('identity.bound').map((e) => e.nativeId)
const sent = (method: string): Array<Record<string, unknown>> =>
  server.frames.flatMap((f) => (f.method === method ? [f.params ?? {}] : []))
/**
 * The settings a conversation of the terminal got. Not the save of one that was just started, by Harnu or
 * with `/new`, which names again what it has (T545 F8).
 */
const updates = (): Array<Record<string, unknown>> =>
  sent('thread/settings/update').filter(
    (p) =>
      !(
        /^(thr|new)-\d+$/.test(String(p.threadId)) &&
        Object.keys(p).length === 2 &&
        p.approvalPolicy === 'on-request'
      )
  )
const joins = (): unknown[] => sent('thread/resume').map((p) => p.threadId)
const joined = (id: string, times = 1): Promise<void> =>
  vi.waitFor(() => expect(joins().filter((j) => j === id)).toHaveLength(times))
const rows = () => h.of('approval.requested')
const footer = () => {
  const store = createTelemetryStore({
    now: () => 1,
    captureFleet: () => {},
    cachePath: () => null,
    send: () => {}
  })
  for (const e of h.events) store.ingestAdapter('row-1', e)
  store.close()
  return store.getTelemetryPayload().perSession[0]
}

describe('/new', () => {
  it('moves the row, once, and joins the thread', async () => {
    s.threadStarted('new-1')
    s.threadStarted('new-1')
    await joined('new-1')
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'new-1'])
    expect(h.of('identity.bound')[1]).toMatchObject({
      ref: { harnuSessionId: 'row-1', nativeId: 'new-1' },
      harnuSessionId: 'row-1'
    })
    expect(h.of('session.started')).toHaveLength(1)
    // The join itself changes no setting.
    expect(sent('thread/resume')).toEqual([{ threadId: 'new-1', excludeTurns: true }])
  })

  it('says that nothing was said in it yet, and never of one that may have turns (review of #759)', async () => {
    s.threadStarted('new-1')
    s.threadStarted('fork-1', { forkedFromId: 'thr-1' })
    known['old-1'] = {}
    s.opened('old-1')
    await vi.waitFor(() => expect(boundTo()).toHaveLength(4))
    expect(h.of('identity.bound').map((e) => [e.nativeId, e.blank])).toEqual([
      ['thr-1', undefined],
      ['new-1', true],
      ['fork-1', undefined],
      ['old-1', undefined]
    ])
  })

  it('shows the state of the new thread, and nothing of the one it left', async () => {
    s.startTurn('thr-1', 't1')
    s.threadStarted('new-1')
    expect(h.states()).toEqual(['idle', 'working', 'idle'])
    s.endTurn('thr-1', 't1')
    s.status('thr-1', 'active', ['waitingOnApproval'])
    expect(h.states()).toHaveLength(3)
    s.startTurn('new-1', 'n1')
    expect(h.states().at(-1)).toBe('working')
    expect(h.of('state.changed').at(-1)!.ref.nativeId).toBe('new-1')
  })

  it('counts its first turn from zero', async () => {
    s.startTurn('thr-1', 't1')
    s.tokens('thr-1', 1_000)
    server.notify('thread/tokenUsage/updated', {
      threadId: 'thr-1',
      turnId: 't1',
      tokenUsage: {
        total: { totalTokens: 1_000 },
        last: { totalTokens: 500 },
        modelContextWindow: 1_000
      }
    })
    expect(footer()).toMatchObject({ turnTokens: 1_000, contextPercent: 50 })
    s.threadStarted('new-1')
    expect(footer()).toMatchObject({ turnTokens: null })
    expect(footer()?.contextPercent ?? null).toBeNull()
    s.startTurn('new-1', 'n1')
    s.tokens('new-1', 70)
    s.tokens('thr-1', 2_000)
    expect(footer()).toMatchObject({ turnTokens: 70 })
  })

  it('gives the thread a name, so that it opens again, then its first prompt’s', async () => {
    s.threadStarted('new-1')
    await joined('new-1')
    expect(sent('thread/name/set').slice(1)).toEqual([{ threadId: 'new-1', name: 'example-web' }])
    // The name comes before the join: Codex cannot open a thread that has neither name nor turn.
    const order = server.methods()
    expect(order.lastIndexOf('thread/name/set')).toBeLessThan(order.lastIndexOf('thread/resume'))
    const said = (text: string): void =>
      server.notify('item/started', {
        threadId: 'new-1',
        turnId: 'n1',
        item: { type: 'userMessage', id: 'u', content: [{ type: 'text', text }] }
      })
    said('Fix the header\nand the footer')
    said('another')
    await tick()
    expect(sent('thread/name/set').slice(2)).toEqual([
      { threadId: 'new-1', name: 'Fix the header' }
    ])
  })

  it('keeps a name the operator gave it', async () => {
    s.threadStarted('new-1')
    await joined('new-1')
    server.notify('thread/name/updated', { threadId: 'new-1', threadName: 'example-web' })
    server.notify('thread/name/updated', { threadId: 'new-1', threadName: 'mine' })
    server.notify('item/started', {
      threadId: 'new-1',
      turnId: 'n1',
      item: { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'hi' }] }
    })
    await tick()
    expect(sent('thread/name/set')).toHaveLength(2)
  })

  it('twice in a row ends on the last one', async () => {
    s.threadStarted('new-1')
    s.threadStarted('new-2')
    await joined('new-2')
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'new-1', 'new-2'])
    s.status('new-1', 'active')
    expect(h.states().at(-1)).toBe('idle')
  })

  it('a turn that began before Harnu joined can be interrupted', async () => {
    known['new-1'] = { status: { type: 'active', activeFlags: [] } }
    s.threadStarted('new-1')
    s.status('new-1', 'active')
    server.turns.push('n1')
    await vi.waitFor(() => expect(sent('thread/turns/list')).toHaveLength(1))
    await tick()
    await h.adapter.interrupt!({ harnuSessionId: 'row-1' })
    expect(sent('turn/interrupt')).toEqual([{ threadId: 'new-1', turnId: 'n1' }])
  })

  it('that Harnu could not join is joined when it starts to work', async () => {
    let refuse = true
    h.codex.on('thread/resume', (c) =>
      refuse ? c.fail('no rollout found') : c.reply(h.codex.threadAnswer(String(c.params.threadId)))
    )
    s.threadStarted('new-1')
    await joined('new-1')
    await tick()
    expect(h.of('provider.error')).toEqual([])
    refuse = false
    s.status('new-1', 'active')
    await joined('new-1', 2)
    s.status('new-1', 'active')
    await tick()
    expect(joins()).toHaveLength(2)
  })
})

describe('the requests after a move', () => {
  it('of the new thread open rows at this session, and an answer goes to them', async () => {
    s.threadStarted('new-1')
    s.askCommand(7, 'new-1')
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0].ref).toEqual({ harnuSessionId: 'row-1', nativeId: 'new-1' })
    const { ref, requestId } = rows()[0]
    expect(await h.adapter.answerApproval!(ref, requestId, 'allow-once')).toBe('allowed')
    expect(s.answers()).toEqual([[7, { decision: 'accept' }]])
  })

  it('an open one of the thread that was left goes, and a late answer to it is refused', async () => {
    s.askCommand(7, 'thr-1')
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    const { ref, requestId } = rows()[0]
    s.threadStarted('new-1')
    expect(h.of('approval.resolved')).toMatchObject([{ requestId, by: 'cancelled', ref }])
    const at = (type: string): number => h.events.findIndex((e) => e.type === type)
    expect(at('approval.resolved')).toBeLessThan(
      h.events.findLastIndex((e) => e.type === 'identity.bound')
    )
    expect(await h.adapter.answerApproval!(ref, requestId, 'allow-once')).toBe('expired')
    expect(s.answers()).toEqual([])
  })

  it('a later one of the thread that was left, or of its subagent, is the terminal’s alone', async () => {
    server.notify('item/completed', {
      threadId: 'thr-1',
      turnId: 't1',
      item: {
        type: 'collabAgentToolCall',
        id: 'c',
        senderThreadId: 'thr-1',
        receiverThreadIds: ['kid']
      }
    })
    s.threadStarted('new-1')
    s.askCommand(7, 'thr-1')
    s.askCommand(8, 'kid')
    await tick(20)
    expect(rows()).toEqual([])
    expect(s.answers()).toEqual([])
  })

  it('a pending one comes back with its thread', async () => {
    s.askCommand(7, 'thr-1')
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    s.threadStarted('new-1')
    known['thr-1'] = { status: { type: 'active', activeFlags: ['waitingOnApproval'] } }
    h.codex.on('thread/resume', (c) => {
      const id = String(c.params.threadId)
      c.reply(h.codex.threadAnswer(id, known[id]?.status))
      if (id === 'thr-1') s.askCommand(7, 'thr-1')
    })
    s.opened('thr-1')
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows()[1].ref.nativeId).toBe('thr-1')
    expect(h.states().at(-1)).toBe('needs-input')
  })
})

describe('/resume and /fork', () => {
  it('/resume moves the row to the thread it opened, with its state', async () => {
    known['old-1'] = { status: { type: 'active', activeFlags: [] } }
    s.opened('old-1')
    await joined('old-1')
    expect(boundTo()).toEqual(['thr-1', 'old-1'])
    expect(h.states().at(-1)).toBe('working')
    // It has a name, or a turn: Harnu gives it none.
    expect(sent('thread/name/set')).toHaveLength(1)
  })

  it('with a goal set, its snapshot says the same', async () => {
    known['old-1'] = {}
    const goal = { objective: 'x' }
    server.notify('thread/goal/updated', { threadId: 'old-1', turnId: 'a-turn', goal })
    await tick()
    expect(boundTo()).toEqual(['thr-1'])
    server.notify('thread/goal/updated', { threadId: 'old-1', turnId: null, goal })
    await joined('old-1')
    expect(boundTo()).toEqual(['thr-1', 'old-1'])
  })

  it('never counts the tokens of earlier turns as one turn', async () => {
    known['old-1'] = {}
    s.opened('old-1')
    await joined('old-1')
    s.startTurn('old-1', 'o1')
    s.tokens('old-1', 5_000)
    expect(footer()).toMatchObject({ turnTokens: null })
    s.endTurn('old-1', 'o1')
    s.startTurn('old-1', 'o2')
    s.tokens('old-1', 5_100)
    expect(footer()).toMatchObject({ turnTokens: 100 })
  })

  it('/fork moves it too, and its first turn counts from what it inherited', async () => {
    s.threadStarted('fork-1', { forkedFromId: 'thr-1' })
    await joined('fork-1')
    s.tokens('fork-1', 1_000)
    expect(footer()).toMatchObject({ turnTokens: null })
    s.startTurn('fork-1', 'f1')
    s.tokens('fork-1', 1_050)
    expect(boundTo()).toEqual(['thr-1', 'fork-1'])
    expect(footer()).toMatchObject({ turnTokens: 50 })
  })

  // Recorded on 0.180.0 (`read-limit.mjs`, D): the terminal makes the copy, sees that it may do something
  // else than its source, archives it and stays where it was.
  it('a /fork the terminal takes back leaves the row where it was (BUG-55)', async () => {
    const before = h.of('session.metadata.updated').length
    s.threadStarted('fork-1', { forkedFromId: 'thr-1' })
    server.notify('thread/status/changed', { threadId: 'fork-1', status: { type: 'notLoaded' } })
    server.notify('thread/archived', { threadId: 'fork-1' })
    await joined('thr-1')
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'fork-1', 'thr-1'])
    expect(h.of('identity.bound').at(-1)!.blank).toBeUndefined()
    // Nothing of it changed: it gets no settings, and its row says nothing new of it.
    expect(updates()).toEqual([])
    expect(h.of('session.metadata.updated')).toHaveLength(before)
    s.startTurn('thr-1', 't1')
    expect(h.states().at(-1)).toBe('working')
  })

  it('a copy that was used and is archived later is not one of those', async () => {
    s.threadStarted('fork-1', { forkedFromId: 'thr-1' })
    s.startTurn('fork-1', 'f1')
    s.endTurn('fork-1', 'f1')
    server.notify('thread/archived', { threadId: 'fork-1' })
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'fork-1'])
  })

  it('nor is another conversation that is archived', async () => {
    s.threadStarted('fork-1', { forkedFromId: 'thr-1' })
    server.notify('thread/archived', { threadId: 'other-1' })
    s.threadStarted('new-1')
    server.notify('thread/archived', { threadId: 'fork-1' })
    server.notify('thread/archived', { threadId: 'new-1' })
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'fork-1', 'new-1'])
  })

  it('the last move wins, whichever answer comes first', async () => {
    known['old-1'] = {}
    known['old-2'] = {}
    const held: Array<() => void> = []
    h.codex.on('thread/read', (c) => {
      const id = String(c.params.threadId)
      const go = (): void => c.reply({ thread: { id, parentThreadId: null, ephemeral: false } })
      if (id === 'old-1') held.push(go)
      else go()
    })
    s.opened('old-1')
    s.opened('old-2')
    await joined('old-2')
    held[0]()
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'old-2'])
  })

  it('a subagent opened while a thread is looked up does not undo the move', async () => {
    known['old-1'] = {}
    known['kid-1'] = { parentThreadId: 'thr-1' }
    let answer = (): void => {}
    h.codex.on('thread/read', (c) => {
      const id = String(c.params.threadId)
      const go = (): void => c.reply({ thread: { id, ephemeral: false, ...known[id] } })
      if (id === 'old-1') answer = go
      else go()
    })
    s.opened('old-1')
    s.opened('kid-1')
    await tick()
    answer()
    await joined('old-1')
    expect(boundTo()).toEqual(['thr-1', 'old-1'])
  })

  it('back to the thread the row is on cancels a move that is being looked up', async () => {
    known['old-1'] = {}
    s.opened('old-1')
    s.opened('thr-1')
    await tick()
    expect(boundTo()).toEqual(['thr-1'])
  })

  it('Harnu’s own join of a thread is not the terminal opening it', async () => {
    known['new-1'] = {}
    known['thr-1'] = {}
    const held: Array<() => void> = []
    h.codex.on('thread/resume', (c) => {
      const id = String(c.params.threadId)
      const go = (): void => {
        c.reply(h.codex.threadAnswer(id))
        s.opened(id)
      }
      if (id === 'new-1') held.push(go)
      else go()
    })
    s.threadStarted('new-1')
    await joined('new-1')
    s.opened('thr-1')
    await joined('thr-1')
    held[0]() // the late answer to the first join, and its snapshot
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'new-1', 'thr-1'])
    known['new-1'] = {}
    s.opened('new-1') // and this one is the terminal
    await joined('new-1', 2)
    expect(boundTo().at(-1)).toBe('new-1')
  })
})

describe('what never moves the row', () => {
  it.each([
    ['the thread that makes a title', { threadSource: 'thread_title', ephemeral: true }],
    ['/side', { threadSource: 'tui_side_chat', ephemeral: true, forkedFromId: 'thr-1' }],
    ['a throwaway thread', { ephemeral: true }],
    ['a subagent', { parentThreadId: 'thr-1' }],
    ['a thread of another client', { threadSource: null }]
  ])('%s', async (_, thread) => {
    s.threadStarted('other', thread)
    s.startTurn('other', 'o1')
    await tick()
    expect(boundTo()).toEqual(['thr-1'])
    expect(h.states()).toEqual(['idle'])
  })

  it.each([
    ['a subagent opened in the terminal', { parentThreadId: 'thr-1' }],
    ['a throwaway thread', { ephemeral: true }]
  ])('%s, looked up', async (_, thread) => {
    known.other = thread
    s.opened('other')
    await tick()
    expect(boundTo()).toEqual(['thr-1'])
  })

  it('a thread Codex cannot tell about', async () => {
    s.opened('nobody')
    await tick()
    expect(boundTo()).toEqual(['thr-1'])
  })

  it('a thread another row runs', async () => {
    await h.adapter.launch(launchReq('row-2', CWD))
    known['thr-2'] = {}
    s.opened('thr-2')
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'thr-2'])
    expect(h.of('identity.bound')[1].harnuSessionId).toBe('row-2')
  })
})

describe('/resume into a session that was quit a moment ago', () => {
  let gone: () => void
  let b: ReturnType<typeof script>
  /** Row 1 is let go of, and its server takes its time; row 2 opens that thread in its terminal. */
  beforeEach(async () => {
    await h.adapter.dispose()
    const stopped = new Promise<void>((r) => (gone = r))
    h = await codexHarness({}, { stopped: () => stopped })
    h.codex.on('thread/read', (c) =>
      c.reply({
        thread: {
          id: c.params.threadId,
          parentThreadId: null,
          ephemeral: false,
          status: { type: 'idle' }
        }
      })
    )
    h.codex.on('thread/resume', (c) => c.reply(h.codex.threadAnswer(String(c.params.threadId))))
    for (const row of ['row-1', 'row-2']) await h.adapter.launch(launchReq(row, CWD))
    script(h.codex.started[0]).askCommand(7, 'thr-1')
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    void h.adapter.release({ harnuSessionId: 'row-1' }, 'stop')
    b = script(h.codex.started[1])
    b.opened('thr-1')
    await tick()
  })
  afterEach(() => gone())

  it('moves the row at once', () => {
    expect(h.of('identity.bound').at(-1)).toMatchObject({
      harnuSessionId: 'row-2',
      nativeId: 'thr-1'
    })
  })

  it('a request is of the row that runs it now, and of no other', async () => {
    b.askCommand(8, 'thr-1')
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(rows()[1].ref).toEqual({ harnuSessionId: 'row-2', nativeId: 'thr-1' })
    expect(h.of('approval.resolved').map((e) => e.ref.harnuSessionId)).toEqual(['row-1'])
    // Also when only the thread is named: the one being let go of has it too.
    const { requestId } = rows()[1]
    expect(await h.adapter.answerApproval!({ nativeId: 'thr-1' }, requestId, 'allow-once')).toBe(
      'allowed'
    )
    expect(b.answers()).toEqual([[8, { decision: 'accept' }]])
  })

  it('no third row opens it, before or after the first server is gone', async () => {
    const third = h.adapter.resume!({ ...launchReq('row-3', CWD), nativeId: 'thr-1' })
    gone()
    await expect(third).rejects.toThrow(/already open/)
    expect(h.codex.started).toHaveLength(2)
  })
})

describe('after a move', () => {
  beforeEach(async () => {
    s.threadStarted('new-1')
    await joined('new-1')
    await tick()
  })

  it('a lost connection joins the new thread again', async () => {
    server.dropConnections()
    await joined('new-1', 2)
    expect(joins()).toEqual(['new-1', 'new-1'])
    await tick()
    expect(boundTo()).toEqual(['thr-1', 'new-1'])
  })

  it('the row of the thread it left does not end the running session (task 4.1)', async () => {
    // Once listed, a past session's row has its thread's id, and this terminal was opened from it.
    await h.adapter.release({ harnuSessionId: 'row-1' }, 'stop')
    await h.adapter.resume!({ ...launchReq('thr-1', CWD), nativeId: 'thr-1' })
    const running = h.codex.started.at(-1)!
    script(running).threadStarted('new-2')
    await vi.waitFor(() => expect(boundTo().at(-1)).toBe('new-2'))
    await expect(
      h.adapter.resume!({ ...launchReq('thr-1', CWD), nativeId: 'thr-1' })
    ).rejects.toThrow(/already open/)
    expect(h.codex.live()).toEqual([running])
    // The same row opened again on the thread it went to is a restart of it.
    const again = await h.adapter.resume!({ ...launchReq('thr-1', CWD), nativeId: 'new-2' })
    expect(again.nativeId).toBe('new-2')
    expect(h.codex.live()).toHaveLength(1)
    expect(h.codex.live()).not.toContain(running)
  })

  it('both threads stay this row’s until it is closed', async () => {
    for (const id of ['thr-1', 'new-1']) {
      await expect(h.adapter.resume!({ ...launchReq('row-2', CWD), nativeId: id })).rejects.toThrow(
        /already open/
      )
      await h.adapter.release({ harnuSessionId: 'row-2' }, 'stop')
    }
    expect(h.codex.started).toHaveLength(1)
    await h.adapter.release({ harnuSessionId: 'row-1', nativeId: 'new-1' }, 'stop')
    expect(h.codex.live()).toEqual([])
    const again = await h.adapter.resume!({ ...launchReq('row-1', CWD), nativeId: 'new-1' })
    expect(again.nativeId).toBe('new-1')
  })
})

describe('who answers the requests of a conversation the terminal opens (stp-10)', () => {
  it('one of /new or /clear is told to ask the operator, before Harnu joins it', async () => {
    s.threadStarted('new-1')
    await joined('new-1')
    expect(updates()).toEqual([{ threadId: 'new-1', approvalsReviewer: 'user' }])
    const order = server.methods()
    expect(order.indexOf('thread/settings/update')).toBeLessThan(order.lastIndexOf('thread/resume'))
  })

  it('over a connection of its own, which closes', async () => {
    const before = sent('initialize').length
    s.threadStarted('new-1')
    await joined('new-1')
    // One for the settings, one for the save.
    await vi.waitFor(() => expect(sent('initialize')).toHaveLength(before + 2))
    await vi.waitFor(() => expect(server.sockets.size).toBe(1))
  })

  it('that connection answers no request', async () => {
    h.codex.on('thread/settings/update', (c) => {
      s.askCommand(7, 'new-1')
      c.reply({})
    })
    s.threadStarted('new-1')
    await joined('new-1')
    await tick(20)
    expect(server.frames.filter((f) => f.id === 7 && f.method === undefined)).toEqual([])
    expect(server.frames.filter((f) => f.method === undefined)).toEqual([])
    expect(rows().length).toBeGreaterThan(0)
  })

  it('is said once per conversation, never when a turn starts', async () => {
    s.threadStarted('new-1')
    await joined('new-1')
    s.startTurn('new-1', 'n1')
    s.endTurn('new-1', 'n1')
    s.startTurn('new-1', 'n2')
    await tick(20)
    expect(updates()).toHaveLength(1)
    s.threadStarted('new-2')
    await joined('new-2')
    expect(updates()).toEqual([
      { threadId: 'new-1', approvalsReviewer: 'user' },
      { threadId: 'new-2', approvalsReviewer: 'user' }
    ])
  })

  it('one that was there before is told too; a copy keeps what its source has', async () => {
    known['old-1'] = {}
    s.opened('old-1')
    await joined('old-1')
    expect(updates()).toEqual([{ threadId: 'old-1', approvalsReviewer: 'user' }])
    s.threadStarted('fork-1', { forkedFromId: 'old-1' })
    await joined('fork-1')
    await tick(20)
    // This copy has no turn, so Codex is made to save what it has already (T545 F8).
    expect(updates().slice(1)).toEqual([{ threadId: 'fork-1', approvalPolicy: 'on-request' }])
  })

  it.each([
    ['refuses it', (c: FakeCall) => c.fail('nope')],
    ['does not know it', (c: FakeCall) => c.fail('unknown method', -32601)],
    ['never answers', () => undefined]
  ])('a Codex that %s: the session goes on', async (_, answer) => {
    h.codex.on('thread/settings/update', answer)
    s.threadStarted('new-1')
    await joined('new-1')
    s.startTurn('new-1', 'n1')
    expect(h.states().at(-1)).toBe('working')
    expect(h.of('provider.error')).toEqual([])
    await vi.waitFor(() => expect(server.sockets.size).toBe(1))
  })

  it('a turn that starts meanwhile is joined at once, and once', async () => {
    const held: FakeCall[] = []
    h.codex.on('thread/settings/update', (c) => void held.push(c))
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    await tick(10)
    expect(joins()).toEqual([])
    s.status('new-1', 'active')
    await tick(10)
    expect(joins()).toEqual(['new-1'])
    held[0].reply({})
    await tick(10)
    expect(joins()).toEqual(['new-1'])
  })
})

describe('the row says when a model answers (stp-10)', () => {
  /** What Codex says of every thread it is asked about, as its config or its terminal set it. */
  let says: Record<string, unknown>
  beforeEach(() => {
    says = { approvalPolicy: 'on-request', approvalsReviewer: 'user' }
    h.codex.on('thread/resume', (c) => {
      const id = String(c.params.threadId)
      c.reply({ ...h.codex.threadAnswer(id), ...says })
      script(c.server).opened(id)
    })
  })
  const told = (): unknown[] =>
    h.of('session.metadata.updated').map((e) => [e.ref.nativeId, e.metadata.requestsAnsweredBy])
  const turn = async (id: string, turnId: string): Promise<void> => {
    const before = joins().length
    s.startTurn(id, turnId)
    await vi.waitFor(() => expect(joins().length).toBeGreaterThan(before))
    await tick()
    s.endTurn(id, turnId)
  }

  it('nothing is said while the operator answers', async () => {
    await turn('thr-1', 't1')
    s.threadStarted('new-1')
    await joined('new-1')
    await turn('new-1', 'n1')
    expect(told()).toEqual([])
  })

  it('“Approve for me” shows from the next turn, once, and “Ask for approval” ends it', async () => {
    says.approvalsReviewer = 'auto_review'
    await turn('thr-1', 't1')
    await turn('thr-1', 't2')
    expect(told()).toEqual([['thr-1', 'model']])
    says.approvalsReviewer = 'user'
    await turn('thr-1', 't3')
    expect(told()).toEqual([
      ['thr-1', 'model'],
      ['thr-1', 'operator']
    ])
    // It is the operator's own choice in Codex: Harnu never sets it back.
    expect(updates()).toEqual([])
  })

  it('/resume into a conversation a model answers says so when Codex does not take Harnu’s setting', async () => {
    says.approvalsReviewer = 'auto_review'
    h.codex.on('thread/settings/update', (c) => c.fail('unknown method', -32601))
    known['old-1'] = {}
    s.opened('old-1')
    await joined('old-1')
    await vi.waitFor(() => expect(told()).toEqual([['old-1', 'model']]))
  })

  describe('the first prompt of a conversation, before Codex took Harnu’s setting', () => {
    let held: FakeCall[]
    const WORKS = { id: 'new-1', status: { type: 'active', activeFlags: [] } }
    const seen = (): unknown[] =>
      h.of('session.metadata.updated').map((e) => [e.ref.nativeId, e.metadata])
    const answeredBy = (): unknown[] => told().filter((e) => (e as unknown[])[1] !== undefined)
    beforeEach(async () => {
      held = []
      h.codex.on('thread/settings/update', (c) => void held.push(c))
      s.threadStarted('new-1')
      await vi.waitFor(() => expect(held).toHaveLength(1))
    })

    it('a model reviews that turn: the row says so from its start to its end', async () => {
      says = { ...says, approvalsReviewer: 'auto_review', thread: WORKS }
      s.startTurn('new-1', 'n1')
      await vi.waitFor(() => expect(answeredBy()).toEqual([['new-1', 'model']]))
      // From here Codex names the operator, and the turn that runs still has the model.
      says.approvalsReviewer = 'user'
      held[0].reply({})
      await tick(20)
      expect(answeredBy()).toHaveLength(1)
      s.endTurn('new-1', 'n1')
      await vi.waitFor(() => expect(answeredBy().at(-1)).toEqual(['new-1', 'operator']))
      // What ran in that turn cannot be undone, so the row goes on to say that a model may have answered.
      const said = seen().map((e) => (e as [string, object])[1])
      expect(Object.assign({}, ...said)).toEqual({
        requestsAnsweredBy: 'operator',
        requestsSeen: 'not-all'
      })
    })

    it('Codex takes the setting between that turn’s start and its answer: a model may review it', async () => {
      says = { ...says, thread: WORKS }
      const answer = h.codex.scripted('thread/resume')
      const asked: FakeCall[] = []
      h.codex.on('thread/resume', (c) => void asked.push(c))
      s.startTurn('new-1', 'n1')
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      held[0].reply({})
      await tick(10)
      asked.forEach(answer)
      await vi.waitFor(() => expect(seen()).toEqual([['new-1', { requestsSeen: 'not-all' }]]))
    })

    it('a prompt after Codex took it is not in doubt', async () => {
      held[0].reply({})
      await joined('new-1')
      says = { ...says, thread: WORKS }
      s.startTurn('new-1', 'n1')
      await joined('new-1', 2)
      await tick()
      expect(seen()).toEqual([])
    })

    it('Codex names the operator already: which of the two came first is not known', async () => {
      says = { ...says, thread: WORKS }
      s.startTurn('new-1', 'n1')
      await vi.waitFor(() => expect(seen()).toEqual([['new-1', { requestsSeen: 'not-all' }]]))
    })

    it('a Codex that refused it and has the operator answer anyway is not in doubt', async () => {
      held[0].fail('nope')
      await joined('new-1')
      s.startTurn('new-1', 'n1')
      await joined('new-1', 2)
      await tick()
      expect(seen()).toEqual([])
    })
  })

  it('a conversation that works as it opens, with a model: the row says so, and after it that one may have answered', async () => {
    says.approvalsReviewer = 'auto_review'
    const status = { type: 'active', activeFlags: [] }
    says.thread = { id: 'new-1', status }
    h.codex.on('thread/settings/update', (c) => {
      says.approvalsReviewer = 'user'
      c.reply({})
    })
    s.threadStarted('new-1', { status })
    await vi.waitFor(() => expect(updates()).toHaveLength(1))
    await vi.waitFor(() => expect(told()).toContainEqual(['new-1', 'model']))
    s.endTurn('new-1', 'n1')
    await vi.waitFor(() => expect(told().at(-1)).toEqual(['new-1', 'operator']))
    expect(h.of('session.metadata.updated').map((e) => e.metadata)).toContainEqual({
      requestsSeen: 'not-all'
    })
  })

  it('a conversation that works as it opens is not made to save its settings: the turn does that', async () => {
    const status = { type: 'active', activeFlags: [] }
    says.thread = { id: 'new-1', status }
    s.threadStarted('new-1', { status })
    await joined('new-1')
    await tick(20)
    const ofNew = sent('thread/settings/update').filter((p) => p.threadId === 'new-1')
    expect(ofNew).toEqual([{ threadId: 'new-1', approvalsReviewer: 'user' }])
  })

  it('a late word about the conversation the row has left changes nothing', async () => {
    const held: FakeCall[] = []
    const answer = h.codex.scripted('thread/resume')
    h.codex.on('thread/resume', (c) =>
      c.params.threadId === 'thr-1' ? void held.push(c) : answer(c)
    )
    s.startTurn('thr-1', 't1')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    s.threadStarted('new-1')
    await joined('new-1')
    await tick()
    held[0].reply({ ...h.codex.threadAnswer('thr-1'), approvalsReviewer: 'auto_review' })
    await tick(10)
    expect(told()).toEqual([])
  })

  it('a lost connection inside a turn a model reviews does not end the warning', async () => {
    says.approvalsReviewer = 'auto_review'
    s.startTurn('thr-1', 't1')
    await vi.waitFor(() => expect(told()).toEqual([['thr-1', 'model']]))
    // “Ask for approval” counts from the next turn.
    says = {
      ...says,
      approvalsReviewer: 'user',
      thread: { id: 'thr-1', status: { type: 'active' } }
    }
    server.dropConnections()
    await joined('thr-1', 2)
    await tick(10)
    expect(told()).toHaveLength(1)
    s.endTurn('thr-1', 't1')
    await vi.waitFor(() => expect(told().at(-1)).toEqual(['thr-1', 'operator']))
  })

  it('so does one of /new, when Codex did not take Harnu’s setting', async () => {
    says.approvalsReviewer = 'auto_review'
    h.codex.on('thread/settings/update', (c) => c.fail('unknown method', -32601))
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(told()).toEqual([['new-1', 'model']]))
  })

  it('moving on to a conversation the operator answers ends it', async () => {
    says.approvalsReviewer = 'auto_review'
    await turn('thr-1', 't1')
    says.approvalsReviewer = 'user'
    s.threadStarted('new-1')
    await vi.waitFor(() =>
      expect(told()).toEqual([
        ['thr-1', 'model'],
        ['new-1', 'operator']
      ])
    )
  })

  it('an answer that leaves it out is not taken for the operator', async () => {
    delete says.approvalsReviewer
    h.codex.on('thread/resume', (c) =>
      c.reply({ thread: { id: c.params.threadId, status: { type: 'active' } }, ...says })
    )
    await turn('thr-1', 't1')
    expect(told()).toEqual([['thr-1', 'model']])
  })

  it('a session that asks nothing has nobody answer', async () => {
    says = { approvalPolicy: 'never', approvalsReviewer: 'auto_review' }
    await turn('thr-1', 't1')
    expect(told()).toEqual([])
  })

  it('after a lost connection it is asked again', async () => {
    says.approvalsReviewer = 'auto_review'
    server.dropConnections()
    await vi.waitFor(() => expect(told()).toEqual([['thr-1', 'model']]))
  })

  it('Codex failing to say changes nothing, and asking never hides a later /resume', async () => {
    h.codex.on('thread/resume', (c) => c.fail('busy'))
    s.startTurn('thr-1', 't1')
    await joined('thr-1')
    await tick()
    expect(told()).toEqual([])
    expect(h.states().at(-1)).toBe('working')
    h.codex.on('thread/resume', (c) => {
      c.reply(h.codex.threadAnswer(String(c.params.threadId)))
      script(c.server).opened(String(c.params.threadId))
    })
    s.threadStarted('new-1')
    await joined('new-1')
    known['thr-1'] = {}
    s.opened('thr-1')
    await vi.waitFor(() => expect(boundTo().at(-1)).toBe('thr-1'))
  })
})

describe('a read-only session whose terminal opens another conversation (stp-10)', () => {
  const READ_ONLY = {
    approvalsReviewer: 'user',
    approvalPolicy: 'on-request',
    sandboxPolicy: { type: 'readOnly' }
  }
  /** What the config of the operator gives a conversation nobody sets. */
  let sandbox: Record<string, Record<string, unknown> | undefined>
  let takesIt: boolean
  const started = async (posture: 'ask' | 'read-only' | 'bypass'): Promise<void> => {
    await h.adapter.launch(launchReq('row-2', CWD, { posture }))
    readOnlyAtStart = posture === 'read-only' ? 1 : 0
    server = h.codex.started[1]
    s = script(server)
  }
  beforeEach(() => {
    sandbox = {}
    takesIt = true
    h.codex.on('thread/settings/update', (c) => {
      if (!takesIt) return c.fail('unknown method', -32601)
      sandbox[String(c.params.threadId)] = c.params.sandboxPolicy as Record<string, unknown>
      c.reply({})
    })
    h.codex.on('thread/resume', (c) => {
      const id = String(c.params.threadId)
      const own = { type: id.startsWith('thr-') ? 'readOnly' : 'workspaceWrite' }
      c.reply({
        ...h.codex.threadAnswer(id),
        approvalPolicy: 'on-request',
        sandbox: sandbox[id] ?? own
      })
      script(c.server).opened(id)
    })
  })
  /** After what a read-only session says of itself at its start. */
  const told = (): unknown[] =>
    h
      .of('session.metadata.updated')
      .map((e) => [e.ref.nativeId, e.metadata])
      .slice(readOnlyAtStart)
  let readOnlyAtStart: number

  it('says at its start that it is one, for what the app tells about read-only', async () => {
    await started('read-only')
    const said = h.of('session.metadata.updated')
    expect(said.map((e) => e.metadata)).toEqual([{ readOnly: 'holds' }])
    expect(said[0].ref).toEqual({ harnuSessionId: 'row-2', nativeId: boundTo().at(-1) })
  })

  describe('one opened again, or copied, that nobody names a posture for', () => {
    const open = async (how: 'resume' | 'fork', from: string): Promise<void> => {
      const { posture: _p, ...req } = launchReq('row-2', CWD)
      h.codex.on('thread/fork', (c) =>
        c.reply({
          ...h.codex.threadAnswer('fork-1'),
          sandbox: { type: from.startsWith('thr-') ? 'readOnly' : 'workspaceWrite' }
        })
      )
      if (how === 'resume') await h.adapter.resume!({ ...req, nativeId: from })
      else await h.adapter.fork!({ ...req, fromNativeId: from })
      readOnlyAtStart = 0
      server = h.codex.started[1]
      s = script(server)
      s.threadStarted('new-1')
      await joined('new-1')
      await tick()
    }

    it.each(['resume', 'fork'] as const)(
      '%s of a read-only one: it says so, and /new stays read-only',
      async (how) => {
        await open(how, 'thr-9')
        expect(updates()).toEqual([{ threadId: 'new-1', ...READ_ONLY }])
        expect(told()).toEqual([[how === 'fork' ? 'fork-1' : 'thr-9', { readOnly: 'holds' }]])
      }
    )

    it.each(['resume', 'fork'] as const)(
      '%s of one that can write: /new keeps the config’s sandbox',
      async (how) => {
        await open(how, 'old-9')
        expect(updates()).toEqual([{ threadId: 'new-1', approvalsReviewer: 'user' }])
        expect(told()).toEqual([])
      }
    )
  })

  it('one opened again that nobody names a posture for warns when it goes to one that can write', async () => {
    takesIt = false
    const { posture: _p, ...req } = launchReq('row-2', CWD)
    await h.adapter.resume!({ ...req, nativeId: 'thr-9' })
    readOnlyAtStart = 1
    server = h.codex.started[1]
    script(server).threadStarted('new-1')
    await vi.waitFor(() => expect(told()).toEqual([['new-1', { readOnly: 'can-write' }]]))
  })

  it('one opened again as Ask is what its posture says, whatever Codex kept', async () => {
    await h.adapter.resume!({ ...launchReq('row-2', CWD, { posture: 'ask' }), nativeId: 'thr-9' })
    server = h.codex.started[1]
    script(server).threadStarted('new-1')
    await joined('new-1')
    expect(updates()).toEqual([{ threadId: 'new-1', approvalsReviewer: 'user' }])
    expect(h.of('session.metadata.updated')).toEqual([])
  })

  it('/new and /clear stay read-only, and no folder is named', async () => {
    await started('read-only')
    s.threadStarted('new-1')
    await joined('new-1')
    expect(updates()).toEqual([{ threadId: 'new-1', ...READ_ONLY }])
    await tick()
    expect(told()).toEqual([])
  })

  it.each(['ask', 'bypass'] as const)('%s gets the reviewer and nothing else', async (posture) => {
    await started(posture)
    s.threadStarted('new-1')
    await joined('new-1')
    await tick()
    expect(updates()).toEqual([{ threadId: 'new-1', approvalsReviewer: 'user' }])
    expect(told()).toEqual([])
  })

  it('a Codex that does not take it: the row says the conversation can write', async () => {
    takesIt = false
    await started('read-only')
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(told()).toEqual([['new-1', { readOnly: 'can-write' }]]))
  })

  it('/resume into one that can write makes it read-only', async () => {
    await started('read-only')
    known['old-1'] = {}
    s.opened('old-1')
    await joined('old-1')
    expect(updates()).toEqual([{ threadId: 'old-1', ...READ_ONLY }])
    await tick()
    expect(told()).toEqual([])
  })

  it('the row says it of one that stays able to write, until a read-only one is open', async () => {
    takesIt = false
    await started('read-only')
    known['old-1'] = {}
    s.opened('old-1')
    await vi.waitFor(() => expect(told()).toEqual([['old-1', { readOnly: 'can-write' }]]))
    takesIt = true
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(told().at(-1)).toEqual(['new-1', { readOnly: 'holds' }]))
  })

  it('what the operator opens up in the terminal shows from the next turn', async () => {
    await started('read-only')
    const id = server.frames.find((f) => f.method === 'thread/name/set')!.params!.threadId as string
    sandbox[id] = { type: 'dangerFullAccess' }
    s.startTurn(id, 't1')
    await vi.waitFor(() => expect(told()).toEqual([[id, { readOnly: 'can-write' }]]))
  })

  it('a lost connection inside a turn a model reviews there ends neither warning', async () => {
    await started('read-only')
    const id = server.frames.find((f) => f.method === 'thread/name/set')!.params!.threadId as string
    let approvalsReviewer = 'auto_review'
    h.codex.on('thread/resume', (c) =>
      c.reply({
        thread: { id, status: { type: 'active' } },
        approvalPolicy: 'on-request',
        sandbox: { type: 'dangerFullAccess' },
        approvalsReviewer
      })
    )
    s.startTurn(id, 't1')
    const both = [[id, { requestsAnsweredBy: 'model', readOnly: 'can-write' }]]
    await vi.waitFor(() => expect(told()).toEqual(both))
    approvalsReviewer = 'user' // it counts from the next turn
    server.dropConnections()
    await joined(id, 2)
    await tick(10)
    expect(told()).toEqual(both)
  })
})
