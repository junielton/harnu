/**
 * T545 stp-10: the terminal opens another conversation while Harnu's connection to Codex is down. Nobody
 * tells it later, so Harnu asks what the server has open. The shapes are the ones recorded on 0.180.0
 * (`docs/studies/T545-F5-codex-0.180-recheck.md`, R10).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdapterEvent, Posture } from '../src/shared/agent-adapter'
import type { FakeCall, FakeServer } from './fakes/codex-server'
import {
  codexHarness,
  codexId,
  launchReq,
  script,
  tick,
  type CodexHarness
} from './helpers/codex-harness'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const CWD = '/work/example-web'
const ACTIVE = { type: 'active', activeFlags: [] }
const IDLE = { type: 'idle' }

interface Thread {
  status?: unknown
  /** When its last turn began, in ms. Absent: it has none. */
  turnAt?: number
  over?: Record<string, unknown>
  reviewer?: string
  sandbox?: string
  policy?: string
}

let h: CodexHarness
let server: FakeServer
let s: ReturnType<typeof script>
/** What the server has open, beside the session's first conversation. */
let open: Record<string, Thread>
/** While true a connection is refused. */
let down: boolean

/** `lookAgainMs`: how long Harnu waits before it asks again on its own. */
async function setUp(lookAgainMs?: number): Promise<void> {
  open = {}
  down = false
  h = await codexHarness({
    reconnectDelaysMs: Array(500).fill(1),
    ...(lookAgainMs === undefined ? {} : { lookAgainMs }),
    openSocket: (path) => {
      const socket = h.codex.openSocket(down ? '/nowhere' : path)
      return socket
    }
  })
  h.codex.on('thread/loaded/list', (c) =>
    c.reply({ data: ['thr-1', ...Object.keys(open)].sort(), nextCursor: null })
  )
  h.codex.on('thread/read', (c) => {
    const id = String(c.params.threadId)
    const t = open[id]
    if (!t) return c.fail('thread not found')
    c.reply({
      thread: {
        id,
        parentThreadId: null,
        forkedFromId: null,
        ephemeral: false,
        threadSource: 'user',
        preview: t.turnAt === undefined ? '' : 'a prompt',
        status: t.status ?? IDLE,
        ...t.over
      }
    })
  })
  h.codex.on('thread/turns/list', (c) => {
    const at = open[String(c.params.threadId)]?.turnAt
    const data = at === undefined ? [] : [{ id: 'turn-x', startedAt: Math.floor(at / 1000) }]
    c.reply({ data, nextCursor: null })
  })
  h.codex.on('thread/resume', (c) => {
    const id = String(c.params.threadId)
    const t = open[id]
    c.reply({
      ...h.codex.threadAnswer(id, t?.status ?? IDLE),
      approvalPolicy: t?.policy ?? 'on-request',
      approvalsReviewer: t ? (t.reviewer ?? 'auto_review') : 'user',
      sandbox: { type: t ? (t.sandbox ?? 'workspaceWrite') : 'readOnly' }
    })
    script(c.server).opened(id)
  })
  h.codex.on('thread/settings/update', (c) => {
    const t = open[String(c.params.threadId)]
    if (t) {
      if (c.params.approvalsReviewer) t.reviewer = String(c.params.approvalsReviewer)
      if (c.params.sandboxPolicy) t.sandbox = 'readOnly'
    }
    c.reply({})
  })
}
beforeEach(() => setUp())
afterEach(() => h.adapter.dispose())

async function launch(posture: Posture = 'ask'): Promise<void> {
  await h.adapter.launch(launchReq('row-1', CWD, { posture }))
  server = h.codex.started[0]
  s = script(server)
}

/** The connection goes, `act` happens in the terminal, and it comes back. */
async function gap(act: () => void): Promise<void> {
  const before = sent('thread/loaded/list').length
  down = true
  server.dropConnections()
  act()
  await tick(10)
  down = false
  await vi.waitFor(() => expect(sent('thread/loaded/list').length).toBeGreaterThan(before))
  await tick(15)
}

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
const boundTo = (): string[] => h.of('identity.bound').map((e) => e.nativeId)
/** The rows whose terminal went elsewhere, as the app is told: no line on the row says it. */
const left = (): string[] =>
  h
    .of('session.metadata.updated')
    .flatMap((e) => (e.metadata.terminalLeft ? [e.ref.nativeId!] : []))
const told = (): unknown[] =>
  h
    .of('session.metadata.updated')
    .filter((e) => !e.metadata.terminalLeft)
    .filter((e) => !('readOnly' in e.metadata && e.metadata.readOnly === 'holds'))
    .map((e) => [e.ref.nativeId, e.metadata])
const asks = (threadId: string): AdapterEvent[] => {
  s.askCommand(9, threadId)
  return h.of('approval.requested')
}

describe('a read-only session, and what ran in a conversation of its before Harnu set it', () => {
  const MAYBE = { readOnlySoFar: 'maybe-not' }
  const idAt = (ms: number, n = 0): string => codexId(Date.now() + ms, n)
  const soFar = (): unknown[] =>
    h
      .of('session.metadata.updated')
      .flatMap(({ ref, metadata: { readOnlySoFar } }) =>
        readOnlySoFar ? [[ref.nativeId, { readOnlySoFar }]] : []
      )
  /** What the config gives it: everything, and nobody is asked. */
  const NEVER = { sandbox: 'dangerFullAccess', policy: 'never' }

  it.each([
    ['one that asks', { sandbox: 'workspaceWrite' }],
    ['one that never asks', NEVER]
  ])('a turn that ended in the gap, in %s: the row says it may have written', async (_, config) => {
    await launch('read-only')
    const id = idAt(1000)
    await gap(() => void (open[id] = { turnAt: Date.now() + 1000, ...config }))
    expect(boundTo()).toEqual(['thr-1', id])
    await vi.waitFor(() => expect(open[id].sandbox).toBe('readOnly'))
    await tick(20)
    expect(soFar()).toEqual([[id, MAYBE]])
    // It is read-only from here on, and still the row says what was.
    s.startTurn(id, 'n2')
    s.endTurn(id, 'n2')
    await tick(20)
    expect(h.of('session.metadata.updated').at(-1)!.metadata).not.toMatchObject({
      readOnly: 'can-write'
    })
    expect(soFar()).toHaveLength(1)
  })

  it('one that runs yet: the row says it can write, and after it that it may have', async () => {
    await launch('read-only')
    const id = idAt(1000)
    await gap(() => void (open[id] = { status: ACTIVE, turnAt: Date.now() + 1000, ...NEVER }))
    await vi.waitFor(() => expect(told()).toContainEqual([id, { readOnly: 'can-write' }]))
    open[id].status = IDLE
    s.endTurn(id, 'n1')
    await vi.waitFor(() =>
      expect(h.of('session.metadata.updated').at(-1)!.metadata).toEqual({ readOnly: 'holds' })
    )
    expect(soFar()).toEqual([[id, MAYBE]])
  })

  it('one whose config is read-only too: nothing is said', async () => {
    await launch('read-only')
    const id = idAt(1000)
    await gap(
      () => void (open[id] = { turnAt: Date.now() + 1000, sandbox: 'readOnly', reviewer: 'user' })
    )
    expect(boundTo()).toEqual(['thr-1', id])
    await tick(20)
    expect(told()).toEqual([])
  })

  it('of an Ask session: nothing is said of read-only', async () => {
    await launch()
    const id = idAt(1000)
    await gap(() => void (open[id] = { turnAt: Date.now() + 1000, ...NEVER }))
    await tick(20)
    expect(soFar()).toEqual([])
  })

  it('one the row does not go to, as a later one is on screen', async () => {
    await launch('read-only')
    const [a, b] = [idAt(1000, 1), idAt(2000, 2)]
    await gap(() => {
      open[a] = { turnAt: Date.now() + 1000, ...NEVER }
      open[b] = { turnAt: Date.now() + 4000, sandbox: 'readOnly', reviewer: 'user' }
    })
    await vi.waitFor(() => expect(soFar()).toEqual([[b, MAYBE]]))
  })

  it('one Codex cannot describe, and a list it does not give', async () => {
    await launch('read-only')
    h.codex.on('thread/loaded/list', (c) => c.fail('no'))
    await gap(() => undefined)
    await vi.waitFor(() => expect(soFar()).toEqual([['thr-1', MAYBE]]))
  })

  it('a later /new ends it: Harnu saw all of that one', async () => {
    await launch('read-only')
    const id = idAt(1000)
    await gap(() => void (open[id] = { turnAt: Date.now() + 1000, ...NEVER }))
    await vi.waitFor(() => expect(soFar()).toHaveLength(1))
    open['new-2'] = {}
    s.threadStarted('new-2')
    await vi.waitFor(() => expect(soFar().at(-1)).toEqual(['new-2', { readOnlySoFar: 'held' }]))
  })

  it('a first prompt that is faster than Harnu: nobody can say, so the row does', async () => {
    await launch('read-only')
    let reply: () => void = () => {}
    const answer = h.codex.scripted('thread/settings/update')
    h.codex.on('thread/settings/update', (c) => void (reply = () => answer(c)))
    open['new-1'] = { ...NEVER }
    s.threadStarted('new-1')
    await tick()
    open['new-1'].status = ACTIVE
    s.startTurn('new-1', 'n1')
    await tick()
    reply()
    await vi.waitFor(() => expect(soFar()).toEqual([['new-1', MAYBE]]))
  })
})

