/**
 * T545 F5: starting, resuming, interrupting and letting go of a Codex session, through the adapter
 * and against a scripted app-server (`fakes/codex-server.ts`). No Codex runs here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { createTelemetryStore } from '../src/main/telemetry-store'
import { createCodexAdapter } from '../src/main/providers/codex/adapter'
import type { CodexProbeDeps } from '../src/main/providers/codex/probe'
import type { AdapterEvent, AgentAdapter, LaunchRequest } from '../src/shared/agent-adapter'
import { codexId, trustsAll } from './helpers/codex-harness'
import { FakeCodex, type FakeCall, type FakeServer } from './fakes/codex-server'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

const page = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures/codex/0.180.0', name), 'utf8')
const PAGES: Record<string, string> = {
  '--help': page('help.txt'),
  'app-server --help': page('help-app-server.txt'),
  'exec --help': page('help-exec.txt'),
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
/** Every line the adapter logged. */
let logged: string[]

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
  logged = []
  const line = (m: string): void => void logged.push(m)
  adapter = createCodexAdapter({
    prober: prober(opts.prober),
    openSocket: codex.openSocket,
    reconnectDelaysMs: [1, 1],
    requestTimeoutMs: opts.requestTimeoutMs ?? 200,
    handoverMs: opts.handoverMs ?? 20,
    prepareSocketDir: async (dir) => void dirs.push(dir),
    trust: trustsAll
  })
  await adapter.start({
    emit: (e) => events.push(e),
    dataDir: '/ud',
    log: { info: line, warn: line, error: line },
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
      // Whether the operator's permission profile hides files (BUG-55).
      'config/read',
      'thread/start',
      'thread/name/set',
      // Over a connection of its own.
      'initialize',
      'initialized',
      'thread/settings/update'
    ])
    expect(server.frames[0].params).toMatchObject({
      clientInfo: { name: 'harnu', title: 'Harnu', version: '9.9.9' }
    })
    expect(server.frames[3].params).toEqual({
      cwd: CWD,
      approvalsReviewer: 'user',
      model: 'gpt-6-sol',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      config: { model_reasoning_effort: 'high' }
    })
    expect(server.frames[4].params).toEqual({ threadId: 'thr-1', name: 'Add the search box' })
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

  it('refuses a posture it does not offer', async () => {
    expect(await failure(adapter.launch(req('row-1', { posture: 'plan' })))).toContain(
      'Codex CLI has no "plan" posture'
    )
    expect(codex.started).toEqual([])
    expect(events).toEqual([])
  })

  it('read-only: Codex asks before a command leaves the sandbox, at the start and at a resume', async () => {
    await adapter.launch(req('row-1', { posture: 'read-only' }))
    await resume('row-2', 'thr-9', { posture: 'read-only' })
    const sent = (i: number, method: string): unknown =>
      codex.started[i].frames.find((f) => f.method === method)?.params
    const readOnly = { approvalPolicy: 'on-request', sandbox: 'read-only' }
    expect(sent(0, 'thread/start')).toMatchObject(readOnly)
    expect(sent(1, 'thread/resume')).toMatchObject(readOnly)
  })

  describe('when Codex has a model answer its requests all the same (stp-10)', () => {
    const forced = (method: string): void =>
      codex.on(method, (c) =>
        c.reply({
          ...codex.threadAnswer('thr-9'),
          approvalPolicy: c.params.approvalPolicy ?? 'on-request',
          approvalsReviewer: 'auto_review'
        })
      )
    const refused = /a model answer its requests in your place/

    it('a new session is refused, and its server stops', async () => {
      forced('thread/start')
      expect(await failure(adapter.launch(req('row-1', { posture: 'ask' })))).toMatch(refused)
      expect(codex.live()).toEqual([])
      expect(events).toEqual([])
    })

    it('so are a resumed one and a copy', async () => {
      forced('thread/resume')
      forced('thread/fork')
      expect(await failure(resume('row-1', 'thr-9'))).toMatch(refused)
      expect(await failure(adapter.fork!({ ...req('row-2'), fromNativeId: 'thr-1' }))).toMatch(
        refused
      )
      expect(codex.live()).toEqual([])
    })

    it('whoever else it names is refused too, under any name', async () => {
      for (const [i, approvalsReviewer] of ['guardian_subagent', 'someone_new'].entries()) {
        codex.on('thread/start', (c) =>
          c.reply({
            ...codex.threadAnswer('thr-9'),
            approvalPolicy: 'on-request',
            approvalsReviewer
          })
        )
        expect(await failure(adapter.launch(req(`row-${i}`)))).toMatch(refused)
      }
    })

    it('so is an answer that does not say who answers, in words that blame no setting', async () => {
      const unsaid = (method: string): void =>
        codex.on(method, (c) => {
          const { approvalsReviewer: _, ...rest } = codex.threadAnswer('thr-9')
          c.reply({ ...rest, approvalPolicy: 'on-request' })
        })
      for (const m of ['thread/start', 'thread/resume', 'thread/fork']) unsaid(m)
      const said = [
        await failure(adapter.launch(req('row-1'))),
        await failure(resume('row-2', 'thr-9')),
        await failure(adapter.fork!({ ...req('row-3'), fromNativeId: 'thr-1' }))
      ]
      for (const m of said) {
        expect(m).toMatch(/did not say who answers its requests/)
        expect(m).not.toMatch(/settings|organization/i)
      }
      expect(codex.live()).toEqual([])
    })

    describe('the copy of a refused fork', () => {
      const deleted = (): unknown[] =>
        codex.started.flatMap((s) =>
          s.frames.flatMap((f) => (f.method === 'thread/delete' ? [f.params] : []))
        )
      const copy = (id: string, forkedFromId: unknown = 'thr-1'): void =>
        codex.on('thread/fork', (c) =>
          c.reply({
            thread: { id, forkedFromId, status: { type: 'idle' } },
            approvalPolicy: 'on-request',
            approvalsReviewer: 'auto_review'
          })
        )
      const fork = (): Promise<string> =>
        failure(adapter.fork!({ ...req('row-1'), fromNativeId: 'thr-1' }))

      /** An id made while Codex forks: later than the request. */
      const fresh = (): string => codexId(Date.now() + 1000)

      it('is removed from Codex, and nothing else is', async () => {
        const id = fresh()
        copy(id)
        codex.on('thread/delete', (c) => c.reply({}))
        expect(await fork()).toMatch(refused)
        expect(deleted()).toEqual([{ threadId: id }])
      })

      it('stays when Codex does not say it is a copy of this session', async () => {
        for (const from of ['thr-7', null, '']) {
          copy(fresh(), from)
          expect(await fork()).toMatch(refused)
        }
        expect(deleted()).toEqual([])
      })

      it('an earlier copy of the same session that Codex names by mistake stays', async () => {
        codex.on('thread/delete', (c) => c.reply({}))
        // Made a moment before the request, and ones whose id does not say when.
        const random = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
        for (const id of [codexId(Date.now() - 1), 'fork-9', random]) {
          copy(id)
          const said = await fork()
          expect(said).toMatch(refused)
          expect(said).toMatch(/may stay in Codex’s conversations/)
        }
        expect(deleted()).toEqual([])
      })

      it('that Codex does not remove is named, and the reason stays', async () => {
        copy(fresh())
        codex.on('thread/delete', (c) => c.fail('no'))
        const said = await fork()
        expect(said).toMatch(refused)
        expect(said).toMatch(/may stay in Codex’s conversations/)
      })

      it('that Codex does not name at all: the message says that it may be there', async () => {
        codex.on('thread/fork', (c) => c.reply({ thread: {}, approvalsReviewer: 'user' }))
        expect(await fork()).toMatch(/no id.*A copy may stay in Codex’s conversations/)
      })

      it('a refused start and a refused resume remove nothing', async () => {
        forced('thread/start')
        forced('thread/resume')
        await failure(adapter.launch(req('row-1')))
        await failure(resume('row-2', 'thr-9'))
        expect(deleted()).toEqual([])
      })
    })

    it('a session that asks nothing starts', async () => {
      forced('thread/start')
      await adapter.launch(req('row-1', { posture: 'bypass' }))
      expect(codex.live()).toHaveLength(1)
    })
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
    expect(server.methods()).toEqual([
      'initialize',
      'initialized',
      'thread/turns/list',
      'thread/resume'
    ])
    expect(server.frames[3].params).toEqual({
      threadId: 'thr-9',
      excludeTurns: true,
      cwd: CWD,
      approvalsReviewer: 'user',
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

describe('a conversation that is open outside Harnu', () => {
  // Codex lets one server write a conversation, and a plain terminal's daemon keeps it for a minute.
  const refuse = (message: string): void => codex.on('thread/resume', (c) => c.fail(message))

  it('is refused in words that say what to do', async () => {
    refuse('thread thr-7 already has an active writer')
    const message = await failure(resume('row-1', 'thr-7'))
    expect(message).toBe(
      'Codex CLI has this session open in another terminal, or had it until about a minute ago. Quit it there, wait a minute, and open it again.'
    )
  })

  it('any other refusal keeps what Codex says', async () => {
    refuse('no rollout found')
    expect(await failure(resume('row-1', 'thr-7'))).toBe(
      'Codex CLI could not resume this session. (no rollout found)'
    )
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

  it('a failed resume keeps the thread until its server is gone', async () => {
    let finish: () => void = () => {}
    const gone = new Promise<void>((r) => (finish = r))
    await setup({ codex: new FakeCodex({ stopped: () => gone }) })
    codex.on('thread/resume', (c) => c.fail('not now'))
    await failure(resume('row-a', 'thr-9'))
    codex.on('thread/resume', (c) => c.reply(codex.threadAnswer('thr-9')))
    const second = resume('row-b', 'thr-9')
    await tick(20)
    expect(codex.started).toHaveLength(1) // never two servers on one thread
    finish()
    expect((await second).nativeId).toBe('thr-9')
    expect(codex.live()).toEqual([codex.started[1]])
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
    const joins = server.methods().filter((m) => m === 'thread/resume').length
    await vi.waitFor(() =>
      expect(server.methods().filter((m) => m === 'thread/resume')).toHaveLength(joins + 1)
    )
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
    expect(server.frames.findLast((f) => f.method === 'thread/resume')?.params).toEqual({
      threadId: 'thr-1',
      excludeTurns: true
    })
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
    await adapter.interrupt!({ harnuSessionId: 'row-1' })
    expect(server.methods()).not.toContain('turn/interrupt')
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

  it('may come and go all day: only drops in a row count', async () => {
    let dropNext = true
    codex.on('thread/resume', (c) => {
      dropNext = !dropNext
      if (!dropNext) return server.dropConnections()
      c.reply(codex.threadAnswer('thr-1'))
    })
    for (let i = 1; i <= 6; i++) {
      server.dropConnections()
      // Dropped once while it joined, then joined.
      await vi.waitFor(() =>
        expect(server.methods().filter((m) => m === 'thread/resume')).toHaveLength(2 * i)
      )
      await tick()
    }
    expect(statesOf('row-1')).toEqual(['idle'])
    expect(ofRow('row-1').filter((e) => e.type === 'provider.error')).toEqual([])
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

describe('the tokens of a turn, across a lost connection', () => {
  let server: FakeServer
  /** What the footer shows, from the events as the app hands them on. */
  const turnTokens = (): number | null | undefined => {
    const store = createTelemetryStore({
      now: () => 1,
      captureFleet: () => {},
      cachePath: () => null,
      send: () => {}
    })
    for (const e of ofRow('row-1')) store.ingestAdapter('row-1', e)
    store.close()
    return store.getTelemetryPayload().perSession[0]?.turnTokens
  }
  const usage = (total: number): void =>
    server.notify('thread/tokenUsage/updated', {
      threadId: 'thr-1',
      turnId: 'any',
      tokenUsage: { total: { totalTokens: total }, last: { totalTokens: 1 } }
    })
  const startTurn = (id: string): void => {
    server.notify('turn/started', { threadId: 'thr-1', turn: { id } })
    server.notify(...statusNote('thr-1', 'active'))
  }
  const endTurn = (id: string): void => {
    server.notify(...statusNote('thr-1', 'idle'))
    server.notify('turn/completed', { threadId: 'thr-1', turn: { id, status: 'completed' } })
  }
  /** Drop the connection, let `meanwhile` happen at the server, and join again. */
  async function lose(status: 'active' | 'idle', meanwhile = (): void => {}): Promise<void> {
    codex.on('thread/resume', (c) =>
      c.reply(codex.threadAnswer('thr-1', { type: status, activeFlags: [] }))
    )
    const joins = (): number => server.methods().filter((m) => m === 'thread/resume').length
    const before = joins()
    server.dropConnections()
    meanwhile()
    await vi.waitFor(() => expect(joins()).toBe(before + 1))
    await tick()
  }

  beforeEach(async () => {
    await adapter.launch(req('row-1', { posture: 'ask' }))
    server = codex.started[0]
  })

  it('a turn that ends while the next begins: no number, and the one after counts', async () => {
    startTurn('t1')
    usage(1_000)
    await lose('active', () => server.turns.push('t2'))
    usage(2_050) // the count so far, as Codex sends it after a resume
    expect(turnTokens()).toBeNull()
    usage(2_300)
    endTurn('t2')
    expect(turnTokens()).toBeNull()
    startTurn('t3')
    usage(2_400)
    expect(turnTokens()).toBe(100)
  })

  it('the same turn, still running or just over, keeps its count', async () => {
    startTurn('t1')
    usage(1_000)
    await lose('active')
    usage(1_500)
    expect(turnTokens()).toBe(1_500)
    await lose('idle')
    usage(1_700)
    expect(turnTokens()).toBe(1_700)
  })

  it('a whole turn that nobody saw is not added to the last one', async () => {
    startTurn('t1')
    usage(1_000)
    endTurn('t1')
    await lose('idle', () => server.turns.push('t2'))
    usage(1_800)
    expect(turnTokens()).toBeNull()
  })

  /** Two turns: the first has no count, for its start had no known total; the second counts. */
  const thenCounts = (from: number): void => {
    startTurn('next')
    expect(turnTokens()).toBeNull()
    usage(from)
    expect(turnTokens()).toBeNull()
    endTurn('next')
    expect(turnTokens()).toBeNull()
    startTurn('after')
    usage(from + 70)
    expect(turnTokens()).toBe(70)
  }

  // Codex sends no new total when a client joins again between turns.
  it('a whole turn that nobody saw is not added to the next one either', async () => {
    startTurn('t1')
    usage(1_000)
    endTurn('t1')
    await lose('idle', () => server.turns.push('t2'))
    expect(turnTokens()).toBeNull()
    thenCounts(3_030)
  })

  it('the unseen end of a turn is not added to the next one', async () => {
    startTurn('t1')
    usage(1_000)
    await lose('idle')
    expect(turnTokens()).toBeNull()
    thenCounts(2_500)
  })

  it('nor is a turn that went by while Codex could not say so', async () => {
    startTurn('t1')
    usage(1_000)
    endTurn('t1')
    codex.on('thread/turns/list', (c) => c.fail('not now'))
    await lose('idle', () => server.turns.push('t2'))
    thenCounts(3_030)
  })

  it('a loss between two turns that hides nothing changes no number', async () => {
    startTurn('t1')
    usage(1_000)
    endTurn('t1')
    await lose('idle')
    await lose('idle')
    expect(turnTokens()).toBe(1_000)
    startTurn('t2')
    usage(1_300)
    expect(turnTokens()).toBe(300)
  })

  it.each(['active', 'idle'] as const)(
    'a second loss after a turn that began unseen brings no sum back (%s)',
    async (status) => {
      startTurn('t1')
      usage(1_000)
      await lose('active', () => server.turns.push('t2'))
      usage(1_800)
      expect(turnTokens()).toBeNull()
      await lose(status)
      expect(turnTokens()).toBeNull()
      usage(2_100)
      expect(turnTokens()).toBeNull()
      if (status === 'active') endTurn('t2')
      startTurn('t3')
      usage(2_200)
      expect(turnTokens()).toBe(100)
    }
  )

  it('a turn that began unseen has no number', async () => {
    startTurn('t1')
    usage(1_000)
    endTurn('t1')
    await lose('active', () => server.turns.push('t2'))
    usage(1_800)
    expect(turnTokens()).toBeNull()
  })

  it('no number while Codex cannot say which turn it is', async () => {
    startTurn('t1')
    usage(1_000)
    codex.on('thread/turns/list', (c) => c.fail('not now'))
    await lose('active')
    usage(2_000)
    expect(turnTokens()).toBeNull()
    expect(statesOf('row-1').at(-1)).toBe('working')
  })

  describe('in a resumed session, before its first turn here', () => {
    /** The session again, as one that had a turn before; the total so far is told at once. */
    async function resumed(): Promise<void> {
      await setup()
      codex.on('thread/resume', (c) => c.reply(codex.threadAnswer('thr-1', { type: 'idle' })))
      await resume('row-1', 'thr-1', { posture: 'ask' })
      server = codex.started[0]
      usage(1_000)
      await tick()
    }

    it('a loss that hides nothing changes no number', async () => {
      await resumed()
      await lose('idle')
      startTurn('t1')
      usage(1_200)
      expect(turnTokens()).toBe(200)
    })

    it('a whole turn that nobody saw is not added to the next one', async () => {
      await resumed()
      await lose('idle', () => server.turns.push('unseen'))
      thenCounts(1_900)
    })
  })

  it('a turn that begins while Harnu asks is the one it saw begin', async () => {
    startTurn('t1')
    usage(1_000)
    endTurn('t1')
    const asked = holdAnswers('thread/turns/list')
    await lose('idle')
    usage(1_000)
    startTurn('t2')
    asked[0].reply({ data: [{ id: 't1' }], nextCursor: null })
    await tick()
    usage(1_300)
    expect(turnTokens()).toBe(300)
    await adapter.interrupt!({ harnuSessionId: 'row-1' })
    expect(server.frames.findLast((f) => f.method === 'turn/interrupt')?.params).toEqual({
      threadId: 'thr-1',
      turnId: 't2'
    })
  })

  it('interrupt stops the turn that runs now, not the one that was lost', async () => {
    startTurn('t1')
    await lose('active', () => server.turns.push('t2'))
    await adapter.interrupt!({ harnuSessionId: 'row-1' })
    expect(server.frames.findLast((f) => f.method === 'turn/interrupt')?.params).toEqual({
      threadId: 'thr-1',
      turnId: 't2'
    })
  })
})

describe('what stays private', () => {
  // Without it Codex leaves out what more a command asks for (BUG-37).
  it('asks for the experimental API, on every connection', async () => {
    await adapter.launch(req('row-1'))
    expect(codex.started[0].frames[0]).toMatchObject({
      method: 'initialize',
      params: { capabilities: { experimentalApi: true } }
    })
  })

  it('the first prompt is in no log line, whether the launch works, fails, or is lost', async () => {
    const prompt = 'the merger with Acme is on Friday'
    await adapter.launch(req('row-1', { prompt }))
    codex.on('thread/resume', (c) => c.fail('gone'))
    codex.started[0].dropConnections()
    await vi.waitFor(() => expect(statesOf('row-1').at(-1)).toBe('unknown'))
    codex.on('thread/start', (c) => c.fail('no model'))
    await failure(adapter.launch(req('row-2', { prompt })))
    codex.refuseServer = new Error('spawn failed')
    await failure(adapter.launch(req('row-3', { prompt })))
    await tick(20)
    expect(logged.length).toBeGreaterThan(0)
    expect(logged.join('\n')).not.toContain('merger')
  })

  it('only the operator can open the folder of the sockets, also one that was there before', async () => {
    const dataDir = mkdtempSync(join(realTmpdir(), 'codex-dir-'))
    try {
      mkdirSync(join(dataDir, 'codex'))
      chmodSync(join(dataDir, 'codex'), 0o755)
      const own = createCodexAdapter({
        prober: prober(),
        openSocket: codex.openSocket,
        trust: trustsAll
      })
      await own.start({
        emit: () => {},
        dataDir,
        log: { info: () => {}, warn: () => {}, error: () => {} },
        runFile: async () => ({ stdout: '', stderr: '' }),
        servers: codex.servers
      })
      await own.launch(req('row-1'))
      expect(statSync(join(dataDir, 'codex')).mode & 0o777).toBe(0o700)
      await own.dispose()
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
})

describe('servers an earlier Harnu left running (review of #759)', () => {
  it('each server of a session is written down as it starts, so a later start knows it', async () => {
    await adapter.launch(req('row-1'))
    expect(codex.started[0].spec.onSpawned).toEqual(expect.any(Function))
  })

  it('are looked for at the first start only: later this process has servers of its own', async () => {
    const stopLeftServers = vi.fn(async () => {})
    const own = createCodexAdapter({ prober: prober(), trust: trustsAll, stopLeftServers })
    const context = {
      emit: () => {},
      dataDir: '/ud',
      log: { info: () => {}, warn: () => {}, error: () => {} },
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: codex.servers
    }
    await own.start(context)
    await own.dispose()
    await own.start(context)
    expect(stopLeftServers.mock.calls).toEqual([['/ud', context.log]])
    await own.dispose()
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

// The three requests the Inbox answers are in codex-session-approvals.test.ts.
describe('what else Codex asks', () => {
  it.each(['item/tool/requestUserInput', 'mcpServer/elicitation/request', 'something/of/tomorrow'])(
    '%s gets no frame back: the operator answers in the terminal',
    async (method) => {
      await adapter.launch(req('row-1'))
      const [server] = codex.started
      const sent = server.frames.length
      server.ask(0, method, { threadId: 'thr-1', turnId: 'turn-1', itemId: 'i' })
      await tick()
      expect(server.frames).toHaveLength(sent)
      expect(events.filter((e) => e.type.startsWith('approval'))).toEqual([])
    }
  )
})

describe('interrupt', () => {
  const ref = { harnuSessionId: 'row-1' }

  it('stops the turn that runs, and sends nothing when none does', async () => {
    await adapter.launch(req('row-1'))
    const [server] = codex.started
    // Harnu asks who answers the thread's requests when a turn starts (stp-10): the one other frame.
    const frames = (): typeof server.frames =>
      server.frames.filter((f) => f.method !== 'thread/resume')
    const sent = frames().length
    await adapter.interrupt!(ref)
    expect(frames()).toHaveLength(sent)

    server.notify('turn/started', { threadId: 'thr-1', turn: { id: 'turn-7' } })
    await adapter.interrupt!({ nativeId: 'thr-1' })
    expect(frames().slice(sent)).toMatchObject([
      { method: 'turn/interrupt', params: { threadId: 'thr-1', turnId: 'turn-7' } }
    ])

    server.notify('turn/completed', { threadId: 'thr-1', turn: { id: 'turn-7' } })
    await adapter.interrupt!(ref)
    expect(frames()).toHaveLength(sent + 1)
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

  it('nor does it leave a server that was not up yet', async () => {
    const acquire = codex.servers.acquire
    let up = (): void => {}
    vi.spyOn(codex.servers, 'acquire').mockImplementationOnce(async (...args) => {
      await new Promise<void>((r) => (up = r))
      return acquire(...args)
    })
    const launch = failure(adapter.launch(req('row-1')))
    await tick()
    const disposed = adapter.dispose()
    await tick()
    up()
    expect(await launch).toMatch(/closed while it started/)
    await disposed
    expect(codex.started).toHaveLength(1)
    expect(codex.servers.servers()).toEqual([])
  })

  it('nor one for a launch that was still looking for Codex', async () => {
    let found = (): void => {}
    await setup({
      prober: {
        resolveCommand: () => new Promise((r) => (found = () => r('/b/codex')))
      }
    })
    const launch = adapter.launch(req('row-1')).then(
      () => 'opened',
      (err: Error) => err.message
    )
    await tick()
    await adapter.dispose()
    // The probe looks for the binary as well.
    const looking = setInterval(() => found(), 1)
    expect(await launch).toMatch(/closed while it started/)
    clearInterval(looking)
    await tick()
    expect(codex.servers.servers()).toEqual([])
    expect(events).toEqual([])
  })
})

describe('fork (task 4.2)', () => {
  const fork = (row: string, fromNativeId: string, over: Partial<LaunchRequest> = {}) =>
    adapter.fork!({ ...req(row, over), fromNativeId })

  it('copies the thread on a server of its own, and opens the terminal on the copy', async () => {
    const result = await fork('row-1', 'thr-9', {
      model: 'gpt-6-sol',
      effort: 'high',
      posture: 'read-only'
    })
    const [server] = codex.started
    // It has the source's name and turns, so its terminal opens it as it is.
    expect(server.methods()).toEqual([
      'initialize',
      'initialized',
      'thread/turns/list',
      'config/read',
      'thread/fork'
    ])
    expect(server.frames[4].params).toEqual({
      threadId: 'thr-9',
      excludeTurns: true,
      cwd: CWD,
      approvalsReviewer: 'user',
      model: 'gpt-6-sol',
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
      config: { model_reasoning_effort: 'high' }
    })
    expect(result.nativeId).toBe('fork-1')
    expect(result.spec.args.slice(2)).toEqual(['resume', 'fork-1'])
    expect(bound('row-1')).toMatchObject([{ nativeId: 'fork-1' }])
  })

  it('leaves the session it was made from open in its own row', async () => {
    await resume('row-1', 'thr-9')
    await fork('row-2', 'thr-9')
    expect(codex.live().map((s) => s.spec.key)).toEqual(['codex:row-1', 'codex:row-2'])
    expect(codex.started[0].methods().at(-1)).toBe('thread/resume')
    expect(statesOf('row-1')).toEqual(['idle'])
  })

  it('does not count the tokens of its source as its first turn’s', async () => {
    const store = createTelemetryStore({ emit: () => {}, now: () => 1 } as never)
    await fork('row-1', 'thr-9')
    const [server] = codex.started
    const total = (n: number): void =>
      server.notify('thread/tokenUsage/updated', {
        threadId: 'fork-1',
        turnId: 't',
        tokenUsage: { total: { totalTokens: n }, last: { totalTokens: 1 } }
      })
    const turn = (id: string, n: number): void => {
      server.notify(...statusNote('fork-1', 'active'))
      server.notify('turn/started', { threadId: 'fork-1', turn: { id } })
      total(n)
      server.notify(...statusNote('fork-1', 'idle'))
      server.notify('turn/completed', { threadId: 'fork-1', turn: { id, status: 'completed' } })
    }
    turn('t1', 9000)
    await tick()
    const shown = (): Array<number | undefined> => {
      for (const e of events.splice(0)) store.ingestAdapter('row-1', e)
      return store.getTelemetryPayload().perSession.map((t) => t.turnTokens)
    }
    expect(shown().filter((n) => n !== undefined && n > 0)).toEqual([])
    turn('t2', 9500)
    await tick()
    expect(shown()).toEqual([500])
  })

  it('shows no count for the first turn of a copy, also when Codex tells more than one total in it', async () => {
    const store = createTelemetryStore({ emit: () => {}, now: () => 1 } as never)
    await fork('row-1', 'thr-9')
    const [server] = codex.started
    server.notify(...statusNote('fork-1', 'active'))
    server.notify('turn/started', { threadId: 'fork-1', turn: { id: 't1' } })
    for (const totalTokens of [9000, 9100]) {
      server.notify('thread/tokenUsage/updated', {
        threadId: 'fork-1',
        turnId: 't1',
        tokenUsage: { total: { totalTokens }, last: { totalTokens: 100 } }
      })
    }
    await tick()
    for (const e of events.splice(0)) store.ingestAdapter('row-1', e)
    // 100 would be the second response alone, not the turn.
    expect(store.getTelemetryPayload().perSession.map((t) => t.turnTokens)).toEqual([null])
  })

  it.each([
    ['fails', (c: FakeCall) => c.fail('no rollout found'), /could not fork.*no rollout found/],
    ['has no id', (c: FakeCall) => c.reply({ thread: {} }), /could not fork.*no id/],
    [
      'names the source',
      (c: FakeCall) => c.reply(codex.threadAnswer('thr-9')),
      /could not fork.*its source/
    ]
  ])('an answer that %s: a sentence, and nothing is left', async (_, answer, says) => {
    codex.on('thread/fork', answer)
    expect(await failure(fork('row-1', 'thr-9'))).toMatch(says)
    await adapter.release({ harnuSessionId: 'row-1' }, 'stop')
    expect(events).toEqual([])
    expect(codex.servers.servers()).toEqual([])
  })
})

/**
 * Codex takes `developerInstructions` in place of `developer_instructions` of its config, so Harnu
 * sends the operator's text with its own. What `config/read` says is as 0.180.0 answered (L6).
 */
describe('the operator’s own instructions', () => {
  const OWN = 'Never touch the billing folder.'
  const HARNU = 'You run inside Harnu.'
  const BOTH = `${OWN}\n\n${HARNU}`
  const layer = (type: string, text?: string, disabledReason?: string) => ({
    name: { type },
    config: text === undefined ? {} : { developer_instructions: text },
    ...(disabledReason ? { disabledReason } : {})
  })
  const says = (text: unknown, layers: unknown = [layer('user')]): void =>
    codex.on('config/read', (c) =>
      c.reply({ config: { developer_instructions: text }, origins: {}, layers })
    )
  const told = { instructions: HARNU }
  const opens = {
    'thread/start': () => adapter.launch(req('row-1', told)),
    'thread/resume': () => resume('row-1', 'thr-7', told),
    'thread/fork': () => adapter.fork!({ ...req('row-1', told), fromNativeId: 'thr-7' })
  }
  const ways = Object.keys(opens) as Array<keyof typeof opens>
  /** What the thread was opened with. */
  const sent = (): unknown =>
    codex.started.at(-1)!.frames.find((f) => (ways as string[]).includes(f.method ?? ''))!.params!
      .developerInstructions
  const reads = (): unknown[] =>
    codex.started.at(-1)!.frames.flatMap((f) => (f.method === 'config/read' ? [f.params] : []))

  it.each(ways)('come first on %s, and Harnu’s after them', async (way) => {
    says(OWN)
    await opens[way]()
    expect(sent()).toBe(BOTH)
    // Seen from the session's folder: a project's own text goes before the one of the home config.
    expect(reads()).toEqual([{ cwd: CWD, includeLayers: true }])
  })

  it.each([undefined, null, '', ' \n'])('with none (%j), Harnu’s go alone', async (none) => {
    says(none)
    await opens['thread/start']()
    expect(sent()).toBe(HARNU)
  })

  it('Harnu without any reads no config', async () => {
    await adapter.launch(req('row-1'))
    expect(reads()).toEqual([])
  })

  describe.each(ways)('on %s, when Harnu cannot tell what they are', (way) => {
    const unreadable: Array<[string, () => void]> = [
      ['the read fails', () => codex.on('config/read', (c) => c.fail(`bad line: ${OWN}`))],
      ['the read is not answered', () => codex.on('config/read', () => {})],
      ['the answer is empty', () => codex.on('config/read', (c) => c.reply(null))],
      ['it has no config', () => codex.on('config/read', (c) => c.reply({ layers: [] }))],
      ['the text is no text', () => says({ file: 'rules.md' })],
      ['it names no layers', () => says(OWN, null)],
      ['a layer is not one', () => says(OWN, [null])],
      // Starting a session can switch such a layer on, and then its text is the one Codex uses.
      [
        'a project that is not trusted yet has its own',
        () => says(OWN, [layer('project', 'Ask first.', 'not trusted'), layer('user', OWN)])
      ],
      [
        'also an empty one',
        () => says(OWN, [layer('project', '', 'not trusted'), layer('user', OWN)])
      ]
    ]
    it.each(unreadable)('%s: Harnu’s are left out, and the session opens', async (_, script) => {
      script()
      await opens[way]()
      expect(sent()).toBeUndefined()
      expect(logged.join('\n')).toMatch(/instructions/)
      expect(logged.join('\n')).not.toMatch(/billing|Ask first/)
    })
  })

  it('a project that is not trusted and has none changes nothing', async () => {
    says(OWN, [layer('project', undefined, 'not trusted'), layer('user', OWN)])
    await opens['thread/start']()
    expect(sent()).toBe(BOTH)
  })

  it('are in no log line and on no command line', async () => {
    says(OWN)
    const { spec } = await opens['thread/start']()
    expect(logged.join('\n')).not.toContain('billing')
    expect(JSON.stringify([spec, codex.started[0].spec])).not.toContain('billing')
  })
})

describe('Harnu’s MCP server', () => {
  const TOKEN = 'ses_only-for-this-test'
  const URL = 'http://127.0.0.1:4100/mcp'
  const mcp = { name: 'harnu', url: URL, headers: { Authorization: `Bearer ${TOKEN}` } }
  const HIDDEN = { 'shell_environment_policy.set.HARNU_MCP_TOKEN': '' }
  const REGISTERED = {
    'mcp_servers.harnu': { url: URL, bearer_token_env_var: 'HARNU_MCP_TOKEN' },
    ...HIDDEN
  }
  const says = (mcp_servers: unknown, layers: unknown = [{ config: {} }]): void =>
    codex.on('config/read', (c) => c.reply({ config: { mcp_servers }, origins: {}, layers }))
  const opens = {
    'thread/start': (over = {}) => adapter.launch(req('row-1', { mcp, ...over })),
    'thread/resume': (over = {}) => resume('row-1', 'thr-7', { mcp, ...over }),
    'thread/fork': (over = {}) =>
      adapter.fork!({ ...req('row-1', { mcp, ...over }), fromNativeId: 'thr-7' })
  }
  const ways = Object.keys(opens) as Array<keyof typeof opens>
  const params = (): Record<string, unknown> =>
    codex.started.at(-1)!.frames.find((f) => (ways as string[]).includes(f.method ?? ''))!.params!

  it.each(ways)(
    '%s: the server, by a token in the environment, hidden from commands',
    async (way) => {
      says({ mine: { command: 'node' } })
      const leftOut = vi.fn()
      await opens[way]({ effort: 'high', mcp: { ...mcp, leftOut } })
      expect(leftOut).not.toHaveBeenCalled()
      expect(params().config).toEqual({ model_reasoning_effort: 'high', ...REGISTERED })
      expect(codex.started[0].spec.process).toMatchObject({
        env: { HARNU_MCP_TOKEN: TOKEN },
        secretEnv: ['HARNU_MCP_TOKEN']
      })
    }
  )

  it('the token is in no frame, on no command line, in no log line and in nothing told', async () => {
    says({})
    const { spec } = await opens['thread/start']()
    const server = codex.started[0]
    const { args, command } = server.spec.process
    expect(JSON.stringify([server.frames, spec, args, command, logged, events])).not.toContain(
      TOKEN
    )
  })

  it('a session without it gets no token, and its commands’ environment stays the operator’s', async () => {
    await adapter.launch(req('row-1', { effort: 'high' }))
    expect(codex.started[0].spec.process).toMatchObject({ env: {}, secretEnv: [] })
    expect(params().config).toEqual({ model_reasoning_effort: 'high' })
  })

  describe.each(ways)('on %s, an operator’s own server named harnu stays theirs', (way) => {
    const theirs = { command: 'my-harnu', env: { KEY: 'theirs-not-ours' } }
    const cases: Array<[string, () => void]> = [
      ['in use', () => says({ harnu: theirs })],
      ['switched off', () => says({ harnu: { ...theirs, enabled: false } })],
      [
        'in the config of a project that is not trusted yet',
        () => says({}, [{ config: { mcp_servers: { harnu: theirs } }, disabledReason: 'no' }])
      ],
      ['when the read fails', () => codex.on('config/read', (c) => c.fail('theirs-not-ours'))],
      ['when the read is not answered', () => codex.on('config/read', () => {})],
      ['when the answer has no config', () => codex.on('config/read', (c) => c.reply(null))],
      ['when it names no layers', () => says({}, null)],
      ['when a layer is not one', () => says({}, [null])],
      ['when its servers are no table', () => says('theirs-not-ours')]
    ]
    it.each(cases)(
      '%s: Harnu’s is left out, the token stays hidden, it says so',
      async (_, script) => {
        script()
        const leftOut = vi.fn(() => {
          // Before a conversation is open: nothing in it can read a key that still works.
          expect(codex.started[0].methods()).not.toContain(way)
        })
        await opens[way]({ mcp: { ...mcp, leftOut } })
        expect(leftOut).toHaveBeenCalledTimes(1)
        expect(params().config).toEqual(HIDDEN)
        expect(logged.join('\n')).toMatch(/MCP server/)
        expect(logged.join('\n')).not.toContain('theirs-not-ours')
      }
    )
  })

  it('what Harnu says of its verbs goes along only with the server', async () => {
    const told = { ...mcp, instructions: 'Draft cards with create_card.' }
    says({})
    await opens['thread/start']({ mcp: told, instructions: 'You run inside Harnu.' })
    expect(params().developerInstructions).toBe(
      'You run inside Harnu.\n\nDraft cards with create_card.'
    )
    await adapter.release({ harnuSessionId: 'row-1' }, 'stop')
    says({ harnu: { command: 'my-harnu' } })
    await opens['thread/resume']({ mcp: told, instructions: 'You run inside Harnu.' })
    expect(params().developerInstructions).toBe('You run inside Harnu.')
  })

  it('the config is read once for the instructions and the server', async () => {
    says({})
    await opens['thread/start']({ instructions: 'You run inside Harnu.' })
    expect(codex.started[0].methods().filter((m) => m === 'config/read')).toHaveLength(1)
    expect(params()).toMatchObject({
      config: REGISTERED,
      developerInstructions: 'You run inside Harnu.'
    })
  })
})
