/**
 * BUG-55: a file the operator's permission profile hides stays hidden in every session Harnu opens. The
 * Codex here answers as 0.180.0 does (`evals/t545-codex/read-limit.mjs`): a `sandbox` takes the place of
 * the profile, a profile in the thread's config narrows it, and a conversation that is opened again has
 * the profile as the config says it, unless the config comes along.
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
import { codexId, fakeCodexAdapter, script, tick, trustsAll } from './helpers/codex-harness'
import { FakeCodex, type FakeCall } from './fakes/codex-server'
import { realTmpdir } from './helpers/tmp'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const CWD = '/work/example-web'
const DENIED = { ':root': 'read', [CWD]: 'write', '/work/more': 'write', '/work/secret': 'deny' }
const LISTED = { '/work': 'write', '/usr': 'read' }
type Shape = 'listed' | 'denied'
const SHAPES: Shape[] = ['listed', 'denied']

let ud: string
let codex: FakeCodex
let adapter: AgentAdapter
let notices: AdapterNotice[]
let events: AdapterEvent[]
let logged: string[]
/** What Codex says it opened a thread with, over what follows from the request. */
let says: Record<string, unknown>
let turns: Set<string>

const config = (user: object): void =>
  codex.on('config/read', (c) =>
    c.reply({ config: user, origins: {}, layers: [{ name: { type: 'user' }, config: user }] })
  )
const hides = (shape: Shape): void =>
  config({
    default_permissions: 'mine',
    permissions: {
      mine: { filesystem: shape === 'listed' ? LISTED : DENIED, network: { enabled: true } }
    }
  })

type Sent = Record<string, unknown> & {
  config?: { permissions?: { mine?: { network: { enabled: boolean }; filesystem: object } } }
}
const mineIn = (p: Sent): { network: { enabled: boolean }; filesystem: object } | undefined =>
  p.config?.permissions?.mine
const opened = (c: FakeCall, id: string, more: object = {}): void => {
  const p = c.params as Sent
  const mine = mineIn(p)
  const files = Object.values(mine?.filesystem ?? {})
  const type = p.sandbox
    ? { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite' }[String(p.sandbox)]
    : mine &&
        !files.includes('write') &&
        (mine.filesystem as Record<string, unknown>)[CWD] === 'read'
      ? 'readOnly'
      : 'workspaceWrite'
  c.reply({
    thread: { id, status: { type: 'idle' }, ...more },
    approvalPolicy: 'on-request',
    approvalsReviewer: c.params.approvalsReviewer,
    sandbox: { type, networkAccess: mine ? mine.network.enabled : !p.sandbox },
    activePermissionProfile: p.sandbox ? null : { id: 'mine', extends: null },
    ...says
  })
}

beforeEach(async () => {
  ud = mkdtempSync(join(realTmpdir(), 'codex-hidden-'))
  mkdirSync(join(ud, 'codex'))
  codex = new FakeCodex()
  notices = []
  events = []
  logged = []
  says = {}
  turns = new Set()
  const line = (m: string): void => void logged.push(m)
  adapter = fakeCodexAdapter(codex, { trust: trustsAll })
  await adapter.start({
    emit: (e) => void events.push(e),
    dataDir: ud,
    log: { info: line, warn: line, error: line },
    runFile: async () => ({ stdout: '', stderr: '' }),
    notice: (n) => void notices.push(n),
    servers: codex.servers
  })
  let n = 0
  codex.on('thread/start', (c) => {
    const id = `thr-${++n}`
    codex.begun.add(id)
    opened(c, id)
  })
  codex.on('thread/resume', (c) => opened(c, String(c.params.threadId)))
  codex.on('thread/fork', (c) =>
    opened(c, codexId(Date.now()), { forkedFromId: c.params.threadId })
  )
  codex.on('thread/read', (c) =>
    c.reply({
      thread: { id: c.params.threadId, parentThreadId: null, status: { type: 'idle' }, preview: '' }
    })
  )
  codex.on('thread/turns/list', (c) =>
    c.reply({ data: turns.has(String(c.params.threadId)) ? [{ id: 't1' }] : [] })
  )
})
afterEach(async () => {
  await adapter.dispose()
  rmSync(ud, { recursive: true, force: true })
})

const start = (over: Partial<LaunchRequest> = {}): Promise<unknown> =>
  adapter.launch({ harnuSessionId: 'row-1', cwd: CWD, ...over })
const park = (): Promise<void> => adapter.release!({ harnuSessionId: 'row-1' }, 'park')
const again = (nativeId = 'thr-1'): Promise<unknown> =>
  adapter.resume!({ harnuSessionId: 'row-1', cwd: CWD, nativeId })
const sent = (method: string): Sent[] =>
  codex.started.flatMap((s) =>
    s.frames.flatMap((f) => (f.method === method ? [f.params as Sent] : []))
  )
const said = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'it opened',
    (e: Error) => e.message
  )
const AGENT = { unattended: true } as const
const CLICKED = { askedByAgent: true } as const

