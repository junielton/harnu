/**
 * Automations P5 S-1 — the shared GitHub reader (R-1): reads on recorded `gh` answers, single flight,
 * conditional notifications and issues, the budget gate, and polling on demand (AC-3, AC-10, AC-11).
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThrottleState } from '../../src/main/github-budget-core'
import type { GhRunOptions } from '../../src/main/gh-runner'
import {
  createGithubReader,
  type GithubReader,
  type ReaderEvent
} from '../../src/main/automations/github-reader'

const RECORDED_304 = readFileSync(
  join(__dirname, 'fixtures/github-reader/notifications-304.txt'),
  'utf8'
)
const REPO = '/work/org/repo'

type Call = { args: string[]; opts: GhRunOptions }
type Answer = { stdout: string } | { reject: Record<string, unknown> }

/** A `runGh` fake: answers from a function of the argv, and every call recorded. */
function fakeGh() {
  const calls: Call[] = []
  let answer: (args: string[]) => Answer = () => ({ stdout: '[]' })
  let gate: Promise<void> | null = null
  const runGh = async (args: readonly string[], opts: GhRunOptions) => {
    calls.push({ args: [...args], opts })
    if (gate) await gate
    const a = answer([...args])
    if ('reject' in a) throw Object.assign(new Error('gh failed'), a.reject)
    return { stdout: a.stdout, stderr: '' }
  }
  return {
    calls,
    runGh,
    answer: (fn: (args: string[]) => Answer) => (answer = fn),
    hold: () => {
      let release!: () => void
      gate = new Promise((r) => (release = r))
      return () => {
        gate = null
        release()
      }
    }
  }
}

const http200 = (body: unknown, extra = 'X-Poll-Interval: 60\nEtag: "e1"'): string =>
  `HTTP/2.0 200 OK\n${extra}\n\n${JSON.stringify(body)}`

const NEXT = 'Link: <https://api.github.com/x?page=9>; rel="next"'

/** The page an argv asks for (1 when it names none). */
const pageOf = (args: string[]): number =>
  Number(/[?&]page=(\d+)/.exec(args.at(-1) ?? '')?.[1] ?? 1)

/** `n` notification threads of org/repo, newest first, one second apart ending at `newest`. */
function threads(n: number, newest: number, idFrom = 0) {
  return Array.from({ length: n }, (_, i) => ({
    id: String(idFrom + i),
    reason: 'review_requested',
    updated_at: new Date(newest - i * 1000).toISOString(),
    subject: {
      url: `https://api.github.com/repos/org/repo/pulls/${idFrom + i}`,
      type: 'PullRequest'
    },
    repository: { full_name: 'org/repo' }
  }))
}

let gh: ReturnType<typeof fakeGh>
let budget: { throttle: ThrottleState; paused: boolean }
let reader: GithubReader

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-12T10:00:00.000Z'))
  gh = fakeGh()
  budget = { throttle: 'normal', paused: false }
  reader = makeReader()
})

function makeReader(): GithubReader {
  return createGithubReader({
    runGh: gh.runGh,
    now: () => Date.now(),
    throttle: () => budget.throttle,
    readsPaused: () => budget.paused,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
  })
}

afterEach(() => {
  reader.stop()
  vi.useRealTimers()
})

const prListCalls = (): Call[] => gh.calls.filter((c) => c.args[0] === 'pr')

