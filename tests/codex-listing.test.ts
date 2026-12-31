/**
 * T545 F5, task 4.1: the past sessions of Codex CLI. They are read over a running session's server when
 * there is one. With none, a server is started for the question and let go of, and its answer stands for
 * ten minutes. No Codex is started here (`tests/fakes/codex-server.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { createCodexListing, type CodexAsk } from '../src/main/providers/codex/listing'
import { codexHarness, launchReq, tick, type CodexHarness } from './helpers/codex-harness'
import type { FakeCall } from './fakes/codex-server'

vi.mock('electron', () => ({
  app: { getPath: () => '/ud', getVersion: () => '0.0.0-test' },
  ipcMain: { handle: () => {}, on: () => {} }
}))

const CWD = '/work/example-web'
const MINUTE = 60_000

const thread = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  cwd: CWD,
  name: null,
  preview: 'fix the login page',
  updatedAt: 1_798_633_668,
  gitInfo: { branch: 'main', sha: 'abc', originUrl: null },
  source: 'vscode',
  status: { type: 'notLoaded' },
  ephemeral: false,
  ...over
})

let h: CodexHarness
let lists: FakeCall[]
let threads: Array<Record<string, unknown>>

const ids = (r: { sessions: Array<{ nativeId: string }> }): string[] =>
  r.sessions.map((s) => s.nativeId)
const list = (
  over: { limit?: number; fresh?: boolean } = {}
): ReturnType<NonNullable<CodexHarness['adapter']['listSessions']>> =>
  h.adapter.listSessions!({ limit: 1000, ...over })

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_798_700_000_000 })
  h = await codexHarness()
  lists = []
  threads = [thread('t1')]
  h.codex.on('thread/list', (c) => {
    lists.push(c)
    c.reply({ data: threads, nextCursor: null })
  })
})
afterEach(async () => {
  await h.adapter.dispose()
  vi.useRealTimers()
})

describe('what a listed Codex session says', () => {
  it('asks for every session a person started, whatever model provider it used', async () => {
    await list()
    expect(lists[0].params).toMatchObject({
      sourceKinds: ['cli', 'vscode', 'appServer'],
      modelProviders: [],
      sortKey: 'updated_at'
    })
  })

  it('has its id, folder, branch and time, and its name or else its first prompt', async () => {
    threads = [
      thread('named', { name: 'Login page' }),
      thread('plain'),
      thread('long', { preview: `\n\n  ${'x'.repeat(300)}\nsecond line`, gitInfo: null })
    ]
    const { sessions } = await list()
    expect(sessions[0]).toEqual({
      nativeId: 'named',
      cwd: CWD,
      title: 'Login page',
      branch: 'main',
      modifiedAt: 1_798_633_668_000,
      resumable: true
    })
    expect(sessions[1].title).toBe('fix the login page')
    expect(sessions[2].title).toMatch(/^x+$/)
    expect(sessions[2].title!.length).toBeLessThanOrEqual(120)
    expect(sessions[2]).not.toHaveProperty('branch')
  })

  it('skips an entry it cannot read, and one that is on no disk', async () => {
    threads = [thread('gone', { ephemeral: true }), { id: 'no-folder' }, { cwd: CWD }, thread('t1')]
    expect(ids(await list())).toEqual(['t1'])
  })

  it('reads page after page up to the limit it was given', async () => {
    h.codex.on('thread/list', (c) => {
      lists.push(c)
      const at = Number(c.params.cursor ?? 0)
      c.reply({ data: [thread(`p${at}a`), thread(`p${at}b`)], nextCursor: String(at + 1) })
    })
    expect(ids(await list({ limit: 5 }))).toEqual(['p0a', 'p0b', 'p1a', 'p1b', 'p2a'])
    expect(lists).toHaveLength(3)
  })

  it('stops at a cursor that does not move', async () => {
    h.codex.on('thread/list', (c) => {
      lists.push(c)
      c.reply({ data: [thread(`t${lists.length}`)], nextCursor: 'same' })
    })
    await list({ limit: 50 })
    expect(lists.length).toBeLessThanOrEqual(2)
  })

  it('throws on an answer that is no list, so nobody reads it as "no sessions"', async () => {
    h.codex.on('thread/list', (c) => c.reply({}))
    await expect(list()).rejects.toThrow()
  })
})

describe('with no Codex session running', () => {
  it('starts one server for the question and lets go of it', async () => {
    expect(ids(await list())).toEqual(['t1'])
    expect(h.codex.started).toHaveLength(1)
    expect(h.codex.live()).toEqual([])
    expect(h.codex.exitListeners()).toBe(0)
  })

  it('answers from its last result for ten minutes, then asks again', async () => {
    await list()
    threads = [thread('t2')]
    vi.setSystemTime(Date.now() + 10 * MINUTE - 1)
    expect(ids(await list())).toEqual(['t1'])
    expect(h.codex.started).toHaveLength(1)
    vi.setSystemTime(Date.now() + 1)
    expect(ids(await list())).toEqual(['t2'])
    expect(h.codex.started).toHaveLength(2)
  })

  it('a clock set back does not keep the old result', async () => {
    await list()
    threads = [thread('t2')]
    vi.setSystemTime(Date.now() - 60 * MINUTE)
    expect(ids(await list())).toEqual(['t2'])
  })

  it('asks again at once when it is told to (Rescan, a new session)', async () => {
    await list()
    threads = [thread('t2')]
    expect(ids(await list({ fresh: true }))).toEqual(['t2'])
  })

  it('a longer list than the last one is asked for', async () => {
    threads = [thread('t1'), thread('t2')]
    expect(ids(await list({ limit: 1 }))).toEqual(['t1'])
    expect(ids(await list({ limit: 1000 }))).toEqual(['t1', 't2'])
  })

  it('a failed question is thrown, not remembered, and leaves no server', async () => {
    h.codex.refuseServer = new Error('no server')
    await expect(list()).rejects.toThrow()
    h.codex.on('thread/list', (c) => c.fail('broken'))
    await expect(list()).rejects.toThrow()
    expect(h.codex.live()).toEqual([])
    h.codex.on('thread/list', (c) => c.reply({ data: threads, nextCursor: null }))
    expect(ids(await list())).toEqual(['t1'])
  })

  it('a Codex that keeps failing is not started every time the host asks', async () => {
    h.codex.on('thread/list', (c) => c.fail('broken'))
    for (let i = 0; i < 3; i++) await expect(list()).rejects.toThrow()
    await expect(list()).rejects.toThrow()
    expect(h.codex.started).toHaveLength(3)
    await expect(list({ fresh: true })).rejects.toThrow()
    expect(h.codex.started).toHaveLength(4)
    h.codex.on('thread/list', (c) => c.reply({ data: threads, nextCursor: null }))
    vi.setSystemTime(Date.now() + 10 * MINUTE)
    expect(ids(await list())).toEqual(['t1'])
  })

  it('two questions at once never share or lose a server', async () => {
    const both = await Promise.all([
      list({ fresh: true }),
      h.adapter.sessionExists!({ nativeId: 't1' })
    ])
    expect(ids(both[0])).toEqual(['t1'])
    await tick()
    expect(h.codex.live()).toEqual([])
  })

  it('of two questions the second waits for the server of the first to be gone', async () => {
    const held: FakeCall[] = []
    h.codex.on('thread/list', (c) => void held.push(c))
    h.codex.on('thread/read', (c) => c.reply({ thread: {} }))
    const first = list({ fresh: true })
    await vi.waitFor(() => expect(held).toHaveLength(1))
    const second = h.adapter.sessionExists!({ nativeId: 't1' })
    await tick(30)
    expect(h.codex.started).toHaveLength(1)
    held[0].reply({ data: threads, nextCursor: null })
    expect(ids(await first)).toEqual(['t1'])
    expect(await second).toBe(true)
    expect(h.codex.started).toHaveLength(2)
  })

  it('a shutdown ends a question that runs, however long Codex may take', async () => {
    const slow = await codexHarness({ requestTimeoutMs: 60_000 })
    const held: FakeCall[] = []
    slow.codex.on('thread/list', (c) => void held.push(c))
    const pending = slow.adapter.listSessions!({ limit: 10 })
    pending.catch(() => {})
    await vi.waitFor(() => expect(held).toHaveLength(1))
    const stopped = slow.adapter.dispose().then(() => 'stopped')
    expect(await Promise.race([stopped, tick(2000).then(() => 'still waiting')])).toBe('stopped')
    await expect(pending).rejects.toThrow()
    expect(slow.codex.live()).toEqual([])
  })

  it('an answer that was on its way when the list was forgotten is not kept', async () => {
    const answers: Array<(rows: unknown[]) => void> = []
    const ask = (() =>
      new Promise((done) =>
        answers.push((data) => done({ data, nextCursor: null }))
      )) as unknown as CodexAsk
    const listing = createCodexListing({ running: () => undefined, borrow: (use) => use(ask) })
    const asked = listing.list({ limit: 10 })
    listing.forget() // a session closed meanwhile
    answers[0]([thread('t1')])
    await asked
    const next = listing.list({ limit: 10 })
    expect(answers).toHaveLength(2)
    answers[1]([thread('t2'), thread('t1')])
    expect((await next).map((s) => s.nativeId)).toEqual(['t2', 't1'])
  })

  it('a shutdown while it asks leaves no server', async () => {
    let asked = (): void => {}
    const reached = new Promise<void>((r) => (asked = r))
    h.codex.on('thread/list', () => asked())
    const pending = list()
    pending.catch(() => {})
    await reached
    await h.adapter.dispose()
    await expect(pending).rejects.toThrow()
    expect(h.codex.live()).toEqual([])
    await expect(list()).rejects.toThrow()
  })
})

describe('with a Codex session running', () => {
  it('asks that session’s server every time and starts none', async () => {
    await h.adapter.launch(launchReq('row-a', CWD))
    await list()
    threads = [thread('t2')]
    expect(ids(await list())).toEqual(['t2'])
    expect(h.codex.started).toHaveLength(1)
    expect(lists.every((c) => c.server === h.codex.started[0])).toBe(true)
  })

  it('asks it also when a result from before the session ran still stands', async () => {
    // The host can ask while a session starts: a server is borrowed then, and its answer is kept.
    let running = false
    const asked: string[] = []
    const answers = (who: string): CodexAsk =>
      (async () => {
        asked.push(who)
        return { data: [thread(who)], nextCursor: null }
      }) as CodexAsk
    const listing = createCodexListing({
      running: () => (running ? answers('the running one') : undefined),
      borrow: (use) => use(answers('a borrowed one'))
    })
    await listing.list({ limit: 10 })
    running = true
    expect((await listing.list({ limit: 10 })).map((s) => s.nativeId)).toEqual(['the running one'])
    expect(asked).toEqual(['a borrowed one', 'the running one'])
  })

  it('uses another session when one lost its server', async () => {
    await h.adapter.launch(launchReq('row-a', CWD))
    await h.adapter.launch(launchReq('row-b', CWD))
    h.codex.crash(h.codex.started[0])
    expect(ids(await list())).toEqual(['t1'])
    expect(lists[0].server).toBe(h.codex.started[1])
  })

  it('asks once more after the last session closed: what it did since is not in the old result', async () => {
    await list()
    await h.adapter.launch(launchReq('row-a', CWD))
    await h.adapter.release({ harnuSessionId: 'row-a' as never }, 'stop')
    threads = [thread('thr-1'), thread('t1')]
    expect(ids(await list())).toEqual(['thr-1', 't1'])
    const started = h.codex.started.length
    await list()
    expect(h.codex.started).toHaveLength(started)
  })

  it('forgets, when it closes, a result that was asked for while it started', async () => {
    // Its server cannot be asked yet, so the host's question borrows one, and that answer is kept.
    let answer = (): void => {}
    h.codex.on('thread/start', (c) => {
      answer = () => c.reply(h.codex.threadAnswer('thr-1'))
    })
    const launched = h.adapter.launch(launchReq('row-a', CWD))
    await vi.waitFor(() => expect(h.codex.started[0]?.methods()).toContain('thread/start'))
    expect(ids(await list())).toEqual(['t1'])
    expect(lists[0].server).not.toBe(h.codex.started[0])
    answer()
    await launched
    await h.adapter.release({ harnuSessionId: 'row-a' as never }, 'stop')
    threads = [thread('thr-1'), thread('t1')]
    expect(ids(await list())).toEqual(['thr-1', 't1'])
  })
})

describe('whether a session exists', () => {
  const exists = (id: string): Promise<boolean | 'unknown'> =>
    h.adapter.sessionExists!({ nativeId: id })

  it('is what Codex says', async () => {
    h.codex.on('thread/read', (c) =>
      c.params.threadId === 't1'
        ? c.reply({ thread: thread('t1') })
        : c.fail(`thread not loaded: ${String(c.params.threadId)}`, -32600)
    )
    expect(await exists('t1')).toBe(true)
    expect(await exists('t9')).toBe(false)
    expect(h.codex.live()).toEqual([])
  })

  it('is unknown, never false, when nobody could say', async () => {
    h.codex.on('thread/read', (c) => c.fail('internal error', -32603))
    expect(await exists('t1')).toBe('unknown')
    h.codex.on('thread/read', () => {})
    expect(await exists('t1')).toBe('unknown')
    h.codex.refuseServer = new Error('no server')
    expect(await exists('t1')).toBe('unknown')
    await h.adapter.dispose()
    expect(await exists('t1')).toBe('unknown')
  })

  it('is unknown for a reference that names no Codex session', async () => {
    expect(await h.adapter.sessionExists!({ harnuSessionId: 'row' as never })).toBe('unknown')
  })
})

it('the manifest says that Harnu lists the sessions started outside it', () => {
  expect(CODEX_MANIFEST_DEFAULTS.externalSessions).toBe('all')
})

it('a listing writes nothing about any session, and logs none of what it read', async () => {
  threads = [thread('t1', { name: 'secret plan', preview: 'secret plan' })]
  await list()
  expect(h.events).toEqual([])
  expect(h.logged.join('\n')).not.toContain('secret plan')
})
