/**
 * Automations P5 S-1 — the shared GitHub reader, pure part (R-1 of
 * `docs/specs/2026-12-11-automations-p5-events/spec.md`).
 *
 * What needs no I/O: the PR fields the one shared `gh pr list` asks for, the parse of a `gh api -i`
 * answer, the failure classes, the poll cadence, and parsers for notifications, issues and
 * collaborators that keep facts only. A title, a body or a comment written by a stranger never leaves
 * these parsers (R-6, PRD §5.10 rule 1); issue labels do, as condition facts.
 *
 * Recorded 2026-12-12: `If-Modified-Since` on `/notifications` is answered 200 and charged, while
 * `If-None-Match: <etag>` is answered 304 for free. On a 304 `gh api -i` exits 1 with the headers on
 * stdout and `gh: HTTP 304` on stderr, so a 304 arrives as a rejection: {@link classifyReaderError}
 * reads it as "nothing changed".
 *
 * Framework-free and side-effect-free, per ADR-0001.
 */

import { isRateLimitStderr, type ThrottleState } from '../github-budget-core'

/**
 * The fields of the one shared `gh pr list`: the PR stack's (`pr-stack.ts`) and the review pane's
 * (`review-ipc.ts`), plus `latestReviews` for "updated after review". More names cost no extra call.
 */
export const READER_PR_FIELDS = [
  'number',
  'id',
  'title',
  'headRefName',
  'headRefOid',
  'baseRefName',
  'state',
  'isDraft',
  'mergeable',
  'reviewDecision',
  'statusCheckRollup',
  'url',
  'author',
  'updatedAt',
  'createdAt',
  'mergedAt',
  'mergeStateStatus',
  'additions',
  'deletions',
  'changedFiles',
  'reviewRequests',
  'labels',
  'autoMergeRequest',
  'latestReviews'
].join(',')

/** The newest PRs of any state one read asks for (`--state all`), for opened and merged. */
export const READER_PR_LIMIT = 100
/** The open PRs one read asks for (`--state open`), so an old open PR still emits its events. */
export const READER_OPEN_PR_LIMIT = 200
/**
 * At most this many PRs are read by number in one read. A PR that dropped out of both lists is rare;
 * the cap keeps a repo that closes many at once from spending the budget in one beat, and the rest
 * wait for the next read.
 */
export const READER_VIEW_MAX = 20

/** Poll every minute for a repo a live trigger names (R-1). */
export const POLL_MS = 60_000
/** Every two minutes once more than {@link POLL_MANY_REPOS} repos are polled. */
export const POLL_MANY_MS = 120_000
export const POLL_MANY_REPOS = 10
/** Every five minutes while the budget is `low`. */
export const POLL_LOW_MS = 300_000

/**
 * How often the reader polls right now, or `null` when it must make no call: reads are paused (the
 * budget is spent, or GitHub's secondary limit hit) or the budget is `exhausted`.
 */
export function pollIntervalMs(a: {
  repoCount: number
  throttle: ThrottleState
  paused: boolean
}): number | null {
  if (a.paused || a.throttle === 'exhausted') return null
  if (a.throttle === 'low') return POLL_LOW_MS
  return a.repoCount > POLL_MANY_REPOS ? POLL_MANY_MS : POLL_MS
}

/** GitHub's `X-Poll-Interval` (seconds) as ms, or `null` when absent or unreadable. */
export function pollIntervalHeaderMs(headers: Record<string, string>): number | null {
  const raw = headers['x-poll-interval']
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null
  return Number(raw.trim()) * 1000
}

/** One `gh api -i` answer. */
export interface ApiAnswer {
  status: number
  /** Header names lower-cased. */
  headers: Record<string, string>
  body: string
}

/** Parse `gh api -i` output: the status line, the headers, a blank line, the body. */
export function parseApiInclude(stdout: string): ApiAnswer | null {
  const m = /^HTTP\/[\d.]+ (\d{3})[^\n]*\n/.exec(stdout)
  if (!m) return null
  const rest = stdout.slice(m[0].length)
  const split = /\r?\n\r?\n/.exec(rest)
  const head = split ? rest.slice(0, split.index) : rest
  const body = split ? rest.slice(split.index + split[0].length) : ''
  const headers: Record<string, string> = {}
  for (const line of head.split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i <= 0) continue
    headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim()
  }
  return { status: Number(m[1]), headers, body }
}

/**
 * Why a read gave nothing new. `missing` (no `gh`), `signed-out` (the sign-in failure class of
 * phase 1) and `no-remote` are facts about the repo or the machine; `paused` means the budget held
 * the read back (the last read stands, nothing failed); `failed` is anything else.
 */
export type ReaderFailure = 'missing' | 'signed-out' | 'no-remote' | 'paused' | 'failed'