describe('a Codex that refuses who answers', () => {
  const MAY = { requestsSeen: 'not-all' }
  const idAt = (ms: number, n = 0): string => codexId(Date.now() + ms, n)
  /** Codex refuses the setting until the answer is called. */
  const refusing = (): (() => void) => {
    const answer = h.codex.scripted('thread/settings/update')
    h.codex.on('thread/settings/update', (c) => c.fail('no'))
    return () => h.codex.on('thread/settings/update', answer)
  }

  it('of a conversation found in a gap: the row says so before its first prompt', async () => {
    await launch()
    const id = idAt(1000)
    refusing()
    await gap(() => void (open[id] = {}))
    expect(boundTo()).toEqual(['thr-1'])
    await vi.waitFor(() => expect(told()).toEqual([['thr-1', MAY]]))
    // Where the terminal is, is not in doubt.
    expect(left()).toEqual(['thr-1'])
  })

  it('Harnu tries again by itself until Codex takes it, and then no more', async () => {
    await h.adapter.dispose()
    await setUp(5)
    await launch()
    const id = idAt(1000)
    const takes = refusing()
    await gap(() => void (open[id] = {}))
    await vi.waitFor(() => expect(updates().length).toBeGreaterThan(3))
    const warned = h.logged.length
    await tick(30)
    expect(h.logged).toHaveLength(warned)
    expect(left()).toEqual(['thr-1'])
    takes()
    await vi.waitFor(() => expect(open[id].reviewer).toBe('user'))
    await tick(20)
    const sentBy = updates().length
    await tick(40)
    expect(updates()).toHaveLength(sentBy)
    Object.assign(open[id], { status: ACTIVE, turnAt: Date.now() + 2000 })
    s.startTurn(id, 'n1')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    await tick(20)
    expect(JSON.stringify(told())).not.toContain('model')
  })

  it('also when it cannot describe the conversation', async () => {
    await h.adapter.dispose()
    await setUp(5)
    await launch()
    const id = idAt(1000)
    const takes = refusing()
    h.codex.on('thread/read', (c) => c.fail('no'))
    await gap(() => void (open[id] = {}))
    takes()
    await vi.waitFor(() => expect(open[id].reviewer).toBe('user'))
  })

  it('of one the row does not go to, which worked in the gap: tried again too', async () => {
    await h.adapter.dispose()
    await setUp(5)
    await launch()
    const [a, b] = [idAt(1000, 1), idAt(2000, 2)]
    const answer = h.codex.scripted('thread/settings/update')
    let fails = true
    h.codex.on('thread/settings/update', (c) =>
      fails && c.params.threadId === a ? c.fail('no') : answer(c)
    )
    await gap(() => {
      open[a] = { turnAt: Date.now() + 1000 }
      open[b] = { turnAt: Date.now() + 4000 }
    })
    expect(boundTo()).toEqual(['thr-1', b])
    await vi.waitFor(() =>
      expect(updates().filter((u) => u.threadId === a).length).toBeGreaterThan(2)
    )
    fails = false
    await vi.waitFor(() => expect(open[a].reviewer).toBe('user'))
  })

  it.each(['found in a gap', 'of an ordinary /new'])(
    'at each turn of the one on the row, %s, until it is taken',
    async (how) => {
      await launch()
      const id = idAt(1000)
      const takes = refusing()
      if (how === 'found in a gap') await gap(() => void (open[id] = {}))
      else {
        open[id] = {}
        s.threadStarted(id)
        await vi.waitFor(() => expect(told()).toEqual([[id, { requestsAnsweredBy: 'model' }]]))
      }
      for (const turn of ['n1', 'n2', 'n3']) {
        const before = updates().length
        Object.assign(open[id], { status: ACTIVE, turnAt: Date.now() + 2000 })
        s.startTurn(id, turn)
        await vi.waitFor(() => expect(updates().length).toBeGreaterThan(before))
        await vi.waitFor(() => expect(told()).toContainEqual([id, { requestsAnsweredBy: 'model' }]))
        open[id].status = IDLE
        if (turn === 'n3') takes()
        s.endTurn(id, turn)
        await tick(20)
      }
      await vi.waitFor(() => expect(open[id].reviewer).toBe('user'))
      await vi.waitFor(() =>
        expect(told().at(-1)).toEqual([id, { requestsAnsweredBy: 'operator' }])
      )
      expect(told()).toContainEqual([expect.anything(), MAY])
      const all = updates().length
      s.startTurn(id, 'n4')
      await tick(20)
      expect(updates()).toHaveLength(all)
    }
  )

  it.each(['can join it then', 'cannot join it yet'])(
    'and Harnu could not join it either: tried again when a turn starts, if Harnu %s',
    async (then) => {
      await launch()
      const takes = refusing()
      const resume = h.codex.scripted('thread/resume')
      h.codex.on('thread/resume', (c) => (c.params.threadId === 'new-1' ? c.fail('no') : resume(c)))
      open['new-1'] = {}
      s.threadStarted('new-1')
      await vi.waitFor(() => expect(updates()).toHaveLength(1))
      await tick(10)
      takes()
      if (then === 'can join it then') h.codex.on('thread/resume', resume)
      open['new-1'].status = ACTIVE
      s.startTurn('new-1', 'n1')
      await vi.waitFor(() => expect(open['new-1'].reviewer).toBe('user'))
      expect(told()).toContainEqual(['new-1', expect.objectContaining(MAY)])
    }
  )

  it('the terminal goes on to one Harnu hears of meanwhile: nothing is in doubt there', async () => {
    await launch()
    const id = idAt(1000)
    const held: FakeCall[] = []
    const answer = h.codex.scripted('thread/settings/update')
    h.codex.on('thread/settings/update', (c) =>
      c.params.threadId === id ? void held.push(c) : answer(c)
    )
    await gap(() => void (open[id] = {}))
    open['new-2'] = {}
    s.threadStarted('new-2')
    await vi.waitFor(() => expect(open['new-2'].reviewer).toBe('user'))
    held.forEach((c) => c.fail('no'))
    await tick(20)
    expect(JSON.stringify(told())).not.toContain('not-all')
  })

  it('one that refuses does not hear it over and over between two turns', async () => {
    await launch()
    refusing()
    open['new-1'] = {}
    s.threadStarted('new-1')
    await tick(20)
    s.startTurn('new-1', 'n1')
    s.endTurn('new-1', 'n1')
    await tick(60)
    expect(updates().length).toBeLessThanOrEqual(3)
  })
})