describe('a session where the operator’s profile hides files', () => {
  const kinds: Array<[string, Partial<LaunchRequest>, 'read-only' | 'folder']> = [
    ['Ask', { posture: 'ask' }, 'folder'],
    ['Read only', { posture: 'read-only' }, 'read-only'],
    ['one an agent starts', AGENT, 'folder'],
    ['one an agent starts, saved Read only', { ...AGENT, posture: 'read-only' }, 'read-only'],
    ['an agent’s prompt the operator starts', CLICKED, 'folder']
  ]
  describe.each(SHAPES)('%s', (shape) => {
    beforeEach(() => hides(shape))

    it.each(kinds)('%s: names no sandbox, and narrows the profile itself', async (_, over, to) => {
      await start(over)
      const [p] = sent('thread/start')
      expect(p).not.toHaveProperty('sandbox')
      expect(p).toMatchObject({
        approvalPolicy: 'on-request',
        approvalsReviewer: over === AGENT ? 'auto_review' : 'user'
      })
      expect(JSON.stringify(p)).not.toContain('sandbox_workspace_write')
      expect(mineIn(p)!.network).toEqual({ enabled: false })
      const files = mineIn(p)!.filesystem as Record<string, unknown>
      expect(files[shape === 'listed' ? '/work' : '/work/more']).toBe('read')
      if (to === 'read-only') expect(Object.values(files)).not.toContain('write')
      else if (shape === 'listed') expect(files[CWD]).toBe('write')
      else expect(files).not.toHaveProperty([CWD])
    })

    it.each(kinds)('%s: opened again and copied, it is held to the same', async (_, over) => {
      await start(over)
      turns.add('thr-1')
      await park()
      await again()
      await adapter.fork!({ harnuSessionId: 'row-2', cwd: CWD, fromNativeId: 'thr-1' })
      const first = mineIn(sent('thread/start')[0])
      for (const p of [...sent('thread/resume'), ...sent('thread/fork')]) {
        expect(mineIn(p)).toEqual(first)
        expect(p).not.toHaveProperty('sandbox')
        // What the operator chose in the terminal since then stays.
        expect(p).not.toHaveProperty('permissions')
      }
    })

    it('Read only comes back before its first message too, and says so', async () => {
      await start({ posture: 'read-only' })
      await park()
      await again()
      expect(mineIn(sent('thread/resume')[0])).toEqual(mineIn(sent('thread/start')[0]))
      expect(events.filter((e) => e.type === 'session.started')).toHaveLength(2)
      expect(JSON.stringify(events)).toContain('"readOnly":"holds"')
    })

    it('a posture chosen for one that is opened again names the profile', async () => {
      turns.add('old-1')
      await adapter.resume!({
        harnuSessionId: 'row-1',
        cwd: CWD,
        nativeId: 'old-1',
        posture: 'read-only'
      })
      expect(sent('thread/resume')[0]).toMatchObject({ permissions: 'mine' })
      expect(sent('thread/resume')[0]).not.toHaveProperty('sandbox')
    })
  })

  it.each([
    ['another profile', { activePermissionProfile: { id: 'corp' } }],
    ['none', { activePermissionProfile: null }],
    ['the network', { sandbox: { type: 'workspaceWrite', networkAccess: true } }],
    ['everything', { sandbox: { type: 'dangerFullAccess' } }]
  ])('does not open when Codex gives it %s', async (_, more) => {
    hides('listed')
    says = more
    expect(await said(start(AGENT))).toMatch(/could not hold .*both/)
    expect(events.filter((e) => e.type === 'session.started')).toEqual([])
  })

  it('does not open a Read only one that could write', async () => {
    hides('denied')
    says = { sandbox: { type: 'workspaceWrite', networkAccess: false } }
    expect(await said(start({ posture: 'read-only' }))).toMatch(/could not hold .*both/)
  })

  it('opens one where the operator chose something else in the terminal since', async () => {
    hides('listed')
    await start(AGENT)
    turns.add('thr-1')
    await park()
    says = {
      activePermissionProfile: { id: ':workspace' },
      sandbox: { type: 'workspaceWrite', networkAccess: true }
    }
    expect(await said(again())).toBe('it opened')
  })

  it.each([
    ['names a profile of the organization’s', { default_permissions: 'corp' }],
    ['has one Harnu cannot read', { default_permissions: 'mine', permissions: { mine: [] } }]
  ])('does not start when the config %s, and says how to go on', async (_, user) => {
    config(user)
    const why = await said(start({ posture: 'ask' }))
    expect(why).toMatch(/cannot tell which files it hides/)
    expect(why).toMatch(/default_permissions/)
    expect(sent('thread/start')).toEqual([])
    // As Codex has it, nothing is taken away.
    expect(await said(start())).toBe('it opened')
  })

  it('does not start Read only when Codex does not say what its settings are', async () => {
    codex.on('config/read', () => {})
    expect(await said(start({ posture: 'read-only' }))).toMatch(/did not say what its settings are/)
    expect(sent('thread/start')).toEqual([])
  })

  it('does not open one again whose profile it can no longer read', async () => {
    hides('listed')
    await start({ posture: 'read-only' })
    await park()
    config({})
    expect(await said(again())).toMatch(/cannot tell which files it hides/)
    expect(sent('thread/resume')).toEqual([])
  })

  it('Bypass and Codex’s own settings are sent as before', async () => {
    hides('listed')
    await start()
    await park()
    await start({ posture: 'bypass' })
    expect(sent('thread/start')).toEqual([
      { cwd: CWD, approvalsReviewer: 'user' },
      {
        cwd: CWD,
        approvalsReviewer: 'user',
        approvalPolicy: 'never',
        sandbox: 'danger-full-access'
      }
    ])
  })
})

