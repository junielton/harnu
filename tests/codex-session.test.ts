/**
 * T545 F5: starting, resuming, interrupting and letting go of a Codex session, through the adapter
 * and against a scripted app-server (`fakes/codex-server.ts`). No Codex runs here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createCodexAdapter } from '../src/main/providers/codex/adapter'
import type { CodexProbeDeps } from '../src/main/providers/codex/probe'
import type { AdapterEvent, AgentAdapter, LaunchRequest } from '../src/shared/agent-adapter'
import { FakeCodex, type FakeCall, type FakeServer } from './fakes/codex-server'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const page = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures/codex/0.180.0', name), 'utf8')
const PAGES: Record<string, string> = {
  '--help': page('help.txt'),
  'app-server --help': page('help-app-server.txt'),
  'resume --help': page('help-resume.txt')
}

const prober = (over: Partial<CodexProbeDeps> = {}): CodexProbeDeps => ({
  resolveCommand: async () => '/b/codex',
  stamp: async () => '/b/codex|1|1',
  readVersion: async () => '0.180.0',
  runHelp: async (_bin, args) => PAGES[args.join(' ')] ?? '',
  store: { read: async () => null, write: async () => {} },
  ...over
})

const CWD = '/work/example-web'
const req = (row: string, over: Partial<LaunchRequest> = {}): LaunchRequest => ({
  harnuSessionId: row,
  cwd: CWD,
  ...over
})

let codex: FakeCodex
let events: AdapterEvent[]
let adapter: AgentAdapter
let dirs: string[]

async function setup(
  opts: {
    codex?: FakeCodex
    prober?: Partial<CodexProbeDeps>
    handoverMs?: number
    requestTimeoutMs?: number
  } = {}
): Promise<void> {
  codex = opts.codex ?? new FakeCodex()
  events = []
  dirs = []
  adapter = createCodexAdapter({
    prober: prober(opts.prober),
    openSocket: codex.openSocket,
    reconnectDelaysMs: [1, 1],
    requestTimeoutMs: opts.requestTimeoutMs ?? 200,
    handoverMs: opts.handoverMs ?? 20,
    prepareSocketDir: async (dir) => void dirs.push(dir)
  })
  await adapter.start({
    emit: (e) => events.push(e),
    dataDir: '/ud',
    log: { info: () => {}, warn: () => {}, error: () => {} },
    runFile: async () => ({ stdout: '', stderr: '' }),
    servers: codex.servers
  })
}

beforeEach(() => setup())
afterEach(() => adapter.dispose())

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms))
const resume = (row: string, nativeId: string, over: Partial<LaunchRequest> = {}) =>
  adapter.resume!({ ...req(row, over), nativeId })
const ofRow = (row: string): AdapterEvent[] => events.filter((e) => e.ref.harnuSessionId === row)
const bound = (row?: string): AdapterEvent[] =>
  events.filter(
    (e) => e.type === 'identity.bound' && (row === undefined || e.harnuSessionId === row)
  )
const statesOf = (row: string): string[] =>
  ofRow(row).flatMap((e) => (e.type === 'state.changed' ? [e.state] : []))
const failure = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => {
      throw new Error('it did not reject')
    },
    (err: Error) => err.message
  )
const statusNote = (threadId: string, type: string, activeFlags: string[] = []) =>
  [
    'thread/status/changed',
    { threadId, status: type === 'active' ? { type, activeFlags } : { type } }
  ] as const
/** Hold the answers of a method until the test lets them go. */
function holdAnswers(method: string): FakeCall[] {
  const held: FakeCall[] = []
  codex.on(method, (c) => void held.push(c))
  return held
}

