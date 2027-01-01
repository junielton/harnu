/**
 * T545 F8: what a Codex conversation may do when it is opened again before its first message. Codex
 * keeps what `thread/start` was given only from the first turn on, so a Read only session would come
 * back with whatever `config.toml` says. The Codex here remembers as 0.180.0 does
 * (`evals/t545-codex/settings.mjs`, N): a turn saves the settings of the moment, and so does a change to
 * them (Harnu's or the terminal's `/permissions`), a `thread/resume` and a `thread/fork` that name one.
 * A change is saved only once the conversation has a name or a turn; one of `/new` has neither at first.
 * A saved `workspace-write` is not used again, with or without a turn: the config's sandbox is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CodexAdapterDeps } from '../src/main/providers/codex/adapter'
import type { AdapterNotice, AgentAdapter, LaunchRequest } from '../src/shared/agent-adapter'
import { realTmpdir } from './helpers/tmp'
import { codexId, fakeCodexAdapter, script, tick, trustsAll } from './helpers/codex-harness'
import { FakeCodex, type FakeCall } from './fakes/codex-server'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '9.9.9' } }))

interface Settings {
  approvalPolicy: unknown
  sandbox: string
}
const FULL: Settings = { approvalPolicy: 'never', sandbox: 'danger-full-access' }
const READ_ONLY: Settings = { approvalPolicy: 'on-request', sandbox: 'read-only' }
const ASK: Settings = { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
const TYPES: Record<string, string> = {
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
  'danger-full-access': 'dangerFullAccess'
}

/** What Codex opens a thread with that it saved so. */
const openedAs = (saved: Settings | undefined, config: Settings): Settings => ({
  ...(saved ?? config),
  ...(saved?.sandbox === 'workspace-write' ? { sandbox: config.sandbox } : {})
})

/** What Codex has of its conversations, on disk and in each server. */
class Memory {
  config = FULL
  readonly saved = new Map<string, Settings>()
  readonly live = new Map<string, Settings>()
  readonly turns = new Set<string>()
  readonly names = new Set<string>()
  readonly deleted: string[] = []
  /** The sandboxes a change named. */
  readonly policies: unknown[] = []
  private n = 0
  constructor(readonly codex: FakeCodex) {
    const named = ({ params: p }: FakeCall): Partial<Settings> => ({
      ...(p.approvalPolicy !== undefined ? { approvalPolicy: p.approvalPolicy } : {}),
      ...(p.sandbox !== undefined ? { sandbox: String(p.sandbox) } : {})
    })
    const open = (c: FakeCall, id: string, from: Settings, more: object = {}): void => {
      const wishes = named(c)
      const now = { ...from, ...wishes }
      this.live.set(id, now)
      if (c.method !== 'thread/start' && Object.keys(wishes).length > 0) this.saved.set(id, now)
      c.reply({
        thread: { id, status: { type: 'idle' }, ...more },
        approvalPolicy: now.approvalPolicy,
        approvalsReviewer: c.params.approvalsReviewer,
        sandbox: { type: TYPES[now.sandbox], ...(now.sandbox === 'workspace-write' ? EXTRA : {}) }
      })
    }
    codex.on('thread/start', (c) => open(c, `thr-${++this.n}`, this.config))
    codex.on('thread/resume', (c) => {
      const id = String(c.params.threadId)
      const here = c.server.frames.some((f) => f.method === 'thread/start')
      open(c, id, (here && this.live.get(id)) || openedAs(this.saved.get(id), this.config))
    })
    codex.on('thread/fork', (c) => {
      const from = String(c.params.threadId)
      const id = codexId(Date.now())
      const kept = this.saved.get(from)
      if (kept) this.saved.set(id, kept)
      if (this.turns.has(from)) this.turns.add(id)
      if (this.names.has(from)) this.names.add(id)
      open(c, id, openedAs(kept, this.config), { forkedFromId: from })
    })
    codex.on('thread/settings/update', (c) => {
      const id = String(c.params.threadId)
      const policy = c.params.sandboxPolicy as { type: string } | undefined
      const sandbox = Object.keys(TYPES).find((k) => TYPES[k] === policy?.type)
      if (policy) this.policies.push(policy)
      const now = { ...this.live.get(id)!, ...named(c), ...(sandbox ? { sandbox } : {}) }
      this.live.set(id, now)
      if (this.names.has(id) || this.turns.has(id)) this.saved.set(id, now)
      c.reply({})
    })
    codex.on('thread/name/set', (c) => {
      this.names.add(String(c.params.threadId))
      c.reply({})
    })
    codex.on('thread/turns/list', (c) =>
      c.reply({ data: this.turns.has(String(c.params.threadId)) ? [{ id: 't1' }] : [] })
    )
    codex.on('thread/delete', (c) => {
      this.deleted.push(String(c.params.threadId))
      c.reply({})
    })
  }
  /** The operator changes it in the terminal. */
  permissions(id: string, to: Settings): void {
    this.live.set(id, to)
    this.saved.set(id, to)
  }
  turn(id: string): void {
    this.turns.add(id)
    this.saved.set(id, this.live.get(id)!)
  }
}

