/**
 * Automations P5 S-1 — the shared GitHub reader (R-1 of
 * `docs/specs/2026-12-11-automations-p5-events/spec.md`).
 *
 * Despite its folder, this is the app-wide GitHub PR reader: the GitHub event sources (S-3), the PR stack
 * (S-8), the mission facts and the card watch (S-9) and the review pane (S-10) all read `prs()` here.
 *
 * One reader for the app, so ten automations on one repo cost the reads of one (PRD AC-19, D-11):
 *
 *  - `prs(repo, { maxAgeMs })`: per repo root, single flight, served while younger than `maxAgeMs`,
 *    with the previous read kept so sources can diff. A read is `gh pr list --state open --limit 200`
 *    (every open PR) and `--state all --limit 100` (the newest), asked together and merged by number
 *    (S-13, T83); a PR that was open in the last read and is in neither list, or that only the newest
 *    list calls open, is read by `gh pr view <n>`, so its merge or close is not missed.
 *  - `notifications()`: one app-wide conditional read of `/notifications` since a cursor, never faster
 *    than GitHub's `X-Poll-Interval`; a 304 costs nothing. Filtered to repos with a live PR trigger.
 *  - `issues(repo)`: the same conditional pattern for one repo.
 *  - `collaborators(repo)`: the people who can push, cached a day.
 *
 * It polls what {@link GithubReader.setDemand} names, every minute (two past ten repos, five at `low`,
 * never while reads are paused), and tells {@link GithubReader.onRead} listeners about every read. A PR
 * read is announced by `prs()` itself, once, whoever asked for it: a screen's read moves what the next
 * read compares with, so the automations have to see it too.
 * The shared PR read (`prs()`: both lists and the by-number reads) goes through `runGh` as consumer
 * `reader`, since every screen shares it (S-8, D-2); the reads only automations make (notifications,
 * issues, collaborators, `rest`) stay consumer `automations`. A missing `gh`, a signed-out one and a repo
 * without a GitHub remote are statuses it returns, never throws. The GitHub event sources feed its
 * demand.
 */

import * as path from 'node:path'
import type { ThrottleState } from '../github-budget-core'
import { runGh, type GhResult, type GhRunOptions } from '../gh-runner'
import { githubReadsPaused, throttleState } from '../github-budget-tracker'
import { GH_PR_LIST_OPTS } from '../reaper/scan-core'
import { parseTeams } from './github-confirm-core'
import {
  COLLABORATORS_PATH,
  POLL_MS,
  READER_MAX_PAGES,
  READER_OPEN_PR_LIMIT,
  READER_PR_FIELDS,
  READER_PR_LIMIT,
  READER_VIEW_MAX,
  classifyReaderError,
  droppedOpenNumbers,
  hasNextPage,
  issuesPath,
  latestUpdatedAt,
  mergePrLists,
  notificationsPath,
  parseApiInclude,
  parseCollaborators,
  parseIssues,
  parseNotifications,
  parsePr,
  parsePrList,
  pollIntervalHeaderMs,
  pollIntervalMs,
  unconfirmedOpenNumbers,
  type ReaderFailure,
  type ReaderIssue,
  type ReaderNotification,
  type ReaderPr
} from './github-reader-core'