describe('launch', () => {
  it('starts one server, one thread, names it, and opens the terminal on it', async () => {
    const result = await adapter.launch(
      req('row-1', {
        prompt: 'Add the search box',
        model: 'gpt-6-sol',
        effort: 'high',
        posture: 'ask',
        extraArgs: ['--no-alt-screen']
      })
    )
    const [server] = codex.started
    expect(codex.started).toHaveLength(1)
    expect(server.spec).toMatchObject({
      key: 'codex:row-1',
      process: { command: '/b/codex', cwd: CWD, env: {}, secretEnv: [] }
    })
    const { socketPath } = server.spec
    expect(socketPath).toMatch(/^\/ud\/codex\/[0-9a-f]{8}\.sock$/)
    expect(dirs).toEqual(['/ud/codex'])
    expect(server.methods()).toEqual([
      'initialize',
      'initialized',
      'thread/start',
      'thread/name/set'
    ])
    expect(server.frames[0].params).toMatchObject({
      clientInfo: { name: 'harnu', title: 'Harnu', version: '9.9.9' }
    })
    expect(server.frames[2].params).toEqual({
      cwd: CWD,
      model: 'gpt-6-sol',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      config: { model_reasoning_effort: 'high' }
    })
    expect(server.frames[3].params).toEqual({ threadId: 'thr-1', name: 'Add the search box' })
    expect(result).toEqual({
      nativeId: 'thr-1',
      spec: {
        command: '/b/codex',
        args: [
          '--remote',
          `unix://${socketPath}`,
          'resume',
          'thr-1',
          '--no-alt-screen',
          '--',
          'Add the search box'
        ],
        cwd: CWD,
        env: {},
        secretEnv: []
      }
    })
  })

  it('tells the row its session and its id, with both ids, then its state and its zero', async () => {
    await adapter.launch(req('row-1'))
    const ref = { harnuSessionId: 'row-1', nativeId: 'thr-1' }
    expect(events).toMatchObject([
      { ref, type: 'session.started', provider: 'codex', cwd: CWD },
      { ref, type: 'identity.bound', harnuSessionId: 'row-1', nativeId: 'thr-1' },
      { ref, type: 'state.changed', state: 'idle' },
      // A new thread has used nothing: that is what its first turn is counted from.
      { ref, type: 'telemetry.updated', telemetry: { sessionTokens: 0 } }
    ])
    expect(events).toHaveLength(4)
  })

  it.each([
    ['in order', [0, 1]],
    ['the other way round', [1, 0]]
  ])('two at once in one folder each keep their own thread, answered %s', async (_, order) => {
    const held = holdAnswers('thread/start')
    const both = Promise.all([adapter.launch(req('row-a')), adapter.launch(req('row-b'))])
    await vi.waitFor(() => expect(held).toHaveLength(2))
    const idFor = (c: FakeCall): string => `of-${c.server.spec.key}`
    for (const i of order) held[i].reply(codex.threadAnswer(idFor(held[i])))
    const [a, b] = await both
    expect([a.nativeId, b.nativeId]).toEqual(['of-codex:row-a', 'of-codex:row-b'])
    expect(bound('row-a')).toMatchObject([{ nativeId: 'of-codex:row-a' }])
    expect(bound('row-b')).toMatchObject([{ nativeId: 'of-codex:row-b' }])
    expect(codex.live()).toHaveLength(2)
    expect(new Set(codex.live().map((s) => s.spec.socketPath)).size).toBe(2)
  })

  it('what Codex says before it answers reaches the right row, after its id', async () => {
    const held = holdAnswers('thread/start')
    const both = Promise.all([adapter.launch(req('row-a')), adapter.launch(req('row-b'))])
    await vi.waitFor(() => expect(held).toHaveLength(2))
    const b = held.find((c) => c.server.spec.key === 'codex:row-b')!
    const a = held.find((c) => c !== b)!
    b.server.notify(...statusNote('thr-b', 'active'))
    await tick()
    expect(events).toEqual([])
    a.reply(codex.threadAnswer('thr-a'))
    b.reply(codex.threadAnswer('thr-b'))
    await both
    expect(statesOf('row-a')).toEqual(['idle'])
    expect(ofRow('row-b').map((e) => e.type)).toEqual([
      'session.started',
      'identity.bound',
      'state.changed',
      'telemetry.updated',
      'state.changed'
    ])
    expect(statesOf('row-b').at(-1)).toBe('working')
  })

  it.each([
    ['ask', 'plan', 'Codex CLI has no "plan" posture'],
    ['the read-only posture, until it is approved', 'read-only', 'no "read-only" posture']
  ] as const)('refuses a posture it does not offer (%s)', async (_, posture, message) => {
    expect(await failure(adapter.launch(req('row-1', { posture })))).toContain(message)
    expect(codex.started).toEqual([])
    expect(events).toEqual([])
  })

  it('refuses a tool policy: Harnu cannot hold Codex to one', async () => {
    const toolPolicy = { rules: [] }
    expect(await failure(adapter.launch(req('row-1', { toolPolicy })))).toContain('tool policy')
    expect(codex.started).toHaveLength(0)
  })

  it('without Codex installed it says how to get it', async () => {
    await setup({ prober: { resolveCommand: async () => null } })
    expect(await failure(adapter.launch(req('row-1')))).toMatch(
      /could not find Codex CLI.*npm install -g @openai\/codex/
    )
    expect(codex.started).toEqual([])
  })
})

