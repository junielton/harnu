/**
 * Automations P5 stp-16 — R-12 in the GitHub sources: a notification is only a hint, one read through
 * the shared reader confirms it, an unconfirmed hint waits in its own list (on disk, beside the
 * cursor) and is retried, and is dropped alone after 24 hours. The stp-16 criteria end to end, through
 * the engine's `plan()`:
 *
 *  - ac-1 a re-request with no new commit starts a new run;
 *  - ac-2 a bot comment after a teammate's reply keeps the reply;
 *  - ac-3 a failed confirm read loses no review request.
 */
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { plan } from '../../src/main/automations/engine-core'
import type { AutomationEvent } from '../../src/main/automations/events-core'
import { HINT_MAX_AGE_MS, type Hint } from '../../src/main/automations/github-confirm-core'
import type { GithubState } from '../../src/main/automations/github-cursor-file'
import type { ReaderEvent, ReaderDemand, RestPage } from '../../src/main/automations/github-reader'
import type { ReaderPr } from '../../src/main/automations/github-reader-core'
import { createGithubSources, type GithubSources } from '../../src/main/automations/github-sources'
import type { StoredAutomation } from '../../src/main/automations/store'
import type { Condition, Trigger } from '../../src/main/automations/types'

const MAIN = '/work/org/repo'
const SHA_A = '4be1c02' + 'a'.repeat(33)
const C0 = '2026-12-13T10:00:00.000Z'
const C1 = '2026-12-13T10:10:00.000Z'
const C2 = '2026-12-13T10:20:00.000Z'
const EVENTS = 'repos/org/repo/issues/418/events?per_page=100'
const INLINE = `repos/org/repo/pulls/418/comments?since=${encodeURIComponent(C0)}&per_page=100`
const ISSUE = `repos/org/repo/issues/418/comments?since=${encodeURIComponent(C0)}&per_page=100`
const REVIEWS = 'repos/org/repo/pulls/418/reviews?per_page=100'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0))
}

const ok = (body: unknown[]): RestPage => ({
  status: 'ok',
  headers: {},
  body: JSON.stringify(body)
})
const FAILED: RestPage = { status: 'failed', headers: {}, body: '' }

function fakeReader() {
  let listener: ((e: ReaderEvent) => void) | null = null
  const pages: Record<string, RestPage> = {}
  const asked: string[] = []
  const demands: ReaderDemand[] = []
  return {
    pages,
    asked,
    demands,
    setDemand: (d: ReaderDemand) => void demands.push(d),
    setNotificationCursor: () => undefined,
    onRead(fn: (e: ReaderEvent) => void) {
      listener = fn
      return () => {
        listener = null
      }
    },
    stop: () => undefined,
    rest: async (p: string): Promise<RestPage> => {
      asked.push(p)
      return pages[p] ?? FAILED
    },
    teams: async () => ({ status: 'ok' as const, teams: new Set<string>() }),
    push: (e: ReaderEvent) => listener?.(e)
  }
}

let reader: ReturnType<typeof fakeReader>
let emitted: AutomationEvent[]
let disk: GithubState
let writes: GithubState[]
let logs: string[]
let now: number
let sources: GithubSources

function make(): GithubSources {
  return createGithubSources({
    reader,
    emit: async (ev) => {
      emitted.push(ev)
      return true
    },
    now: () => now,
    mainCheckout: (f) => f,
    repoName: async () => 'org/repo',
    viewer: () => 'me-dev',
    loadState: async () => ({ cursor: disk.cursor, hints: [...disk.hints] }),
    saveState: async (s) => {
      disk = { cursor: s.cursor, hints: [...s.hints] }
      writes.push(disk)
    },
    log: (line) => logs.push(line)
  })
}

beforeEach(() => {
  reader = fakeReader()
  emitted = []
  disk = { cursor: C0, hints: [] }
  writes = []
  logs = []
  now = Date.parse(C1)
  sources = make()
})

const live = (triggers: Trigger[]) =>
  [{ enabled: true, triggers, folders: [MAIN], perFolder: {} }] as never

const pr = (over: Record<string, unknown> = {}): ReaderPr => ({
  number: 418,
  state: 'OPEN',
  headRefOid: SHA_A,
  author: { login: 'me-dev' },
  statusCheckRollup: [],
  latestReviews: [],
  ...over
})