describe('prs', () => {
  it('reads gh pr list through runGh as consumer automations, GraphQL', async () => {
    gh.answer(() => ({ stdout: '[{"number":418,"title":"x"}]' }))
    const r = await reader.prs(REPO)
    expect(r.status).toBe('ok')
    expect(r.current?.prs).toEqual([{ number: 418, title: 'x' }])
    expect(r.previous).toBeNull()
    const c = prListCalls()[0]
    expect(c.args.slice(0, 6)).toEqual(['pr', 'list', '--state', 'all', '--limit', '100'])
    expect(c.args[7]).toContain('latestReviews')
    expect(c.opts).toMatchObject({
      consumer: 'automations',
      resource: 'graphql',
      cwd: resolve(REPO)
    })
  })

  it('serves a read younger than maxAgeMs with no call, and keeps the previous read', async () => {
    gh.answer(() => ({ stdout: '[{"number":1}]' }))
    await reader.prs(REPO)
    vi.advanceTimersByTime(30_000)
    await reader.prs(REPO, { maxAgeMs: 60_000 })
    expect(prListCalls()).toHaveLength(1)
    gh.answer(() => ({ stdout: '[{"number":2}]' }))
    const r = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(prListCalls()).toHaveLength(2)
    expect(r.current?.prs).toEqual([{ number: 2 }])
    expect(r.previous?.prs).toEqual([{ number: 1 }])
  })

  it('shares one read in flight between callers (single flight per repo)', async () => {
    const release = gh.hold()
    const a = reader.prs(REPO, { maxAgeMs: 0 })
    const b = reader.prs(`${REPO}/`, { maxAgeMs: 0 })
    release()
    await Promise.all([a, b])
    expect(prListCalls()).toHaveLength(1)
  })

  it('returns the facts of a repo gh cannot read, never throws', async () => {
    gh.answer(() => ({ reject: { code: 'ENOENT' } }))
    expect((await reader.prs(REPO, { maxAgeMs: 0 })).status).toBe('missing')
    gh.answer(() => ({ reject: { code: 4, stderr: 'please run: gh auth login' } }))
    expect((await reader.prs(REPO, { maxAgeMs: 0 })).status).toBe('signed-out')
    gh.answer(() => ({
      reject: { code: 1, stderr: 'none of the git remotes point to a known GitHub host' }
    }))
    expect((await reader.prs(REPO, { maxAgeMs: 0 })).status).toBe('no-remote')
  })

  it('keeps the last read on a failure and on a rate limit, which reads as paused', async () => {
    gh.answer(() => ({ stdout: '[{"number":1}]' }))
    await reader.prs(REPO)
    gh.answer(() => ({ reject: { code: 1, stderr: 'gh: API rate limit exceeded (HTTP 403)' } }))
    const r = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(r.status).toBe('paused')
    expect(r.current?.prs).toEqual([{ number: 1 }])
    gh.answer(() => ({ reject: { code: 1, stderr: 'gh: HTTP 502' } }))
    const f = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(f.status).toBe('failed')
    expect(f.current?.prs).toEqual([{ number: 1 }])
  })

  it('makes no call while reads are paused and serves the last read', async () => {
    gh.answer(() => ({ stdout: '[{"number":1}]' }))
    await reader.prs(REPO)
    budget.paused = true
    const r = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(prListCalls()).toHaveLength(1)
    expect(r).toMatchObject({ status: 'paused', current: { prs: [{ number: 1 }] } })
  })
})