describe('a launch that fails', () => {
  const steps: Array<[string, () => void, RegExp]> = [
    [
      'the server',
      () => (codex.refuseServer = new Error('exited with code 1')),
      /could not start its server.*codex app-server.*exited with code 1/
    ],
    [
      'the handshake',
      () => codex.on('initialize', (c) => c.fail('no handshake')),
      /did not accept Harnu.*no handshake/
    ],
    [
      'thread/start',
      () => codex.on('thread/start', (c) => c.fail('bad model')),
      /could not start a session.*bad model/
    ],
    [
      'thread/start without an id',
      () => codex.on('thread/start', (c) => c.reply({ thread: {} })),
      /could not start a session.*no id/
    ],
    [
      'thread/name/set',
      () => codex.on('thread/name/set', (c) => c.fail('no name')),
      /could not name the new session.*no name/
    ]
  ]

  it.each(steps)(
    'at %s: a sentence to act on, nothing told, nothing left',
    async (_, arm, says) => {
      arm()
      expect(await failure(adapter.launch(req('row-1')))).toMatch(says)
      await adapter.release({ harnuSessionId: 'row-1' }, 'stop')
      await tick()
      expect(events).toEqual([])
      expect(codex.servers.servers()).toEqual([])
      expect(codex.started.flatMap((s) => [...s.sockets])).toEqual([])
      expect(codex.exitListeners()).toBe(0)
    }
  )

  it.each(['thread/start', 'thread/name/set'])(
    'an answer to %s that comes too late is not heard',
    async (method) => {
      await setup({ requestTimeoutMs: 15 })
      const held = holdAnswers(method)
      expect(await failure(adapter.launch(req('row-1')))).toMatch(/did not answer/)
      held[0].reply(codex.threadAnswer('thr-late'))
      held[0].server.notify(...statusNote('thr-late', 'active'))
      await tick()
      expect(events).toEqual([])
    }
  )

  it('the server is stopped even when the host never says so', async () => {
    codex.on('thread/start', (c) => c.fail('bad model'))
    await failure(adapter.launch(req('row-1')))
    await tick()
    expect(codex.servers.servers()).toEqual([])
  })

  it('a server that dies under the launch fails it, and says nothing else', async () => {
    const held = holdAnswers('thread/start')
    const launch = failure(adapter.launch(req('row-1')))
    await vi.waitFor(() => expect(held).toHaveLength(1))
    codex.crash(held[0].server)
    expect(await launch).toMatch(/could not start a session/)
    await tick()
    expect(events).toEqual([])
  })

  it('the row can launch again', async () => {
    codex.on('thread/start', (c) => c.fail('bad model'))
    await failure(adapter.launch(req('row-1')))
    await adapter.release({ harnuSessionId: 'row-1' }, 'stop')
    codex.on('thread/start', (c) => c.reply(codex.threadAnswer('thr-2')))
    expect((await adapter.launch(req('row-1'))).nativeId).toBe('thr-2')
  })
})