/** The PR read the sources take the head sha and the author from. */
function prsRead(at: number, p: ReaderPr = pr()): void {
  reader.push({
    kind: 'prs',
    repo: resolve(MAIN),
    read: { status: 'ok', current: { prs: [p], at }, previous: null }
  })
}

function notify(reason: string, since: string, cursor: string, status = 'ok'): void {
  reader.push({
    kind: 'notifications',
    read: {
      status,
      since,
      cursor,
      items:
        status === 'ok'
          ? [
              {
                id: '9',
                repo: 'org/repo',
                reason,
                updatedAt: cursor,
                subjectType: 'PullRequest',
                number: 418
              }
            ]
          : []
    }
  } as ReaderEvent)
}

const request = (id: number, at: string, by = 'team-mate'): unknown => ({
  id,
  event: 'review_requested',
  created_at: at,
  review_requester: { login: by },
  requested_reviewer: { login: 'me-dev' }
})

async function boot(triggers: Trigger[]): Promise<void> {
  await sources.start()
  await sources.reconcile(live(triggers))
  prsRead(1)
}

describe('R-12: a notification is only a hint', () => {
  it('a confirmed request emits with its event id, the requester and the PR author', async () => {
    await boot([{ kind: 'pr', on: 'review-requested' }])
    reader.pages[EVENTS] = ok([request(39195909878, '2026-12-13T10:05:00Z')])
    notify('review_requested', C0, C1)
    await flush()
    expect(emitted.map((e) => [e.key, e.line, e.facts.login, e.facts.author])).toEqual([
      [
        'pr:org/repo#418:review-requested:39195909878',
        'Trigger: review requested · org/repo#418 · 4be1c02',
        'team-mate',
        'me-dev'
      ]
    ])
    expect(disk).toEqual({ cursor: C1, hints: [] })
  })

  it('makes no read for an `on` no live automation listens to', async () => {
    await boot([{ kind: 'pr', on: 'reply' }])
    notify('review_requested', C0, C1)
    await flush()
    expect(reader.asked).toEqual([])
    expect(emitted).toEqual([])
    expect(disk).toEqual({ cursor: C1, hints: [] })
  })

  it('a hint that confirms nothing new emits nothing and is done', async () => {
    await boot([{ kind: 'pr', on: 'review-requested' }])
    reader.pages[EVENTS] = ok([request(1, '2026-12-13T09:00:00Z')])
    notify('review_requested', C0, C1)
    await flush()
    expect(emitted).toEqual([])
    expect(disk.hints).toEqual([])
  })

  it('waits for the viewer`s login before confirming anything', async () => {
    sources = createGithubSources({
      reader,
      emit: async (ev) => {
        emitted.push(ev)
        return true
      },
      now: () => now,
      mainCheckout: (f) => f,
      repoName: async () => 'org/repo',
      viewer: () => null,
      loadState: async () => disk,
      saveState: async (s) => {
        disk = { cursor: s.cursor, hints: [...s.hints] }
      },
      log: () => undefined
    })
    await boot([{ kind: 'pr', on: 'review-requested' }])
    notify('review_requested', C0, C1)
    await flush()
    expect(reader.asked).toEqual([])
    expect(disk.hints).toHaveLength(1)
  })
})

describe('a hint waits for the PR it names to be read', () => {
  it('holds a confirmed hint whose PR the source has not read yet, then emits with its author', async () => {
    await sources.start()
    await sources.reconcile(live([{ kind: 'pr', on: 'review-requested' }]))
    prsRead(1, pr({ number: 417 })) // the baseline has no #418 yet
    reader.pages[EVENTS] = ok([request(77, '2026-12-13T10:05:00Z')])
    notify('review_requested', C0, C1)
    await flush()
    expect(emitted).toEqual([])
    expect(disk.hints).toHaveLength(1)

    prsRead(2, pr()) // #418 is read (its opened event is S-4's to match, not this test's)
    await flush()
    notify('review_requested', C1, C1, 'unchanged')
    await flush()
    const requests = emitted.filter((e) => e.on === 'review-requested')
    expect(requests.map((e) => [e.key, e.facts.author])).toEqual([
      ['pr:org/repo#418:review-requested:77', 'me-dev']
    ])
    expect(disk.hints).toEqual([])
  })
})