type ErrorShape = { code?: unknown; stdout?: unknown; stderr?: unknown }

/** Classify a `runGh` rejection. A 304 is not a failure: it is "nothing changed". */
export function classifyReaderError(
  err: unknown
): { kind: 'not-modified'; headers: Record<string, string> } | { kind: ReaderFailure } {
  const e: ErrorShape = err && typeof err === 'object' ? (err as ErrorShape) : {}
  const stdout = typeof e.stdout === 'string' ? e.stdout : ''
  const stderr = typeof e.stderr === 'string' ? e.stderr : ''
  const answer = parseApiInclude(stdout)
  if (answer?.status === 304) return { kind: 'not-modified', headers: answer.headers }
  if (/\bHTTP 304\b/.test(stderr)) return { kind: 'not-modified', headers: {} }
  if (e.code === 'ENOENT') return { kind: 'missing' }
  if (e.code === 'GH_THROTTLED' || isRateLimitStderr(stderr)) return { kind: 'paused' }
  if (/gh auth login|not logged in|authentication required|GH_TOKEN/i.test(stderr)) {
    return { kind: 'signed-out' }
  }
  if (/none of the git remotes|not a github|no github remote/i.test(stderr)) {
    return { kind: 'no-remote' }
  }
  return { kind: 'failed' }
}

/**
 * At most this many pages of 100 per conditional read. A read that stops here moves its cursor only
 * past what it read, so the next beat continues (review finding 4).
 */
export const READER_MAX_PAGES = 10

const pageParam = (page: number): string => (page > 1 ? `&page=${page}` : '')

/**
 * The app-wide notifications read: read ones too (`all`), only threads you take part in. GitHub lists
 * them newest first, so a read cut at {@link READER_MAX_PAGES} continues older ones with `before`.
 */
export function notificationsPath(cursor: string, page = 1, before?: string): string {
  const until = before ? `&before=${encodeURIComponent(before)}` : ''
  return `notifications?all=true&participating=true&per_page=100&since=${encodeURIComponent(cursor)}${until}${pageParam(page)}`
}

/**
 * The issues of the repo `gh` finds in its cwd, updated since the cursor, oldest first: whatever a
 * bounded read leaves unread is newer than the cursor it moves to.
 */
export function issuesPath(cursor: string, page = 1): string {
  return `repos/{owner}/{repo}/issues?state=all&sort=updated&direction=asc&per_page=100&since=${encodeURIComponent(cursor)}${pageParam(page)}`
}

/** Whether a REST answer's `Link` header names a next page. */
export function hasNextPage(headers: Record<string, string>): boolean {
  return /<[^>]*>\s*;\s*rel="next"/.test(headers.link ?? '')
}

/** The people who can push to the repo `gh` finds in its cwd (R-10's people picker). */
export const COLLABORATORS_PATH = 'repos/{owner}/{repo}/collaborators?permission=push&per_page=100'

/** GitHub's login rule: alphanumerics and single inner hyphens, at most 39, plus an app's `[bot]`. */
export const GITHUB_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/

function login(v: unknown): string | null {
  return typeof v === 'string' && GITHUB_LOGIN_RE.test(v) ? v : null
}