describe('one launch in flight per row', () => {
  it.each([
    ['launch', () => adapter.launch(req('row-1'))],
    ['resume', () => resume('row-1', 'thr-other')]
  ])('a second %s is refused at once and touches nothing', async (_, second) => {
    const held = holdAnswers('thread/start')
    const first = adapter.launch(req('row-1'))
    await vi.waitFor(() => expect(held).toHaveLength(1))
    const frames = held[0].server.frames.length

    expect(await failure(second())).toMatch(/already starting/)
    // The host lets go of what a launch that threw acquired: that must not be the first one's.
    await adapter.release({ harnuSessionId: 'row-1' }, 'stop')
    expect(codex.started).toHaveLength(1)
    expect(held[0].server.frames).toHaveLength(frames)
    expect(events).toEqual([])

    held[0].reply(codex.threadAnswer('thr-1'))
    expect((await first).nativeId).toBe('thr-1')
    expect(bound('row-1')).toHaveLength(1)
    expect(codex.live()).toHaveLength(1)
  })

  it('once the first is settled and released, the row launches again', async () => {
    await adapter.launch(req('row-1'))
    await adapter.release({ harnuSessionId: 'row-1' }, 'stop')
    expect((await adapter.launch(req('row-1'))).nativeId).toBe('thr-2')
    expect(codex.live()).toHaveLength(1)
  })

  it('a row reopened before its closed terminal was released gets a new server, not two', async () => {
    await adapter.launch(req('row-1'))
    const again = await resume('row-1', 'thr-1')
    expect(again.nativeId).toBe('thr-1')
    expect(codex.started).toHaveLength(2)
    expect(codex.live()).toEqual([codex.started[1]])
  })
})

describe('resume', () => {
  it('opens the thread and tells the row, with both ids', async () => {
    const result = await resume('row-1', 'thr-9', { posture: 'bypass' })
    const [server] = codex.started
    expect(server.methods()).toEqual(['initialize', 'initialized', 'thread/resume'])
    expect(server.frames[2].params).toEqual({
      threadId: 'thr-9',
      excludeTurns: true,
      cwd: CWD,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access'
    })
    expect(result.nativeId).toBe('thr-9')
    expect(result.spec.args.slice(2)).toEqual(['resume', 'thr-9'])
    const ref = { harnuSessionId: 'row-1', nativeId: 'thr-9' }
    expect(events).toMatchObject([
      { ref, type: 'session.started', provider: 'codex', cwd: CWD },
      { ref, type: 'identity.bound', harnuSessionId: 'row-1', nativeId: 'thr-9' },
      { ref, type: 'state.changed', state: 'idle' }
    ])
    // Codex tells a resumed thread's count itself; a zero here would be a false one.
    expect(events).toHaveLength(3)
  })

  it('a thread that waits for the operator says so at once', async () => {
    codex.on('thread/resume', (c) =>
      c.reply(codex.threadAnswer('thr-9', { type: 'active', activeFlags: ['waitingOnApproval'] }))
    )
    await resume('row-1', 'thr-9')
    expect(statesOf('row-1')).toEqual(['needs-input'])
  })

  it.each([
    ['refuses', (c: FakeCall) => c.fail('no rollout found'), /could not resume.*no rollout found/],
    [
      'answers with another thread',
      (c: FakeCall) => c.reply({ thread: { id: 'thr-other', status: { type: 'idle' } } }),
      /could not resume.*another session/
    ],
    ['answers with no thread', (c: FakeCall) => c.reply({}), /could not resume/]
  ] as const)('when Codex %s, it fails and binds nothing', async (_, answer, says) => {
    codex.on('thread/resume', answer)
    expect(await failure(resume('row-1', 'thr-9'))).toMatch(says)
    await tick()
    expect(events).toEqual([])
    expect(codex.servers.servers()).toEqual([])
  })

  it('a CLI that no longer attaches a terminal is refused before a server starts', async () => {
    await setup({
      prober: {
        runHelp: async (_bin, args) =>
          (PAGES[args.join(' ')] ?? '').replaceAll('--remote', '--gone')
      }
    })
    expect(await failure(resume('row-1', 'thr-9'))).toMatch(/--remote/)
    expect(await failure(adapter.launch(req('row-2')))).toMatch(/--remote/)
    expect(codex.started).toEqual([])
  })
})

