/**
 * Automations P5 stp-16: R-12 of `docs/specs/2026-12-11-automations-p5-events/spec.md`, the pure
 * rules. A review-requested or reply notification is only a hint; one read of the PR confirms it:
 *
 *  - `review-requested`: the PR's issue events. The newest `review_requested` entry naming you or a
 *    team you are in counts, when it was created after the cursor; its id is the version (R-3), so a
 *    re-request with no new commit is a new event.
 *  - `reply`: the PR's review comments, its issue comments and its review bodies. Every one that is
 *    not yours and is after the cursor by its own time is its own event, checked on its own (R-5).
 *
 * The events carry D-6's facts: `login` (who acted), `author` (the PR's author) and `viewer`.
 * Framework-free and side-effect-free, per ADR-0001; the reads are `github-confirm.ts`.
 */

import { prEvent, REPO_RE, type AutomationEvent, type GithubWhere } from './events-core'
import { GITHUB_LOGIN_RE, type ReaderNotification, type ReaderPr } from './github-reader-core'

/** The two notification kinds R-12 confirms. */
export type HintOn = 'review-requested' | 'reply'

/** A notification not yet confirmed (R-12): which PR, which `on`, and the window it was read in. */
export interface Hint {
  /** `org/repo`. */
  repo: string
  number: number
  on: HintOn
  /** The notifications cursor the read that brought it asked from: the confirm reads after it. */
  since: string
  /** Epoch-ms it first arrived; it is dropped alone 24 hours later. */
  arrivedAt: number
}

/** An unconfirmed hint is dropped this long after it arrived (R-12). */
export const HINT_MAX_AGE_MS = 24 * 3_600_000

const REPLY_REASONS = new Set(['mention', 'comment', 'author'])

const hintId = (h: Pick<Hint, 'repo' | 'number' | 'on'>): string =>
  `${h.repo.toLowerCase()}#${h.number}:${h.on}`

/**
 * The hints of one notifications read: `review_requested` on a PR is a review-requested hint;
 * `mention`, `comment` and `author` are a reply hint. Only for an `on` that a live automation of that
 * repo listens to (`listens`), so nobody's notification costs a read. One per PR and `on`.
 */
export function notificationHints(
  items: readonly ReaderNotification[],
  listens: (repo: string, on: HintOn) => boolean,
  since: string,
  now: number
): Hint[] {
  const out = new Map<string, Hint>()
  for (const n of items) {
    if (n.subjectType !== 'PullRequest' || !REPO_RE.test(n.repo)) continue
    if (!Number.isSafeInteger(n.number) || (n.number as number) <= 0) continue
    const on: HintOn | null =
      n.reason === 'review_requested'
        ? 'review-requested'
        : REPLY_REASONS.has(n.reason)
          ? 'reply'
          : null
    if (!on || !listens(n.repo, on)) continue
    const hint: Hint = { repo: n.repo, number: n.number as number, on, since, arrivedAt: now }
    if (!out.has(hintId(hint))) out.set(hintId(hint), hint)
  }
  return [...out.values()]
}

/**
 * `held` with `fresh` added. A hint on a PR and `on` already held keeps the held one: its window (the
 * older cursor) holds the new notification too, and the 24 hours count from the first arrival.
 */
export function mergeHints(held: readonly Hint[], fresh: readonly Hint[]): Hint[] {
  const out = new Map<string, Hint>()
  for (const h of [...held, ...fresh]) {
    const id = hintId(h)
    const was = out.get(id)
    if (!was) {
      out.set(id, h)
      continue
    }
    const older = Date.parse(h.since) < Date.parse(was.since) ? h.since : was.since
    out.set(id, { ...was, since: older, arrivedAt: Math.min(was.arrivedAt, h.arrivedAt) })
  }
  return [...out.values()]
}

/** The held hints still unconfirmed 24 hours after they arrived. */
export function expiredHints(held: readonly Hint[], now: number): Hint[] {
  return held.filter((h) => now - h.arrivedAt > HINT_MAX_AGE_MS)
}