describe('ac-3: a failed confirm read loses no review request', () => {
  it('holds the hint on disk with the cursor, retries it over the same window, then emits', async () => {
    await boot([{ kind: 'pr', on: 'review-requested' }])
    notify('review_requested', C0, C1) // the events read fails: no page recorded
    await flush()
    expect(emitted).toEqual([])
    const held: Hint = {
      repo: 'org/repo',
      number: 418,
      on: 'review-requested',
      since: C0,
      arrivedAt: Date.parse(C1)
    }
    // The cursor moved on, and the hint went to disk in the same write.
    expect(disk).toEqual({ cursor: C1, hints: [held] })

    // The next beat is a 304: the hint is retried anyway, over its own window (C0).
    reader.pages[EVENTS] = ok([request(77, '2026-12-13T10:05:00Z')])
    notify('review_requested', C1, C1, 'unchanged')
    await flush()
    expect(emitted.map((e) => e.key)).toEqual(['pr:org/repo#418:review-requested:77'])
    expect(disk).toEqual({ cursor: C1, hints: [] })
  })

  it('a restart in between restores the held hint from disk', async () => {
    await boot([{ kind: 'pr', on: 'review-requested' }])
    notify('review_requested', C0, C1)
    await flush()
    sources.dispose()

    reader = fakeReader()
    sources = make()
    await boot([{ kind: 'pr', on: 'review-requested' }])
    reader.pages[EVENTS] = ok([request(77, '2026-12-13T10:05:00Z')])
    notify('review_requested', C1, C2, 'ok')
    await flush()
    expect(emitted.map((e) => e.key)).toEqual(['pr:org/repo#418:review-requested:77'])
    expect(disk).toEqual({ cursor: C2, hints: [] })
  })

  it('an event the engine did not keep keeps its hint', async () => {
    sources = createGithubSources({
      reader,
      emit: async () => false,
      now: () => now,
      mainCheckout: (f) => f,
      repoName: async () => 'org/repo',
      viewer: () => 'me-dev',
      loadState: async () => disk,
      saveState: async (s) => {
        disk = { cursor: s.cursor, hints: [...s.hints] }
      },
      log: () => undefined
    })
    await boot([{ kind: 'pr', on: 'review-requested' }])
    reader.pages[EVENTS] = ok([request(77, '2026-12-13T10:05:00Z')])
    notify('review_requested', C0, C1)
    await flush()
    expect(disk.hints).toHaveLength(1)
  })

  it('is dropped alone, with one log line, 24 hours after it arrived', async () => {
    await boot([{ kind: 'pr', on: 'review-requested' }])
    notify('review_requested', C0, C1)
    await flush()
    now += HINT_MAX_AGE_MS
    notify('review_requested', C1, C1, 'unchanged')
    await flush()
    expect(disk.hints).toHaveLength(1)
    expect(logs).toEqual([])
    now += 1
    notify('review_requested', C1, C1, 'unchanged')
    await flush()
    expect(disk.hints).toEqual([])
    expect(emitted).toEqual([])
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('org/repo#418')
  })

  it('a hint nobody listens to any more is dropped without a read', async () => {
    await boot([{ kind: 'pr', on: 'review-requested' }])
    notify('review_requested', C0, C1)
    await flush()
    await sources.reconcile(live([{ kind: 'pr', on: 'reply' }]))
    reader.asked.length = 0
    notify('comment', C1, C1, 'unchanged')
    await flush()
    expect(reader.asked).toEqual([])
    expect(disk.hints).toEqual([])
  })
})

// ---- through the engine ------------------------------------------------------------------------

function automation(conditions: Condition[], on: 'review-requested' | 'reply'): StoredAutomation {
  return {
    id: 'a1',
    name: 'review',
    enabled: true,
    subject: 'prs',
    origin: { by: 'operator' },
    triggers: [{ kind: 'pr', on }],
    conditions,
    do: { kind: 'prompt', prompt: 'review it' },
    folders: [MAIN],
    mode: 'act',
    model: 'haiku',
    effort: 'low',
    timeoutSeconds: 300,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'silent',
    perFolder: {}
  } as StoredAutomation
}