describe('one row per thread', () => {
  it('a thread a running row holds is not opened twice', async () => {
    await adapter.launch(req('row-a'))
    const [server] = codex.started
    const before = { frames: server.frames.length, events: events.length }
    expect(await failure(resume('row-b', 'thr-1'))).toMatch(/already open/)
    await adapter.release({ harnuSessionId: 'row-b' }, 'stop')
    expect(codex.started).toHaveLength(1)
    expect(server.sockets.size).toBe(1)
    expect(server.frames).toHaveLength(before.frames)
    expect(events).toHaveLength(before.events)
    server.notify(...statusNote('thr-1', 'active'))
    expect(statesOf('row-a').at(-1)).toBe('working')

    await adapter.release({ harnuSessionId: 'row-a' }, 'stop')
    expect((await resume('row-b', 'thr-1')).nativeId).toBe('thr-1')
    expect(bound('row-b')).toHaveLength(1)
  })

  it('nor one a row is still resuming', async () => {
    const held = holdAnswers('thread/resume')
    const first = resume('row-a', 'thr-9')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    expect(await failure(resume('row-b', 'thr-9'))).toMatch(/already open/)
    held[0].reply(codex.threadAnswer('thr-9'))
    expect((await first).nativeId).toBe('thr-9')
    expect(codex.started).toHaveLength(1)
    expect(bound()).toHaveLength(1)
  })

  it('of two resumes in the same tick, one wins', async () => {
    const both = await Promise.allSettled([resume('row-a', 'thr-9'), resume('row-b', 'thr-9')])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(codex.started).toHaveLength(1)
    expect(bound()).toHaveLength(1)
  })

  it('a failed resume leaves the thread free', async () => {
    codex.on('thread/resume', (c) => c.fail('nope'))
    await failure(resume('row-a', 'thr-9'))
    codex.on('thread/resume', (c) => c.reply(codex.threadAnswer('thr-9')))
    expect((await resume('row-b', 'thr-9')).nativeId).toBe('thr-9')
  })

  it('a restart hands the thread over: the new row waits for the closing one', async () => {
    let finish: () => void = () => {}
    const gone = new Promise<void>((r) => (finish = r))
    await setup({
      codex: new FakeCodex({ stopped: () => gone }),
      handoverMs: 200
    })
    await adapter.launch(req('synthetic-1'))
    // The terminal was closed and the session reopened under its own id before the exit was told.
    const again = resume('thr-1', 'thr-1')
    await tick()
    const released = adapter.release({ harnuSessionId: 'synthetic-1' }, 'stop')
    await tick()
    expect(codex.started).toHaveLength(1) // never two servers on one thread
    finish()
    await released
    expect((await again).nativeId).toBe('thr-1')
    expect(codex.live()).toEqual([codex.started[1]])
  })
})

describe('identity.bound', () => {
  it.each([
    ['launch', 'thr-1', () => adapter.launch(req('row-1'))],
    ['resume', 'thr-9', () => resume('row-1', 'thr-9')]
  ] as const)('once per %s, whatever Codex repeats', async (_, id, open) => {
    const method = _ === 'launch' ? 'thread/start' : 'thread/resume'
    const started = ['thread/started', { thread: { id, status: { type: 'idle' } } }] as const
    codex.on(method, (c) => {
      c.server.notify(...started)
      c.reply(codex.threadAnswer(id))
      c.server.notify(...started)
    })
    await open()
    const [server] = codex.started
    server.notify(...started)
    expect(bound()).toEqual([
      {
        ref: { harnuSessionId: 'row-1', nativeId: id },
        at: expect.any(Number),
        type: 'identity.bound',
        harnuSessionId: 'row-1',
        nativeId: id
      }
    ])
    // A lost connection comes back: the session is the same one.
    codex.on('thread/resume', (c) => c.reply(codex.threadAnswer(id)))
    server.dropConnections()
    await vi.waitFor(() => expect(server.methods().at(-1)).toBe('thread/resume'))
    await tick()
    expect(bound()).toHaveLength(1)
    expect(ofRow('row-1').filter((e) => e.type === 'session.started')).toHaveLength(1)
  })
})

