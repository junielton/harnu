/**
 * T545 F5, tasks 3.4 and 3.5: the requests of a live Codex session, through the adapter and against a
 * scripted app-server. Which answer goes out, what is told when one did not, and whose a request is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createTelemetryStore } from '../src/main/telemetry-store'
import type { FakeServer } from './fakes/codex-server'
import { codexHarness, launchReq, script, tick, type CodexHarness } from './helpers/codex-harness'
import { realTmpdir } from './helpers/tmp'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const CWD = '/work/example-web'
const REF = { harnuSessionId: 'row-1', nativeId: 'thr-1' }
let h: CodexHarness
let server: FakeServer
let s: ReturnType<typeof script>

beforeEach(async () => {
  h = await codexHarness()
  await h.adapter.launch(launchReq('row-1', CWD))
  server = h.codex.started[0]
  s = script(server)
})
afterEach(() => h.adapter.dispose())

const rows = () => h.of('approval.requested')
const gone = (): string[] => h.of('approval.resolved').map((e) => `${e.requestId}:${e.by}`)
const answer = (requestId: string, what: 'allow-once' | 'deny' | 'allow-always') =>
  h.adapter.answerApproval!(REF, requestId, what)
async function asked(n = 1): Promise<string> {
  await vi.waitFor(() => expect(rows()).toHaveLength(n))
  return rows()[n - 1].requestId
}

describe('a request', () => {
  it('is told with the row, its thread and the session’s folder', async () => {
    s.askCommand(0, 'thr-1', { reason: 'to try' })
    await asked()
    expect(rows()[0]).toMatchObject({
      ref: REF,
      tool: 'shell',
      input: { command: 'touch a.txt', cwd: CWD },
      sessionCwd: CWD,
      reason: 'to try',
      options: ['allow-once', 'deny']
    })
    expect(s.answers()).toEqual([])
  })

  it.each([
    'item/tool/requestUserInput',
    'mcpServer/elicitation/request',
    'execCommandApproval',
    'item/newer/requestApproval'
  ])('%s opens no row and gets no answer', async (method) => {
    server.ask(3, method, { threadId: 'thr-1', turnId: 't1', itemId: 'i' })
    await tick()
    expect(rows()).toEqual([])
    server.dropConnections()
    await tick(20)
    await h.adapter.release(REF, 'stop')
    expect(s.answers()).toEqual([])
  })

  it('resolves links in the session’s folder and in the command’s', async () => {
    const root = mkdtempSync(join(realTmpdir(), 'codex-links-'))
    try {
      mkdirSync(join(root, 'real'))
      symlinkSync(join(root, 'real'), join(root, 'link'))
      await h.adapter.launch(launchReq('row-2', join(root, 'link')))
      script(h.codex.started[1]).askCommand(0, 'thr-2', { cwd: join(root, 'real') })
      await asked()
      expect(rows()[0].sessionCwd).toBe(join(root, 'real'))
      expect(rows()[0].input).toMatchObject({ cwd: join(root, 'real') })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('shows where a link in the command’s folder leads', async () => {
    const root = mkdtempSync(join(realTmpdir(), 'codex-links-'))
    try {
      for (const d of ['own', 'other']) mkdirSync(join(root, d))
      symlinkSync(join(root, 'other'), join(root, 'own', 'link'))
      await h.adapter.launch(launchReq('row-2', join(root, 'own')))
      script(h.codex.started[1]).askCommand(0, 'thr-2', { cwd: join(root, 'own', 'link') })
      await asked()
      expect(rows()[0].input).toMatchObject({ cwd: join(root, 'other') })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('shows where a link in the access a command asks for leads', async () => {
    const root = mkdtempSync(join(realTmpdir(), 'codex-links-'))
    try {
      mkdirSync(join(root, 'other'))
      symlinkSync(join(root, 'other'), join(root, 'link'))
      const [there, notYet] = [join(root, 'link'), join(root, 'link', 'new', 'a')]
      const entries = [there, notYet].map((path) => ({
        access: 'write',
        path: { type: 'path', path }
      }))
      entries.push({
        access: 'write',
        path: { type: 'special', value: { kind: 'tmpdir' } }
      } as never)
      const fileSystem = { read: null, write: null, entries }
      s.askCommand(0, 'thr-1', {
        additionalPermissions: { network: { enabled: true }, fileSystem }
      })
      await asked()
      expect(rows()[0].access).toEqual([
        { kind: 'network' },
        { kind: 'write', path: join(root, 'other') },
        { kind: 'write', path: join(root, 'other', 'new', 'a') },
        { kind: 'write', path: ':tmpdir' }
      ])
      expect(rows()[0].input).toMatchObject({
        additionalPermissions: expect.stringContaining(there)
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('shows where a link in a request for more permissions leads, and grants what was asked', async () => {
    const root = mkdtempSync(join(realTmpdir(), 'codex-links-'))
    try {
      for (const d of ['own', 'other']) mkdirSync(join(root, d))
      const link = join(root, 'own', 'data')
      symlinkSync(join(root, 'other'), link)
      const permissions = {
        network: { enabled: true },
        fileSystem: { entries: [{ access: 'write', path: { type: 'path', path: link } }] }
      }
      server.ask(0, 'item/permissions/requestApproval', {
        threadId: 'thr-1',
        turnId: 't1',
        itemId: 'call_1',
        environmentId: 'local',
        cwd: join(root, 'own'),
        permissions
      })
      const id = await asked()
      expect(rows()[0].access).toEqual([
        { kind: 'network' },
        { kind: 'write', path: join(root, 'other') }
      ])
      // The full call keeps the path as Codex gave it.
      expect(rows()[0].input).toMatchObject({ fileSystem: expect.stringContaining(link) })
      await answer(id, 'allow-once')
      expect(s.answers()).toEqual([[0, { permissions, scope: 'turn' }]])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  describe('a folder Codex names by the workspace', () => {
    let root: string
    let roots: unknown
    const at = (...p: string[]): string => join(root, ...p)
    /** The row of a command that asks to write there, in the turn that runs. */
    const asks = async (subpath: string, threadId = 'thr-1'): Promise<unknown> => {
      const value = { kind: 'project_roots', subpath }
      const entries = [{ access: 'write', path: { type: 'special', value } }]
      s.startTurn('thr-1', 't1')
      s.askCommand(0, threadId, { additionalPermissions: { fileSystem: { entries } } })
      await asked()
      return rows()[0].access
    }
    const writes = (...paths: string[]): unknown => paths.map((path) => ({ kind: 'write', path }))

    beforeEach(() => {
      root = mkdtempSync(join(realTmpdir(), 'codex-roots-'))
      for (const d of ['own/docs', 'second', 'other/deep']) mkdirSync(at(d), { recursive: true })
      symlinkSync(at('other'), at('own', 'link'))
      symlinkSync(at('gone'), at('own', 'dangling'))
      roots = [at('own')]
      h.codex.on('thread/resume', (c) =>
        c.reply({
          ...h.codex.threadAnswer(String(c.params.threadId)),
          runtimeWorkspaceRoots: roots
        })
      )
    })
    afterEach(() => rmSync(root, { recursive: true, force: true }))

    it.each([
      ['a folder of it', 'docs', ['own', 'docs']],
      ['one that is not there yet', 'new/sub', ['own', 'new', 'sub']],
      ['a link that leads outside', 'link', ['other']],
      ['one below such a link', 'link/deep', ['other', 'deep']],
      ['a new one below such a link', 'link/new', ['other', 'new']]
    ])('%s: the row says where it is', async (_, subpath, there) => {
      expect(await asks(subpath)).toEqual(writes(at(...there)))
    })

    it('the terminal went to another conversation, whose roots Codex has not said yet: no Allow', async () => {
      await asks('docs')
      let reply: () => void = () => {}
      h.codex.on(
        'thread/resume',
        (c) => void (reply = () => c.reply(h.codex.threadAnswer(String(c.params.threadId))))
      )
      s.threadStarted('new-1')
      await vi.waitFor(() => expect(h.of('identity.bound').at(-1)!.nativeId).toBe('new-1'))
      await tick(10)
      const before = rows().length
      const value = { kind: 'project_roots', subpath: 'docs' }
      const entries = [{ access: 'write', path: { type: 'special', value } }]
      s.askCommand(7, 'new-1', { additionalPermissions: { fileSystem: { entries } } })
      await tick(10)
      reply()
      await vi.waitFor(() => expect(rows().length).toBeGreaterThan(before))
      expect(rows().at(-1)!.access).toBe('unreadable')
    })

    it('an absolute one is that folder, as Codex reads it', async () => {
      expect(await asks(at('other'))).toEqual(writes(at('other')))
    })

    it('with several roots it is one folder in each', async () => {
      roots = [at('own'), at('second')]
      expect(await asks('link')).toEqual(writes(at('other'), at('second', 'link')))
    })

    it.each<[string, string, (() => void)?]>([
      ['a link leads to something that is not there', 'dangling'],
      ['a part of it is such a link', 'dangling/sub'],
      ['it goes up', 'docs/../../other'],
      ['it goes up after a link', 'link/..'],
      ['Codex does not say the roots', 'docs', () => void (roots = undefined)],
      ['it says none', 'docs', () => void (roots = [])],
      ['one of them is not absolute', 'docs', () => void (roots = [at('own'), 'second'])],
      ['Codex cannot answer', 'docs', () => h.codex.on('thread/resume', (c) => c.fail('no'))]
    ])('%s: the row has no Allow', async (_, subpath, change) => {
      change?.()
      expect(await asks(subpath)).toBe('unreadable')
    })

    it('asked by a subagent, whose roots Harnu does not know: no Allow', async () => {
      h.codex.on('thread/read', (c) =>
        c.reply({ thread: { id: c.params.threadId, parentThreadId: 'thr-1' } })
      )
      expect(await asks('docs', 'thr-sub')).toBe('unreadable')
    })

    it('the roots are those of the turn that asks', async () => {
      s.startTurn('thr-1', 't0')
      await tick()
      s.endTurn('thr-1', 't0')
      roots = [at('own'), at('second')]
      expect(await asks('docs')).toEqual(writes(at('own', 'docs'), at('second', 'docs')))
    })
  })

  it.each([['.'], ['src']])(
    'a folder that is not absolute (%s) stays as Codex said it',
    async (cwd) => {
      s.askCommand(0, 'thr-1', { cwd })
      await asked()
      expect(rows()[0].input).toMatchObject({ cwd })
    }
  )

  it('that comes before the session is told is told after it', async () => {
    h.codex.on('thread/name/set', (c) => {
      script(c.server).askCommand(0, 'thr-2')
      c.reply({})
    })
    await h.adapter.launch(launchReq('row-2', CWD))
    await asked()
    const order = h.events
      .filter((e) => e.ref?.nativeId === 'thr-2')
      .map((e) => e.type)
      .filter((t) => t === 'identity.bound' || t === 'approval.requested')
    expect(order).toEqual(['identity.bound', 'approval.requested'])
  })

  it('sent again on the same connection has one row, the new one', async () => {
    s.askCommand(0, 'thr-1')
    const first = await asked()
    s.askCommand(0, 'thr-1')
    const second = await asked(2)
    expect(gone()).toEqual([`${first}:cancelled`])
    expect(await answer(first, 'allow-once')).toBe('expired')
    expect(await answer(second, 'allow-once')).toBe('allowed')
    expect(s.answers()).toEqual([[0, { decision: 'accept' }]])
  })

  it('one settled before it could be told is never told', async () => {
    s.askCommand(0, 'thr-1')
    s.resolved(0, 'thr-1')
    await tick()
    expect(rows()).toEqual([])
    expect(h.states()).toEqual(['idle'])
  })

  it('a file change carries its item’s changes', async () => {
    const change = { path: '/x/a.txt', kind: { type: 'add' }, diff: 'hi\n' }
    server.notify('item/started', {
      threadId: 'thr-1',
      turnId: 't1',
      item: { type: 'fileChange', id: 'call_1', changes: [change], status: 'inProgress' }
    })
    server.ask(0, 'item/fileChange/requestApproval', {
      threadId: 'thr-1',
      turnId: 't1',
      itemId: 'call_1',
      startedAtMs: 1
    })
    await asked()
    expect(rows()[0].input).toEqual({ files: 'add /x/a.txt', 'add /x/a.txt': 'hi\n' })
  })
})

