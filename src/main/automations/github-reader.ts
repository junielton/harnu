/**
 * Automations P5 S-1 — the shared GitHub reader (R-1 of
 * `docs/specs/2026-12-11-automations-p5-events/spec.md`).
 *
 * One reader for the app, so ten automations on one repo cost the reads of one (PRD AC-19, D-11):
 *
 *  - `prs(repo, { maxAgeMs })`: one `gh pr list --state all --limit 100` per repo root, single flight,
 *    served while younger than `maxAgeMs`, with the previous read kept so sources can diff.
 *  - `notifications()`: one app-wide conditional read of `/notifications` since a cursor, never faster
 *    than GitHub's `X-Poll-Interval`; a 304 costs nothing. Filtered to repos with a live PR trigger.
 *  - `issues(repo)`: the same conditional pattern for one repo.
 *  - `collaborators(repo)`: the people who can push, cached a day.
 *
 * It polls what {@link GithubReader.setDemand} names, every minute (two past ten repos, five at `low`,
 * never while reads are paused), and tells {@link GithubReader.onRead} listeners about every read.
 * Every call goes through `runGh` as consumer `automations`. A missing `gh`, a signed-out one and a repo
 * without a GitHub remote are statuses it returns, never throws. Nothing calls it yet: the GitHub event
 * sources (S-3) feed its demand, and milestone 2 moves the PR stack, the mission facts and the review
 * pane onto `prs()`.
 */

import * as path from 'node:path'
import type { ThrottleState } from '../github-budget-core'
import { runGh, type GhResult, type GhRunOptions } from '../gh-runner'
import { githubReadsPaused, throttleState } from '../github-budget-tracker'
import { GH_PR_LIST_OPTS } from '../reaper/scan-core'
import {
  COLLABORATORS_PATH,
  POLL_MS,
  READER_PR_FIELDS,
  READER_PR_LIMIT,
  classifyReaderError,
  issuesPath,
  latestUpdatedAt,
  notificationsPath,
  parseApiInclude,
  parseCollaborators,
  parseIssues,
  parseNotifications,
  parsePrList,
  pollIntervalHeaderMs,
  pollIntervalMs,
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
}

export interface NotificationsRead {
  status: ReadStatus
  /** Threads updated since the cursor, of the repos with a live PR trigger. */
  items: ReaderNotification[]
  /** The cursor after this read (S-3 stores it, R-9). */
  cursor: string
}

export interface IssuesRead {
  status: ReadStatus
  items: ReaderIssue[]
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

export type ReaderEvent =
  | { kind: 'prs'; repo: string; read: PrRead }
  | { kind: 'notifications'; read: NotificationsRead }
  | { kind: 'issues'; repo: string; read: IssuesRead }

export interface GithubReader {
  prs(repo: string, opts?: { maxAgeMs?: number }): Promise<PrRead>
  notifications(): Promise<NotificationsRead>
  issues(repo: string): Promise<IssuesRead>
  collaborators(repo: string): Promise<CollaboratorsRead>
  setNotificationCursor(iso: string): void
  notificationCursor(): string | null
  setDemand(demand: ReaderDemand): void
  onRead(listener: (e: ReaderEvent) => void): () => void
  /** One poll pass over the current demand. */
  beat(): Promise<void>
  /** Stop polling (demand is dropped). */
  stop(): void
}

/** The collaborators read is cached a day (R-10). */
export const COLLABORATORS_TTL_MS = 24 * 3_600_000

const API_OPTS = { windowsHide: true, timeout: 30_000, maxBuffer: 16 << 20 } as const

/** A conditional REST read's state: where it reads from, its ETag, and when it may ask again. */
interface Conditional {
  cursor: string | null
  etag: string | null
  notBefore: number
  inflight: Promise<{ status: ReadStatus; body: string }> | null
}

const conditional = (): Conditional => ({ cursor: null, etag: null, notBefore: 0, inflight: null })

export function createGithubReader(deps: ReaderDeps): GithubReader {
  const prState = new Map<
    string,
    { current: PrSnapshot | null; previous: PrSnapshot | null; inflight: Promise<PrRead> | null }
  >()
  const notif = conditional()
  const issueState = new Map<string, Conditional>()
  const collab = new Map<string, { at: number; logins: string[] }>()
  const listeners = new Set<(e: ReaderEvent) => void>()
  let demand: ReaderDemand = { prRepos: [], issueRepos: [], notificationRepos: [] }
  let notifRepos = new Set<string>()
  let timer: unknown = null

  const key = (repo: string): string => path.resolve(repo)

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
    const served = (status: PrRead['status']): PrRead => ({
      status,
      current: st.current,
      previous: st.previous
    })
    if (deps.readsPaused()) return Promise.resolve(served('paused'))
    st.inflight = (async (): Promise<PrRead> => {
      try {
        const { stdout } = await deps.runGh(
          [
            'pr',
            'list',
            '--state',
            'all',
            '--limit',
            String(READER_PR_LIMIT),
            '--json',
            READER_PR_FIELDS
          ],
          { ...GH_PR_LIST_OPTS, cwd: k, consumer: 'automations', resource: 'graphql' }
        )
        const list = parsePrList(stdout)
        if (list === null) return served('failed')
        st.previous = st.current
        st.current = { prs: list, at: deps.now() }
        return served('ok')
      } catch (err) {
        const c = classifyReaderError(err)
        return served(c.kind === 'not-modified' ? 'failed' : c.kind)
      } finally {
        st.inflight = null
      }
    })()
    return st.inflight
  }

