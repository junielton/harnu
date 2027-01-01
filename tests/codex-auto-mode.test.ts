/**
 * T545 stp-11: a session an agent started runs with Codex's "Approve for me": a model answers its
 * requests, in the folder's sandbox, whatever Codex's config or Harnu's saved options say. The Codex here
 * answers as 0.180.0 was seen to: opened again, a thread keeps its approval policy, takes the reviewer a
 * resume names, and has the config's sandbox in place of a `workspace-write` one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AdapterEvent,
  AdapterNotice,
  AgentAdapter,
  LaunchRequest
} from '../src/shared/agent-adapter'
import { realTmpdir } from './helpers/tmp'
import { codexId, fakeCodexAdapter, script, tick, trustsAll } from './helpers/codex-harness'
import { FakeCodex, type FakeCall } from './fakes/codex-server'

type AnyObj = Record<string, unknown>

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const CWD = '/work/example-web'
const AUTO = {
  approvalPolicy: 'on-request',
  sandbox: 'workspace-write',
  approvalsReviewer: 'auto_review'
}
const CLOSED = {
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false
}
const FULL = { type: 'dangerFullAccess' }
const READ_ONLY = { type: 'readOnly', networkAccess: false }
let ud: string
let codex: FakeCodex
let adapter: AgentAdapter
let logged: string[]
let notices: AdapterNotice[]
let events: AdapterEvent[]
let trusted: Array<string | undefined>
let refusesToWrite: boolean

beforeEach(async () => {
  ud = mkdtempSync(join(realTmpdir(), 'codex-auto-'))
  mkdirSync(join(ud, 'codex'))
  codex = new FakeCodex()
  logged = []
  notices = []
  events = []
  trusted = []
  refusesToWrite = false
  const line = (m: string): void => void logged.push(m)
  adapter = fakeCodexAdapter(codex, {
    lookAgainMs: 5,
    trust: {
      ...trustsAll,
      check: async ({ posture }) => {
        trusted.push(posture)
        if (refusesToWrite && posture !== 'read-only') throw new Error('not a trusted folder')
      }
    }
  })
  await adapter.start({
    emit: (e) => void events.push(e),
    dataDir: ud,
    log: { info: line, warn: line, error: line },
    runFile: async () => ({ stdout: '', stderr: '' }),
    notice: (n) => void notices.push(n),
    servers: codex.servers
  })
  codex.on('thread/start', (c) => {
    codex.begun.add('thr-1')
    answers(c, 'thr-1', c.params.sandbox === 'read-only' ? READ_ONLY : CLOSED)
  })
})
afterEach(async () => {
  await adapter.dispose()
  rmSync(ud, { recursive: true, force: true })
})

const answers = (c: FakeCall, id: string, sandbox: object, more: object = {}): void =>
  c.reply({
    thread: { id, status: { type: 'idle' } },
    approvalPolicy: 'on-request',
    approvalsReviewer: c.params.approvalsReviewer,
    sandbox,
    ...more
  })
const config = (user: object, project?: object): void =>
  codex.on('config/read', (c) =>
    c.reply({
      config: { ...user, ...project },
      origins: {},
      layers: [
        ...(project ? [{ name: { type: 'project', dotCodexFolder: '/x' }, config: project }] : []),
        { name: { type: 'user', file: '/h/config.toml' }, config: user }
      ]
    })
  )
const start = (over: Partial<LaunchRequest> = {}): Promise<unknown> =>
  adapter.launch({ harnuSessionId: 'row-1', cwd: CWD, unattended: true, ...over })
const park = (): Promise<void> => adapter.release!({ harnuSessionId: 'row-1' }, 'park')
const again = (nativeId = 'thr-1'): Promise<unknown> =>
  adapter.resume!({ harnuSessionId: 'row-1', cwd: CWD, nativeId })
const sent = (method: string): Array<Record<string, unknown>> =>
  codex.started.flatMap((s) =>
    s.frames.flatMap((f) => (f.method === method ? [f.params as Record<string, unknown>] : []))
  )
/** What the row was told of who answers, in order. */
const told = (): unknown[] =>
  events.flatMap((e) =>
    e.type === 'session.metadata.updated' && e.metadata.requestsAnsweredBy
      ? [e.metadata.requestsAnsweredBy]
      : []
  )