describe('notifications', () => {
  const thread = {
    id: '901',
    reason: 'review_requested',
    updated_at: '2026-12-12T10:01:00Z',
    subject: {
      title: 'x',
      url: 'https://api.github.com/repos/org/repo/pulls/418',
      type: 'PullRequest'
    },
    repository: { full_name: 'org/repo' }
  }
  const other = {
    ...thread,
    id: '902',
    updated_at: '2026-12-12T10:02:00Z',
    repository: { full_name: 'org/other' }
  }

  it('sets the cursor to now on the very first start and makes no call', async () => {
    const r = await reader.notifications()
    expect(r).toEqual({ status: 'ok', items: [], cursor: '2026-12-12T10:00:00.000Z' })
    expect(gh.calls).toHaveLength(0)
  })

  it('reads since the cursor, filters to live repos, advances the cursor, then asks with the ETag', async () => {
    reader.setNotificationCursor('2026-12-12T09:00:00.000Z')
    reader.setDemand({ prRepos: [], issueRepos: [], notificationRepos: ['org/repo'] })
    gh.answer(() => ({ stdout: http200([thread, other]) }))
    const r = await reader.notifications()
    expect(r.status).toBe('ok')
    expect(r.items.map((n) => n.id)).toEqual(['901'])
    expect(r.cursor).toBe('2026-12-12T10:02:00.000Z')
    expect(gh.calls[0].args).toEqual([
      'api',
      '-i',
      'notifications?all=true&participating=true&per_page=100&since=2026-12-12T09%3A00%3A00.000Z'
    ])
    expect(gh.calls[0].opts).toMatchObject({ consumer: 'automations', resource: 'rest' })

    // Same cursor, so the next read is conditional; gh exits 1 on the 304 (recorded).
    vi.advanceTimersByTime(60_000)
    gh.answer(() => ({ stdout: http200([], 'X-Poll-Interval: 60\nEtag: "e2"') }))
    await reader.notifications() // the new cursor's first read
    vi.advanceTimersByTime(60_000)
    gh.answer(() => ({ reject: { code: 1, stdout: RECORDED_304, stderr: 'gh: HTTP 304' } }))
    const u = await reader.notifications()
    expect(u).toEqual({ status: 'unchanged', items: [], cursor: '2026-12-12T10:02:00.000Z' })
    expect(gh.calls[2].args).toContain('If-None-Match: "e2"')
  })

  it('never asks faster than X-Poll-Interval', async () => {
    reader.setNotificationCursor('2026-12-12T09:00:00.000Z')
    gh.answer(() => ({ stdout: http200([], 'X-Poll-Interval: 120\nEtag: "e1"') }))
    await reader.notifications()
    vi.advanceTimersByTime(60_000)
    expect((await reader.notifications()).status).toBe('unchanged')
    expect(gh.calls).toHaveLength(1)
    vi.advanceTimersByTime(60_000)
    await reader.notifications()
    expect(gh.calls).toHaveLength(2)
  })

  it('matches a demanded repo whatever its case', async () => {
    reader.setNotificationCursor('2026-12-12T09:00:00.000Z')
    reader.setDemand({ prRepos: [], issueRepos: [], notificationRepos: ['Org/Repo'] })
    gh.answer(() => ({ stdout: http200([thread]) }))
    expect((await reader.notifications()).items.map((n) => n.id)).toEqual(['901'])
  })

  it('follows Link rel=next until the last page, then moves the cursor to the newest', async () => {
    const newest = Date.parse('2026-12-12T09:59:00Z')
    reader.setNotificationCursor('2026-12-12T09:00:00.000Z')
    reader.setDemand({ prRepos: [], issueRepos: [], notificationRepos: ['org/repo'] })
    gh.answer((args) =>
      pageOf(args) === 1
        ? { stdout: http200(threads(100, newest), `Etag: "e1"\n${NEXT}`) }
        : { stdout: http200(threads(50, newest - 100_000, 100), 'Etag: "e2"') }
    )
    const r = await reader.notifications()
    expect(r.items).toHaveLength(150)
    expect(gh.calls.map((c) => pageOf(c.args))).toEqual([1, 2])
    expect(r.cursor).toBe('2026-12-12T09:59:00.000Z')
  })

  it('stops at READER_MAX_PAGES, keeps the cursor, and continues before the oldest read', async () => {
    const newest = Date.parse('2026-12-12T09:59:00Z')
    reader.setNotificationCursor('2026-12-12T09:00:00.000Z')
    reader.setDemand({ prRepos: [], issueRepos: [], notificationRepos: ['org/repo'] })
    gh.answer((args) => {
      const page = pageOf(args)
      return { stdout: http200(threads(100, newest - (page - 1) * 100_000, page * 1000), NEXT) }
    })
    const first = await reader.notifications()
    expect(first.items).toHaveLength(1000)
    expect(first.cursor).toBe('2026-12-12T09:00:00.000Z')
    const oldest = new Date(newest - 9 * 100_000 - 99_000).toISOString()

    gh.calls.length = 0
    gh.answer(() => ({ stdout: http200(threads(5, Date.parse(oldest) - 1000, 50_000)) }))
    vi.advanceTimersByTime(60_000)
    const second = await reader.notifications()
    expect(second.items).toHaveLength(5)
    expect(gh.calls[0].args.at(-1)).toContain(`&before=${encodeURIComponent(oldest)}`)
    expect(second.cursor).toBe('2026-12-12T09:59:00.000Z')

    gh.calls.length = 0
    gh.answer(() => ({ stdout: http200([]) }))
    vi.advanceTimersByTime(60_000)
    await reader.notifications()
    expect(gh.calls[0].args.at(-1)).not.toContain('before=')
  })

  it('reads a signed-out gh as a fact', async () => {
    reader.setNotificationCursor('2026-12-12T09:00:00.000Z')
    gh.answer(() => ({ reject: { code: 4, stderr: 'gh auth login' } }))
    expect((await reader.notifications()).status).toBe('signed-out')
  })
})