describe('a lost connection', () => {
  let server: FakeServer
  beforeEach(async () => {
    await adapter.launch(req('row-1', { posture: 'ask' }))
    server = codex.started[0]
  })

  it('that comes back joins the thread again and reads its state', async () => {
    codex.on('thread/resume', (c) =>
      c.reply(codex.threadAnswer('thr-1', { type: 'active', activeFlags: [] }))
    )
    server.dropConnections()
    await vi.waitFor(() => expect(statesOf('row-1')).toEqual(['idle', 'working']))
    // Only the thread's id: a setting changed in the terminal meanwhile stays.
    expect(server.frames.at(-1)?.params).toEqual({ threadId: 'thr-1', excludeTurns: true })
    server.notify(...statusNote('thr-1', 'idle'))
    expect(statesOf('row-1').at(-1)).toBe('idle')
  })

  const turnStarts = (): void => {
    server.notify('turn/started', { threadId: 'thr-1', turn: { id: 'turn-7' } })
    server.notify(...statusNote('thr-1', 'active', []))
  }

  it('a turn that failed meanwhile is told: its reason will not come', async () => {
    turnStarts()
    codex.on('thread/resume', (c) => c.reply(codex.threadAnswer('thr-1', { type: 'systemError' })))
    server.dropConnections()
    await vi.waitFor(() => expect(statesOf('row-1').at(-1)).toBe('failed'))
    expect(ofRow('row-1').filter((e) => e.type === 'provider.error')).toMatchObject([
      { kind: 'unknown' }
    ])
  })

  it('a turn that ended meanwhile is over: nothing to interrupt, and a later error is told', async () => {
    turnStarts()
    server.dropConnections()
    await vi.waitFor(() => expect(statesOf('row-1').at(-1)).toBe('idle'))
    const sent = server.frames.length
    await adapter.interrupt!({ harnuSessionId: 'row-1' })
    expect(server.frames).toHaveLength(sent)
    server.notify(...statusNote('thr-1', 'systemError'))
    expect(statesOf('row-1').at(-1)).toBe('failed')
  })

  it('that drops again while it joins is joined by the next one', async () => {
    let drops = 1
    codex.on('thread/resume', (c) => {
      if (drops-- > 0) return server.dropConnections()
      c.reply(codex.threadAnswer('thr-1', { type: 'active', activeFlags: [] }))
    })
    server.dropConnections()
    await vi.waitFor(() => expect(statesOf('row-1')).toEqual(['idle', 'working']))
    expect(ofRow('row-1').filter((e) => e.type === 'provider.error')).toEqual([])
  })

  it('that drops at every join is given up, once', async () => {
    let joins = 0
    codex.on('thread/resume', () => {
      joins++
      server.dropConnections()
    })
    server.dropConnections()
    await vi.waitFor(() => expect(statesOf('row-1').at(-1)).toBe('unknown'))
    await tick(20)
    expect(joins).toBe(5)
    expect(ofRow('row-1').filter((e) => e.type === 'provider.error')).toHaveLength(1)
  })

  it('that cannot join again is told once', async () => {
    codex.on('thread/resume', (c) => c.fail('gone'))
    server.dropConnections()
    await vi.waitFor(() => expect(statesOf('row-1').at(-1)).toBe('unknown'))
    await tick()
    expect(ofRow('row-1').filter((e) => e.type === 'provider.error')).toMatchObject([
      { kind: 'disconnected' }
    ])
  })
})

describe('a server that dies', () => {
  it('is told once: disconnected, and a state nobody knows', async () => {
    await adapter.launch(req('row-1'))
    const [server] = codex.started
    events.length = 0
    codex.crash(server)
    await tick(20)
    expect(events).toMatchObject([
      { type: 'provider.error', kind: 'disconnected' },
      { type: 'state.changed', state: 'unknown' }
    ])
    expect(events).toHaveLength(2)
    await adapter.release({ harnuSessionId: 'row-1' }, 'stop')
    expect(events).toHaveLength(2)
    expect((await resume('row-1', 'thr-1')).nativeId).toBe('thr-1')
  })

  it('tells nothing of another session', async () => {
    await adapter.launch(req('row-a'))
    await adapter.launch(req('row-b'))
    codex.crash(codex.started[0])
    await tick(20)
    expect(statesOf('row-a').at(-1)).toBe('unknown')
    expect(statesOf('row-b')).toEqual(['idle'])
    expect(codex.live()).toEqual([codex.started[1]])
  })
})