describe('the settings of a /new that went with the connection', () => {
  const lostWith = async (posture: Posture, turnAt: (now: number) => number): Promise<string> => {
    await launch(posture)
    const id = codexId(Date.now() + 1000)
    const answer = h.codex.scripted('thread/settings/update')
    h.codex.on('thread/settings/update', (c) => c.fail('no'))
    open[id] = { sandbox: 'dangerFullAccess' }
    s.threadStarted(id)
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    await tick(20)
    h.codex.on('thread/settings/update', answer)
    await gap(() => void (open[id].turnAt = turnAt(Date.now())))
    await vi.waitFor(() => expect(open[id].reviewer).toBe('user'))
    await tick(20)
    return id
  }

  it('a turn ran there in the gap: the row says what may have happened', async () => {
    const id = await lostWith('read-only', (now) => now + 1000)
    expect(told()).toContainEqual([id, { requestsSeen: 'not-all', readOnlySoFar: 'maybe-not' }])
  })

  it('Codex cannot say whether one ran there: the row says what may have happened', async () => {
    const turns = h.codex.scripted('thread/turns/list')
    h.codex.on('thread/turns/list', (c) =>
      server.frames.some((f) => f.method === 'thread/loaded/list') ? c.fail('no') : turns(c)
    )
    const id = await lostWith('read-only', (now) => now - 60_000)
    expect(told()).toContainEqual([id, { requestsSeen: 'not-all', readOnlySoFar: 'maybe-not' }])
  })

  it('no turn ran there since: nothing more is said', async () => {
    await lostWith('read-only', (now) => now - 60_000)
    expect(JSON.stringify(told())).not.toMatch(/not-all|maybe-not/)
  })
})

describe('a conversation of /new that Harnu did not hear of', () => {
  it('asks the operator, and the row goes to it when it starts to work', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    await gap(() => void (open[id] = {}))
    expect(updates()).toEqual([{ threadId: id, approvalsReviewer: 'user' }])
    // Nobody can say yet that the terminal still shows it.
    expect(boundTo()).toEqual(['thr-1'])

    open[id] = { ...open[id], status: ACTIVE, turnAt: Date.now() }
    s.startTurn(id, 'n1')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    await vi.waitFor(() => expect(sent('thread/resume').at(-1)?.threadId).toBe(id))
    asks(id)
    await vi.waitFor(() =>
      expect(h.of('approval.requested').map((e) => e.ref.nativeId)).toEqual([id])
    )
    expect(updates()).toHaveLength(1)
    expect(told()).toEqual([])
  })

  it('that works already: the row goes at once, and says a model answers until that turn ends', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    await gap(() => void (open[id] = { status: ACTIVE, turnAt: Date.now() + 1000 }))
    await vi.waitFor(() => expect(updates()).toHaveLength(1))
    expect(boundTo()).toEqual(['thr-1', id])
    expect(h.states().at(-1)).toBe('working')
    // Codex names the operator from now on, but the turn that runs keeps the one it began with.
    await tick(20)
    expect(told()).toEqual([
      [id, { requestsAnsweredBy: 'model' }],
      [id, { requestsSeen: 'not-all' }]
    ])
    open[id].status = IDLE
    s.endTurn(id, 'turn-x')
    await vi.waitFor(() => expect(told().at(-1)).toEqual([id, { requestsAnsweredBy: 'operator' }]))
  })

  it('whose turn is over: the row goes to it and says that a model may have answered', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    await gap(() => void (open[id] = { turnAt: Date.now() + 1000 }))
    expect(boundTo()).toEqual(['thr-1', id])
    await vi.waitFor(() => expect(updates()).toHaveLength(1))
    await vi.waitFor(() =>
      expect(told()).toEqual([
        [id, { requestsAnsweredBy: 'model' }],
        [id, { requestsSeen: 'not-all' }],
        [id, { requestsAnsweredBy: 'operator' }]
      ])
    )
    // The next conversation Harnu hears of is not in doubt.
    s.threadStarted('new-2')
    open['new-2'] = {}
    await vi.waitFor(() => expect(told().at(-1)).toEqual(['new-2', { requestsSeen: 'all' }]))
  })

  it.each([
    ['worked in the gap', true],
    ['starts to work later', false]
  ])('that %s is not taken for an empty one', async (_name, inGap) => {
    await launch()
    const at = Date.now() + 1000
    const id = codexId(at)
    await gap(() => void (open[id] = inGap ? { turnAt: at } : {}))
    if (!inGap) s.status(id, 'active')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    expect(h.of('identity.bound').map((e) => e.blank)).toEqual([undefined, undefined])
  })

  it('nothing is said when Codex’s own settings have the operator answer', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    await gap(() => void (open[id] = { turnAt: Date.now() + 1000, reviewer: 'user' }))
    expect(boundTo()).toEqual(['thr-1', id])
    expect(told()).toEqual([])
  })

  it('in a read-only session gets its sandbox too', async () => {
    await launch('read-only')
    const id = codexId(Date.now() + 1000)
    await gap(() => void (open[id] = {}))
    expect(updates()).toEqual([
      {
        threadId: id,
        approvalsReviewer: 'user',
        approvalPolicy: 'on-request',
        sandboxPolicy: { type: 'readOnly' }
      }
    ])
  })

  it('several in one gap are all set, and the row goes to the one that works', async () => {
    await launch()
    const ids = [1, 2, 3].map((n) => codexId(Date.now() + 1000 + n, n))
    await gap(() => ids.forEach((id) => (open[id] = {})))
    expect(updates().map((u) => u.threadId)).toEqual(ids)
    expect(boundTo()).toEqual(['thr-1'])
    open[ids[1]].status = ACTIVE
    s.status(ids[1], 'active')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', ids[1]]))
  })

  it('of two that worked, the row goes to the last one', async () => {
    await launch()
    const [a, b] = [1, 2].map((n) => codexId(Date.now() + 1000 + n, n))
    await gap(() => {
      open[a] = { turnAt: Date.now() + 5000, reviewer: 'user' }
      open[b] = { turnAt: Date.now() + 2000, reviewer: 'user' }
    })
    expect(boundTo()).toEqual(['thr-1', a])
    // Nobody looked at who answered in the other one.
    expect(told()).toEqual([[a, { requestsSeen: 'not-all' }]])
  })

  it('that starts to work while Harnu is still looking is not lost', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    const read = h.codex.scripted('thread/read')
    h.codex.on('thread/read', (c) => {
      read(c)
      s.status(id, 'active')
    })
    await gap(() => void (open[id] = {}))
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
  })
})

