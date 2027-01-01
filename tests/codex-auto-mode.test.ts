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
/** The same settings, as a change to an open thread names them. */
const AUTO_AGAIN = {
  approvalPolicy: 'on-request',
  sandboxPolicy: CLOSED,
  approvalsReviewer: 'auto_review'
}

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
    activePermissionProfile: null,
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
  adapter.launch({ harnuSessionId: 'row-1', cwd: CWD, unattended: 'new', ...over })
const park = (): Promise<void> => adapter.release!({ harnuSessionId: 'row-1' }, 'park')
const wake = (over: Partial<LaunchRequest> = {}): Promise<unknown> =>
  adapter.resume!({
    harnuSessionId: 'row-1',
    cwd: CWD,
    unattended: 'woken',
    nativeId: 'thr-1',
    ...over
  })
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

  it('the operator’s own rules for the model reach it, a project’s do not', async () => {
    config({ auto_review: { policy: 'mine' } }, { auto_review: { policy: 'of the project' } })
    await start()
    expect(sent('thread/start')[0].config).toMatchObject({ 'auto_review.policy': 'mine' })
  })

  it('rules nobody can read are left out, and the session starts', async () => {
    codex.on('config/read', (c) => c.fail('policy = "a secret" is broken'))
    await start()
    expect(sent('thread/start')[0].config).toMatchObject({ 'auto_review.policy': '' })
    expect(logged.join()).not.toContain('secret')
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

  it('another refusal is told as it is', async () => {
    codex.on('thread/start', (c) => c.fail('no'))
    expect(await said(start())).toBe('Codex CLI could not start a session. (no)')
    expect(sent('thread/start')).toHaveLength(1)
  })
})

describe('one a message wakes', () => {
  /** What Codex says it may do when it is opened again. */
  const opensWith = (sandbox: object, more: object = {}): void =>
    codex.on('thread/resume', (c) => answers(c, 'thr-1', sandbox, more))
  const toTheModel = (): unknown[] =>
    sent('thread/settings/update').filter((p) => p.approvalsReviewer === 'auto_review')
  const narrowed = (): unknown[] =>
    sent('thread/settings/update').filter((p) => p.sandboxPolicy !== undefined)

  it.each([
    ['the config’s full access', FULL, {}],
    ['a config’s read-only', READ_ONLY, {}],
    ['what the operator chose in its terminal', FULL, { approvalPolicy: 'never' }],
    ['the operator as the one who answers', CLOSED, {}]
  ])('is in auto mode again, and not with %s', async (_, sandbox, more) => {
    await start()
    codex.started[0].turns.push('t1')
    await park()
    opensWith(sandbox, more)
    codex.on('thread/turns/list', (c) => c.reply({ data: [{ id: 't1' }] }))
    events.length = 0
    await wake()
    expect(narrowed().at(-1)).toEqual({ threadId: 'thr-1', ...AUTO_AGAIN })
    expect(told()).toEqual(['auto'])
  })

  // Codex 0.180.0 forgets a saved Read only when a resume's config names this table.
  it('its resume names no sandbox, in the config neither', async () => {
    await start()
    await park()
    opensWith(FULL)
    await wake()
    const [params] = sent('thread/resume')
    expect(params.config).toEqual({ 'auto_review.policy': '' })
    for (const key of ['sandbox', 'approvalPolicy']) expect(params).not.toHaveProperty(key)
  })

  // The folders a conversation of /new took from the config stay with it, whatever its sandbox names.
  it('it has its own folder alone, and one the operator opens keeps its folders', async () => {
    await start()
    await park()
    opensWith(FULL)
    await wake()
    await park()
    await wake({ unattended: undefined })
    const [woken, opened] = sent('thread/resume')
    expect(woken.runtimeWorkspaceRoots).toEqual([CWD])
    expect(opened).not.toHaveProperty('runtimeWorkspaceRoots')
  })

  it('a Read only one stays Read only', async () => {
    await start({ posture: 'read-only' })
    await park()
    opensWith(READ_ONLY)
    await wake()
    expect(narrowed()).toEqual([])
    expect(sent('thread/resume')[0].approvalsReviewer).toBe('user')
    expect(toTheModel()).toEqual([])
    expect(told()).toEqual([])
  })

  it('so does one the operator made Read only in its terminal', async () => {
    await start()
    await park()
    opensWith(READ_ONLY, { activePermissionProfile: { id: ':read-only', extends: null } })
    await wake()
    expect(narrowed()).toEqual([])
  })

  it('one Harnu knows nothing of, and Codex opens Read only, stays so', async () => {
    opensWith(READ_ONLY)
    await wake()
    expect(narrowed()).toEqual([])
  })

  it('it writes only where Codex trusts the folder', async () => {
    await start()
    await park()
    opensWith(READ_ONLY)
    refusesToWrite = true
    expect(await said(wake())).toBe('not a trusted folder')
    expect(narrowed()).toEqual([])
  })

  it('it is not opened when Codex does not take its settings', async () => {
    await start()
    await park()
    opensWith(FULL)
    codex.on('thread/settings/update', (c) =>
      c.params.approvalsReviewer ? c.fail('no') : c.reply({})
    )
    expect(await said(wake())).toBe(
      'Codex CLI did not take the limits of a session an agent started, so Harnu did not open it. (no)'
    )
  })

  it('a Codex that has no such model asks the operator, and the row says so', async () => {
    await start()
    await park()
    events.length = 0
    opensWith(FULL)
    codex.on('thread/settings/update', (c) =>
      c.params.approvalsReviewer === 'auto_review'
        ? c.fail('Invalid request: unknown variant `auto_review`, expected `user`')
        : c.reply({})
    )
    await wake()
    expect(narrowed().at(-1)).toMatchObject({ sandboxPolicy: CLOSED, approvalsReviewer: 'user' })
    expect(told()).toEqual(['auto-failed'])
  })

  it('its sandbox is remembered, for when the operator opens it', async () => {
    opensWith(FULL) // and Harnu has no note of it
    await wake()
    await park()
    const before = narrowed().length
    await wake({ unattended: undefined })
    expect(narrowed().slice(before)).toEqual([{ threadId: 'thr-1', sandboxPolicy: CLOSED }])
  })

  it('one the operator opens again is left as Codex has it', async () => {
    await start()
    await park()
    opensWith(CLOSED)
    await wake({ unattended: undefined })
    expect(narrowed()).toEqual([])
    expect(sent('thread/resume')[0]).not.toHaveProperty('config')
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
    c.reply({ thread: { id, status: { type: 'idle' } }, activePermissionProfile: null, ...has[id] })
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
  const BY_HAND = { ...AUTO_AGAIN, approvalsReviewer: 'user' }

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

  it('so does one that a message woke as Read only', async () => {
    codexRemembers({ 'thr-1': { sandbox: READ_ONLY }, 'new-1': { sandbox: FULL } })
    await wake()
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
    await wake({ unattended: undefined, nativeId: 'new-1' })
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
    await park()
    codex.on('thread/resume', (c) => answers(c, 'thr-1', FULL))
    await wake()
    await reviewed({ status: 'denied' })
    expect(handedOver()).toHaveLength(2) // it had another try after it was woken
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