/** The page number a `Link` header gives `rel`, or `null`. */
export function linkPage(
  headers: Record<string, string>,
  rel: 'next' | 'prev' | 'last' | 'first'
): number | null {
  for (const part of (headers.link ?? '').split(',')) {
    const m = /<([^>]*)>\s*;\s*rel="([^"]+)"/.exec(part)
    if (!m || m[2] !== rel) continue
    const page = /[?&]page=(\d+)/.exec(m[1])
    return page ? Number(page[1]) : null
  }
  return null
}

// ---- parsers: facts only, never a body or a title -----------------------------------------------

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}

function list(body: string): unknown[] {
  try {
    const v: unknown = JSON.parse(body)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

const loginOf = (v: unknown): string | undefined =>
  typeof v === 'string' && GITHUB_LOGIN_RE.test(v) ? v : undefined

const idOf = (v: unknown): number | undefined =>
  Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : undefined

const timeOf = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : null
}

/** One entry of `issues/{n}/events`. */
export interface IssueEventEntry {
  id: number
  event: string
  /** Epoch-ms it was created. */
  at: number
  /** `review_requester.login`. */
  requester?: string
  /** `requested_reviewer.login`. */
  reviewer?: string
  /** `requested_team.slug`. */
  team?: string
}

/** The entries of one `issues/{n}/events` page, oldest first as GitHub answers them. */
export function parseIssueEvents(body: string): IssueEventEntry[] {
  const out: IssueEventEntry[] = []
  for (const raw of list(body)) {
    const e = obj(raw)
    const id = idOf(e.id)
    const at = timeOf(e.created_at)
    if (id === undefined || at === null || typeof e.event !== 'string') continue
    const entry: IssueEventEntry = { id, event: e.event, at }
    const requester = loginOf(obj(e.review_requester).login)
    const reviewer = loginOf(obj(e.requested_reviewer).login)
    const team = obj(e.requested_team).slug
    if (requester) entry.requester = requester
    if (reviewer) entry.reviewer = reviewer
    if (typeof team === 'string' && team.length > 0) entry.team = team
    out.push(entry)
  }
  return out
}

/** Your teams (`user/teams`) as lower-case `org/slug`. */
export function parseTeams(body: string): Set<string> {
  const out = new Set<string>()
  for (const raw of list(body)) {
    const t = obj(raw)
    const org = obj(t.organization).login
    if (typeof t.slug === 'string' && typeof org === 'string') {
      out.add(`${org}/${t.slug}`.toLowerCase())
    }
  }
  return out
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Whether a `review_requested` entry names `me`, or a team of `owner` that `teams` holds. */
function namesMe(
  e: IssueEventEntry,
  me: string,
  teams: ReadonlySet<string>,
  owner: string
): boolean {
  if (e.event !== 'review_requested') return false
  if (e.reviewer !== undefined && same(e.reviewer, me)) return true
  return e.team !== undefined && teams.has(`${owner}/${e.team}`.toLowerCase())
}

/**
 * The newest `review_requested` entry of `entries` naming `me` or a team of `owner` you are in.
 * GitHub writes one entry per reviewer, so a team or a bot requested after you does not hide you.
 */
export function newestRequestForMe(
  entries: readonly IssueEventEntry[],
  me: string,
  teams: ReadonlySet<string>,
  owner: string
): IssueEventEntry | null {
  let best: IssueEventEntry | null = null
  for (const e of entries) {
    if (namesMe(e, me, teams, owner) && (best === null || e.at >= best.at)) best = e
  }
  return best
}

/** Whether some `review_requested` entry of `entries` names a team (the teams read is then needed). */
export const asksTeams = (entries: readonly IssueEventEntry[]): boolean =>
  entries.some((e) => e.event === 'review_requested' && e.team !== undefined)

/** One comment of `pulls/{n}/comments` or `issues/{n}/comments`. */
export interface ReaderComment {
  id: number
  login?: string
  /** Epoch-ms it was written. */
  createdAt: number
  /** The review an inline comment belongs to; `null` for an issue comment. */
  reviewId: number | null
}

export function parseComments(body: string): ReaderComment[] {
  const out: ReaderComment[] = []
  for (const raw of list(body)) {
    const c = obj(raw)
    const id = idOf(c.id)
    const createdAt = timeOf(c.created_at)
    if (id === undefined || createdAt === null) continue
    const comment: ReaderComment = {
      id,
      createdAt,
      reviewId: idOf(c.pull_request_review_id) ?? null
    }
    const login = loginOf(obj(c.user).login)
    if (login) comment.login = login
    out.push(comment)
  }
  return out
}

/** One review of `pulls/{n}/reviews`. */
export interface ReaderReview {
  id: number
  login?: string
  /** Epoch-ms it was submitted; `null` while it is pending. */
  submittedAt: number | null
  /** Whether it has a body (only that makes the review itself a reply). */
  hasBody: boolean
}

export function parseReviews(body: string): ReaderReview[] {
  const out: ReaderReview[] = []
  for (const raw of list(body)) {
    const r = obj(raw)
    const id = idOf(r.id)
    if (id === undefined) continue
    const review: ReaderReview = {
      id,
      submittedAt: timeOf(r.submitted_at),
      hasBody: typeof r.body === 'string' && r.body.trim().length > 0
    }
    const login = loginOf(obj(r.user).login)
    if (login) review.login = login
    out.push(review)
  }
  return out
}

/** One new reply: its version (the list it came from and its id, R-3), who wrote it, and when. */
export interface Reply {
  version: string
  login?: string
  at: number
}

/**
 * Every item of the three lists that is not `me`'s and is after `since` by its own time, oldest
 * first: an inline comment by its review's `submitted_at` (from the reviews read; a comment whose
 * review was not read was submitted before the cursor, or is pending), an issue comment by
 * `created_at`, a review with a body by `submitted_at`. A pending review is skipped. An old comment
 * edited since is not a reply: its own time is before the cursor.
 */
export function newReplies(
  read: {
    inline: readonly ReaderComment[]
    issue: readonly ReaderComment[]
    reviews: readonly ReaderReview[]
  },
  me: string,
  since: number
): Reply[] {
  const submitted = new Map<number, number>()
  for (const r of read.reviews) if (r.submittedAt !== null) submitted.set(r.id, r.submittedAt)
  const out: Reply[] = []
  const add = (version: string, login: string | undefined, at: number | null | undefined): void => {
    if (at === null || at === undefined || at <= since) return
    if (login !== undefined && same(login, me)) return
    out.push(login ? { version, login, at } : { version, at })
  }
  for (const c of read.inline) {
    add(`inline-${c.id}`, c.login, c.reviewId === null ? c.createdAt : submitted.get(c.reviewId))
  }
  for (const c of read.issue) add(`comment-${c.id}`, c.login, c.createdAt)
  for (const r of read.reviews) if (r.hasBody) add(`review-${r.id}`, r.login, r.submittedAt)
  return out
    .map((r, i) => ({ r, i }))
    .sort((a, b) => a.r.at - b.r.at || a.i - b.i)
    .map(({ r }) => r)
}

/**
 * A confirmed PR event with D-6's facts: `login` is who acted (absent when it could not be read),
 * `author` the PR's author (`null` when the PR is not in the last read), `viewer` the operator.
 */
function withPeople(
  ev: AutomationEvent,
  login: string | undefined,
  where: GithubWhere
): AutomationEvent {
  // `prEvent` reads the PR's author into `login`: here it moves to `author`.
  const { login: author, ...facts } = ev.facts
  return {
    ...ev,
    facts: {
      ...facts,
      ...(login ? { login } : {}),
      author: author ?? null,
      ...(where.viewer !== null ? { viewer: where.viewer } : {})
    }
  }
}

/** The review-requested event of a confirmed request: its event id is the version (R-3). */
export function reviewRequestedEvent(
  p: ReaderPr | undefined,
  number: number,
  entry: IssueEventEntry,
  where: GithubWhere
): AutomationEvent {
  return withPeople(
    prEvent('review-requested', p, number, String(entry.id), where),
    entry.requester,
    where
  )
}

/** The reply event of one new comment or review body. */
export function replyEvent(
  p: ReaderPr | undefined,
  number: number,
  reply: Reply,
  where: GithubWhere
): AutomationEvent {
  return withPeople(prEvent('reply', p, number, reply.version, where), reply.login, where)
}