/** What the operator's config adds to `workspace-write`. */
const EXTRA = { writableRoots: ['/work/shared'], networkAccess: true }
const CWD = '/work/example-web'
let ud: string
let codex: FakeCodex
let memory: Memory
let adapter: AgentAdapter
let logged: string[]
let asked: Array<{ posture: unknown }>
let notices: AdapterNotice[]

/** Harnu, from its start. */
async function harnu(over: CodexAdapterDeps = {}): Promise<void> {
  const line = (m: string): void => void logged.push(m)
  adapter = fakeCodexAdapter(codex, {
    trust: { ...trustsAll, check: async ({ posture }) => void asked.push({ posture }) },
    ...over
  })
  await adapter.start({
    emit: () => {},
    dataDir: ud,
    log: { info: line, warn: line, error: line },
    runFile: async () => ({ stdout: '', stderr: '' }),
    notice: (n) => void notices.push(n),
    servers: codex.servers
  })
}
beforeEach(async () => {
  ud = mkdtempSync(join(realTmpdir(), 'codex-first-turn-'))
  mkdirSync(join(ud, 'codex'))
  codex = new FakeCodex()
  memory = new Memory(codex)
  logged = []
  asked = []
  notices = []
  await harnu()
})
afterEach(async () => {
  await adapter.dispose()
  rmSync(ud, { recursive: true, force: true })
})

const req = (row: string, over: Partial<LaunchRequest> = {}): LaunchRequest => ({
  harnuSessionId: row,
  cwd: CWD,
  ...over
})
const start = async (over: Partial<LaunchRequest> = {}): Promise<string> =>
  (await adapter.launch(req('row-1', over))).nativeId!
const quit = (row = 'row-1'): Promise<void> => adapter.release!({ harnuSessionId: row }, 'stop')
const reopen = (id: string, row = 'row-1') => adapter.resume!({ ...req(row), nativeId: id })
const said = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'it opened',
    (e: Error) => e.message
  )

describe('a session opened again before its first message', () => {
  it('a Read only one is still Read only', async () => {
    const id = await start({ posture: 'read-only' })
    await quit()
    await reopen(id)
    expect(memory.live.get(id)).toEqual(READ_ONLY)
  })

  it('also after Harnu was restarted', async () => {
    const id = await start({ posture: 'read-only' })
    await adapter.dispose()
    await harnu()
    await reopen(id)
    expect(memory.live.get(id)).toEqual(READ_ONLY)
  })

  it('and a second time', async () => {
    const id = await start({ posture: 'read-only' })
    for (let i = 0; i < 2; i++) {
      await quit()
      await reopen(id)
    }
    expect(memory.live.get(id)).toEqual(READ_ONLY)
  })

  it.each([
    ['ask', ASK, FULL],
    ['bypass', FULL, READ_ONLY]
  ] as const)(
    'one started with %s keeps that, also after a restart',
    async (posture, has, config) => {
      memory.config = config
      const id = await start({ posture })
      await adapter.dispose()
      await harnu()
      await reopen(id)
      expect(memory.live.get(id)).toEqual(has)
    }
  )

  it('one started with no choice keeps what Codex’s config said then', async () => {
    memory.config = READ_ONLY
    const id = await start()
    await quit()
    memory.config = FULL
    await reopen(id)
    expect(memory.live.get(id)).toEqual(READ_ONLY)
  })

  it('what the operator chose in the terminal since then stays', async () => {
    const id = await start({ posture: 'bypass' })
    memory.permissions(id, READ_ONLY)
    await quit()
    await reopen(id)
    expect(memory.live.get(id)).toEqual(READ_ONLY)
  })

  it('a copy of it is Read only too, and stays so', async () => {
    const id = await start({ posture: 'read-only' })
    const copy = (await adapter.fork!({ ...req('row-2'), fromNativeId: id })).nativeId!
    expect(memory.live.get(copy)).toEqual(READ_ONLY)
    await quit('row-2')
    await reopen(copy, 'row-2')
    expect(memory.live.get(copy)).toEqual(READ_ONLY)
  })
})

