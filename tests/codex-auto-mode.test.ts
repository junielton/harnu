/**
 * T545 stp-11: a session an agent started runs with Codex's "Approve for me": a model answers its
 * requests, in the folder's sandbox, whatever Codex's config or Harnu's saved options say. The Codex here
 * answers as 0.180.0 was seen to: opened again, a thread keeps its approval policy, takes the reviewer a
 * resume names, and has the config's sandbox in place of a `workspace-write` one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AdapterNotice, AgentAdapter, LaunchRequest } from '../src/shared/agent-adapter'
import { realTmpdir } from './helpers/tmp'
import { fakeCodexAdapter, tick, trustsAll } from './helpers/codex-harness'
import { FakeCodex, type FakeCall } from './fakes/codex-server'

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
let trusted: Array<string | undefined>
let refusesToWrite: boolean

beforeEach(async () => {
  ud = mkdtempSync(join(realTmpdir(), 'codex-auto-'))
  mkdirSync(join(ud, 'codex'))
  codex = new FakeCodex()
  logged = []
  notices = []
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
    emit: () => {},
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

  it('with a saved Read only it is Read only, and no model answers it', async () => {
    await start({ posture: 'read-only' })
    const [params] = sent('thread/start')
    expect(params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'read-only' })
    expect(params.approvalsReviewer).not.toBe('auto_review')
    expect(params).not.toHaveProperty('config')
    expect(trusted).toEqual(['read-only'])
  })

  it('one the operator starts is as before', async () => {
    await start({ unattended: undefined })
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
    await wake()
    expect(narrowed().at(-1)).toEqual({ threadId: 'thr-1', ...AUTO_AGAIN })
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

  it('a Read only one stays Read only', async () => {
    await start({ posture: 'read-only' })
    await park()
    opensWith(READ_ONLY)
    await wake()
    expect(narrowed()).toEqual([])
    expect(sent('thread/resume')[0].approvalsReviewer).toBe('user')
    expect(toTheModel()).toEqual([])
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