const said = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'it opened',
    (e: Error) => e.message
  )

describe('a session an agent starts', () => {
  it.each([undefined, 'ask', 'bypass'] as const)(
    'has a model answer it, in the folder’s sandbox (saved: %s)',
    async (posture) => {
      await start(posture ? { posture } : {})
      expect(sent('thread/start')[0]).toMatchObject({
        ...AUTO,
        config: {
          sandbox_workspace_write: { writable_roots: [], network_access: false },
          'auto_review.policy': ''
        }
      })
      expect(trusted).toEqual(['auto'])
    }
  )

  it('its row says that a model answers, as the session was started to', async () => {
    await start()
    expect(told()).toEqual(['auto'])
  })

  // What the organization manages counts over what Harnu sends.
  it('and that none does, where the organization puts the operator there', async () => {
    codex.on('thread/start', (c) => {
      codex.begun.add('thr-1')
      answers(c, 'thr-1', CLOSED, { approvalsReviewer: 'user' })
    })
    await start()
    expect(told()).toEqual(['auto-failed'])
  })

  it('does not start when Codex does not say who answers', async () => {
    codex.on('thread/start', (c) => answers(c, 'thr-1', CLOSED, { approvalsReviewer: undefined }))
    expect(await said(start())).toMatch(/did not say who answers/)
  })

  it('with a saved Read only it is Read only, and no model answers it', async () => {
    await start({ posture: 'read-only' })
    const [params] = sent('thread/start')
    expect(params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'read-only' })
    expect(params.approvalsReviewer).toBe('user')
    expect(params).not.toHaveProperty('config')
    expect(told()).toEqual([])
    expect(trusted).toEqual(['read-only'])
  })

  it('one the operator starts is as before', async () => {
    await start({ unattended: undefined })
    expect(told()).toEqual([])
    expect(sent('thread/start')).toEqual([{ cwd: CWD, approvalsReviewer: 'user' }])
  })

  it('an agent’s prompt the operator starts asks the operator, whatever the config says', async () => {
    config({ approval_policy: 'never', sandbox_mode: 'danger-full-access' })
    await start({ unattended: undefined, askedByAgent: true })
    expect(sent('thread/start')[0]).toMatchObject({ ...AUTO, approvalsReviewer: 'user' })
    expect(told()).toEqual([])
    expect(trusted).toEqual(['ask'])
  })

  // Nobody read the prompt: the network and the folders the config adds are not for it.
  it.each([undefined, 'ask'] as const)(
    'in its folder alone and without the network, at its start only (saved: %s)',
    async (posture) => {
      const table = { writable_roots: [], network_access: false }
      const asked = { askedByAgent: true, ...(posture ? { posture } : {}) } as const
      await start({ unattended: undefined, ...asked })
      expect(sent('thread/start')[0].config).toEqual({ sandbox_workspace_write: table })
      await park()
      await adapter.resume!({ harnuSessionId: 'row-1', cwd: CWD, nativeId: 'thr-1', ...asked })
      await adapter.fork!({ harnuSessionId: 'row-2', cwd: CWD, fromNativeId: 'thr-1', ...asked })
      for (const again of [...sent('thread/resume'), ...sent('thread/fork')]) {
        expect(JSON.stringify(again)).not.toContain('sandbox_workspace_write')
      }
      expect(sent('thread/resume')).toHaveLength(1)
      expect(sent('thread/fork')).toHaveLength(1)
    }
  )

  it('the operator’s own Ask keeps the network and the folders of their config', async () => {
    await start({ unattended: undefined, posture: 'ask' })
    expect(sent('thread/start')[0]).not.toHaveProperty('config')
  })

  it('and keeps a saved Read only', async () => {
    await start({ unattended: undefined, askedByAgent: true, posture: 'read-only' })
    expect(sent('thread/start')[0]).toMatchObject({ sandbox: 'read-only' })
    expect(sent('thread/start')[0]).not.toHaveProperty('config')
  })

  it('the operator’s own rules for the model reach it, a project’s do not', async () => {
    config({ auto_review: { policy: 'mine' } }, { auto_review: { policy: 'of the project' } })
    await start()
    expect(sent('thread/start')[0].config).toMatchObject({ 'auto_review.policy': 'mine' })
  })

  it('rules nobody can read are left out, and the session starts', async () => {
    config({ auto_review: { policy: ['a secret'] } })
    await start()
    expect(sent('thread/start')[0].config).toMatchObject({ 'auto_review.policy': '' })
    expect(logged.join()).not.toContain('secret')
  })

  // Nor does it say what the operator's permission profile hides (BUG-55).
  it('does not start when Codex cannot read its config, and quotes none of it', async () => {
    codex.on('config/read', (c) => c.fail('policy = "a secret" is broken'))
    const why = await said(start())
    expect(why).toMatch(/did not say what its settings are/)
    expect(why + logged.join()).not.toContain('secret')
    expect(sent('thread/start')).toEqual([])
  })

  it('a Codex that has no such model asks the operator', async () => {
    const answer = codex.scripted('thread/start')
    codex.on('thread/start', (c) =>
      c.params.approvalsReviewer === 'auto_review'
        ? c.fail('Invalid request: unknown variant `auto_review`, expected `user`')
        : answer(c)
    )
    await start()
    expect(sent('thread/start')[1]).toMatchObject({ ...AUTO, approvalsReviewer: 'user' })
    expect(told()).toEqual(['auto-failed'])
  })

  it('and when Codex itself chose the operator, Activity says from the start that they answer', async () => {
    codex.on('thread/start', (c) =>
      answers(c, 'thr-1', { type: 'workspaceWrite' }, { approvalsReviewer: 'user' })
    )
    await start()
    expect(told()).toEqual(['auto-failed'])
    expect(notices).toEqual([
      {
        folderPath: CWD,
        sessionId: 'row-1',
        kind: 'warning',
        title: 'No model can answer for a Codex CLI session',
        description:
          'An agent or an automation started it, and a model was to answer its requests. Codex CLI has none for it, so you answer them.',
        titleKey: 'clients.notice.noReviewerTitle',
        descriptionKey: 'clients.notice.noReviewerDescription',
        params: { client: 'Codex CLI' }
      }
    ])
  })

  it('another refusal is told as it is', async () => {
    codex.on('thread/start', (c) => c.fail('no'))
    expect(await said(start())).toBe('Codex CLI could not start a session. (no)')
    expect(sent('thread/start')).toHaveLength(1)
  })
})