describe('an answer', () => {
  it.each([
    ['allow-once', 'allowed', 'accept'],
    ['deny', 'denied', 'decline']
  ] as const)('%s is sent once and told as %s', async (what, told, decision) => {
    s.askCommand(5, 'thr-1')
    const id = await asked()
    expect(await answer(id, what)).toBe(told)
    expect(s.answers()).toEqual([[5, { decision }]])
    expect(await answer(id, what)).not.toBe(told)
    expect(s.answers()).toHaveLength(1)
  })

  it('given in the terminal first: the row goes and a late one is told as settled', async () => {
    s.startTurn('thr-1', 't1')
    s.askCommand(0, 'thr-1')
    const id = await asked()
    s.resolved(0, 'thr-1')
    expect(gone()).toEqual([`${id}:provider-ui`])
    expect(await answer(id, 'allow-once')).toBe('already-settled')
    expect(s.answers()).toEqual([])
  })

  it('the news that Harnu’s own answer settled it closes nothing more', async () => {
    s.askCommand(0, 'thr-1')
    await answer(await asked(), 'deny')
    s.resolved(0, 'thr-1')
    expect(gone()).toEqual([])
  })

  it.each([
    ['the turn ended first', ['end', 'resolved'], 'cancelled'],
    ['it was settled first', ['resolved', 'end'], 'provider-ui']
  ] as const)('%s', async (_, order, outcome) => {
    s.startTurn('thr-1', 't1')
    s.askCommand(0, 'thr-1')
    const id = await asked()
    for (const what of order) {
      if (what === 'end') s.endTurn('thr-1', 't1', 'interrupted')
      else s.resolved(0, 'thr-1')
    }
    expect(gone()).toEqual([`${id}:${outcome}`])
    expect(await answer(id, 'allow-once')).toBe('already-settled')
    expect(s.answers()).toEqual([])
  })

  it('that Harnu never offers is refused, and nothing is sent', async () => {
    s.askCommand(0, 'thr-1')
    const id = await asked()
    await expect(answer(id, 'allow-always')).rejects.toThrow()
    expect(s.answers()).toEqual([])
  })

  it('to a request nobody asked is expired', async () => {
    expect(await answer('99', 'allow-once')).toBe('expired')
    expect(await h.adapter.answerApproval!({ harnuSessionId: 'x' }, '1', 'deny')).toBe('expired')
  })
})