describe('when Harnu does not know what it was started with', () => {
  it('it is opened Read only', async () => {
    await reopen('thr-old')
    expect(memory.live.get('thr-old')).toEqual(READ_ONLY)
    expect(asked).toEqual([{ posture: 'read-only' }])
  })

  it('and what the operator chooses then stays', async () => {
    await reopen('thr-old')
    memory.permissions('thr-old', ASK)
    await quit()
    await reopen('thr-old')
    expect(memory.live.get('thr-old')).toEqual(ASK)
  })

  it('a copy of it is Read only', async () => {
    const { nativeId } = await adapter.fork!({ ...req('row-2'), fromNativeId: 'thr-old' })
    expect(memory.live.get(nativeId!)).toEqual(READ_ONLY)
  })

  it.each(['ask', 'bypass'] as const)(
    'a Codex that did not save the settings of a session (%s): it goes on, and opens again Read only',
    async (posture) => {
      codex.on('thread/settings/update', (c) => c.fail('unknown method'))
      const id = await start({ posture })
      expect(logged.join()).toMatch(/could not save/)
      await quit()
      await reopen(id)
      expect(memory.live.get(id)).toEqual(READ_ONLY)
    }
  )

  it('the operator is told, once', async () => {
    const id = await start({ posture: 'bypass' })
    await adapter.dispose()
    writeFileSync(join(ud, 'codex', 'saved-settings.json'), '{}')
    await harnu()
    for (let i = 0; i < 2; i++) {
      await reopen(id)
      await quit()
    }
    expect(memory.live.get(id)).toEqual(READ_ONLY)
    expect(notices).toEqual([
      {
        folderPath: CWD,
        sessionId: 'row-1',
        kind: 'warning',
        title: 'A Codex CLI session opened Read only',
        description:
          'It has no message yet, and Harnu does not know what it was started with. Change it in its terminal with /permissions.',
        titleKey: 'clients.notice.openedReadOnlyTitle',
        descriptionKey: 'clients.notice.openedReadOnlyDescription',
        params: { client: 'Codex CLI' }
      }
    ])
  })

  it('with a turn too, while its notes cannot be read; the operator is told, and the file stays', async () => {
    const notes = join(ud, 'codex', 'saved-settings.json')
    const id = await start({ posture: 'ask' })
    memory.turn(id)
    await adapter.dispose()
    writeFileSync(notes, '{"thr')
    await harnu()
    for (let i = 0; i < 2; i++) {
      await reopen(id)
      expect(memory.live.get(id)).toEqual(READ_ONLY)
      await quit()
    }
    expect(notices).toMatchObject([
      {
        titleKey: 'clients.notice.openedReadOnlyTitle',
        descriptionKey: 'clients.notice.notesUnreadableDescription'
      }
    ])
    expect(readFileSync(notes, 'utf8')).toBe('{"thr')
  })

  it('a host that cannot show it does not stop the session', async () => {
    notices.push = () => {
      throw new Error('no window')
    }
    expect(await said(reopen('thr-old'))).toBe('it opened')
  })

  it('nothing is told of one Harnu knows, of one with a turn, or of one that did not open', async () => {
    const id = await start({ posture: 'read-only' })
    await quit()
    await reopen(id)
    memory.turns.add('thr-turn')
    await reopen('thr-turn', 'row-2')
    codex.on('thread/resume', (c) => c.fail('gone'))
    expect(await said(reopen('thr-old', 'row-3'))).toMatch(/gone/)
    expect(notices).toEqual([])
  })

  it('a Codex that cannot say whether it has a turn does not open it', async () => {
    codex.on('thread/turns/list', (c) => c.fail('no such thread'))
    expect(await said(reopen('thr-old'))).toBe(
      'Codex CLI could not resume this session. (no such thread)'
    )
  })
})