// Only the operator opens a Codex session again: with a click on its row, in a walk, or with a comment.
describe('one that is opened again', () => {
  /** What Codex says it may do then. */
  const opensWith = (sandbox: object, more: object = {}): void =>
    codex.on('thread/resume', (c) => answers(c, 'thr-1', sandbox, more))
  const narrowed = (): unknown[] =>
    sent('thread/settings/update').filter((p) => p.sandboxPolicy !== undefined)

  it('has the operator, and the folder’s sandbox it was started with', async () => {
    await start()
    await park()
    events.length = 0
    opensWith(FULL) // Codex forgets a `workspace-write`
    const before = narrowed().length
    await again()
    expect(sent('thread/resume')[0]).toMatchObject({ approvalsReviewer: 'user' })
    expect(sent('thread/resume')[0]).not.toHaveProperty('config')
    expect(narrowed().slice(before)).toEqual([{ threadId: 'thr-1', sandboxPolicy: CLOSED }])
    expect(told()).toEqual([])
  })

  it('a Read only one stays Read only', async () => {
    await start({ posture: 'read-only' })
    await park()
    opensWith(READ_ONLY)
    await again()
    expect(narrowed()).toEqual([])
    expect(told()).toEqual([])
  })
})

/** The reviewer and the sandbox each thread has now, as Codex would answer them. */
const codexRemembers = (first: Record<string, object>): Record<string, Record<string, unknown>> => {
  const has: Record<string, Record<string, unknown>> = {}
  for (const [id, more] of Object.entries(first))
    has[id] = { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: CLOSED, ...more }
  codex.on('thread/read', (c) =>
    c.reply({
      thread: { id: c.params.threadId, parentThreadId: null, status: { type: 'idle' }, preview: '' }
    })
  )
  codex.on('thread/resume', (c) => {
    const id = String(c.params.threadId)
    c.reply({ thread: { id, status: { type: 'idle' } }, ...has[id] })
    script(c.server).opened(id)
  })
  codex.on('thread/settings/update', (c) => {
    const { threadId, sandboxPolicy, ...rest } = c.params
    Object.assign(has[String(threadId)], rest, sandboxPolicy ? { sandbox: sandboxPolicy } : {})
    c.reply({})
  })
  return has
}
const gotFor = (id: string): unknown[] =>
  sent('thread/settings/update').filter((p) => p.threadId === id)