describe('a lost connection', () => {
  it('drops every open row before any retry, and answers nothing', async () => {
    s.askCommand(0, 'thr-1')
    s.askCommand(1, 'thr-1', { itemId: 'call_2' })
    const second = await asked(2)
    server.dropConnections()
    expect(gone().sort()).toEqual(['1:cancelled', '2:cancelled'])
    expect(await answer(second, 'allow-once')).toBe('expired')
    await tick(20)
    expect(s.answers()).toEqual([])
  })

  it('a request Codex sends again opens a new row; the old one cannot answer it', async () => {
    s.askCommand(0, 'thr-1')
    const old = await asked()
    h.codex.on('thread/resume', (c) => {
      c.reply(h.codex.threadAnswer('thr-1', { type: 'active', activeFlags: ['waitingOnApproval'] }))
      script(c.server).askCommand(0, 'thr-1')
    })
    server.dropConnections()
    const again = await asked(2)
    expect(again).not.toBe(old)
    expect(await answer(old, 'allow-once')).toBe('expired')
    expect(s.answers()).toEqual([])
    expect(await answer(again, 'deny')).toBe('denied')
    expect(s.answers()).toEqual([[0, { decision: 'decline' }]])
  })

  it('letting go of the session takes its rows, and says nothing of its state', async () => {
    s.askCommand(0, 'thr-1')
    await asked()
    const before = h.states().length
    void h.adapter.release(REF, 'stop')
    expect(gone()).toEqual(['1:cancelled'])
    expect(h.states()).toHaveLength(before)
  })

  it('letting go of the session answers nothing', async () => {
    s.askCommand(0, 'thr-1')
    await asked()
    await h.adapter.release(REF, 'stop')
    await h.adapter.dispose()
    expect(s.answers()).toEqual([])
  })
})