  /**
   * One conditional `gh api -i` read of `pathFor(cursor)`. The first call sets the cursor to now and
   * reads nothing (a baseline: R-9). A 304, or a call before `X-Poll-Interval` allows, is `unchanged`.
   */
  function conditionalRead(
    c: Conditional,
    pathFor: (cursor: string) => string,
    cwd: string | undefined
  ): Promise<{ status: ReadStatus; body: string }> {
    if (c.inflight) return c.inflight
    if (c.cursor === null) {
      c.cursor = new Date(deps.now()).toISOString()
      return Promise.resolve({ status: 'ok', body: '[]' })
    }
    if (deps.readsPaused()) return Promise.resolve({ status: 'paused', body: '[]' })
    if (deps.now() < c.notBefore) return Promise.resolve({ status: 'unchanged', body: '[]' })
    const args = ['api', '-i']
    if (c.etag) args.push('-H', `If-None-Match: ${c.etag}`)
    args.push(pathFor(c.cursor))
    const wait = (headers: Record<string, string>): void => {
      c.notBefore = deps.now() + (pollIntervalHeaderMs(headers) ?? 0)
    }
    c.inflight = (async (): Promise<{ status: ReadStatus; body: string }> => {
      try {
        const { stdout } = await deps.runGh(args, {
          ...API_OPTS,
          cwd,
          consumer: 'automations',
          resource: 'rest'
        })
        const answer = parseApiInclude(stdout)
        if (!answer) return { status: 'failed', body: '[]' }
        wait(answer.headers)
        if (answer.status === 304) return { status: 'unchanged', body: '[]' }
        if (answer.status !== 200) return { status: 'failed', body: '[]' }
        c.etag = answer.headers.etag ?? null
        return { status: 'ok', body: answer.body }
      } catch (err) {
        const k = classifyReaderError(err)
        if (k.kind === 'not-modified') {
          wait(k.headers)
          return { status: 'unchanged', body: '[]' }
        }
        return { status: k.kind, body: '[]' }
      } finally {
        c.inflight = null
      }
    })()
    return c.inflight
  }

  /** Move a conditional read's cursor; a new cursor is a new URL, so its ETag no longer applies. */
  function advance(c: Conditional, items: readonly { updatedAt: string }[]): void {
    if (c.cursor === null) return
    const next = latestUpdatedAt(c.cursor, items)
    if (next !== c.cursor) {
      c.cursor = next
      c.etag = null
    }
  }

  async function notifications(): Promise<NotificationsRead> {
    const r = await conditionalRead(notif, notificationsPath, undefined)
    let items: ReaderNotification[] = []
    if (r.status === 'ok') {
      advance(notif, parseNotifications(r.body, null))
      items = parseNotifications(r.body, notifRepos)
    }
    return { status: r.status, items, cursor: notif.cursor ?? '' }
  }

  async function issues(repo: string): Promise<IssuesRead> {
    const k = key(repo)
    let c = issueState.get(k)
    if (!c) issueState.set(k, (c = conditional()))
    const r = await conditionalRead(c, issuesPath, k)
    if (r.status !== 'ok') return { status: r.status, items: [] }
    const items = parseIssues(r.body)
    advance(c, items)
    return { status: 'ok', items }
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

  function emit(e: ReaderEvent): void {
    for (const fn of listeners) {
      try {
        fn(e)
      } catch (err) {
        console.error('[github-reader] listener failed', err)
      }
    }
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

  async function beat(): Promise<void> {
    const every = interval()
    if (every === null) return
    // Ask for a read a little younger than the period, so each beat reads once.
    const maxAgeMs = Math.max(0, every - 1000)
    for (const repo of demand.prRepos)
      emit({ kind: 'prs', repo, read: await prs(repo, { maxAgeMs }) })
    for (const repo of demand.issueRepos) emit({ kind: 'issues', repo, read: await issues(repo) })
    if (demand.notificationRepos.length > 0)
      emit({ kind: 'notifications', read: await notifications() })
  }

  function schedule(ms: number): void {
    timer = deps.setTimeout(() => {
      timer = null
      void beat()
        .catch((err) => console.error('[github-reader] beat failed', err))
        .finally(() => {
          if (hasDemand() && timer === null) schedule(interval() ?? POLL_MS)
        })
    }, ms)
  }

  function clear(): void {
    if (timer !== null) deps.clearTimeout(timer)
    timer = null
  }

  return {
    prs,
    notifications,
    issues,
    collaborators,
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
      notifRepos = new Set(demand.notificationRepos)
      if (!hasDemand()) clear()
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
      clear()
    }
  }
}

/** The app's one reader. */
export const githubReader: GithubReader = createGithubReader({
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
})
