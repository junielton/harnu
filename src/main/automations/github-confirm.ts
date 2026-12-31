/**
 * Automations P5 stp-16: R-12's reads. One hint is confirmed by reading the PR through the shared
 * reader (`rest`, consumer `automations`, cached by URL for the poll period):
 *
 *  - review-requested: `issues/{n}/events`. GitHub answers oldest first and ignores `direction`, so
 *    the read follows `Link` to the `rel="last"` page, then walks back one page at a time while the
 *    page in hand names no request for you and its first entry is still after the cursor.
 *  - reply: `pulls/{n}/comments` and `issues/{n}/comments` since the cursor, every page by `next`,
 *    and `pulls/{n}/reviews` (no `since`), walked back from its last page like the events.
 *
 * Any failed page fails the whole confirm: the hint is held and read again on the next poll. The
 * rules are `github-confirm-core.ts`.
 */

import {
  asksTeams,
  linkPage,
  newReplies,
  newestRequestForMe,
  parseComments,
  parseIssueEvents,
  parseReviews,
  type Hint,
  type IssueEventEntry,
  type Reply
} from './github-confirm-core'
import type { GithubReader } from './github-reader'
import { READER_MAX_PAGES } from './github-reader-core'

export type ConfirmDeps = Pick<GithubReader, 'rest' | 'teams'>

/** What a page walk needs: one REST page at a time. */
export type PageDeps = Pick<GithubReader, 'rest'>

/** What a confirm read found: the request naming you (or none new), or the new replies. */
export type ConfirmResult =
  { ok: false } | { ok: true; request: IssueEventEntry | null } | { ok: true; replies: Reply[] }

const withPage = (base: string, page: number): string => (page > 1 ? `${base}&page=${page}` : base)

/** Every page of `base`, following `next` (at most {@link READER_MAX_PAGES}); `null` on a failure. */
export async function readPages(deps: PageDeps, base: string): Promise<string[] | null> {
  const bodies: string[] = []
  let page = 1
  for (let i = 0; i < READER_MAX_PAGES; i++) {
    const answer = await deps.rest(withPage(base, page))
    if (answer.status !== 'ok') return null
    bodies.push(answer.body)
    const next = linkPage(answer.headers, 'next')
    if (next === null || next <= page) break
    page = next
  }
  return bodies
}

/**
 * The pages of an oldest-first list from its last page back: page 1, then `rel="last"`, then one page
 * back while `goOn(page's body)` says so. Answers the bodies in page order, or `null` on a failure.
 */
async function backward(
  deps: PageDeps,
  base: string,
  goOn: (body: string) => boolean | Promise<boolean>
): Promise<string[] | null> {
  const first = await deps.rest(base)
  if (first.status !== 'ok') return null
  const pages = new Map<number, string>([[1, first.body]])
  let page = linkPage(first.headers, 'last') ?? 1
  for (let read = 0; read < READER_MAX_PAGES; read++) {
    if (!pages.has(page)) {
      const answer = await deps.rest(withPage(base, page))
      if (answer.status !== 'ok') return null
      pages.set(page, answer.body)
    }
    if (page <= 1 || !(await goOn(pages.get(page) as string))) break
    page--
  }
  return [...pages.entries()].sort((x, y) => x[0] - y[0]).map(([, body]) => body)
}

async function confirmRequest(deps: ConfirmDeps, hint: Hint, me: string): Promise<ConfirmResult> {
  const since = Date.parse(hint.since)
  const owner = hint.repo.split('/')[0]
  // Your teams are read only once a request names a team (a day's cache in the reader).
  let teams: ReadonlySet<string> | null = null
  let teamsFailed = false
  const teamsFor = async (entries: readonly IssueEventEntry[]): Promise<ReadonlySet<string>> => {
    if (teams === null && asksTeams(entries)) {
      const read = await deps.teams()
      if (read.status !== 'ok') teamsFailed = true
      else teams = read.teams
    }
    return teams ?? new Set()
  }
  const bodies = await backward(
    deps,
    `repos/${hint.repo}/issues/${hint.number}/events?per_page=100`,
    async (body) => {
      const entries = parseIssueEvents(body)
      const mine = newestRequestForMe(entries, me, await teamsFor(entries), owner)
      if (mine !== null || teamsFailed) return false
      return entries.length > 0 && entries[0].at > since
    }
  )
  if (bodies === null) return { ok: false }
  const entries = bodies.flatMap((b) => parseIssueEvents(b))
  const found = newestRequestForMe(entries, me, await teamsFor(entries), owner)
  if (teamsFailed) return { ok: false }
  return { ok: true, request: found !== null && found.at > since ? found : null }
}

/** The bodies of a PR's three conversation lists. */
export interface PrConversation {
  inline: string[]
  issue: string[]
  reviews: string[]
}

/**
 * Every page of a PR's conversation: both comment lists since `since` by `next`, and the reviews from
 * their last page back while a page still starts after `after` (epoch-ms). `null` when any page fails,
 * so nothing of a partial read is taken as seen.
 */
export async function prConversation(
  deps: PageDeps,
  repo: string,
  number: number,
  since: string,
  after = Date.parse(since)
): Promise<PrConversation | null> {
  const window = `since=${encodeURIComponent(since)}&per_page=100`
  const inline = await readPages(deps, `repos/${repo}/pulls/${number}/comments?${window}`)
  if (inline === null) return null
  const issue = await readPages(deps, `repos/${repo}/issues/${number}/comments?${window}`)
  if (issue === null) return null
  const reviews = await backward(
    deps,
    `repos/${repo}/pulls/${number}/reviews?per_page=100`,
    (body) => {
      const first = parseReviews(body)[0]
      return first !== undefined && (first.submittedAt === null || first.submittedAt > after)
    }
  )
  if (reviews === null) return null
  return { inline, issue, reviews }
}

async function confirmReplies(deps: ConfirmDeps, hint: Hint, me: string): Promise<ConfirmResult> {
  const since = Date.parse(hint.since)
  const read = await prConversation(deps, hint.repo, hint.number, hint.since)
  if (read === null) return { ok: false }
  const replies = newReplies(
    {
      inline: read.inline.flatMap((b) => parseComments(b)),
      issue: read.issue.flatMap((b) => parseComments(b)),
      reviews: read.reviews.flatMap((b) => parseReviews(b))
    },
    me,
    since
  )
  return { ok: true, replies }
}

/** Confirm one hint with its read (R-12). `me` is the operator's login. */
export function confirmHint(deps: ConfirmDeps, hint: Hint, me: string): Promise<ConfirmResult> {
  return hint.on === 'review-requested'
    ? confirmRequest(deps, hint, me)
    : confirmReplies(deps, hint, me)
}