describe('who answers in what the operator opens in its terminal', () => {
  const MODEL = { approvalsReviewer: 'auto_review' }
  const BY_HAND = {
    approvalPolicy: 'on-request',
    sandboxPolicy: CLOSED,
    approvalsReviewer: 'user'
  }

  it('the operator, in a conversation of /new, which has the limits of the session', async () => {
    const has = codexRemembers({
      'thr-1': MODEL,
      'new-1': { approvalPolicy: 'never', sandbox: FULL }
    })
    await start()
    script(codex.live()[0]).threadStarted('new-1')
    await vi.waitFor(() => expect(told()).toEqual(['auto', 'operator']))
    expect(gotFor('new-1')[0]).toEqual({ threadId: 'new-1', ...BY_HAND })
    expect(has['new-1']).toMatchObject({ approvalPolicy: 'on-request', sandbox: CLOSED })
  })

  it.each([
    ['a copy of /fork', 'fork-1'],
    ['one that was there', 'old-1']
  ])('also in %s, which keeps the rest', async (_, id) => {
    codexRemembers({ 'thr-1': MODEL, [id]: { ...MODEL, sandbox: READ_ONLY } })
    await start()
    const s = script(codex.live()[0])
    if (id === 'fork-1') s.threadStarted(id, { forkedFromId: 'thr-1' })
    else s.opened(id)
    await vi.waitFor(() => expect(told()).toEqual(['auto', 'operator']))
    expect(gotFor(id)).toContainEqual({ threadId: id, approvalsReviewer: 'user' })
    expect(gotFor(id).filter((p) => (p as AnyObj).sandboxPolicy)).toEqual([])
  })

  it('also in the conversation the agent started, once they open it there again', async () => {
    codexRemembers({ 'thr-1': MODEL, 'old-1': {} })
    await start()
    const s = script(codex.live()[0])
    s.opened('old-1')
    await vi.waitFor(() => expect(told()).toEqual(['auto', 'operator']))
    s.opened('thr-1')
    await vi.waitFor(() =>
      expect(gotFor('thr-1')).toContainEqual({ threadId: 'thr-1', approvalsReviewer: 'user' })
    )
    await vi.waitFor(() => expect(told().at(-1)).toBe('operator'))
  })

  it('a Read only session keeps what it opens Read only', async () => {
    codexRemembers({ 'thr-1': { sandbox: READ_ONLY }, 'new-1': { sandbox: FULL } })
    await start({ posture: 'read-only' })
    script(codex.live()[0]).threadStarted('new-1')
    await vi.waitFor(() => expect(gotFor('new-1')).not.toEqual([]))
    expect(gotFor('new-1')[0]).toMatchObject({ sandboxPolicy: { type: 'readOnly' } })
  })

  it('a conversation of /new whose first turn is faster than Harnu is noted with the limits', async () => {
    const has = codexRemembers({
      'thr-1': MODEL,
      'new-1': { approvalPolicy: 'never', sandbox: FULL }
    })
    await start()
    const held: FakeCall[] = []
    const take = codex.scripted('thread/settings/update')
    codex.on('thread/settings/update', (c) => void held.push(c))
    codex.on('thread/turns/list', (c) =>
      c.reply({ data: c.params.threadId === 'new-1' ? [{ id: 'n1' }] : [] })
    )
    const s = script(codex.live()[0])
    s.threadStarted('new-1')
    s.startTurn('new-1', 'n1')
    await vi.waitFor(() => expect(sent('thread/resume').map((p) => p.threadId)).toContain('new-1'))
    await tick()
    codex.on('thread/settings/update', take)
    for (const c of held) take(c)
    await vi.waitFor(() => expect(has['new-1'].sandbox).toEqual(CLOSED))
    s.endTurn('new-1', 'n1')
    await tick(20)
    await park()
    has['new-1'].sandbox = FULL // Codex forgets it
    const before = gotFor('new-1').length
    await again('new-1')
    expect(gotFor('new-1').slice(before)).toContainEqual({
      threadId: 'new-1',
      sandboxPolicy: CLOSED
    })
  })

  it('the same for what they opened while the connection was down', async () => {
    const at = Date.now() + 1000
    const [idle, worked, last] = [codexId(at, 1), codexId(at, 2), codexId(at, 3)]
    const wide = { approvalPolicy: 'never', sandbox: FULL }
    codexRemembers({ 'thr-1': MODEL, [idle]: wide, [worked]: wide, [last]: wide })
    const turns: Record<string, number> = { [worked]: at / 1000 + 1, [last]: at / 1000 + 2 }
    codex.on('thread/read', (c) => {
      const id = String(c.params.threadId)
      const preview = turns[id] ? 'hi' : ''
      const thread = { id, parentThreadId: null, threadSource: 'user', status: { type: 'idle' } }
      c.reply({ thread: { ...thread, preview } })
    })
    codex.on('thread/turns/list', (c) => {
      const startedAt = turns[String(c.params.threadId)]
      c.reply({ data: startedAt ? [{ id: 't', startedAt }] : [] })
    })
    codex.on('thread/loaded/list', (c) => c.reply({ data: ['thr-1', idle, worked, last] }))
    await start()
    codex.live()[0].dropConnections()
    for (const id of [idle, worked, last]) {
      await vi.waitFor(() => expect(gotFor(id)).toContainEqual({ threadId: id, ...BY_HAND }))
    }
  })

  // Codex could not say at first what it is, so it got only the operator as the one who answers.
  it.each([false, true])('also one Codex describes only later (a turn ran: %s)', async (ran) => {
    const at = Date.now() + 1000
    const id = codexId(at, 1)
    codexRemembers({ 'thr-1': MODEL, [id]: { approvalPolicy: 'never', sandbox: FULL } })
    let described = false
    const thread = { id, parentThreadId: null, threadSource: 'user', status: { type: 'idle' } }
    codex.on('thread/read', (c) =>
      described ? c.reply({ thread: { ...thread, preview: ran ? 'hi' : '' } }) : c.fail('no')
    )
    codex.on('thread/turns/list', (c) =>
      c.reply({ data: ran ? [{ id: 't', startedAt: at / 1000 + 1 }] : [] })
    )
    codex.on('thread/loaded/list', (c) => c.reply({ data: ['thr-1', id] }))
    await start()
    codex.live()[0].dropConnections()
    await vi.waitFor(() =>
      expect(gotFor(id)).toEqual([{ threadId: id, approvalsReviewer: 'user' }])
    )
    described = true
    await vi.waitFor(() => expect(gotFor(id)).toContainEqual({ threadId: id, ...BY_HAND }))
  })

  it('a reconnect changes nothing of it', async () => {
    codexRemembers({ 'thr-1': MODEL })
    await start()
    const before = sent('thread/settings/update').length
    codex.live()[0].dropConnections()
    await vi.waitFor(() => expect(sent('thread/resume')).toHaveLength(1))
    await tick()
    expect(sent('thread/settings/update')).toHaveLength(before)
    expect(told()).toEqual(['auto'])
  })
})