describe('more than one gap, more than one conversation', () => {
  it('an update that the lost connection took with it is sent again', async () => {
    await launch()
    const take = h.codex.scripted('thread/settings/update')
    let cut = true
    h.codex.on('thread/settings/update', (c) => {
      if (!cut) return take(c)
      cut = false
      down = true
      server.dropConnections()
    })
    open['new-1'] = {}
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(updates()).toHaveLength(1))
    await tick(10)
    down = false
    // Beside them Codex is made to save what the new conversation has already (T545 F8).
    const given = () => updates().filter((p) => 'approvalsReviewer' in p)
    await vi.waitFor(() => expect(given()).toHaveLength(2))
    expect(given()[1]).toEqual({ threadId: 'new-1', approvalsReviewer: 'user' })
    expect(boundTo()).toEqual(['thr-1', 'new-1'])
    await vi.waitFor(() =>
      expect(told().at(-1)).toEqual(['new-1', { requestsAnsweredBy: 'operator' }])
    )
  })

  it('one found in a gap that works in the next one gets the row', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    await gap(() => void (open[id] = {}))
    expect(boundTo()).toEqual(['thr-1'])
    await gap(() => void (open[id].turnAt = Date.now() + 1000))
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    // It has asked the operator since the first gap: nothing is sent again, nothing is in doubt.
    expect(updates()).toHaveLength(1)
    await tick(10)
    expect(told()).toEqual([])
  })

  it('the row goes on to another one found when that starts to work', async () => {
    await launch()
    const [a, b] = [1, 2].map((n) => codexId(Date.now() + 1000 + n, n))
    await gap(() => {
      open[a] = { turnAt: Date.now() + 1000, reviewer: 'user' }
      open[b] = {}
    })
    expect(boundTo()).toEqual(['thr-1', a])
    open[b].status = ACTIVE
    s.startTurn(b, 'n1')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', a, b]))
    // The one it left tells of itself again: the row stays.
    s.status(a, 'active')
    await tick(10)
    expect(boundTo()).toEqual(['thr-1', a, b])
  })

  it('of two that worked with a model, the one the row does not go to asks the operator too', async () => {
    await launch()
    const [a, b] = [1, 2].map((n) => codexId(Date.now() + 1000 + n, n))
    await gap(() => {
      open[a] = { turnAt: Date.now() + 2000 }
      open[b] = { turnAt: Date.now() + 5000 }
    })
    expect(boundTo()).toEqual(['thr-1', b])
    await vi.waitFor(() =>
      expect(
        updates()
          .map((u) => u.threadId)
          .sort()
      ).toEqual([a, b].sort())
    )
  })

  it('a turn between two gaps is not one of the second', async () => {
    const real = Date.now
    let late = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + late)
    try {
      await launch()
      await gap(() => undefined)
      const between = real() + 30_000
      late = 60_000
      const id = codexId(real() - 60_000)
      await gap(() => void (open[id] = { turnAt: between }))
      await vi.waitFor(() => expect(updates()).toHaveLength(1))
      expect(boundTo()).toEqual(['thr-1'])
    } finally {
      clock.mockRestore()
    }
  })

  it('a list in pages is read to its end', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    await gap(() => {
      open[id] = {}
      h.codex.on('thread/loaded/list', (c) =>
        c.reply(
          c.params.cursor === 'p2'
            ? { data: [id], nextCursor: null }
            : { data: ['thr-1'], nextCursor: 'p2' }
        )
      )
    })
    await vi.waitFor(() => expect(updates()).toHaveLength(1))
  })

  it('a list that never ends is not read for ever: the row says it', async () => {
    await launch()
    h.codex.on('thread/loaded/list', (c) => c.reply({ data: ['thr-1'], nextCursor: 'more' }))
    await gap(() => undefined)
    await vi.waitFor(() => expect(told()).toEqual([['thr-1', { requestsSeen: 'not-all' }]]))
    expect(sent('thread/loaded/list').length).toBeLessThanOrEqual(50)
  })
})

describe('whether its terminal left the conversation', () => {
  const failing = (method: string): (() => void) => {
    const answer = h.codex.scripted(method)
    let fails = true
    h.codex.on(method, (c) => (fails ? c.fail('no') : answer(c)))
    return () => void (fails = false)
  }

  it.each<[string, () => Thread]>([
    ['with no prompt', () => ({})],
    ['with a turn before one of the row’s own', () => ({ turnAt: Date.now() - 5000 })]
  ])('it went to another one, %s: the row stays, and the app is told', async (_, thread) => {
    await launch()
    await gap(() => void (open[codexId(Date.now() + 1000)] = thread()))
    expect(boundTo()).toEqual(['thr-1'])
    expect(left()).toEqual(['thr-1'])
  })

  it('it went to none: nothing is told', async () => {
    await launch()
    await gap(() => {})
    expect(left()).toEqual([])
  })

  it('the row goes along: that says it already', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    await gap(() => void (open[id] = { turnAt: Date.now() + 1000 }))
    expect(boundTo()).toEqual(['thr-1', id])
    expect(left()).toEqual([])
  })

  it('only once Codex could say all, so that a waiting message has Harnu ask again', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    const heals = failing('thread/turns/list')
    await gap(() => void (open[id] = { turnAt: Date.now() - 5000 }))
    expect(left()).toEqual([])
    heals()
    void h.adapter.deliverMessage!(
      { harnuSessionId: 'row-1', nativeId: 'thr-1' },
      { kind: 'peer', title: 'Rebase done', origin: 'example-web · 3f2a91bc', id: 'msg-1a2b3c4d' },
      ''
    )
    await vi.waitFor(() => expect(left()).toEqual(['thr-1']))
  })
})

describe('which one the terminal shows', () => {
  it('of two that work, the one whose turn began last gets the row, and the other never does', async () => {
    await launch()
    const [a, b] = [1, 2].map((n) => codexId(Date.now() + 1000 + n, n))
    await gap(() => {
      open[a] = { status: ACTIVE, turnAt: Date.now() + 2000, reviewer: 'user' }
      open[b] = { status: ACTIVE, turnAt: Date.now() + 9000, reviewer: 'user' }
    })
    expect(boundTo()).toEqual(['thr-1', b])
    // The terminal left it while it worked: it still tells of itself.
    s.status(a, 'active')
    await tick(10)
    expect(boundTo()).toEqual(['thr-1', b])
  })

  it('each of three found gets the row as it starts to work', async () => {
    await launch()
    const ids = [1, 2, 3].map((n) => codexId(Date.now() + 1000 + n, n))
    await gap(() => ids.forEach((id) => (open[id] = {})))
    for (const id of [ids[1], ids[2]]) {
      open[id].status = ACTIVE
      s.startTurn(id, 'n1')
      await vi.waitFor(() => expect(boundTo().at(-1)).toBe(id))
    }
  })

  it('one that starts while another is still read gets the row', async () => {
    await launch()
    const [a, b] = [1, 2].map((n) => codexId(Date.now() + 1000 + n, n))
    const turns = h.codex.scripted('thread/turns/list')
    const held: FakeCall[] = []
    h.codex.on('thread/turns/list', (c) => (c.params.threadId === b ? void held.push(c) : turns(c)))
    // `b` had a turn long ago, so when it began is asked.
    await gap(() => {
      open[a] = {}
      open[b] = { turnAt: Date.now() - 60_000 }
    })
    await vi.waitFor(() => expect(held).toHaveLength(1))
    open[a].status = ACTIVE
    s.startTurn(a, 'n1')
    await tick()
    held.forEach(turns)
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', a]))
  })

  it('a conversation that is heard ends the wait for the ones found', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    await gap(() => void (open[id] = {}))
    open['new-2'] = {}
    s.threadStarted('new-2')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', 'new-2']))
    s.status(id, 'active')
    await tick(10)
    expect(boundTo()).toEqual(['thr-1', 'new-2'])
  })
})

