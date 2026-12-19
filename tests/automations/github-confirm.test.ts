/**
 * Automations P5 stp-16 — R-12's reads: which pages a confirm reads, following the `Link` header to
 * the last page of the issue events and back, every page of the comments, the reviews walked back,
 * and a failed page failing the whole confirm (so the hint is held, ac-3).
 */
import { describe, expect, it } from 'vitest'
import { confirmHint, type ConfirmDeps } from '../../src/main/automations/github-confirm'
import type { Hint } from '../../src/main/automations/github-confirm-core'
import type { RestPage } from '../../src/main/automations/github-reader'

const SINCE = '2026-12-13T10:00:00Z'
const AFTER = '2026-12-13T10:05:00Z'
const BEFORE = '2026-12-13T09:00:00Z'
const EVENTS = 'repos/org/repo/issues/418/events?per_page=100'
const INLINE = `repos/org/repo/pulls/418/comments?since=${encodeURIComponent(SINCE)}&per_page=100`
const ISSUE = `repos/org/repo/issues/418/comments?since=${encodeURIComponent(SINCE)}&per_page=100`
const REVIEWS = 'repos/org/repo/pulls/418/reviews?per_page=100'

const hint = (on: Hint['on']): Hint => ({
  repo: 'org/repo',
  number: 418,
  on,
  since: SINCE,
  arrivedAt: 1
})

const link = (rels: Record<string, number>): Record<string, string> => ({
  link: Object.entries(rels)
    .map(
      ([rel, page]) =>
        `<https://api.github.com/repositories/1/x?per_page=100&page=${page}>; rel="${rel}"`
    )
    .join(', ')
})
const ok = (body: unknown[], headers: Record<string, string> = {}): RestPage => ({
  status: 'ok',
  headers,
  body: JSON.stringify(body)
})

function fakeDeps(pages: Record<string, RestPage>, teams: Set<string> | null = new Set()) {
  const asked: string[] = []
  const deps: ConfirmDeps = {
    rest: async (p) => {
      asked.push(p)
      return pages[p] ?? { status: 'failed', headers: {}, body: '' }
    },
    teams: async () => {
      asked.push('teams')
      return teams ? { status: 'ok', teams } : { status: 'failed', teams: new Set() }
    }
  }
  return { deps, asked }
}

const request = (id: number, at: string, over: Record<string, unknown> = {}): unknown => ({
  id,
  event: 'review_requested',
  created_at: at,
  review_requester: { login: 'team-mate' },
  requested_reviewer: { login: 'me-dev' },
  ...over
})
const labeled = (id: number, at: string): unknown => ({ id, event: 'labeled', created_at: at })

describe('review requested: the issue events, from their last page', () => {
  it('one page: the newest entry naming you after the cursor', async () => {
    const { deps, asked } = fakeDeps({ [EVENTS]: ok([request(1, BEFORE), request(2, AFTER)]) })
    const r = await confirmHint(deps, hint('review-requested'), 'me-dev')
    expect(r).toEqual({
      ok: true,
      request: expect.objectContaining({ id: 2, requester: 'team-mate' })
    })
    expect(asked).toEqual([EVENTS])
  })

  it('follows the Link header to the last page and reads only that one when it names you', async () => {
    const { deps, asked } = fakeDeps({
      [EVENTS]: ok([labeled(1, BEFORE)], link({ next: 2, last: 3 })),
      [`${EVENTS}&page=3`]: ok([request(9, AFTER)], link({ prev: 2, first: 1 }))
    })
    const r = await confirmHint(deps, hint('review-requested'), 'me-dev')
    expect(r.ok && r.request?.id).toBe(9)
    expect(asked).toEqual([EVENTS, `${EVENTS}&page=3`])
  })

  it('walks back while the page names no request for you and starts after the cursor', async () => {
    const { deps, asked } = fakeDeps({
      [EVENTS]: ok([labeled(1, BEFORE)], link({ next: 2, last: 3 })),
      [`${EVENTS}&page=2`]: ok([labeled(2, BEFORE), request(5, AFTER)]),
      [`${EVENTS}&page=3`]: ok([
        labeled(6, AFTER),
        request(7, AFTER, { requested_reviewer: { login: 'review-bot[bot]' } })
      ])
    })
    const r = await confirmHint(deps, hint('review-requested'), 'me-dev')
    expect(r.ok && r.request?.id).toBe(5)
    expect(asked).toEqual([EVENTS, `${EVENTS}&page=3`, `${EVENTS}&page=2`])
  })

  it('stops walking back at a page that starts before the cursor: nothing new', async () => {
    const { deps, asked } = fakeDeps({
      [EVENTS]: ok([labeled(1, BEFORE)], link({ next: 2, last: 3 })),
      [`${EVENTS}&page=3`]: ok([labeled(6, BEFORE), labeled(7, AFTER)])
    })
    expect(await confirmHint(deps, hint('review-requested'), 'me-dev')).toEqual({
      ok: true,
      request: null
    })
    expect(asked).toEqual([EVENTS, `${EVENTS}&page=3`])
  })

  it('your newest request before the cursor is nothing new (a push moved the notification)', async () => {
    const { deps } = fakeDeps({ [EVENTS]: ok([request(1, BEFORE), labeled(2, AFTER)]) })
    expect(await confirmHint(deps, hint('review-requested'), 'me-dev')).toEqual({
      ok: true,
      request: null
    })
  })

  it('reads your teams only when a request names a team', async () => {
    const team = request(4, AFTER, {
      requested_reviewer: undefined,
      requested_team: { slug: 'web' }
    })
    const one = fakeDeps({ [EVENTS]: ok([team]) }, new Set(['org/web']))
    const r = await confirmHint(one.deps, hint('review-requested'), 'me-dev')
    expect(r.ok && r.request?.id).toBe(4)
    expect(one.asked).toEqual([EVENTS, 'teams'])
    const none = fakeDeps({ [EVENTS]: ok([request(1, AFTER)]) })
    await confirmHint(none.deps, hint('review-requested'), 'me-dev')
    expect(none.asked).toEqual([EVENTS])
  })

  it('a failed page or a failed teams read fails the confirm', async () => {
    const page = fakeDeps({ [EVENTS]: ok([labeled(1, BEFORE)], link({ last: 3 })) })
    expect(await confirmHint(page.deps, hint('review-requested'), 'me-dev')).toEqual({ ok: false })
    const team = request(4, AFTER, {
      requested_reviewer: undefined,
      requested_team: { slug: 'web' }
    })
    const teams = fakeDeps({ [EVENTS]: ok([team]) }, null)
    expect(await confirmHint(teams.deps, hint('review-requested'), 'me-dev')).toEqual({ ok: false })
  })
})

