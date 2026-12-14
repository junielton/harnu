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

const stateOf = (c: Call): string => c.args[c.args.indexOf('--state') + 1]
const isPrList = (c: Call): boolean => c.args[0] === 'pr' && c.args[1] === 'list'

/** One per PR read: a read starts with the open list (S-13), and the newest list follows it. */
const prListCalls = (): Call[] => gh.calls.filter((c) => isPrList(c) && stateOf(c) === 'open')

describe('prs', () => {
  it('reads both gh pr lists through runGh as consumer reader (S-8), GraphQL, with the same fields', async () => {
    gh.answer(() => ({ stdout: '[{"number":418,"title":"x"}]' }))
    const r = await reader.prs(REPO)
    expect(r.status).toBe('ok')
    // The same PR in both lists is one record.
    expect(r.current?.prs).toEqual([{ number: 418, title: 'x' }])
    expect(r.previous).toBeNull()
    const lists = gh.calls.filter(isPrList)
    expect(lists.map((c) => c.args.slice(0, 6))).toEqual([
      ['pr', 'list', '--state', 'open', '--limit', '200'],
      ['pr', 'list', '--state', 'all', '--limit', '100']
    ])
    expect(lists[0].args[7]).toContain('latestReviews')
    expect(lists[1].args[7]).toBe(lists[0].args[7])
    for (const c of lists) {
      expect(c.opts).toMatchObject({
        consumer: 'reader',
        resource: 'graphql',
        cwd: resolve(REPO)
      })
    }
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

describe('prs: every open PR and the by-number read (S-13)', () => {
  const FIELDS = 'latestReviews'
  const pr = (number: number, state = 'OPEN', updatedAt = '2026-12-13T10:00:00Z') => ({
    number,
    state,
    updatedAt
  })
  const json = (v: unknown): Answer => ({ stdout: JSON.stringify(v) })

  /** gh answers by list; a `pr view` answers from `views`, and rejects with a 502 when absent. */
  function answers(open: unknown[], all: unknown[], views: Record<number, unknown> = {}) {
    gh.answer((args) => {
      if (args[1] === 'view') {
        const v = views[Number(args[2])]
        return v === undefined ? { reject: { code: 1, stderr: 'gh: HTTP 502' } } : json(v)
      }
      return json(args[args.indexOf('--state') + 1] === 'open' ? open : all)
    })
  }

  it('merges the open list and the newest list: an open PR outside the newest 100 is read', async () => {
    answers([pr(12), pr(150)], [pr(150), pr(151, 'MERGED')])
    const r = await reader.prs(REPO)
    expect(r.current?.prs.map((x) => x.number).sort((a, b) => a - b)).toEqual([12, 150, 151])
  })

  it('keeps the record updated later when a PR is in both lists', async () => {
    answers([pr(5, 'OPEN', '2026-12-13T10:00:00Z')], [pr(5, 'MERGED', '2026-12-13T10:00:40Z')])
    expect((await reader.prs(REPO)).current?.prs).toEqual([
      { number: 5, state: 'MERGED', updatedAt: '2026-12-13T10:00:40Z' }
    ])
  })

  it('reads a PR that was open and is in neither list by number, as consumer reader (S-8)', async () => {
    answers([pr(12)], [pr(12)])
    await reader.prs(REPO)
    answers([pr(200)], [pr(200)], { 12: pr(12, 'MERGED') })
    const r = await reader.prs(REPO, { maxAgeMs: 0 })
    const views = gh.calls.filter((c) => c.args[1] === 'view')
    expect(views).toHaveLength(1)
    expect(views[0].args.slice(0, 3)).toEqual(['pr', 'view', '12'])
    expect(views[0].args[3]).toBe('--json')
    expect(views[0].args[4]).toContain(FIELDS)
    expect(views[0].opts).toMatchObject({
      consumer: 'reader',
      resource: 'graphql',
      cwd: resolve(REPO)
    })
    expect(r.current?.prs.find((x) => x.number === 12)?.state).toBe('MERGED')
    expect(r.previous?.prs.find((x) => x.number === 12)?.state).toBe('OPEN')
  })

  it('reads by number only a PR that was open: a PR that was merged and drops out is not read again', async () => {
    answers([pr(12)], [pr(12)])
    await reader.prs(REPO)
    answers([pr(200)], [pr(200)], { 12: pr(12, 'MERGED') })
    await reader.prs(REPO, { maxAgeMs: 0 })
    gh.calls.length = 0
    await reader.prs(REPO, { maxAgeMs: 0 })
    expect(gh.calls.filter((c) => c.args[1] === 'view')).toEqual([])
  })

  it('carries the last record forward when the by-number read fails, and asks again next read', async () => {
    answers([pr(12)], [pr(12)])
    await reader.prs(REPO)
    answers([pr(200)], [pr(200)]) // no view answer: gh fails
    const r = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(r.status).toBe('ok') // it never fails the other PRs' read
    expect(r.current?.prs.find((x) => x.number === 12)?.state).toBe('OPEN')
    answers([pr(200)], [pr(200)], { 12: pr(12, 'MERGED') })
    const again = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(again.current?.prs.find((x) => x.number === 12)?.state).toBe('MERGED')
  })

  it('refuses a by-number answer for another PR', async () => {
    answers([pr(12)], [pr(12)])
    await reader.prs(REPO)
    answers([pr(200)], [pr(200)], { 12: pr(99, 'MERGED') })
    const r = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(r.current?.prs.map((x) => x.number)).not.toContain(99)
    expect(r.current?.prs.find((x) => x.number === 12)?.state).toBe('OPEN')
  })

  it('reads at most 20 PRs by number in one read and carries the rest forward', async () => {
    const old = Array.from({ length: 25 }, (_, i) => pr(i + 1))
    answers(old, old)
    await reader.prs(REPO)
    const views = Object.fromEntries(old.map((p) => [p.number, pr(p.number, 'MERGED')]))
    answers([pr(900)], [pr(900)], views)
    gh.calls.length = 0
    const r = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(gh.calls.filter((c) => c.args[1] === 'view')).toHaveLength(20)
    const states = (n: number) => r.current?.prs.find((x) => x.number === n)?.state
    expect(states(20)).toBe('MERGED')
    expect(states(21)).toBe('OPEN') // waits for the next read, still in the snapshot
    expect(r.current?.prs).toHaveLength(26)
  })

  it('makes no by-number read once the budget pauses reads mid-read, and keeps the PR', async () => {
    answers([pr(12)], [pr(12)])
    await reader.prs(REPO)
    gh.answer((args) => {
      if (args[1] === 'view') return json(pr(12, 'MERGED'))
      // The budget runs out as the newest list is answered.
      if (args[args.indexOf('--state') + 1] === 'all') budget.paused = true
      return json([pr(200)])
    })
    const r = await reader.prs(REPO, { maxAgeMs: 0 })
    expect(gh.calls.filter((c) => c.args[1] === 'view')).toEqual([])
    expect(r.status).toBe('ok')
    expect(r.current?.prs.find((x) => x.number === 12)?.state).toBe('OPEN')
  })

  it('fails the whole read when either list fails, and keeps the last good read', async () => {
    answers([pr(1)], [pr(1)])
    await reader.prs(REPO)
    for (const failing of ['open', 'all']) {
      gh.answer((args) =>
        args[args.indexOf('--state') + 1] === failing
          ? { reject: { code: 1, stderr: 'gh: HTTP 502' } }
          : json([pr(2)])
      )
      const r = await reader.prs(REPO, { maxAgeMs: 0 })
      expect(r.status).toBe('failed')
      expect(r.current?.prs).toEqual([pr(1)])
      expect(gh.calls.filter((c) => c.args[1] === 'view')).toEqual([])
    }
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
    expect(r).toEqual({
      status: 'ok',
      items: [],
      cursor: '2026-12-12T10:00:00.000Z',
      since: '2026-12-12T10:00:00.000Z'
    })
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
    expect(u).toEqual({
      status: 'unchanged',
      items: [],
      cursor: '2026-12-12T10:02:00.000Z',
      since: '2026-12-12T10:02:00.000Z'
    })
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

describe('rest and teams (stp-16, R-12)', () => {
  const PATH = 'repos/org/repo/issues/418/events?per_page=100'

  it('reads one page through runGh as consumer automations, REST, with its headers', async () => {
    gh.answer(() => ({
      stdout: http200([{ id: 1 }], 'Etag: "e1"\nLink: <https://x?page=3>; rel="last"')
    }))
    const page = await reader.rest(PATH)
    expect(page.status).toBe('ok')
    expect(page.body).toBe('[{"id":1}]')
    expect(page.headers.link).toContain('rel="last"')
    expect(gh.calls[0].args).toEqual(['api', '-i', PATH])
    expect(gh.calls[0].opts).toMatchObject({ consumer: 'automations', resource: 'rest' })
  })

  it('is cached by path for the poll period, then asks again with the ETag and a 304 serves the cache', async () => {
    gh.answer(() => ({ stdout: http200([{ id: 1 }]) }))
    await reader.rest(PATH)
    await reader.rest(PATH)
    expect(gh.calls).toHaveLength(1)
    await reader.rest(`${PATH}&page=2`)
    expect(gh.calls).toHaveLength(2)
    vi.advanceTimersByTime(60_000)
    gh.answer(() => ({ reject: { stdout: 'HTTP/2.0 304 Not Modified\nEtag: "e1"\n\n' } }))
    const again = await reader.rest(PATH)
    expect(gh.calls).toHaveLength(3)
    expect(gh.calls[2].args).toEqual(['api', '-i', '-H', 'If-None-Match: "e1"', PATH])
    expect(again).toMatchObject({ status: 'ok', body: '[{"id":1}]' })
  })

  it('single flight per path', async () => {
    const release = gh.hold()
    gh.answer(() => ({ stdout: http200([]) }))
    const a = reader.rest(PATH)
    const b = reader.rest(PATH)
    release()
    await Promise.all([a, b])
    expect(gh.calls).toHaveLength(1)
  })

  it('a failure is a status, never a throw; a 5xx is failed; nothing is cached', async () => {
    gh.answer(() => ({ stdout: 'HTTP/2.0 502 Bad Gateway\n\n{}' }))
    expect((await reader.rest(PATH)).status).toBe('failed')
    gh.answer(() => ({ reject: { stderr: 'API rate limit exceeded for user' } }))
    expect((await reader.rest(PATH)).status).toBe('paused')
    gh.answer(() => ({ reject: { code: 'ENOENT' } }))
    expect((await reader.rest(PATH)).status).toBe('missing')
    expect(gh.calls).toHaveLength(3)
  })

  it('makes no call while reads are paused', async () => {
    budget.paused = true
    expect((await reader.rest(PATH)).status).toBe('paused')
    expect(gh.calls).toHaveLength(0)
  })

  it('teams: user/teams as org/slug, cached a day', async () => {
    gh.answer(() => ({ stdout: http200([{ slug: 'web', organization: { login: 'Org' } }]) }))
    expect(await reader.teams()).toEqual({ status: 'ok', teams: new Set(['org/web']) })
    vi.advanceTimersByTime(23 * 3_600_000)
    await reader.teams()
    expect(gh.calls).toHaveLength(1)
    expect(gh.calls[0].args).toEqual(['api', '-i', 'user/teams?per_page=100'])
  })

  it('the notifications read says which cursor it asked from', async () => {
    reader.setNotificationCursor('2026-12-12T09:00:00.000Z')
    gh.answer(() => ({ stdout: http200(threads(1, Date.parse('2026-12-12T09:30:00Z'))) }))
    const r = await reader.notifications()
    expect(r.since).toBe('2026-12-12T09:00:00.000Z')
    expect(r.cursor).toBe('2026-12-12T09:30:00.000Z')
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
    const one = gh.calls.length
    reader.stop()
    gh.calls.length = 0
    reader = makeReader() // a cold cache, like the one-automation run had
    reader.setDemand(demand(10))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(gh.calls.length).toBe(one)
    // A baseline at once, then one a minute: 11 reads of two lists each.
    expect(one).toBe(22)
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

describe('the age a screen asks with, and why a read failed (S-8)', () => {
  it('freshMs is a little under the poll period: 59 s, 119 s past ten repos, 299 s at low', () => {
    expect(reader.freshMs()).toBe(59_000)
    reader.setDemand({
      prRepos: Array.from({ length: 11 }, (_, i) => `/work/org/r${i}`),
      issueRepos: [],
      notificationRepos: []
    })
    expect(reader.freshMs()).toBe(119_000)
    reader.stop()
    budget.throttle = 'low'
    expect(reader.freshMs()).toBe(299_000)
  })

  it('a failed PR read carries the gh rejection, so a screen can say why', async () => {
    gh.answer(() => ({ reject: { killed: true, signal: 'SIGTERM', message: 'timed out' } }))
    const r = await reader.prs(REPO)
    expect(r.status).toBe('failed')
    expect(r.error).toMatchObject({ killed: true, signal: 'SIGTERM' })
  })

  it('a good read carries no error', async () => {
    gh.answer(() => ({ stdout: '[]' }))
    expect((await reader.prs(REPO)).error).toBeUndefined()
  })
})