describe('what else the server has open', () => {
  it('one opened with /resume in the gap is set as well', async () => {
    await launch()
    const id = codexId(Date.now() - 60_000)
    await gap(() => void (open[id] = { turnAt: Date.now() - 60_000 }))
    expect(updates()).toEqual([{ threadId: id, approvalsReviewer: 'user' }])
    expect(boundTo()).toEqual(['thr-1'])
    expect(told()).toEqual([])
  })

  it('a subagent, a title and /side are not the operator’s: nothing is set', async () => {
    await launch()
    const at = Date.now() + 1000
    await gap(() => {
      open[codexId(at, 1)] = { status: ACTIVE, turnAt: at, over: { parentThreadId: 'thr-1' } }
      open[codexId(at, 2)] = { over: { ephemeral: true, threadSource: 'thread_title' } }
      open[codexId(at, 3)] = { over: { ephemeral: true, threadSource: 'tui_side_chat' } }
      open[codexId(at, 4)] = { status: ACTIVE, turnAt: at, over: { threadSource: 'something' } }
    })
    s.status(codexId(at, 4), 'active')
    await tick(10)
    expect(updates()).toEqual([])
    expect(boundTo()).toEqual(['thr-1'])
    expect(told()).toEqual([])
  })

  it('one the terminal had open before is left as the operator set it', async () => {
    await launch()
    open['new-1'] = {}
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(updates()).toHaveLength(1))
    open['new-2'] = {}
    s.threadStarted('new-2')
    await vi.waitFor(() => expect(updates()).toHaveLength(2))
    await gap(() => undefined)
    expect(updates()).toHaveLength(2)
    expect(told()).toEqual([])
  })

  it('a move that is heard after the gap wins', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    const held: FakeCall[] = []
    const read = h.codex.scripted('thread/read')
    h.codex.on('thread/read', (c) => void held.push(c))
    await gap(() => void (open[id] = { turnAt: Date.now() + 1000, reviewer: 'user' }))
    open['new-2'] = {}
    s.threadStarted('new-2')
    held.forEach(read)
    await tick(20)
    expect(boundTo()).toEqual(['thr-1', 'new-2'])
  })
})

describe('a turn that began while Harnu’s settings were under way', () => {
  /** Updates wait until they are let go. */
  const hold = (method: string): (() => void) => {
    const answer = h.codex.scripted(method)
    const held: FakeCall[] = []
    h.codex.on(method, (c) => void held.push(c))
    return () => {
      h.codex.on(method, answer)
      held.splice(0).forEach(answer)
    }
  }
  const MAY = { requestsSeen: 'not-all' }

  it('of one found in a gap: the row says a model may have answered', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    const take = hold('thread/settings/update')
    await gap(() => void (open[id] = { reviewer: 'user' }))
    expect(told()).toEqual([])
    const join = hold('thread/resume')
    open[id].status = ACTIVE
    s.startTurn(id, 'n1')
    await tick(10)
    take()
    await tick(10)
    join()
    await vi.waitFor(() => expect(told()).toEqual([[id, MAY]]))
  })

  it('of one that is heard, also when the turn asks something before Harnu looked', async () => {
    await launch()
    const take = hold('thread/settings/update')
    open['new-1'] = { reviewer: 'user' }
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(updates()).toHaveLength(1))
    const join = hold('thread/resume')
    open['new-1'].status = ACTIVE
    s.startTurn('new-1', 'n1')
    await tick(10)
    take()
    await tick(10)
    s.status('new-1', 'active', ['waitingOnUserInput'])
    join()
    await vi.waitFor(() => expect(told()).toEqual([['new-1', MAY]]))
  })
})