describe('a conversation with a turn', () => {
  it('keeps its own, and nothing is sent', async () => {
    const id = await start({ posture: 'ask' })
    memory.turn(id)
    await quit()
    await reopen(id)
    const [sent] = codex.started[1].frames.filter((f) => f.method === 'thread/resume')
    expect(sent.params).toEqual({
      threadId: id,
      excludeTurns: true,
      cwd: CWD,
      approvalsReviewer: 'user'
    })
    expect(memory.live.get(id)).toEqual(ASK)
    expect(asked).toHaveLength(1) // at its start
  })

  it('so does one Harnu never saw, and its copy', async () => {
    memory.turns.add('thr-old')
    memory.saved.set('thr-old', READ_ONLY)
    await reopen('thr-old')
    const { nativeId } = await adapter.fork!({ ...req('row-2'), fromNativeId: 'thr-old' })
    expect(memory.live.get('thr-old')).toEqual(READ_ONLY)
    expect(memory.live.get(nativeId!)).toEqual(READ_ONLY)
    expect(asked).toEqual([])
  })
})

describe('an Ask session where the config allows everything', () => {
  it('keeps its sandbox, as it was, however often it is opened', async () => {
    const id = await start({ posture: 'ask' })
    memory.turn(id)
    for (let i = 0; i < 2; i++) {
      await quit()
      await adapter.dispose()
      await harnu()
      await reopen(id)
      expect(memory.live.get(id)).toEqual(ASK)
      expect(memory.policies.at(-1)).toEqual({ type: 'workspaceWrite', ...EXTRA })
    }
  })

  it('so does its copy', async () => {
    const id = await start({ posture: 'ask' })
    memory.turn(id)
    const copy = (await adapter.fork!({ ...req('row-2'), fromNativeId: id })).nativeId!
    expect(memory.live.get(copy)).toEqual(ASK)
    await quit('row-2')
    await reopen(copy, 'row-2')
    expect(memory.live.get(copy)).toEqual(ASK)
  })

  it.each([
    ['Full access', FULL],
    ['Read only', READ_ONLY]
  ])('unless the operator chose %s in the terminal', async (_, to) => {
    const id = await start({ posture: 'ask' })
    memory.permissions(id, to)
    memory.turn(id)
    await quit()
    await reopen(id)
    expect(memory.live.get(id)).toEqual(to)
  })

  it.each(['it was started', 'its terminal opened it with /new'])(
    'keeps its sandbox too when Codex did not save its settings as %s',
    async (when) => {
      const isNew = when !== 'it was started'
      if (isNew) memory.config = ASK
      const update = codex.scripted('thread/settings/update')!
      if (!isNew) codex.on('thread/settings/update', (c) => c.fail('busy'))
      let id = await start({ posture: 'ask' })
      if (isNew) {
        id = 'new-1'
        memory.live.set(id, ASK)
        codex.on('thread/read', (c) => c.reply({ thread: { id: c.params.threadId } }))
        // Who answers is taken; what would save the rest is not.
        codex.on('thread/settings/update', (c) =>
          c.params.approvalsReviewer ? update(c) : c.fail('busy')
        )
        script(codex.live()[0]).threadStarted(id)
        await tick(20)
      }
      codex.on('thread/settings/update', update)
      memory.turn(id)
      memory.config = FULL
      await adapter.dispose()
      await harnu()
      await reopen(id)
      expect(memory.live.get(id)).toEqual(ASK)
      expect(memory.policies.at(-1)).toEqual({ type: 'workspaceWrite', ...EXTRA })
      expect(notices).toEqual([])
    }
  )

  describe('that Harnu could not note', () => {
    const LOST = {
      kind: 'warning',
      sessionId: 'row-1',
      titleKey: 'clients.notice.fullAccessTakenTitle',
      descriptionKey: 'clients.notice.fullAccessTakenDescription'
    }
    const notes = (): string => join(ud, 'codex', 'saved-settings.json')
    /** Nothing can be written there until it is put back. */
    async function unwritable(work: () => Promise<string>): Promise<string> {
      writeFileSync(notes(), '{}')
      renameSync(join(ud, 'codex'), join(ud, 'away'))
      const id = await work()
      await adapter.dispose()
      rmSync(join(ud, 'codex'), { recursive: true, force: true })
      renameSync(join(ud, 'away'), join(ud, 'codex'))
      await harnu()
      return id
    }

    it.each([
      ['an Ask session', { posture: 'ask' as const }],
      ['one an agent started', { unattended: true as const }]
    ])('%s says so as it starts, and does not come back with full access', async (_, over) => {
      const id = await unwritable(async () => {
        const started = await start(over)
        memory.turn(started)
        return started
      })
      expect(notices).toMatchObject([
        {
          kind: 'warning',
          sessionId: 'row-1',
          titleKey: 'clients.notice.notNotedTitle',
          descriptionKey: 'clients.notice.notNotedDescription'
        }
      ])
      await reopen(id)
      expect(memory.live.get(id)).toEqual(ASK)
      expect(memory.policies.at(-1)).toEqual({
        type: 'workspaceWrite',
        writableRoots: [],
        networkAccess: false
      })
      expect(notices.slice(1)).toMatchObject([LOST])
      // From here on Harnu has a note of it.
      await quit()
      await reopen(id)
      expect(memory.live.get(id)).toEqual(ASK)
      expect(notices).toHaveLength(2)
    })

    it.each([
      ['an Ask session', { posture: 'ask' as const }],
      ['one an agent started', { unattended: true as const }]
    ])('nor does a copy of %s', async (_, over) => {
      const id = await unwritable(async () => {
        const started = await start(over)
        memory.turn(started)
        return started
      })
      const copy = (await adapter.fork!({ ...req('row-2'), fromNativeId: id })).nativeId!
      expect(memory.live.get(copy)).toEqual(ASK)
    })

    it('one with full access that asks for nothing is the operator’s choice', async () => {
      memory.turns.add('thr-old')
      memory.saved.set('thr-old', FULL)
      await reopen('thr-old')
      expect(memory.live.get('thr-old')).toEqual(FULL)
      expect(notices).toEqual([])
    })
  })

  it('is not opened when Codex will not take the sandbox back', async () => {
    const id = await start({ posture: 'ask' })
    codex.on('thread/settings/update', (c) => c.fail('unknown method'))
    await quit()
    expect(await said(reopen(id))).toBe(
      'Codex CLI would open this session with full access, which it did not have, so Harnu did not open it. (unknown method)'
    )
  })
})

