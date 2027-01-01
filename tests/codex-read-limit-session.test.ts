/**
 * BUG-55: a file the operator's permission profile hides stays hidden in every session Harnu opens. The
 * Codex here answers as 0.180.0 does (`evals/t545-codex/read-limit.mjs`): a `sandbox` takes the place of
 * the profile, a profile in the thread's config narrows it, and a conversation that is opened again has
 * the profile as the config says it, unless the config comes along.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
/** What the operator's profile says by itself. */
let own: Record<string, string>
const hides = (shape: Shape, more: object = {}): void => {
  own = shape === 'listed' ? LISTED : DENIED
  config({
    ...more,
    default_permissions: 'mine',
    permissions: {
      mine: { filesystem: own, network: { enabled: true } }
    }
  })
}

type Sent = Record<string, unknown> & {
  config?: { permissions?: { mine?: { network: { enabled: boolean }; filesystem: object } } }
}
const mineIn = (p: Sent): { network: { enabled: boolean }; filesystem: object } | undefined =>
  p.config?.permissions?.mine
const opened = (c: FakeCall, id: string, more: object = {}, over: object = {}): void => {
  const p = c.params as Sent
  const mine = mineIn(p)
  const files = Object.values({ ...own, ...mine?.filesystem })
  const type = p.sandbox
    ? { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite' }[String(p.sandbox)]
    : mine && !files.includes('write')
      ? 'readOnly'
      : 'workspaceWrite'
  c.reply({
    thread: { id, status: { type: 'idle' }, ...more },
    approvalPolicy: 'on-request',
    approvalsReviewer: c.params.approvalsReviewer,
    sandbox: { type, networkAccess: mine ? mine.network.enabled : !p.sandbox },
    activePermissionProfile: p.sandbox ? null : { id: 'mine', extends: null },
    ...says,
    ...over
  })
}

/** Harnu, from its start. */
async function harnu(): Promise<void> {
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
}
beforeEach(async () => {
  ud = mkdtempSync(join(realTmpdir(), 'codex-hidden-'))
  mkdirSync(join(ud, 'codex'))
  codex = new FakeCodex()
  notices = []
  events = []
  logged = []
  says = {}
  own = {}
  turns = new Set()
  await harnu()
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

    it('Read only comes back so when Harnu cannot read its notes', async () => {
      await start({ posture: 'read-only' })
      turns.add('thr-1')
      await adapter.dispose()
      writeFileSync(join(ud, 'codex', 'saved-settings.json'), '{"thr')
      await harnu()
      await again()
      const [p] = sent('thread/resume')
      expect(p).toMatchObject({ permissions: 'mine' })
      expect(mineIn(p)).toEqual(mineIn(sent('thread/start')[0]))
      expect(notices).toMatchObject([{ kind: 'warning', sessionId: 'row-1' }])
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

  it('does not open when Harnu could not note what it may do', async () => {
    hides('listed')
    await start(AGENT)
    await park()
    const notes = join(ud, 'codex')
    rmSync(notes, { recursive: true })
    writeFileSync(notes, '') // no folder to write in
    expect(await said(start(AGENT))).toMatch(/could not write down what this session may do/)
    // Without a limit to forget, it does.
    config({})
    expect(await said(start({ posture: 'ask' }))).toBe('it opened')
  })

  it('is held after its first message too when Codex did not save its settings', async () => {
    hides('listed')
    codex.on('thread/settings/update', (c) => c.fail('busy'))
    await start({ posture: 'read-only' })
    await park()
    await start(AGENT)
    await park()
    turns.add('thr-1').add('thr-2')
    await again('thr-1')
    await park()
    await again('thr-2')
    expect(sent('thread/resume').map(mineIn)).toEqual(sent('thread/start').map(mineIn))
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

  // Codex holds every session to one of the profiles the organization allows, whatever a request names.
  it('leaves a profile the organization manages to Codex', async () => {
    config({ default_permissions: 'corp' })
    let allowed: object | null = { corp: true }
    codex.on('configRequirements/read', (c) =>
      c.reply({ requirements: { allowedPermissionProfiles: allowed } })
    )
    await start({ posture: 'ask' })
    expect(sent('thread/start')[0]).toMatchObject({ sandbox: 'workspace-write' })
    await park()
    for (allowed of [null, {}, { corp: false }]) {
      expect(await said(start({ posture: 'ask' }))).toMatch(/cannot tell which files/)
    }
  })

  it('one from before the profile, or before Harnu knew of it, is held when it is opened again', async () => {
    await start(AGENT)
    await park()
    await start({ posture: 'ask' })
    await park()
    hides('denied')
    turns.add('thr-1').add('thr-2')
    await again('thr-1')
    const [p] = sent('thread/resume')
    expect((mineIn(p)!.filesystem as Record<string, unknown>)['/work/more']).toBe('read')
    expect(mineIn(p)!.network).toEqual({ enabled: false })
    expect(p).not.toHaveProperty('sandbox')
    // What the operator picked in its terminal since stays.
    expect(p).not.toHaveProperty('permissions')
  })

  // Codex would open it with the read-only sandbox it saved, which writes in the temporary folders where
  // the profile is a list (`read-limit.mjs`, B).
  describe('a Read only one from before the profile', () => {
    beforeEach(async () => {
      await start({ posture: 'read-only' })
      await park()
      turns.add('thr-1')
    })
    const SAVED = {
      sandbox: { type: 'readOnly', networkAccess: false },
      activePermissionProfile: null
    }

    it('is put in it, where it is a list', async () => {
      hides('listed')
      await again()
      const [p] = sent('thread/resume')
      expect(p.permissions).toBe('mine')
      expect(p).not.toHaveProperty('sandbox')
      expect(mineIn(p)!.filesystem).toMatchObject({ '/work': 'read' })
    })

    it('and does not open when Codex does not do that', async () => {
      hides('listed')
      says = SAVED
      expect(await said(again())).toMatch(/could not hold .*both/)
    })

    it('stays what Codex saved beside a deny, which holds there', async () => {
      hides('denied')
      says = SAVED
      await again()
      expect(sent('thread/resume')[0]).not.toHaveProperty('permissions')
    })

    it('and is Read only still when the deny becomes a list later', async () => {
      hides('denied')
      says = SAVED
      await again()
      await park()
      hides('listed')
      says = {}
      await again()
      const p = sent('thread/resume').at(-1)!
      expect(p).toMatchObject({ permissions: 'mine' })
      expect(mineIn(p)!.filesystem).toMatchObject({ '/work': 'read' })
    })
  })

  it.each(SHAPES)('Bypass stays Bypass when it is opened again (%s)', async (shape) => {
    hides(shape)
    says = {
      approvalPolicy: 'never',
      sandbox: { type: 'dangerFullAccess' },
      activePermissionProfile: null
    }
    await start({ posture: 'bypass' })
    turns.add('thr-1')
    await park()
    expect(await said(again())).toBe('it opened')
    const [p] = sent('thread/resume')
    expect(p).not.toHaveProperty('permissions')
    expect(JSON.stringify(events)).not.toContain('"readOnly":"holds"')
  })

  it('one an agent started before the profile stays in what its terminal picked', async () => {
    await start(AGENT)
    await park()
    hides('listed')
    turns.add('thr-1')
    await again()
    expect(sent('thread/resume')[0]).not.toHaveProperty('permissions')
  })

  // What Ask adds to the folder is the operator's to give, and nobody read an agent's prompt.
  it('the network of the config is for the operator’s own Ask alone, also later', async () => {
    const NETWORK = { sandbox_workspace_write: { network_access: true } }
    const network = (p: Sent): unknown => mineIn(p)?.network.enabled
    hides('denied', NETWORK)
    for (const over of [{ posture: 'ask' }, { ...CLICKED, posture: 'ask' }, AGENT] as const) {
      await start(over)
      await park()
    }
    expect(sent('thread/start').map(network)).toEqual([true, false, false])

    config({})
    says = { sandbox: { type: 'workspaceWrite', writableRoots: [], networkAccess: true } }
    await start({ posture: 'ask' })
    await park()
    says = { sandbox: { type: 'workspaceWrite', writableRoots: [], networkAccess: false } }
    await start(AGENT)
    await park()
    hides('denied', NETWORK)
    for (const id of ['thr-4', 'thr-5']) {
      turns.add(id)
      await again(id)
      await park()
    }
    expect(sent('thread/resume').map(network)).toEqual([true, false])
  })

  it('one without a message that nobody knows is opened to read, and only what it may', async () => {
    hides('listed')
    await again('old-1')
    const [p] = sent('thread/resume')
    expect(p).toMatchObject({ approvalPolicy: 'on-request', permissions: 'mine' })
    expect(p).not.toHaveProperty('sandbox')
    expect(mineIn(p)!.filesystem).toMatchObject({ '/work': 'read' })
  })

  it('does not open one with a new posture in another profile', async () => {
    hides('listed')
    turns.add('old-1')
    says = { activePermissionProfile: { id: ':workspace' } }
    const again = { harnuSessionId: 'row-1', cwd: CWD, nativeId: 'old-1', posture: 'ask' } as const
    expect(await said(adapter.resume!(again))).toMatch(/could not hold .*both/)
  })

  it('a copy is held when it is opened again itself', async () => {
    hides('listed')
    await start({ posture: 'read-only' })
    turns.add('thr-1')
    const copy = { harnuSessionId: 'row-2', cwd: CWD }
    const { nativeId } = await adapter.fork!({ ...copy, fromNativeId: 'thr-1' })
    turns.add(nativeId)
    await adapter.release!({ harnuSessionId: 'row-2' }, 'park')
    await adapter.resume!({ ...copy, nativeId })
    expect(mineIn(sent('thread/resume').at(-1)!)).toEqual(mineIn(sent('thread/start')[0]))
  })

  it('a new posture takes the place of what was noted', async () => {
    hides('listed')
    await start({ posture: 'read-only' })
    turns.add('thr-1')
    await park()
    config({})
    const reopen = (posture?: 'ask'): Promise<unknown> =>
      adapter.resume!({ harnuSessionId: 'row-1', cwd: CWD, nativeId: 'thr-1', posture })
    await reopen('ask')
    expect(sent('thread/resume').at(-1)).toMatchObject({ sandbox: 'workspace-write' })
    await park()
    expect(await said(reopen())).toBe('it opened')
    expect(sent('thread/resume').at(-1)).not.toHaveProperty('config')
  })

  it('does not open again with full access', async () => {
    hides('listed')
    await start({ posture: 'read-only' })
    turns.add('thr-1')
    await park()
    says = { activePermissionProfile: null, sandbox: { type: 'dangerFullAccess' } }
    expect(await said(again())).toMatch(/could not hold .*both/)
  })

  it('removes the copy it could not hold', async () => {
    hides('listed')
    await start({ posture: 'read-only' })
    turns.add('thr-1')
    says = { sandbox: { type: 'dangerFullAccess' } }
    codex.on('thread/delete', (c) => c.reply({}))
    const copy = adapter.fork!({ harnuSessionId: 'row-2', cwd: CWD, fromNativeId: 'thr-1' })
    expect(await said(copy)).toMatch(/could not hold .*both/)
    expect(sent('thread/delete')).toHaveLength(1)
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
        descriptionKey: 'clients.notice.shutDescription',
        params: { client: 'Codex CLI' }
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

  it('/resume of one in the profile, while Harnu cannot read its notes, keeps it from writing', async () => {
    hides('listed')
    writeFileSync(join(ud, 'codex', 'saved-settings.json'), '{"thr')
    await start()
    script(codex.live()[0]).opened('old-1')
    await vi.waitFor(() => expect(gotFor('old-1')).not.toEqual([]))
    expect(gotFor('old-1')[0]).toHaveProperty('environments', [])
  })

  it('/resume of one an agent started leaves it as it is, as before', async () => {
    hides('listed')
    await start(AGENT)
    await park()
    await start()
    script(codex.live()[0]).opened('thr-1')
    await vi.waitFor(() => expect(gotFor('thr-1').length).toBeGreaterThan(1))
    await tick(20)
    expect(gotFor('thr-1').at(-1)).toEqual({ threadId: 'thr-1', approvalsReviewer: 'user' })
  })

  it('but not where the operator gave it another profile since', async () => {
    hides('listed')
    await start({ posture: 'read-only' })
    await park()
    await start()
    says = { activePermissionProfile: { id: ':workspace' } }
    script(codex.live()[0]).opened('thr-1')
    await vi.waitFor(() => expect(gotFor('thr-1').length).toBeGreaterThan(1))
    await tick(20)
    expect(gotFor('thr-1').at(-1)).toEqual({ threadId: 'thr-1', approvalsReviewer: 'user' })
  })

  it('one Harnu opened in Ask keeps the operator’s whole profile in its /new, also later', async () => {
    hides('denied')
    await start({ posture: 'ask' })
    await opensNew('new-1')
    turns.add('new-1')
    await park()
    await again('new-1')
    expect(sent('thread/resume').at(-1)).not.toHaveProperty('config')
  })

  it('one Codex did not shut says that it can write, and nobody is told that it is shut', async () => {
    hides('listed')
    codex.on('thread/settings/update', (c) =>
      c.params.environments ? c.fail('unknown field') : c.reply({})
    )
    await start({ posture: 'read-only' })
    await opensNew('new-1')
    await vi.waitFor(() => expect(JSON.stringify(events)).toContain('can-write'))
    expect(notices).toEqual([])
  })

  it('Harnu asks about another conversation after a lost connection: a row still says its own folders', async () => {
    hides('denied')
    await start({ posture: 'read-only' })
    turns.add('thr-1')
    await park()
    await start({ posture: 'ask' })
    const read = codex.scripted('thread/read')
    codex.on('thread/loaded/list', (c) => c.reply({ data: ['thr-2', 'thr-1'], nextCursor: null }))
    codex.on('thread/read', (c) =>
      c.params.threadId === 'thr-1'
        ? c.reply({
            thread: {
              id: 'thr-1',
              parentThreadId: null,
              ephemeral: false,
              status: { type: 'idle' }
            }
          })
        : read(c)
    )
    codex.on('thread/resume', (c) => {
      const id = String(c.params.threadId)
      opened(c, id, {}, { runtimeWorkspaceRoots: [id === 'thr-1' ? '/work/other' : CWD] })
    })
    const live = codex.live()[0]
    live.dropConnections()
    const joins = (): unknown[] => sent('thread/resume').map((p) => p.threadId)
    await vi.waitFor(() => expect(joins()).toContain('thr-1'))
    await tick(30)
    const path = { type: 'special', value: { kind: 'project_roots', subpath: 'docs' } }
    const fileSystem = { entries: [{ access: 'write', path }] }
    script(live).askCommand(0, 'thr-2', { additionalPermissions: { fileSystem } })
    const row = (): unknown => events.find((e) => e.type === 'approval.requested')
    await vi.waitFor(() => expect(row()).toBeDefined())
    expect(row()).toMatchObject({ access: [{ kind: 'write', path: `${CWD}/docs` }] })
  })

  it('a copy made by /fork is held to the same when it is opened again', async () => {
    hides('listed')
    await start(AGENT)
    turns.add('fork-1')
    script(codex.live()[0]).threadStarted('fork-1', { forkedFromId: 'thr-1' })
    await vi.waitFor(() => expect(gotFor('fork-1')).not.toEqual([]))
    await tick(30)
    await park()
    await again('fork-1')
    expect(mineIn(sent('thread/resume').at(-1)!)).toEqual(mineIn(sent('thread/start')[0]))
  })

  it('one that was shut for a profile Harnu could not read has the limits once it can', async () => {
    await start(AGENT)
    config({ default_permissions: 'corp' })
    await opensNew('new-1')
    await park()
    hides('listed')
    await again('new-1')
    const p = sent('thread/resume').at(-1)!
    expect(p).toMatchObject({ permissions: 'mine' })
    expect(mineIn(p)!.filesystem).toMatchObject({ [CWD]: 'write', '/work': 'read' })
  })

  it('such a one without a profile has the folder alone', async () => {
    await start(AGENT)
    config({ default_permissions: 'corp' })
    await opensNew('new-1')
    await park()
    config({})
    await again('new-1')
    expect(sent('thread/resume').at(-1)).toMatchObject({
      sandbox: 'workspace-write',
      config: { sandbox_workspace_write: { writable_roots: [], network_access: false } }
    })
  })

  it('one opened while the connection was down is shut too, and it is said once', async () => {
    hides('listed')
    await start({ posture: 'read-only' })
    const before = codex.scripted('thread/read')
    codex.on('thread/loaded/list', (c) => c.reply({ data: ['thr-1', 'new-1'], nextCursor: null }))
    codex.on('thread/read', (c) =>
      c.params.threadId === 'new-1'
        ? c.reply({
            thread: {
              id: 'new-1',
              parentThreadId: null,
              forkedFromId: null,
              ephemeral: false,
              threadSource: 'user',
              preview: '',
              status: { type: 'idle' }
            }
          })
        : before(c)
    )
    codex.live()[0].dropConnections()
    await vi.waitFor(() => expect(gotFor('new-1')).not.toEqual([]))
    expect(gotFor('new-1')[0]).toHaveProperty('environments', [])
    script(codex.live()[0]).threadStarted('new-1')
    await tick(30)
    expect(notices).toHaveLength(1)
  })
})