describe('with no profile that hides files', () => {
  it.each([
    ['none', {}],
    ['a sandbox mode', { sandbox_mode: 'danger-full-access' }],
    [
      'one that hides nothing',
      {
        default_permissions: 'mine',
        permissions: { mine: { extends: ':workspace', filesystem: { '/work/more': 'write' } } }
      }
    ]
  ])('%s: Harnu sends the sandbox, as before', async (_, user) => {
    config(user)
    await start({ posture: 'ask' })
    await park()
    await start({ posture: 'read-only' })
    expect(sent('thread/start')).toEqual([
      {
        cwd: CWD,
        approvalsReviewer: 'user',
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write'
      },
      { cwd: CWD, approvalsReviewer: 'user', approvalPolicy: 'on-request', sandbox: 'read-only' }
    ])
  })
})

describe('a conversation the operator opens in the terminal', () => {
  const gotFor = (id: string): Sent[] =>
    sent('thread/settings/update').filter((p) => p.threadId === id)
  const opensNew = async (id: string): Promise<void> => {
    script(codex.live()[0]).threadStarted(id)
    await vi.waitFor(() => expect(gotFor(id)).not.toEqual([]))
    await tick(20)
  }
  const limited: Array<[string, Partial<LaunchRequest>]> = [
    ['a Read only session', { posture: 'read-only' }],
    ['one an agent started', AGENT]
  ]

  it.each(limited)('/new in %s, with a list: nothing can run in it', async (_, over) => {
    hides('listed')
    await start(over)
    await opensNew('new-1')
    expect(gotFor('new-1')[0]).toEqual({
      threadId: 'new-1',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      environments: []
    })
    expect(JSON.stringify(gotFor('new-1'))).not.toContain('sandboxPolicy')
    expect(notices).toMatchObject([
      {
        kind: 'warning',
        sessionId: 'row-1',
        folderPath: CWD,
        titleKey: 'clients.notice.shutTitle',
        descriptionKey: 'clients.notice.shutDescription'
      }
    ])
    expect(notices[0]!.description).toMatch(/New session/)
  })

  it('such a one does not say that it can write', async () => {
    hides('listed')
    await start({ posture: 'read-only' })
    await opensNew('new-1')
    expect(JSON.stringify(events)).not.toContain('can-write')
  })

  it.each(limited)('and opened again from its row in %s, it has the limits', async (_, over) => {
    hides('listed')
    await start(over)
    await opensNew('new-1')
    turns.add('new-1')
    await park()
    await again('new-1')
    const first = mineIn(sent('thread/start')[0])
    expect(
      mineIn(
        sent('thread/resume')
          .filter((p) => p.threadId === 'new-1')
          .at(-1)!
      )
    ).toEqual(first)
  })

  it.each(limited)(
    '/new in %s, with a deny: Codex keeps it beside the sandbox',
    async (_, over) => {
      hides('denied')
      await start(over)
      await opensNew('new-1')
      expect(gotFor('new-1')[0]).toHaveProperty('sandboxPolicy')
      expect(JSON.stringify(gotFor('new-1'))).not.toContain('environments')
      expect(notices).toEqual([])
    }
  )

  it('goes by the config of that moment, not of the start', async () => {
    await start({ posture: 'read-only' })
    hides('listed')
    await opensNew('new-1')
    expect(gotFor('new-1')[0]).toHaveProperty('environments', [])
  })

  it('a profile Harnu cannot read shuts it too', async () => {
    await start({ posture: 'read-only' })
    config({ default_permissions: 'corp' })
    await opensNew('new-1')
    expect(gotFor('new-1')[0]).toHaveProperty('environments', [])
  })

  it.each([
    ['Ask', { posture: 'ask' }],
    ['the operator’s own', {}]
  ] as const)('/new in %s has the profile of the config, as before', async (_, over) => {
    hides('listed')
    await start(over)
    await opensNew('new-1')
    expect(gotFor('new-1')[0]).toEqual({ threadId: 'new-1', approvalsReviewer: 'user' })
    expect(notices).toEqual([])
  })

  // Codex saved it with the profile, which can write; only Harnu knows that it was Read only.
  it.each([
    ['listed', 'environments'],
    ['denied', 'sandboxPolicy']
  ] as const)('/resume of a Read only one (%s) keeps it from writing', async (shape, by) => {
    hides(shape)
    await start({ posture: 'read-only' })
    await park()
    await start()
    script(codex.live()[0]).opened('thr-1')
    await vi.waitFor(() => expect(gotFor('thr-1').some((p) => by in p)).toBe(true))
  })
})