describe('reply: three lists', () => {
  const comment = (
    id: number,
    login: string,
    at: string,
    reviewId: number | null = null
  ): unknown => ({
    id,
    user: { login },
    created_at: at,
    pull_request_review_id: reviewId
  })
  const review = (id: number, login: string, at: string | null, body = 'nit'): unknown => ({
    id,
    user: { login },
    submitted_at: at,
    body
  })

  it('reads the inline comments, the conversation and the reviews; one reply each', async () => {
    const { deps, asked } = fakeDeps({
      [INLINE]: ok([comment(4100000011, 'team-mate', BEFORE, 31)]),
      [ISSUE]: ok([comment(21, 'review-bot[bot]', '2026-12-13T10:06:00Z')]),
      [REVIEWS]: ok([review(30, 'team-mate', BEFORE), review(31, 'team-mate', AFTER, '')])
    })
    const r = await confirmHint(deps, hint('reply'), 'me-dev')
    expect(r).toEqual({
      ok: true,
      replies: [
        { version: 'inline-4100000011', login: 'team-mate', at: Date.parse(AFTER) },
        { version: 'comment-21', login: 'review-bot[bot]', at: Date.parse('2026-12-13T10:06:00Z') }
      ]
    })
    expect(asked).toEqual([INLINE, ISSUE, REVIEWS])
  })

  it('follows every comments page by `next`, and walks the reviews back from the last page', async () => {
    const { deps, asked } = fakeDeps({
      [INLINE]: ok([], link({ next: 2, last: 2 })),
      [`${INLINE}&page=2`]: ok([comment(4100000012, 'team-mate', AFTER)]),
      [ISSUE]: ok([]),
      [REVIEWS]: ok([review(1, 'x', BEFORE)], link({ next: 2, last: 3 })),
      [`${REVIEWS}&page=3`]: ok([review(40, 'team-mate', AFTER)]),
      [`${REVIEWS}&page=2`]: ok([review(20, 'x', BEFORE), review(39, 'team-mate', AFTER)])
    })
    const r = await confirmHint(deps, hint('reply'), 'me-dev')
    expect(r.ok && r.replies?.map((x) => x.version)).toEqual([
      'inline-4100000012',
      'review-39',
      'review-40'
    ])
    expect(asked).toEqual([
      INLINE,
      `${INLINE}&page=2`,
      ISSUE,
      REVIEWS,
      `${REVIEWS}&page=3`,
      `${REVIEWS}&page=2`
    ])
  })

  it('any failed list fails the confirm', async () => {
    const { deps } = fakeDeps({ [INLINE]: ok([]), [REVIEWS]: ok([]) })
    expect(await confirmHint(deps, hint('reply'), 'me-dev')).toEqual({ ok: false })
  })
})