describe('one lookup that fails after a gap', () => {
  /** Codex answers this method with an error for these threads, until they are taken out. */
  const failing = (method: string, ...ids: string[]): Set<string> => {
    const fails = new Set(ids)
    const answer = h.codex.scripted(method)
    h.codex.on(method, (c) => (fails.has(String(c.params.threadId)) ? c.fail('no') : answer(c)))
    return fails
  }
  const [OLD, NEW] = [-60_000, 1000]
  const idAt = (ms: number, n = 0): string => codexId(Date.now() + ms, n)
  const deliver = (id: string): Promise<{ outcome: string }> =>
    h.adapter.deliverMessage!(
      { harnuSessionId: 'row-1', nativeId: id },
      { kind: 'peer', title: 'Rebase done', origin: 'example-web · 3f2a91bc', id: 'msg-1a2b3c4d' },
      ''
    ) as Promise<{ outcome: string }>
  const turns = (): unknown[] => sent('turn/start').map((p) => p.threadId)

  it('the turns of an old conversation: the others get their settings, and the row follows', async () => {
    await launch()
    const [old, quiet, worked] = [idAt(OLD), idAt(NEW, 1), idAt(NEW, 2)]
    failing('thread/turns/list', old)
    await gap(() => {
      open[old] = { turnAt: Date.now() + OLD }
      open[quiet] = {}
      open[worked] = { turnAt: Date.now() + NEW }
    })
    await vi.waitFor(() =>
      expect(new Set(updates().map((u) => u.threadId))).toEqual(new Set([old, quiet, worked]))
    )
    expect(boundTo()).toEqual(['thr-1', worked])
    expect(told()).toContainEqual([worked, { requestsSeen: 'not-all' }])
  })

  it('the turns of the one on screen: it is set, no message goes to the one it left, and the row goes to it with its next turn', async () => {
    await launch()
    const id = idAt(NEW)
    failing('thread/turns/list', id)
    await gap(() => void (open[id] = { turnAt: Date.now() + NEW }))
    expect(updates().map((u) => u.threadId)).toEqual([id])
    expect(told()).toEqual([['thr-1', { requestsSeen: 'not-all' }]])
    expect((await deliver('thr-1')).outcome).toBe('queued')
    expect(turns()).toEqual([])
    open[id].status = ACTIVE
    s.startTurn(id, 'n1')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
  })

  it('the turns of one that works: it does not take the row from one whose turn is known', async () => {
    await launch()
    const [left, shown] = [idAt(NEW, 1), idAt(NEW, 2)]
    failing('thread/turns/list', left)
    await gap(() => {
      open[left] = { status: ACTIVE, turnAt: Date.now() }
      open[shown] = { status: ACTIVE, turnAt: Date.now() }
    })
    expect(boundTo()).toEqual(['thr-1', shown])
    await vi.waitFor(() => expect(updates().map((u) => u.threadId)).toContain(left))
  })

  it('the turns of one that works: the row goes there, not to one whose turn is over, and stays', async () => {
    await launch()
    const [over, works] = [idAt(NEW, 1), idAt(NEW, 2)]
    const fails = failing('thread/turns/list', works)
    await gap(() => {
      open[over] = { turnAt: Date.now() + 5 * NEW, reviewer: 'user' }
      open[works] = { status: ACTIVE, turnAt: Date.now() + NEW, reviewer: 'user' }
    })
    expect(boundTo()).toEqual(['thr-1', works])
    fails.clear()
    await deliver(works)
    await tick(20)
    expect(boundTo()).toEqual(['thr-1', works])
    // The terminal may be on the other after all: its next turn says so.
    open[over].status = ACTIVE
    s.startTurn(over, 'n1')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', works, over]))
  })

  it.each([
    ['began last, it gets the row', 9 * NEW, true],
    ['began first, the row stays and was not left', NEW, false]
  ])('the turns of one that works, asked again: %s', async (_, at, moves) => {
    await launch()
    const [first, works] = [idAt(NEW, 1), idAt(NEW, 2)]
    const fails = failing('thread/turns/list', works)
    await gap(() => {
      open[first] = { status: ACTIVE, turnAt: Date.now() + 5 * NEW, reviewer: 'user' }
      open[works] = { status: ACTIVE, turnAt: Date.now() + at, reviewer: 'user' }
    })
    const given = (): unknown[] => updates().filter((u) => u.threadId === works)
    expect(boundTo()).toEqual(['thr-1', first])
    // Codex still cannot say it.
    await deliver(first)
    await tick(20)
    expect(boundTo()).toEqual(['thr-1', first])
    fails.clear()
    const before = sent('thread/loaded/list').length
    await deliver(first)
    await vi.waitFor(() => expect(sent('thread/loaded/list').length).toBeGreaterThan(before))
    await tick(20)
    expect(boundTo()).toEqual(['thr-1', first, ...(moves ? [works] : [])])
    expect(left()).toEqual([])
    // What the operator chose there meanwhile stays.
    expect(given()).toHaveLength(1)
  })

  it('Codex never says when a running one began: its next turn takes the row, a question of it does not', async () => {
    await launch()
    const [first, works, quiet] = [idAt(NEW, 1), idAt(NEW, 2), idAt(NEW, 3)]
    failing('thread/turns/list', works)
    await gap(() => {
      open[first] = { status: ACTIVE, turnAt: Date.now() + 5 * NEW, reviewer: 'user' }
      open[works] = { status: ACTIVE, turnAt: Date.now() + NEW, reviewer: 'user' }
      open[quiet] = { reviewer: 'user' }
    })
    s.status(works, 'active', ['waitingOnApproval'])
    await tick(20)
    s.status(works, 'active')
    await tick(20)
    expect(boundTo()).toEqual(['thr-1', first])
    // A question and the end at once, while Harnu looks because of the question.
    open[works].status = IDLE
    s.status(works, 'active', ['waitingOnApproval'])
    s.status(works, 'idle')
    await tick(20)
    expect(boundTo()).toEqual(['thr-1', first])
    open[works].status = ACTIVE
    s.startTurn(works, 'n1')
    await tick()
    expect(boundTo()).toEqual(['thr-1', first, works])
    await tick(20)
    expect(boundTo()).toEqual(['thr-1', first, works])
    // The terminal goes on to another: what the one it left does then moves nothing.
    s.startTurn(quiet, 'n2')
    s.endTurn(works, 'n1')
    s.startTurn(works, 'n3')
    await tick(20)
    expect(boundTo()).toEqual(['thr-1', first, works, quiet])
  })

  describe('with a clock that stands still', () => {
    let at: number
    beforeEach(() => {
      at = Math.floor(Date.now() / 1000) * 1000 + 500
      vi.spyOn(Date, 'now').mockImplementation(() => at)
    })
    afterEach(() => vi.mocked(Date.now).mockRestore())

    it('the row’s turn began in the second of the loss: one Codex cannot time does not take it later', async () => {
      await launch()
      const [first, works] = [idAt(NEW, 1), idAt(NEW, 2)]
      failing('thread/turns/list', works)
      await gap(() => {
        open[first] = { status: ACTIVE, turnAt: at, reviewer: 'user' }
        open[works] = { status: ACTIVE, turnAt: at, reviewer: 'user' }
      })
      expect(boundTo()).toEqual(['thr-1', first])
      at += 10_000
      await deliver(first)
      await tick(20)
      expect(boundTo()).toEqual(['thr-1', first])
    })

    it('one that works has the row, and Codex can say later when another’s turn was: the row stays', async () => {
      await launch()
      const [over, works] = [idAt(NEW, 1), idAt(NEW, 2)]
      const fails = failing('thread/turns/list', over, works)
      await gap(() => {
        open[over] = { turnAt: at + 5000, reviewer: 'user' }
        open[works] = { status: ACTIVE, turnAt: at + 5000, reviewer: 'user' }
        at += 10_000
      })
      expect(boundTo()).toEqual(['thr-1', works])
      fails.delete(over)
      const asked = (): number =>
        sent('thread/turns/list').filter((p) => p.threadId === over).length
      const before = asked()
      await deliver(works)
      await vi.waitFor(() => expect(asked()).toBeGreaterThan(before))
      await tick(20)
      expect(boundTo()).toEqual(['thr-1', works])
    })
  })

  it.each([
    ['that runs', false],
    ['whose turn ended', true]
  ])(
    'a conversation that is heard settles it: one Codex could not time, %s, takes no row after that',
    async (_, ended) => {
      await launch()
      const [first, works, next] = [idAt(NEW, 1), idAt(NEW, 2), idAt(NEW, 3)]
      failing('thread/turns/list', works)
      await gap(() => {
        open[first] = { status: ACTIVE, turnAt: Date.now() + 5 * NEW, reviewer: 'user' }
        open[works] = { status: ACTIVE, turnAt: Date.now() + NEW, reviewer: 'user' }
      })
      if (ended) s.status(works, 'idle')
      s.threadStarted(next)
      await tick()
      const moved = ['thr-1', first, next]
      expect(boundTo()).toEqual(moved)
      s.status(works, 'idle')
      s.startTurn(works, 'n1')
      await tick(20)
      expect(boundTo()).toEqual(moved)
      await gap(() => undefined)
      expect(boundTo()).toEqual(moved)
    }
  )

  it('the turns of the only one that works: the row goes there', async () => {
    await launch()
    const id = idAt(NEW)
    failing('thread/turns/list', id)
    await gap(() => void (open[id] = { status: ACTIVE, turnAt: Date.now() + NEW }))
    expect(boundTo()).toEqual(['thr-1', id])
    await vi.waitFor(() => expect(told()).toContainEqual([id, { requestsAnsweredBy: 'model' }]))
  })

  it('what the one on screen is: it asks the operator, and the row goes there when it starts to work', async () => {
    await launch()
    const id = idAt(NEW)
    const fails = failing('thread/read', id)
    await gap(() => void (open[id] = {}))
    expect(boundTo()).toEqual(['thr-1'])
    expect((await deliver('thr-1')).outcome).toBe('queued')
    fails.clear()
    Object.assign(open[id], { status: ACTIVE, turnAt: Date.now() + NEW })
    s.startTurn(id, 'n1')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    await tick(20)
    expect(told()).toEqual([['thr-1', { requestsSeen: 'not-all' }]])
    expect(updates().map((u) => u.threadId)).toEqual([id])
    expect(turns()).toEqual([])
  })

  it('it starts to work while Harnu is still looking: asked again at once', async () => {
    await launch()
    const id = idAt(NEW)
    const answer = h.codex.scripted('thread/read')
    let first = true
    h.codex.on('thread/read', (c) => {
      if (!first) return answer(c)
      first = false
      Object.assign(open[id], { status: ACTIVE, turnAt: Date.now() + NEW })
      s.startTurn(id, 'n1')
      c.fail('no')
    })
    await gap(() => void (open[id] = {}))
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
  })

  it('a message that waits has Harnu ask again, and it goes once nothing is in doubt', async () => {
    await launch()
    const id = idAt(NEW)
    failing('thread/read', id)
    await gap(() => void (open[id] = {}))
    expect((await deliver('thr-1')).outcome).toBe('queued')
    await tick(10)
    // Codex has let it go: it was no conversation on screen.
    delete open[id]
    expect((await deliver('thr-1')).outcome).toBe('queued')
    await tick(10)
    h.codex.on('turn/start', (c) => c.reply({ turn: { id: 'turn-m', status: 'inProgress' } }))
    expect((await deliver('thr-1')).outcome).toBe('delivered')
    expect(turns()).toEqual(['thr-1'])
  })

  it('a turn of the row’s own since then: one that worked before it does not get the row later', async () => {
    const real = Date.now
    let late = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + late)
    try {
      await launch()
      const id = idAt(NEW)
      const fails = failing('thread/turns/list', id)
      await gap(() => void (open[id] = { turnAt: Date.now() + NEW }))
      late = 60_000
      s.startTurn('thr-1', 't1')
      s.endTurn('thr-1', 't1')
      fails.clear()
      await deliver('thr-1')
      await tick(10)
      expect(boundTo()).toEqual(['thr-1'])
    } finally {
      clock.mockRestore()
    }
  })

  it('of two that worked, the earlier one does not take the row back once Codex can say it', async () => {
    await launch()
    const [first, last] = [idAt(NEW, 1), idAt(NEW, 2)]
    const fails = failing('thread/read', first)
    await gap(() => {
      open[first] = { turnAt: Date.now() + NEW, reviewer: 'user' }
      open[last] = { turnAt: Date.now() + 5 * NEW, reviewer: 'user' }
    })
    expect(boundTo()).toEqual(['thr-1', last])
    fails.clear()
    await deliver(last)
    await vi.waitFor(() => expect(updates().map((u) => u.threadId)).toContain(first))
    await tick(10)
    expect(boundTo()).toEqual(['thr-1', last])
  })

  it('a message while the connection is down again does not have Harnu ask twice', async () => {
    await launch()
    const id = idAt(NEW)
    failing('thread/read', id)
    await gap(() => void (open[id] = {}))
    const before = sent('thread/loaded/list').length
    down = true
    server.dropConnections()
    expect((await deliver('thr-1')).outcome).toBe('queued')
    down = false
    await tick(30)
    expect(sent('thread/loaded/list')).toHaveLength(before + 1)
  })

  it('one that never can be looked up is asked once for each time it starts to work', async () => {
    await launch()
    const id = idAt(NEW)
    failing('thread/read', id)
    await gap(() => void (open[id] = {}))
    const looks = (): number => sent('thread/loaded/list').length
    const before = looks()
    s.startTurn(id, 'n1')
    await tick(30)
    expect(looks()).toBe(before + 1)
    s.startTurn('thr-1', 't1')
    await tick(10)
    expect(looks()).toBe(before + 1)
  })

  it('a conversation that is heard ends the doubt', async () => {
    await launch()
    const id = idAt(NEW)
    const fails = failing('thread/read', id)
    await gap(() => void (open[id] = {}))
    open['new-2'] = {}
    s.threadStarted('new-2')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', 'new-2']))
    fails.clear()
    Object.assign(open[id], { status: ACTIVE, turnAt: Date.now() + NEW })
    s.startTurn(id, 'n1')
    await tick(10)
    expect(boundTo()).toEqual(['thr-1', 'new-2'])
  })

  it('a connection lost during one lookup is no failed lookup: all is asked again', async () => {
    await launch()
    const id = idAt(NEW)
    const answer = h.codex.scripted('thread/turns/list')
    let drops = 1
    h.codex.on('thread/turns/list', (c) => {
      if (c.params.threadId === id && drops-- > 0) return server.dropConnections()
      answer(c)
    })
    await gap(() => void (open[id] = { turnAt: Date.now() + NEW, reviewer: 'user' }))
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    expect(told()).toEqual([])
  })

  it('the list itself: one that starts to work gets the row all the same', async () => {
    await launch()
    const id = idAt(NEW)
    h.codex.on('thread/loaded/list', (c) => c.fail('no'))
    await gap(() => void (open[id] = {}))
    expect((await deliver('thr-1')).outcome).toBe('queued')
    Object.assign(open[id], { status: ACTIVE, turnAt: Date.now() + NEW })
    s.startTurn(id, 'n1')
    await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    await vi.waitFor(() => expect(told()).toContainEqual([id, { requestsAnsweredBy: 'model' }]))
  })
})