describe('what Codex asks', () => {
  it.each([
    'item/tool/requestUserInput',
    'mcpServer/elicitation/request',
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
    'item/permissions/requestApproval',
    'something/of/tomorrow'
  ])('%s gets no frame back: the operator answers in the terminal', async (method) => {
    await adapter.launch(req('row-1'))
    const [server] = codex.started
    const sent = server.frames.length
    server.ask(0, method, { threadId: 'thr-1', turnId: 'turn-1', itemId: 'i' })
    await tick()
    expect(server.frames).toHaveLength(sent)
    expect(events.filter((e) => e.type.startsWith('approval'))).toEqual([])
  })
})

describe('interrupt', () => {
  const ref = { harnuSessionId: 'row-1' }

  it('stops the turn that runs, and sends nothing when none does', async () => {
    await adapter.launch(req('row-1'))
    const [server] = codex.started
    const sent = server.frames.length
    await adapter.interrupt!(ref)
    expect(server.frames).toHaveLength(sent)

    server.notify('turn/started', { threadId: 'thr-1', turn: { id: 'turn-7' } })
    await adapter.interrupt!({ nativeId: 'thr-1' })
    expect(server.frames.slice(sent)).toMatchObject([
      { method: 'turn/interrupt', params: { threadId: 'thr-1', turnId: 'turn-7' } }
    ])

    server.notify('turn/completed', { threadId: 'thr-1', turn: { id: 'turn-7' } })
    await adapter.interrupt!(ref)
    expect(server.frames).toHaveLength(sent + 1)
  })

  it('an unknown session has nothing to stop', async () => {
    await expect(adapter.interrupt!({ harnuSessionId: 'nobody' })).resolves.toBeUndefined()
  })
})

describe('release', () => {
  it.each(['stop', 'park'] as const)('%s ends the connection and the server, once', async (why) => {
    await adapter.launch(req('row-1'))
    const [server] = codex.started
    const release = vi.spyOn(codex.servers, 'release')
    await adapter.release({ harnuSessionId: 'row-1' }, why)
    expect(server.sockets.size).toBe(0)
    expect(codex.servers.servers()).toEqual([])
    expect(codex.exitListeners()).toBe(0)
    const told = events.length
    await adapter.release({ harnuSessionId: 'row-1' }, why)
    expect(release).toHaveBeenCalledTimes(1)
    await tick(20)
    expect(events).toHaveLength(told)
  })

  it('leaves the other sessions alone', async () => {
    await adapter.launch(req('row-a'))
    await adapter.launch(req('row-b'))
    await adapter.release({ harnuSessionId: 'row-a' }, 'stop')
    expect(codex.live()).toEqual([codex.started[1]])
    expect(codex.started[1].sockets.size).toBe(1)
  })

  it('a parked session comes back on a new server, as the same thread', async () => {
    await adapter.launch(req('row-1'))
    await adapter.release({ harnuSessionId: 'row-1', nativeId: 'thr-1' }, 'park')
    events.length = 0
    expect((await resume('thr-1', 'thr-1')).nativeId).toBe('thr-1')
    expect(codex.live()).toEqual([codex.started[1]])
    expect(bound()).toMatchObject([{ harnuSessionId: 'thr-1', nativeId: 'thr-1' }])
  })

  it('dispose lets go of every session, a starting one too', async () => {
    await adapter.launch(req('row-a'))
    const held = holdAnswers('thread/start')
    const second = failure(adapter.launch(req('row-b')))
    await vi.waitFor(() => expect(held).toHaveLength(1))
    await adapter.dispose()
    held[0].reply(codex.threadAnswer('thr-b'))
    expect(await second).toBeTruthy()
    expect(codex.servers.servers()).toEqual([])
    expect(bound('row-b')).toEqual([])
  })
})