describe('issues', () => {
  it('sets a baseline on the first read, then reads since it in the repo cwd', async () => {
    expect(await reader.issues(REPO)).toEqual({
      status: 'ok',
      items: [],
      since: '2026-12-12T10:00:00.000Z'
    })
    expect(gh.calls).toHaveLength(0)
    vi.advanceTimersByTime(60_000)
    gh.answer(() => ({
      stdout: http200([
        {
          number: 7,
          title: 'hostile',
          user: { login: 'octo-cat' },
          labels: [],
          created_at: '2026-12-12T10:00:30Z',
          updated_at: '2026-12-12T10:00:30Z'
        }
      ])
    }))
    const r = await reader.issues(REPO)
    expect(r.items.map((i) => i.number)).toEqual([7])
    expect(gh.calls[0].args[2]).toBe(
      'repos/{owner}/{repo}/issues?state=all&sort=updated&direction=asc&per_page=100&since=2026-12-12T10%3A00%3A00.000Z'
    )
    expect(gh.calls[0].opts).toMatchObject({
      consumer: 'automations',
      resource: 'rest',
      cwd: resolve(REPO)
    })
  })
})

describe('issues paging', () => {
  const issue = (n: number, at: number) => ({
    number: n,
    user: { login: 'octo-cat' },
    labels: [],
    created_at: new Date(at).toISOString(),
    updated_at: new Date(at).toISOString()
  })

  it('reads oldest first, pages to READER_MAX_PAGES and moves the cursor only past what it read', async () => {
    await reader.issues(REPO) // baseline: 10:00:00
    vi.advanceTimersByTime(60_000)
    const start = Date.parse('2026-12-12T10:00:01Z')
    gh.answer((args) => {
      const page = pageOf(args)
      const items = Array.from({ length: 100 }, (_, i) =>
        issue(page * 100 + i, start + (page * 100 + i) * 1000)
      )
      return { stdout: http200(items, NEXT) }
    })
    const r = await reader.issues(REPO)
    expect(r.since).toBe('2026-12-12T10:00:00.000Z')
    expect(r.items).toHaveLength(1000)
    expect(gh.calls[0].args.at(-1)).toContain('direction=asc')
    expect(gh.calls).toHaveLength(10)

    vi.advanceTimersByTime(60_000)
    gh.answer(() => ({ stdout: http200([]) }))
    const next = await reader.issues(REPO)
    expect(next.since).toBe(new Date(start + 1099 * 1000).toISOString())
  })
})

describe('collaborators', () => {
  it('reads the people who can push, cached a day', async () => {
    gh.answer(() => ({ stdout: JSON.stringify([{ login: 'octo-cat' }]) }))
    expect(await reader.collaborators(REPO)).toEqual({ status: 'ok', logins: ['octo-cat'] })
    vi.advanceTimersByTime(23 * 3_600_000)
    await reader.collaborators(REPO)
    expect(gh.calls).toHaveLength(1)
    vi.advanceTimersByTime(2 * 3_600_000)
    await reader.collaborators(REPO)
    expect(gh.calls).toHaveLength(2)
    expect(gh.calls[0].args).toEqual([
      'api',
      'repos/{owner}/{repo}/collaborators?permission=push&per_page=100'
    ])
  })
})