describe('when Harnu cannot see', () => {
  it('a connection lost again while it looks: it looks again, from the first loss', async () => {
    await launch()
    const at = Date.now() + 1000
    const id = codexId(at)
    const list = h.codex.scripted('thread/loaded/list')
    let drops = 1
    h.codex.on('thread/loaded/list', (c) => {
      if (drops-- > 0) return server.dropConnections()
      list(c)
    })
    await gap(() => void (open[id] = { turnAt: at }))
    await vi.waitFor(() => expect(updates()).toHaveLength(1))
    expect(boundTo()).toEqual(['thr-1', id])
  })

  it('a turn between two losses that Harnu never saw apart counts as missed', async () => {
    const real = Date.now
    let late = 0
    // The session takes its clock when it opens.
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + late)
    try {
      await launch()
      const at = real() + 1000
      const id = codexId(at)
      const list = h.codex.scripted('thread/loaded/list')
      let drops = 1
      h.codex.on('thread/loaded/list', (c) => {
        if (drops-- <= 0) return list(c)
        // Long after the turn began, and before Harnu knew what it missed.
        late = 60_000
        server.dropConnections()
      })
      await gap(() => void (open[id] = { turnAt: at, reviewer: 'user' }))
      await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
    } finally {
      clock.mockRestore()
    }
  })

  describe('what a conversation is, though its id is listed', () => {
    const NEW = 1000
    const idAt = (ms: number, n = 0): string => codexId(Date.now() + ms, n)
    const failsFor = (method: string, ...ids: string[]): Set<string> => {
      const fails = new Set(ids)
      const answer = h.codex.scripted(method)
      h.codex.on(method, (c) => (fails.has(String(c.params.threadId)) ? c.fail('no') : answer(c)))
      return fails
    }

    it('it asks the operator from its first prompt on, and the row says it is in doubt', async () => {
      await launch()
      const id = idAt(NEW)
      failsFor('thread/read', id)
      await gap(() => void (open[id] = {}))
      expect(updates()).toEqual([{ threadId: id, approvalsReviewer: 'user' }])
      expect(told()).toEqual([['thr-1', { requestsSeen: 'not-all' }]])
      expect(boundTo()).toEqual(['thr-1'])
    })

    it('of a read-only session: its sandbox too, and nothing that lets it ask for more', async () => {
      await launch('read-only')
      const id = idAt(NEW)
      failsFor('thread/read', id)
      await gap(() => void (open[id] = {}))
      expect(updates()).toEqual([
        { threadId: id, approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly' } }
      ])
    })

    it('a subagent Harnu knows of gets nothing', async () => {
      await launch()
      const id = idAt(NEW)
      server.notify('item/started', {
        threadId: 'thr-1',
        item: {
          type: 'collabAgentToolCall',
          id: 'i',
          senderThreadId: 'thr-1',
          receiverThreadIds: [id]
        }
      })
      await tick()
      failsFor('thread/read', id)
      await gap(() => void (open[id] = {}))
      expect(updates()).toEqual([])
    })

    it('one that Codex described before as a subagent gets nothing when it cannot any more', async () => {
      await launch()
      const id = idAt(NEW)
      await gap(() => void (open[id] = { over: { parentThreadId: 'thr-1' } }))
      failsFor('thread/read', id)
      await gap(() => undefined)
      expect(updates()).toEqual([])
    })

    it('one Codex told of as a subagent when it began gets nothing', async () => {
      await launch()
      const id = idAt(NEW)
      server.notify('thread/started', {
        thread: { id, parentThreadId: 'thr-1', threadSource: 'subagent', status: IDLE }
      })
      await tick()
      failsFor('thread/read', id)
      await gap(() => void (open[id] = {}))
      expect(updates()).toEqual([])
    })

    it('one that has its settings from an earlier gap keeps them', async () => {
      await launch()
      const id = idAt(NEW)
      await gap(() => void (open[id] = {}))
      expect(updates()).toHaveLength(1)
      failsFor('thread/read', id)
      await gap(() => undefined)
      expect(updates()).toHaveLength(1)
    })

    it('it is set once, however often Harnu looks, so what the operator chooses there stays', async () => {
      await launch()
      const id = idAt(NEW)
      const fails = failsFor('thread/read', id)
      await gap(() => void (open[id] = {}))
      s.startTurn(id, 'n1')
      s.endTurn(id, 'n1')
      await tick(20)
      fails.clear()
      Object.assign(open[id], { status: ACTIVE, turnAt: Date.now() + 5000 })
      s.startTurn(id, 'n2')
      await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
      await tick(20)
      expect(updates()).toHaveLength(1)
    })

    it('one that Codex refused is sent again', async () => {
      await launch()
      const id = idAt(NEW)
      failsFor('thread/read', id)
      const answer = h.codex.scripted('thread/settings/update')
      h.codex.on('thread/settings/update', (c) => c.fail('no'))
      await gap(() => void (open[id] = {}))
      h.codex.on('thread/settings/update', answer)
      s.startTurn(id, 'n1')
      await vi.waitFor(() => expect(open[id].reviewer).toBe('user'))
    })

    it('a turn that ran before the setting: the row goes there and does not say all was seen', async () => {
      await launch()
      const id = idAt(0)
      const fails = failsFor('thread/read', id)
      const at = Date.now()
      await gap(() => void (open[id] = { status: ACTIVE, turnAt: at }))
      await tick(20)
      fails.clear()
      s.status(id, 'active')
      await vi.waitFor(() => expect(boundTo()).toEqual(['thr-1', id]))
      await vi.waitFor(() => expect(sent('thread/resume').at(-1)?.threadId).toBe(id))
      await tick(10)
      expect(told().at(-1)).toMatchObject([expect.anything(), { requestsSeen: 'not-all' }])
      expect(told()).not.toContainEqual([id, { requestsSeen: 'all' }])
    })
  })

  it('nothing happens there: Harnu asks again by itself, and stops once Codex can say it', async () => {
    await h.adapter.dispose()
    await setUp(5)
    await launch()
    const id = codexId(Date.now() + 1000)
    const answer = h.codex.scripted('thread/loaded/list')
    let fails = true
    h.codex.on('thread/loaded/list', (c) => (fails ? c.fail('no') : answer(c)))
    await gap(() => void (open[id] = {}))
    expect(updates()).toEqual([])
    const warned = h.logged.length
    await tick(40)
    expect(h.logged).toHaveLength(warned)
    fails = false
    await vi.waitFor(() => expect(updates().map((u) => u.threadId)).toEqual([id]))
    const looks = sent('thread/loaded/list').length
    await tick(60)
    expect(sent('thread/loaded/list')).toHaveLength(looks)
  })

  it('and not after the session is closed', async () => {
    await h.adapter.dispose()
    await setUp(5)
    await launch()
    h.codex.on('thread/loaded/list', (c) => c.fail('no'))
    await gap(() => undefined)
    await h.adapter.release({ harnuSessionId: 'row-1', nativeId: 'thr-1' }, 'stop')
    const looks = sent('thread/loaded/list').length
    await tick(60)
    expect(sent('thread/loaded/list')).toHaveLength(looks)
  })

  it('the connection drops while Harnu joins it: the next one looks who answered, with no warning before', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    const answer = h.codex.scripted('thread/resume')
    let first = true
    h.codex.on('thread/resume', (c) => {
      if (!first || c.params.threadId !== id) return answer(c)
      first = false
      server.dropConnections()
    })
    await gap(
      () => void (open[id] = { status: ACTIVE, turnAt: Date.now() + 1000, reviewer: 'user' })
    )
    await vi.waitFor(() =>
      expect(sent('thread/resume').filter((p) => p.threadId === id)).toHaveLength(2)
    )
    await tick(20)
    expect(first).toBe(false)
    expect(told()).toEqual([])
  })

  it('Codex does not let Harnu join the conversation the row goes to: it asks the operator from the next turn on', async () => {
    await launch()
    const id = codexId(Date.now() + 1000)
    const answer = h.codex.scripted('thread/resume')
    h.codex.on('thread/resume', (c) => (c.params.threadId === id ? c.fail('no') : answer(c)))
    await gap(() => void (open[id] = { status: ACTIVE, turnAt: Date.now() + 1000 }))
    expect(boundTo()).toEqual(['thr-1', id])
    await vi.waitFor(() => expect(open[id].reviewer).toBe('user'))
    expect(told()).toContainEqual([id, { requestsSeen: 'not-all' }])
  })

  it('a Codex that does not say what it has open: the row says a model may have answered', async () => {
    await launch()
    h.codex.on('thread/loaded/list', (c) => c.fail('unknown method', -32601))
    await gap(() => undefined)
    await vi.waitFor(() => expect(told()).toEqual([['thr-1', { requestsSeen: 'not-all' }]]))
    s.startTurn('thr-1', 't1')
    expect(h.states().at(-1)).toBe('working')
  })

  it('when it gives up, the row says that Harnu sees no request any more', async () => {
    await h.adapter.dispose()
    h = await codexHarness()
    await launch()
    h.codex.on('thread/resume', (c) => c.fail('gone'))
    server.dropConnections()
    await vi.waitFor(() => expect(told()).toEqual([['thr-1', { requestsSeen: 'none' }]]))
    expect(h.states().at(-1)).toBe('unknown')
  })

  it('and a read-only session may have written: its next conversation is not read-only', async () => {
    await h.adapter.dispose()
    h = await codexHarness()
    await launch('read-only')
    h.codex.on('thread/resume', (c) => c.fail('gone'))
    server.dropConnections()
    await vi.waitFor(() =>
      expect(told()).toEqual([['thr-1', { requestsSeen: 'none', readOnlySoFar: 'maybe-not' }]])
    )
  })

  it('a server that is gone asks nothing, so nothing is said of its requests', async () => {
    await launch()
    h.codex.crash(server)
    await tick(20)
    expect(h.states().at(-1)).toBe('unknown')
    expect(told()).toEqual([])
  })
})