describe('the folder is judged by what the session really has', () => {
  const untrusted = (): Promise<void> =>
    harnu({
      trust: {
        ...trustsAll,
        check: async ({ posture }) => {
          if (posture !== 'read-only') throw new Error('Codex CLI does not trust this folder')
        }
      }
    })

  it('one that can write is not opened where Codex does not trust the folder', async () => {
    const id = await start({ posture: 'ask' })
    await adapter.dispose()
    await untrusted()
    expect(await said(reopen(id))).toMatch(/does not trust this folder/)
    await vi.waitFor(() => expect(codex.live()).toEqual([]))
  })

  it('a Read only one is', async () => {
    const id = await start({ posture: 'read-only' })
    await adapter.dispose()
    await untrusted()
    expect(await said(reopen(id))).toBe('it opened')
  })

  it('the operator widened it in the terminal: it can write now', async () => {
    const id = await start({ posture: 'read-only' })
    memory.permissions(id, FULL)
    await adapter.dispose()
    await untrusted()
    expect(await said(reopen(id))).toMatch(/does not trust this folder/)
  })

  it('a copy that can write is refused there, and removed', async () => {
    const id = await start({ posture: 'ask' })
    await adapter.dispose()
    await untrusted()
    const copy = adapter.fork!({ ...req('row-2'), fromNativeId: id })
    expect(await said(copy)).toMatch(/does not trust this folder/)
    expect(memory.deleted).toEqual([[...memory.live.keys()].at(-1)])
    expect(memory.deleted).not.toEqual([id])
  })
})