describe('when the model cannot answer', () => {
  const reviewed = (
    review: { status: string; riskLevel?: string | null },
    threadId = 'thr-1'
  ): Promise<void> => {
    codex.live()[0].notify('item/autoApprovalReview/completed', {
      threadId,
      turnId: 't1',
      reviewId: 'r1',
      decisionSource: 'agent',
      review: { rationale: 'Automatic approval review failed', riskLevel: null, ...review }
    })
    return tick()
  }
  const handedOver = (): unknown[] =>
    sent('thread/settings/update').filter((p) => p.approvalsReviewer === 'user')

  it.each([
    ['it failed', { status: 'denied' }],
    ['it took too long', { status: 'timedOut' }]
  ])('the operator answers from the next turn on: %s', async (_, review) => {
    await start()
    await reviewed(review)
    expect(handedOver()).toEqual([{ threadId: 'thr-1', approvalsReviewer: 'user' }])
    for (const method of ['turn/start', 'turn/interrupt']) expect(sent(method)).toEqual([])
    expect(told()).toEqual(['auto', 'auto-failed'])
  })

  it('and is told, once for the session', async () => {
    await start()
    for (let i = 0; i < 3; i++) await reviewed({ status: 'denied' })
    expect(handedOver()).toHaveLength(1)
    expect(notices).toEqual([
      {
        folderPath: CWD,
        sessionId: 'row-1',
        kind: 'warning',
        title: 'Codex CLI could not check what a session asked for',
        description:
          'The model that answers for you did not respond, so Codex CLI refused the request. You answer this session’s requests from its next turn on.',
        titleKey: 'clients.notice.reviewFailedTitle',
        descriptionKey: 'clients.notice.reviewFailedDescription',
        params: { client: 'Codex CLI' }
      }
    ])
  })

  it('also when it failed for a subagent', async () => {
    await start()
    await reviewed({ status: 'denied' }, 'thr-sub')
    expect(handedOver()).toEqual([{ threadId: 'thr-1', approvalsReviewer: 'user' }])
  })

  it('a refusal, an approval and a stopped turn change nothing', async () => {
    await start()
    await reviewed({ status: 'denied', riskLevel: 'high' })
    await reviewed({ status: 'approved', riskLevel: 'low' })
    await reviewed({ status: 'aborted' })
    expect(handedOver()).toEqual([])
    expect(notices).toEqual([])
  })

  it('nor does it in a session the operator started', async () => {
    await start({ unattended: undefined })
    await reviewed({ status: 'denied' })
    expect(handedOver()).toEqual([])
  })

  it('the row says so until the session is opened again, also after a turn', async () => {
    codexRemembers({ 'thr-1': { approvalsReviewer: 'auto_review' } })
    await start()
    await reviewed({ status: 'denied' })
    const s = script(codex.live()[0])
    s.startTurn('thr-1', 't2')
    s.endTurn('thr-1', 't2')
    await tick()
    expect(told()).toEqual(['auto', 'auto-failed'])
  })

  it('a model the operator chose after that is theirs, and fails like the first', async () => {
    const has = codexRemembers({ 'thr-1': { approvalsReviewer: 'auto_review' } })
    await start()
    await reviewed({ status: 'denied' })
    has['thr-1'].approvalsReviewer = 'auto_review'
    script(codex.live()[0]).startTurn('thr-1', 't2')
    await vi.waitFor(() => expect(told().at(-1)).toBe('model'))
    await reviewed({ status: 'denied' })
    expect(handedOver()).toHaveLength(2)
    expect(told().at(-1)).toBe('auto-failed')
    expect(notices).toHaveLength(1)
  })

  it('in the one the terminal left, its row does not say so of the one it shows', async () => {
    codexRemembers({ 'thr-1': { approvalsReviewer: 'auto_review' }, 'new-1': {} })
    await start()
    script(codex.live()[0]).threadStarted('new-1')
    await vi.waitFor(() => expect(told()).toEqual(['auto', 'operator']))
    await reviewed({ status: 'denied' })
    expect(handedOver()).toContainEqual({ threadId: 'thr-1', approvalsReviewer: 'user' })
    expect(told()).toEqual(['auto', 'operator'])
  })

  it('the operator can take it back in the terminal, and the row says so after the turn', async () => {
    const has = codexRemembers({ 'thr-1': { approvalsReviewer: 'auto_review' } })
    await start()
    const s = script(codex.live()[0])
    s.startTurn('thr-1', 't1')
    await tick()
    has['thr-1'].approvalsReviewer = 'user'
    s.endTurn('thr-1', 't1')
    await vi.waitFor(() => expect(told()).toEqual(['auto', 'operator']))
  })

  it('nor does one in a conversation the operator opened and gave to a model', async () => {
    const has = codexRemembers({ 'thr-1': { approvalsReviewer: 'auto_review' }, 'new-1': {} })
    await start()
    const s = script(codex.live()[0])
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(told().at(-1)).toBe('operator'))
    has['new-1'].approvalsReviewer = 'auto_review'
    const before = handedOver().length
    await reviewed({ status: 'denied' }, 'new-1')
    expect(handedOver()).toHaveLength(before)
    expect(notices).toEqual([])
  })

  it('a Codex that did not take it is asked again at the next failure', async () => {
    await start()
    codex.on('thread/settings/update', (c) => c.fail('busy'))
    await reviewed({ status: 'denied' })
    expect(notices).toEqual([])
    codex.on('thread/settings/update', (c) => c.reply({}))
    await reviewed({ status: 'denied' })
    expect(handedOver()).toHaveLength(2)
    expect(notices).toHaveLength(1)
  })
})