describe('polling', () => {
  const demand = (n: number) => ({
    prRepos: Array.from({ length: n }, () => REPO),
    issueRepos: [],
    notificationRepos: []
  })

  it('AC-3: ten automations on one repo cost the same reads as one', async () => {
    reader.setDemand(demand(1))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const one = prListCalls().length
    reader.stop()
    gh.calls.length = 0
    reader = makeReader() // a cold cache, like the one-automation run had
    reader.setDemand(demand(10))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(prListCalls().length).toBe(one)
    expect(one).toBe(11) // a baseline at once, then one a minute
  })

  it('a screen asking within the poll period costs nothing', async () => {
    reader.setDemand(demand(1))
    await vi.advanceTimersByTimeAsync(1)
    await reader.prs(REPO, { maxAgeMs: 60_000 })
    expect(prListCalls()).toHaveLength(1)
  })

  it('AC-10: polls every 5 minutes at low', async () => {
    budget.throttle = 'low'
    reader.setDemand(demand(1))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(prListCalls()).toHaveLength(3) // at once, at 5 and at 10 minutes
  })

  it('AC-10: makes no call while reads are paused and reports nothing failed', async () => {
    gh.answer(() => ({ stdout: '[{"number":1}]' }))
    await reader.prs(REPO)
    gh.calls.length = 0
    budget.paused = true
    const events: ReaderEvent[] = []
    reader.onRead((e) => events.push(e))
    reader.setDemand({ prRepos: [REPO], issueRepos: [REPO], notificationRepos: ['org/repo'] })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(gh.calls).toHaveLength(0)
    expect(events.some((e) => e.read.status === 'failed')).toBe(false)
    expect((await reader.prs(REPO, { maxAgeMs: 0 })).current?.prs).toEqual([{ number: 1 }])
  })

  it('AC-11: with the last trigger gone the poll stops within one beat', async () => {
    reader.setDemand(demand(1))
    await vi.advanceTimersByTimeAsync(60_000)
    const before = gh.calls.length
    reader.setDemand(demand(0))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(gh.calls.length).toBe(before)
  })

  it('a demand change mid-beat never starts a second beat while it runs (single flight)', async () => {
    const REPO2 = '/work/org/repo2'
    gh.answer(() => ({ stdout: '[{"number":1}]' }))
    const events: ReaderEvent[] = []
    reader.onRead((e) => events.push(e))
    const release = gh.hold()
    reader.setDemand(demand(1))
    await vi.advanceTimersByTimeAsync(1) // beat #1 waits on gh pr list for REPO
    reader.setDemand({ prRepos: [REPO2, REPO], issueRepos: [], notificationRepos: [] })
    reader.setDemand({ prRepos: [REPO2, REPO], issueRepos: [], notificationRepos: [] })
    await vi.advanceTimersByTimeAsync(1)
    expect(prListCalls()).toHaveLength(1) // no second beat started beside it
    release()
    await vi.advanceTimersByTimeAsync(2)
    // One more beat right after, for the new demand: REPO2 read once, REPO served from cache.
    expect(prListCalls().map((c) => c.opts.cwd)).toEqual([resolve(REPO), resolve(REPO2)])
    expect(events.filter((e) => e.kind === 'prs' && e.repo === resolve(REPO2))).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(prListCalls()).toHaveLength(4) // then one beat a minute
  })

  it('emits one event per read to listeners until they unsubscribe', async () => {
    gh.answer(() => ({ stdout: '[{"number":1}]' }))
    const events: ReaderEvent[] = []
    const off = reader.onRead((e) => events.push(e))
    reader.setDemand(demand(1))
    await vi.advanceTimersByTimeAsync(1)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'prs', repo: resolve(REPO), read: { status: 'ok' } })
    off()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(events).toHaveLength(1)
  })

  it('a listener that throws does not stop the poll', async () => {
    reader.onRead(() => {
      throw new Error('boom')
    })
    reader.setDemand(demand(1))
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(prListCalls()).toHaveLength(3)
  })
})