export interface ReaderDeps {
  runGh(args: readonly string[], opts: GhRunOptions): Promise<GhResult>
  now(): number
  throttle(): ThrottleState
  readsPaused(): boolean
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export type ReadStatus = 'ok' | 'unchanged' | ReaderFailure

export interface PrSnapshot {
  prs: ReaderPr[]
  /** Epoch-ms the read landed. */
  at: number
}

/** A PR read: the last good read and the one before it, whatever this call's status. */
export interface PrRead {
  status: 'ok' | ReaderFailure
  current: PrSnapshot | null
  previous: PrSnapshot | null
  /** The `runGh` rejection behind a failed read, so a screen can say why (S-8). */
  error?: unknown
}

export interface NotificationsRead {
  status: ReadStatus
  /** Threads updated since the cursor, of the repos with a live PR trigger. */
  items: ReaderNotification[]
  /** The cursor after this read (S-3 stores it, R-9). */
  cursor: string
  /** The cursor this read asked from: the window a hint it brings is confirmed over (R-12). */
  since: string
}

export interface IssuesRead {
  status: ReadStatus
  items: ReaderIssue[]
  /** The cursor this read asked from: an issue created at or after it is new (S-3). */
  since: string
}

export interface CollaboratorsRead {
  status: 'ok' | ReaderFailure
  logins: string[]
}

/** What the live triggers need read. `notificationRepos` are `org/repo` full names. */
export interface ReaderDemand {
  prRepos: string[]
  issueRepos: string[]
  notificationRepos: string[]
}

/** One REST page (R-12's confirm reads): its status, its headers (names lower-cased) and body. */
export interface RestPage {
  status: 'ok' | ReaderFailure
  headers: Record<string, string>
  body: string
}

export interface TeamsRead {
  status: 'ok' | ReaderFailure
  /** Lower-case `org/slug`. */
  teams: Set<string>
}

export type ReaderEvent =
  | { kind: 'prs'; repo: string; read: PrRead }
  | { kind: 'notifications'; read: NotificationsRead }
  | { kind: 'issues'; repo: string; read: IssuesRead }

export interface GithubReader {
  prs(repo: string, opts?: { maxAgeMs?: number }): Promise<PrRead>
  /** The last good PR read of `repo`, whatever its age and without asking GitHub; `null` before one. */
  lastPrs(repo: string): PrSnapshot | null
  /**
   * The age a screen asks `prs()` with to share the poll: a little under the current poll period, the
   * same age the beat asks with, so a screen and the poll read once a period between them (S-8).
   */
  freshMs(): number
  notifications(): Promise<NotificationsRead>
  issues(repo: string): Promise<IssuesRead>
  collaborators(repo: string): Promise<CollaboratorsRead>
  /**
   * One `gh api -i` page of `apiPath`, cached by path for `maxAgeMs` (default: the poll period),
   * then asked again with its ETag; a 304 serves the cached page (R-12).
   */
  rest(apiPath: string, opts?: { maxAgeMs?: number }): Promise<RestPage>
  /** Your teams, cached a day (R-12: a request to a team you are in names you). */
  teams(): Promise<TeamsRead>
  setNotificationCursor(iso: string): void
  notificationCursor(): string | null
  setDemand(demand: ReaderDemand): void
  /**
   * Hear every read. A PR read that ran `gh` is announced once, ok or failed, whoever asked for it; an
   * answer from memory is not, except the one a newly demanded repo gets as its first (its baseline).
   */
  onRead(listener: (e: ReaderEvent) => void): () => void
  /** One poll pass over the current demand. */
  beat(): Promise<void>
  /** Stop polling (demand is dropped). */
  stop(): void
}

/** The collaborators read is cached a day (R-10). */
export const COLLABORATORS_TTL_MS = 24 * 3_600_000

/** Your teams are read once a day (R-12). */
export const TEAMS_TTL_MS = 24 * 3_600_000
export const TEAMS_PATH = 'user/teams?per_page=100'

/** At most this many REST pages stay cached; the oldest leaves first. */
export const REST_CACHE_MAX = 500

const API_OPTS = { windowsHide: true, timeout: 30_000, maxBuffer: 16 << 20 } as const

/** What one conditional read gave: every page's body, and whether it stopped at the page bound. */
interface PagedAnswer {
  status: ReadStatus
  bodies: string[]
  more: boolean
  /** The cursor the read asked from. */
  since: string
}

/**
 * A conditional REST read's state: where it reads from, its ETag, and when it may ask again. While a
 * newest-first read (notifications) continues past the page bound, `before` is where it goes on and
 * `pendingNewest` the newest time already read, which the cursor moves to once it is done.
 */
interface Conditional {
  cursor: string | null
  etag: string | null
  notBefore: number
  before: string | null
  pendingNewest: string | null
  inflight: Promise<PagedAnswer> | null
}

const conditional = (): Conditional => ({
  cursor: null,
  etag: null,
  notBefore: 0,
  before: null,
  pendingNewest: null,
  inflight: null
})

/** The oldest `updatedAt` of `items` as ISO, or `null` when none parses. */
function oldestUpdatedAt(items: readonly { updatedAt: string }[]): string | null {
  let best = Number.POSITIVE_INFINITY
  for (const it of items) {
    const t = Date.parse(it.updatedAt)
    if (Number.isFinite(t) && t < best) best = t
  }
  return Number.isFinite(best) ? new Date(best).toISOString() : null
}

export function createGithubReader(deps: ReaderDeps): GithubReader {
  const prState = new Map<
    string,
    { current: PrSnapshot | null; previous: PrSnapshot | null; inflight: Promise<PrRead> | null }
  >()
  const notif = conditional()
  const issueState = new Map<string, Conditional>()
  const collab = new Map<string, { at: number; logins: string[] }>()
  const restCache = new Map<string, { at: number; etag: string | null; page: RestPage }>()
  const restInflight = new Map<string, Promise<RestPage>>()
  const listeners = new Set<(e: ReaderEvent) => void>()
  let demand: ReaderDemand = { prRepos: [], issueRepos: [], notificationRepos: [] }
  let notifRepos = new Set<string>()
  /** The demanded PR repos whose listeners have had a good read since the repo was first demanded. */
  const handed = new Set<string>()
  let timer: unknown = null

  const key = (repo: string): string => path.resolve(repo)

  /** One `gh pr list` of `state`, or `null` when the answer is not a list. Rejections propagate. */
  async function prList(
    cwd: string,
    state: 'open' | 'all',
    limit: number
  ): Promise<ReaderPr[] | null> {
    const { stdout } = await deps.runGh(
      ['pr', 'list', '--state', state, '--limit', String(limit), '--json', READER_PR_FIELDS],
      { ...GH_PR_LIST_OPTS, cwd, consumer: 'reader', resource: 'graphql' }
    )
    return parsePrList(stdout)
  }

  /**
   * Reads by number what the two lists leave open to doubt, and puts the answers in `list`:
   *
   *  - a PR that was open in the last read and is in neither list now, so its merge or close is not missed;
   *  - a PR only the newest list calls open (`unconfirmed`), so one that merged between the two answers
   *    reads as merged whichever list GitHub answered first.
   *
   * A read that fails (or waits for the budget, or is past {@link READER_VIEW_MAX}) leaves the record at
   * hand, still open, so the next read asks again. It never fails the read of the other PRs.
   */
  async function readByNumber(
    cwd: string,
    last: readonly ReaderPr[],
    list: ReaderPr[],
    unconfirmed: readonly number[]
  ): Promise<void> {
    const dropped = droppedOpenNumbers(last, list)
    list.push(...last.filter((p) => dropped.includes(p.number)))
    for (const n of [...dropped, ...unconfirmed].slice(0, READER_VIEW_MAX)) {
      if (deps.readsPaused()) return
      try {
        const { stdout } = await deps.runGh(['pr', 'view', String(n), '--json', READER_PR_FIELDS], {
          ...GH_PR_LIST_OPTS,
          cwd,
          consumer: 'reader',
          resource: 'graphql'
        })
        const p = parsePr(stdout)
        if (p?.number === n) list[list.findIndex((x) => x.number === n)] = p
      } catch {
        // The record at hand stays.
      }
    }
  }

  function prs(repo: string, opts: { maxAgeMs?: number } = {}): Promise<PrRead> {
    const k = key(repo)
    let s = prState.get(k)
    if (!s) prState.set(k, (s = { current: null, previous: null, inflight: null }))
    const st = s
    if (st.inflight) return st.inflight
    const maxAge = opts.maxAgeMs ?? POLL_MS
    if (st.current && deps.now() - st.current.at < maxAge) {
      return Promise.resolve({ status: 'ok', current: st.current, previous: st.previous })
    }
    const served = (status: PrRead['status'], error?: unknown): PrRead => ({
      status,
      current: st.current,
      previous: st.previous,
      ...(error === undefined ? {} : { error })
    })
    if (deps.readsPaused()) return Promise.resolve(served('paused'))
    const read = async (): Promise<PrRead> => {
      try {
        // Both at once: a read takes as long as the slower list, not as both. Both are waited for, so a
        // failed read leaves no list running into the next one.
        const [o, a] = await Promise.allSettled([
          prList(k, 'open', READER_OPEN_PR_LIMIT),
          prList(k, 'all', READER_PR_LIMIT)
        ])
        if (o.status === 'rejected') throw o.reason
        if (a.status === 'rejected') throw a.reason
        const open = o.value
        const all = a.value
        if (open === null || all === null) return served('failed')
        const list = mergePrLists(open, all)
        await readByNumber(k, st.current?.prs ?? [], list, unconfirmedOpenNumbers(open, all))
        st.previous = st.current
        st.current = { prs: list, at: deps.now() }
        return served('ok')
      } catch (err) {
        const c = classifyReaderError(err)
        return served(c.kind === 'not-modified' ? 'failed' : c.kind, err)
      }
    }
    st.inflight = read().then((r) => {
      st.inflight = null
      announce(k, r)
      return r
    })
    return st.inflight
  }

  /**
   * One conditional `gh api -i` read of `pathFor(cursor, page, before)`, following `Link: rel="next"`
   * up to {@link READER_MAX_PAGES} (review finding 4). The first call sets the cursor to now and reads
   * nothing (a baseline: R-9). A 304, or a call before `X-Poll-Interval` allows, is `unchanged`. Only
   * the first page asks with the ETag, and an ETag is kept only for a whole read of one page.
   */
  function conditionalRead(
    c: Conditional,
    pathFor: (cursor: string, page: number, before?: string) => string,
    cwd: string | undefined
  ): Promise<PagedAnswer> {
    if (c.inflight) return c.inflight
    if (c.cursor === null) {
      c.cursor = new Date(deps.now()).toISOString()
      return Promise.resolve({ status: 'ok', bodies: [], more: false, since: c.cursor })
    }
    const since = c.cursor
    const before = c.before ?? undefined
    const none = (status: ReadStatus): PagedAnswer => ({ status, bodies: [], more: false, since })
    if (deps.readsPaused()) return Promise.resolve(none('paused'))
    if (deps.now() < c.notBefore) return Promise.resolve(none('unchanged'))
    const wait = (headers: Record<string, string>): void => {
      c.notBefore = deps.now() + (pollIntervalHeaderMs(headers) ?? 0)
    }
    c.inflight = (async (): Promise<PagedAnswer> => {
      const bodies: string[] = []
      let etag: string | null = null
      let more = false
      try {
        for (let page = 1; page <= READER_MAX_PAGES; page++) {
          const args = ['api', '-i']
          if (page === 1 && c.etag && !before) args.push('-H', `If-None-Match: ${c.etag}`)
          args.push(pathFor(since, page, before))
          const { stdout } = await deps.runGh(args, {
            ...API_OPTS,
            cwd,
            consumer: 'automations',
            resource: 'rest'
          })
          const answer = parseApiInclude(stdout)
          if (!answer) return none('failed')
          if (page === 1) wait(answer.headers)
          if (answer.status === 304 && page === 1) return none('unchanged')
          if (answer.status !== 200) return none('failed')
          bodies.push(answer.body)
          if (page === 1) etag = answer.headers.etag ?? null
          if (!hasNextPage(answer.headers)) break
          if (page === READER_MAX_PAGES) more = true
        }
        c.etag = bodies.length === 1 && !before ? etag : null
        return { status: 'ok', bodies, more, since }
      } catch (err) {
        const k = classifyReaderError(err)
        if (k.kind === 'not-modified' && bodies.length === 0) {
          wait(k.headers)
          return none('unchanged')
        }
        return none(k.kind === 'not-modified' ? 'failed' : k.kind)
      } finally {
        c.inflight = null
      }
    })()
    return c.inflight
  }

  /** Move a conditional read's cursor; a new cursor is a new URL, so its ETag no longer applies. */
  function moveCursor(c: Conditional, next: string): void {
    if (next !== c.cursor) {
      c.cursor = next
      c.etag = null
    }
  }

  async function notifications(): Promise<NotificationsRead> {
    const r = await conditionalRead(
      notif,
      (cursor, page, before) => notificationsPath(cursor, page, before),
      undefined
    )
    let items: ReaderNotification[] = []
    if (r.status === 'ok' && notif.cursor !== null) {
      const all = r.bodies.flatMap((b) => parseNotifications(b, null))
      items = r.bodies.flatMap((b) => parseNotifications(b, notifRepos))
      const newest = latestUpdatedAt(notif.pendingNewest ?? notif.cursor, all)
      if (r.more) {
        // Newest first: what is unread is older than this read, so the cursor waits and the next
        // read continues before the oldest time read here.
        notif.pendingNewest = newest
        notif.before = oldestUpdatedAt(all) ?? notif.before
        notif.etag = null
      } else {
        notif.pendingNewest = null
        notif.before = null
        moveCursor(notif, newest)
      }
    }
    return { status: r.status, items, cursor: notif.cursor ?? '', since: r.since }
  }

  async function issues(repo: string): Promise<IssuesRead> {
    const k = key(repo)
    let c = issueState.get(k)
    if (!c) issueState.set(k, (c = conditional()))
    const r = await conditionalRead(c, (cursor, page) => issuesPath(cursor, page), k)
    if (r.status !== 'ok') return { status: r.status, items: [], since: r.since }
    const items = r.bodies.flatMap((b) => parseIssues(b))
    // Oldest first: what a bounded read leaves unread is newer than the last item it read.
    if (c.cursor !== null) moveCursor(c, latestUpdatedAt(c.cursor, items))
    return { status: 'ok', items, since: r.since }
  }

  async function collaborators(repo: string): Promise<CollaboratorsRead> {
    const k = key(repo)
    const hit = collab.get(k)
    if (hit && deps.now() - hit.at < COLLABORATORS_TTL_MS)
      return { status: 'ok', logins: hit.logins }
    if (deps.readsPaused()) return { status: 'paused', logins: hit?.logins ?? [] }
    try {
      const { stdout } = await deps.runGh(['api', COLLABORATORS_PATH], {
        ...API_OPTS,
        cwd: k,
        consumer: 'automations',
        resource: 'rest'
      })
      const logins = parseCollaborators(stdout)
      collab.set(k, { at: deps.now(), logins })
      return { status: 'ok', logins }
    } catch (err) {
      const c = classifyReaderError(err)
      return { status: c.kind === 'not-modified' ? 'failed' : c.kind, logins: hit?.logins ?? [] }
    }
  }

  function rest(apiPath: string, opts: { maxAgeMs?: number } = {}): Promise<RestPage> {
    const hit = restCache.get(apiPath)
    const maxAgeMs = opts.maxAgeMs ?? freshMs()
    if (hit && deps.now() - hit.at < maxAgeMs) return Promise.resolve(hit.page)
    const running = restInflight.get(apiPath)
    if (running) return running
    const fail = (status: ReaderFailure): RestPage => ({ status, headers: {}, body: '' })
    if (deps.readsPaused()) return Promise.resolve(fail('paused'))
    const keep = (etag: string | null, page: RestPage): RestPage => {
      restCache.delete(apiPath)
      restCache.set(apiPath, { at: deps.now(), etag, page })
      while (restCache.size > REST_CACHE_MAX) {
        restCache.delete(restCache.keys().next().value as string)
      }
      return page
    }
    const read = (async (): Promise<RestPage> => {
      const args = ['api', '-i']
      if (hit?.etag) args.push('-H', `If-None-Match: ${hit.etag}`)
      args.push(apiPath)
      try {
        const { stdout } = await deps.runGh(args, {
          ...API_OPTS,
          consumer: 'automations',
          resource: 'rest'
        })
        const answer = parseApiInclude(stdout)
        if (answer?.status === 304 && hit) return keep(hit.etag, hit.page)
        if (!answer || answer.status !== 200) return fail('failed')
        return keep(answer.headers.etag ?? null, {
          status: 'ok',
          headers: answer.headers,
          body: answer.body
        })
      } catch (err) {
        const k = classifyReaderError(err)
        if (k.kind === 'not-modified') return hit ? keep(hit.etag, hit.page) : fail('failed')
        return fail(k.kind)
      } finally {
        restInflight.delete(apiPath)
      }
    })()
    restInflight.set(apiPath, read)
    return read
  }

  async function teams(): Promise<TeamsRead> {
    const page = await rest(TEAMS_PATH, { maxAgeMs: TEAMS_TTL_MS })
    return page.status === 'ok'
      ? { status: 'ok', teams: parseTeams(page.body) }
      : { status: page.status, teams: new Set() }
  }

  function emit(e: ReaderEvent): void {
    for (const fn of listeners) {
      try {
        fn(e)
      } catch (err) {
        console.error('[github-reader] listener failed', err)
      }
    }
  }

  /** Tell the listeners about one PR read of `repo`, and note that a demanded repo has had a good one. */
  function announce(repo: string, read: PrRead): void {
    if (read.status === 'ok' && demand.prRepos.includes(repo)) handed.add(repo)
    emit({ kind: 'prs', repo, read })
  }

  const unique = (xs: string[], norm: (x: string) => string): string[] => [...new Set(xs.map(norm))]
  const hasDemand = (): boolean =>
    demand.prRepos.length + demand.issueRepos.length + demand.notificationRepos.length > 0

  function interval(): number | null {
    return pollIntervalMs({
      repoCount: new Set([...demand.prRepos, ...demand.issueRepos]).size,
      throttle: deps.throttle(),
      paused: deps.readsPaused()
    })
  }

  /** A little younger than the poll period, so each period reads once. */
  function freshMs(): number {
    return Math.max(0, (interval() ?? POLL_MS) - 1000)
  }

  async function beat(): Promise<void> {
    const every = interval()
    if (every === null) return
    // The demand as the beat starts: a change during it is the next beat's (single flight).
    const d = demand
    // Ask for a read a little younger than the period, so each beat reads once.
    const maxAgeMs = Math.max(0, every - 1000)
    for (const repo of d.prRepos) {
      const read = await prs(repo, { maxAgeMs })
      // `prs()` announced it if it ran `gh`. One served from memory is news only to a repo demanded
      // after a screen read it: it is that repo's baseline.
      if (read.status === 'ok' && !handed.has(repo) && demand.prRepos.includes(repo)) {
        announce(repo, read)
      }
    }
    for (const repo of d.issueRepos) emit({ kind: 'issues', repo, read: await issues(repo) })
    if (d.notificationRepos.length > 0) emit({ kind: 'notifications', read: await notifications() })
  }

  /** A beat is in flight; a demand change meanwhile asks for one more right after it (finding 2). */
  let beating = false
  let rerun = false

  function schedule(ms: number): void {
    timer = deps.setTimeout(() => {
      timer = null
      beating = true
      void beat()
        .catch((err) => console.error('[github-reader] beat failed', err))
        .finally(() => {
          beating = false
          const again = rerun
          rerun = false
          if (hasDemand() && timer === null) schedule(again ? 0 : (interval() ?? POLL_MS))
        })
    }, ms)
  }

  function clear(): void {
    if (timer !== null) deps.clearTimeout(timer)
    timer = null
  }

  return {
    prs,
    lastPrs: (repo) => prState.get(key(repo))?.current ?? null,
    freshMs,
    notifications,
    issues,
    collaborators,
    rest,
    teams,
    setNotificationCursor(iso) {
      notif.cursor = iso
      notif.etag = null
    },
    notificationCursor: () => notif.cursor,
    setDemand(d) {
      demand = {
        prRepos: unique(d.prRepos, key),
        issueRepos: unique(d.issueRepos, key),
        notificationRepos: unique(d.notificationRepos, (x) => x)
      }
      notifRepos = new Set(demand.notificationRepos.map((r) => r.toLowerCase()))
      for (const repo of handed) if (!demand.prRepos.includes(repo)) handed.delete(repo)
      if (!hasDemand()) {
        clear()
        rerun = false
      } else if (beating) rerun = true
      else if (timer === null) schedule(0)
    },
    onRead(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    beat,
    stop() {
      demand = { prRepos: [], issueRepos: [], notificationRepos: [] }
      notifRepos = new Set()
      handed.clear()
      rerun = false
      clear()
    }
  }
}

/** The real I/O behind the app's reader (a test seam builds a fresh reader over the same). */
export const githubReaderDeps: ReaderDeps = {
  runGh,
  now: () => Date.now(),
  throttle: throttleState,
  readsPaused: githubReadsPaused,
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return t
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}

/** The app's one reader. */
export const githubReader: GithubReader = createGithubReader(githubReaderDeps)