function jsonArray(body: string): unknown[] {
  try {
    const v: unknown = JSON.parse(body)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}

/** One notification thread, facts only: no title, no comment. */
export interface ReaderNotification {
  id: string
  /** `org/repo`. */
  repo: string
  /** GitHub's `reason`: `review_requested`, `mention`, `comment`, `author` … */
  reason: string
  updatedAt: string
  /** `PullRequest`, `Issue`, `CheckSuite` … */
  subjectType: string
  /** The PR or issue number, when the subject has one. */
  number: number | null
}

/**
 * The notifications of `repos` (lower-cased full names; `null` for every repo), facts only. GitHub's
 * `full_name` is canonical case, a remote may spell it otherwise, so the match ignores case.
 */
export function parseNotifications(
  body: string,
  repos: ReadonlySet<string> | null
): ReaderNotification[] {
  const out: ReaderNotification[] = []
  for (const raw of jsonArray(body)) {
    const n = obj(raw)
    const repo = str(obj(n.repository).full_name)
    if (repos !== null && !repos.has(repo.toLowerCase())) continue
    const subject = obj(n.subject)
    const num = /\/(?:pulls|issues)\/(\d+)$/.exec(str(subject.url))
    out.push({
      id: str(n.id),
      repo,
      reason: str(n.reason),
      updatedAt: str(n.updated_at),
      subjectType: str(subject.type),
      number: num ? Number(num[1]) : null
    })
  }
  return out
}

/** The cursor after a read: the newest `updatedAt` seen, never moving back. */
export function latestUpdatedAt(cursor: string, items: readonly { updatedAt: string }[]): string {
  let best = Date.parse(cursor)
  for (const it of items) {
    const t = Date.parse(it.updatedAt)
    if (Number.isFinite(t) && (!Number.isFinite(best) || t > best)) best = t
  }
  return Number.isFinite(best) && best !== Date.parse(cursor)
    ? new Date(best).toISOString()
    : cursor
}

/** One issue, facts only: labels are kept as condition facts, the title and body never are. */
export interface ReaderIssue {
  number: number
  author: string | null
  labels: string[]
  createdAt: string
  updatedAt: string
}

/** The issues of an issues read. GitHub lists pull requests there too; they are dropped. */
export function parseIssues(body: string): ReaderIssue[] {
  const out: ReaderIssue[] = []
  for (const raw of jsonArray(body)) {
    const i = obj(raw)
    if (i.pull_request !== undefined || typeof i.number !== 'number') continue
    const labels = Array.isArray(i.labels)
      ? i.labels
          .map((l) => (typeof l === 'string' ? l : str(obj(l).name)))
          .filter((l) => l.length > 0)
      : []
    out.push({
      number: i.number,
      author: login(obj(i.user).login),
      labels,
      createdAt: str(i.created_at),
      updatedAt: str(i.updated_at)
    })
  }
  return out
}

/** The logins of a collaborators read; anything that is not a valid login is dropped. */
export function parseCollaborators(body: string): string[] {
  return jsonArray(body)
    .map((c) => login(obj(c).login))
    .filter((l): l is string => l !== null)
}

/** One PR of the shared read, as `gh` gives it (the screens that read it keep their own parsers). */
export type ReaderPr = Record<string, unknown> & { number: number }

/** `updatedAt` as epoch-ms, or `NaN` when a PR has none. */
const updatedMs = (p: ReaderPr): number =>
  Date.parse(typeof p.updatedAt === 'string' ? p.updatedAt : '')

/**
 * The PRs of the open list and of the newest list, as one list by number. A PR in both lists is one
 * record: the one updated later wins (a PR merged between the two answers reads as merged), and a tie
 * keeps the open list's. Order: the open list's PRs first, then the others, each as read.
 */
export function mergePrLists(open: readonly ReaderPr[], all: readonly ReaderPr[]): ReaderPr[] {
  const byNumber = new Map<number, ReaderPr>()
  for (const p of open) byNumber.set(p.number, p)
  for (const p of all) {
    const have = byNumber.get(p.number)
    if (!have || updatedMs(p) > updatedMs(have)) byNumber.set(p.number, p)
  }
  return [...byNumber.values()]
}

/**
 * The numbers of PRs that were open in the last read and are in no list of this one: a merge or a
 * close that happened outside the newest 100 reads as nothing, so each is read by number. Lowest
 * first; the reader reads the first {@link READER_VIEW_MAX} and carries the rest forward.
 */
export function droppedOpenNumbers(
  last: readonly ReaderPr[],
  fresh: readonly ReaderPr[]
): number[] {
  const seen = new Set(fresh.map((p) => p.number))
  return last
    .filter((p) => p.state === 'OPEN' && !seen.has(p.number))
    .map((p) => p.number)
    .sort((a, b) => a - b)
}

/**
 * The PRs the newest list calls open and the open list does not hold. The two lists are asked together
 * (T83), so this is a PR that merged, closed or was opened between their answers: which one, only a
 * read by number tells. Both lists are newest first and the open one is longer, so nothing else is here.
 */
export function unconfirmedOpenNumbers(
  open: readonly ReaderPr[],
  all: readonly ReaderPr[]
): number[] {
  const held = new Set(open.map((p) => p.number))
  return all.filter((p) => p.state === 'OPEN' && !held.has(p.number)).map((p) => p.number)
}

/** The PR of a `gh pr view --json` answer, or `null` when it is not one. */
export function parsePr(stdout: string): ReaderPr | null {
  let v: unknown
  try {
    v = JSON.parse(stdout)
  } catch {
    return null
  }
  return v && typeof v === 'object' && typeof (v as ReaderPr).number === 'number'
    ? (v as ReaderPr)
    : null
}

/** The PRs of a `gh pr list --json` answer, or `null` when it is not a list. */
export function parsePrList(stdout: string): ReaderPr[] | null {
  let v: unknown
  try {
    v = JSON.parse(stdout)
  } catch {
    return null
  }
  return Array.isArray(v) ? parsePrRecords(v) : null
}

/** The entries of `v` that are PR records. */
export function parsePrRecords(v: readonly unknown[]): ReaderPr[] {
  return v.filter(
    (p): p is ReaderPr => !!p && typeof p === 'object' && typeof (p as ReaderPr).number === 'number'
  )
}