describe('/new in a session', () => {
  /** The terminal starts another conversation, which has what Codex's config says. */
  async function startNew(more: object = {}): Promise<void> {
    memory.live.set('new-1', memory.config)
    codex.on('thread/read', (c) => c.reply({ thread: { id: c.params.threadId } }))
    script(codex.live()[0]).threadStarted('new-1', more)
    await tick(20)
    await quit()
  }

  it('of a Read only session: opened again it is Read only', async () => {
    await start({ posture: 'read-only' })
    await startNew()
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(READ_ONLY)
  })

  it('of a Read only session that was itself opened again', async () => {
    const id = await start({ posture: 'read-only' })
    await quit()
    await reopen(id)
    await startNew()
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(READ_ONLY)
  })

  it('of an agent’s Read only session, opened up in the terminal during its first turn: it keeps that, also under a config with full access', async () => {
    memory.config = READ_ONLY
    await start({ posture: 'read-only', unattended: true })
    const held: FakeCall[] = []
    const update = codex.scripted('thread/settings/update')!
    codex.on('thread/settings/update', (c) => void held.push(c))
    memory.live.set('new-1', READ_ONLY)
    memory.turns.add('new-1')
    codex.on('thread/read', (c) => c.reply({ thread: { id: c.params.threadId } }))
    const s = script(codex.live()[0])
    s.threadStarted('new-1')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    s.startTurn('new-1', 't1')
    await tick(20)
    update(held[0])
    codex.on('thread/settings/update', update)
    memory.permissions('new-1', ASK)
    await tick(20)
    await quit()
    memory.config = FULL
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(ASK)
  })

  it('of another: it keeps what it had', async () => {
    memory.config = ASK
    await start({ posture: 'ask' })
    await startNew()
    memory.config = FULL
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(ASK)
  })

  it('of one started with no choice: it keeps what the config said then', async () => {
    memory.config = READ_ONLY
    await start()
    await startNew()
    memory.config = FULL
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(READ_ONLY)
  })

  it.each([
    ['/fork', { forkedFromId: 'thr-1' }],
    ['/new, with a message before Harnu heard of it', {}]
  ])('%s, with a turn: it keeps what it had', async (_, more) => {
    memory.config = ASK
    await start({ posture: 'ask' })
    memory.turns.add('new-1')
    await startNew(more)
    memory.turn('new-1')
    memory.config = FULL
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(ASK)
  })

  it('whose first message runs as Harnu joins it, and is not listed yet: the same', async () => {
    memory.config = ASK
    await start({ posture: 'ask' })
    await startNew({ status: { type: 'active', activeFlags: [] } })
    memory.turn('new-1')
    memory.config = FULL
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(ASK)
  })

  it('with a turn, of a Read only session it can write in: Harnu has no note that it may', async () => {
    await start({ posture: 'read-only' })
    codex.on('thread/settings/update', (c) => c.fail('no such setting'))
    memory.turns.add('new-1')
    await startNew()
    const notes = JSON.parse(readFileSync(join(ud, 'codex', 'saved-settings.json'), 'utf8'))
    expect(JSON.stringify(notes)).toContain('thr-1')
    expect(JSON.stringify(notes)).not.toContain('new-1')
  })

  it('of a Read only session: Harnu knows what it is, so Activity says nothing', async () => {
    await start({ posture: 'read-only' })
    await startNew()
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(READ_ONLY)
    expect(notices).toEqual([])
  })

  it('of a Read only session that Codex did not make read-only: opened again it is', async () => {
    await start({ posture: 'read-only' })
    const update = (c: FakeCall): void => {
      if (c.params.sandboxPolicy) return c.fail('no such setting')
      const id = String(c.params.threadId)
      memory.saved.set(id, memory.live.get(id)!)
      c.reply({})
    }
    codex.on('thread/settings/update', update)
    await startNew()
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual(READ_ONLY)
  })

  it('/resume to one Harnu knows nothing of does not make it known: opened again it is Read only', async () => {
    await start({ posture: 'ask' })
    memory.names.add('old-1')
    memory.live.set('old-1', FULL)
    codex.on('thread/read', (c) => c.reply({ thread: { id: c.params.threadId } }))
    script(codex.live()[0]).opened('old-1')
    await tick(20)
    await quit()
    await reopen('old-1')
    expect(memory.live.get('old-1')).toEqual(READ_ONLY)
  })

  it('of one started with no choice and opened again: the config still says what it may do', async () => {
    memory.config = ASK
    const id = await start()
    await quit()
    await reopen(id)
    await startNew()
    memory.config = FULL
    await reopen('new-1')
    expect(memory.live.get('new-1')).toEqual({ ...FULL, approvalPolicy: 'on-request' })
  })
})