/** One engine look over `events`; answers the project's new state and the skips. */
function look(a: StoredAutomation, events: AutomationEvent[], at: number) {
  const p = plan([a], { reason: 'event', missing: new Set(), lookedAt: at, events }, at, 'UTC', [])
  return { state: p.update.find((u) => u.folder === MAIN)?.state, skip: p.skip }
}

describe('ac-1: a re-request with no new commit starts a new run', () => {
  it('two requests on the same head are two keys, and the engine admits the second', async () => {
    await boot([{ kind: 'pr', on: 'review-requested' }])
    reader.pages[EVENTS] = ok([request(100, '2026-12-13T10:05:00Z')])
    notify('review_requested', C0, C1)
    await flush()
    // The same head sha, a second request after the first run was done.
    reader.pages[EVENTS] = ok([
      request(100, '2026-12-13T10:05:00Z'),
      request(200, '2026-12-13T10:15:00Z')
    ])
    now = Date.parse(C2)
    notify('review_requested', C1, C2)
    await flush()
    const keys = emitted.map((e) => e.key)
    expect(keys).toEqual([
      'pr:org/repo#418:review-requested:100',
      'pr:org/repo#418:review-requested:200'
    ])
    expect(emitted[0].line).toBe(emitted[1].line)

    // The first run started: its key is seen. The re-request still queues a run.
    // A Make changes automation on a PR trigger needs a `people` condition (R-10): without one the
    // engine drops the event before admitting it, with no skip and no state, so name the requester.
    const requester = String(emitted[1].facts.login)
    const a = automation([{ kind: 'people', logins: [requester] }], 'review-requested')
    a.perFolder[MAIN] = { failureStreak: 0, seenKeys: [{ key: keys[0], at: Date.parse(C1) }] }
    const { state, skip } = look(a, [emitted[0], emitted[1]], Date.parse(C2))
    expect(skip).toEqual([])
    expect(state).toBeDefined()
    expect(state?.queue?.map((q) => q.key)).toEqual([keys[1]])
  })
})

describe('ac-2: a bot comment after a teammate`s reply keeps the reply', () => {
  it('each reply is its own event; the bot`s fails `people` alone and the teammate`s queues', async () => {
    await boot([{ kind: 'pr', on: 'reply' }])
    reader.pages[INLINE] = ok([])
    reader.pages[ISSUE] = ok([
      { id: 21, user: { login: 'team-mate' }, created_at: '2026-12-13T10:03:00Z' },
      { id: 22, user: { login: 'review-bot[bot]' }, created_at: '2026-12-13T10:04:00Z' }
    ])
    reader.pages[REVIEWS] = ok([])
    notify('comment', C0, C1)
    await flush()
    expect(emitted.map((e) => [e.key, e.facts.login])).toEqual([
      ['pr:org/repo#418:reply:comment-21', 'team-mate'],
      ['pr:org/repo#418:reply:comment-22', 'review-bot[bot]']
    ])

    const a = automation([{ kind: 'people', logins: ['team-mate'] }], 'reply')
    const { state, skip } = look(a, emitted, Date.parse(C1))
    expect(state?.queue?.map((q) => [q.key, q.also])).toEqual([
      ['pr:org/repo#418:reply:comment-21', []]
    ])
    expect(state?.seenKeys.map((k) => k.key)).toEqual(['pr:org/repo#418:reply:comment-22'])
    expect(skip.map((s) => s.trigger?.key)).toEqual(['pr:org/repo#418:reply:comment-22'])
  })

  it('D-6: a teammate`s reply on a stranger`s PR starts nothing', async () => {
    await boot([{ kind: 'pr', on: 'reply' }])
    prsRead(2, pr({ author: { login: 'stranger' } }))
    reader.pages[INLINE] = ok([])
    reader.pages[ISSUE] = ok([
      { id: 21, user: { login: 'team-mate' }, created_at: '2026-12-13T10:03:00Z' }
    ])
    reader.pages[REVIEWS] = ok([])
    notify('comment', C0, C1)
    await flush()
    const a = automation([{ kind: 'people', logins: ['team-mate'] }], 'reply')
    const { state } = look(a, emitted, Date.parse(C1))
    expect(state?.queue ?? []).toEqual([])
  })
})