describe('a subagent’s request', () => {
  const spawned = (parent: string, child: string): void =>
    server.notify('item/completed', {
      threadId: parent,
      turnId: 't1',
      item: {
        type: 'collabAgentToolCall',
        id: 'c',
        senderThreadId: parent,
        receiverThreadIds: [child]
      }
    })

  it.each([
    ['a tool call', () => spawned('thr-1', 'kid')],
    [
      'an activity',
      () =>
        server.notify('item/started', {
          threadId: 'thr-1',
          turnId: 't1',
          item: { type: 'subAgentActivity', id: 'c', agentThreadId: 'kid' }
        })
    ]
  ])('linked by %s is its parent session’s, and Allow answers it', async (_, link) => {
    link()
    s.askCommand(4, 'kid')
    const id = await asked()
    expect(rows()[0].ref).toEqual(REF)
    expect(await answer(id, 'allow-once')).toBe('allowed')
    expect(s.answers()).toEqual([[4, { decision: 'accept' }]])
    expect(server.methods()).not.toContain('thread/read')
  })

  it('of a subagent’s subagent is the same session’s', async () => {
    spawned('thr-1', 'kid')
    spawned('kid', 'grandkid')
    s.askCommand(4, 'grandkid')
    await asked()
    expect(rows()[0].ref).toEqual(REF)
  })

  it('goes when it is resolved, or its own turn ends', async () => {
    spawned('thr-1', 'kid')
    s.askCommand(4, 'kid')
    s.askCommand(5, 'kid', { itemId: 'call_2' })
    await asked(2)
    s.endTurn('thr-1', 't1') // the parent's turn: not the one that asks
    expect(gone()).toEqual([])
    s.resolved(4, 'kid')
    s.endTurn('kid', 't1')
    expect(gone().map((g) => g.split(':')[1])).toEqual(['provider-ui', 'cancelled'])
  })

  it('whose link was missed is asked for', async () => {
    const parents: Record<string, string | null> = { grandkid: 'kid', kid: 'thr-1' }
    h.codex.on('thread/read', (c) => {
      const id = String(c.params.threadId)
      c.reply({ thread: { id, parentThreadId: parents[id] } })
    })
    s.askCommand(4, 'grandkid')
    await asked()
    expect(rows()[0].ref).toEqual(REF)
  })

  it.each([
    ['another session’s', (id: string) => ({ thread: { id, parentThreadId: null } })],
    ['one of a loop', (id: string) => ({ thread: { id, parentThreadId: id } })],
    ['one Codex does not know', () => null]
  ])('%s opens no row and gets no answer', async (_, read) => {
    h.codex.on('thread/read', (c) => {
      const said = read(String(c.params.threadId))
      if (said) c.reply(said)
      else c.fail('thread not found')
    })
    s.askCommand(4, 'stranger')
    await tick(20)
    expect(rows()).toEqual([])
    expect(s.answers()).toEqual([])
    expect(h.states()).toEqual(['idle'])
  })

  it('settled while its thread was asked for is never told', async () => {
    h.codex.on('thread/read', (c) => {
      s.resolved(4, 'kid')
      c.reply({ thread: { id: 'kid', parentThreadId: 'thr-1' } })
    })
    s.askCommand(4, 'kid')
    await tick(20)
    expect(rows()).toEqual([])
  })

  it('keeps the dot on needs-input while its parent is idle', async () => {
    s.startTurn('thr-1', 't1')
    spawned('thr-1', 'kid')
    s.endTurn('thr-1', 't1')
    s.askCommand(4, 'kid')
    const id = await asked()
    expect(h.states()).toEqual(['idle', 'working', 'idle', 'needs-input'])
    s.startTurn('thr-1', 't2')
    s.endTurn('thr-1', 't2')
    expect(h.states().at(-1)).toBe('needs-input')
    await answer(id, 'allow-once')
    expect(h.states().at(-1)).toBe('idle')
  })

  describe('and the footer’s count of the last turn', () => {
    const turnTokens = (): number | null | undefined => {
      const store = createTelemetryStore({
        now: () => 1,
        captureFleet: () => {},
        cachePath: () => null,
        send: () => {}
      })
      for (const e of h.events) store.ingestAdapter('row-1', e)
      store.close()
      return store.getTelemetryPayload().perSession[0]?.turnTokens
    }

    it('is never the sum of two turns that ran under one open row', async () => {
      spawned('thr-1', 'kid')
      s.startTurn('thr-1', 't1')
      s.askCommand(4, 'kid')
      const id = await asked()
      s.tokens('thr-1', 100)
      expect(turnTokens()).toBe(100)
      s.endTurn('thr-1', 't1')
      s.startTurn('thr-1', 't2')
      s.tokens('thr-1', 150)
      expect(turnTokens()).toBeNull()
      s.endTurn('thr-1', 't2')
      await answer(id, 'deny')
      expect(turnTokens()).toBeNull()
      s.startTurn('thr-1', 't3')
      s.tokens('thr-1', 170)
      expect(turnTokens()).toBe(20)
    })

    it('is not a zero while only the subagent waits', async () => {
      spawned('thr-1', 'kid')
      s.startTurn('thr-1', 't1')
      s.tokens('thr-1', 100)
      s.endTurn('thr-1', 't1')
      s.askCommand(4, 'kid')
      await asked()
      expect(turnTokens()).toBeNull()
    })
  })
})
