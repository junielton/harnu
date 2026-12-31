/**
 * Automations phase 6, S-2: facts and wakes from the sources
 * (`docs/specs/2026-12-22-automations-p6-workers/spec.md` § Ends when, § Wakes when).
 *
 * Workers are a second consumer of phase 5's sources. This turns the shared reader's PR reads, the
 * mission pass, the board and the clock into `jobs-core.ts` inputs. A change is always the difference
 * between a job's stored `facts` and what is read now, so what happened while Harnu was closed is found
 * the same way as what happens while it runs. A finish fact that cannot be read at boot holds the
 * job's wakes until it is (`facts.prUnread`, `facts.stepUnread`).
 *
 * A wake line carries only PR numbers, shas, ids, enum words and logins that pass `safeToken`: no
 * title, body, branch or check name ever reaches it. A review or comment wakes only when its author can
 * push to the repo and is not the operator.
 *
 * Every effect is injected. The engine (`jobs-shell.ts`) supplies the store and the state machine; the
 * real GitHub and local effects are `workerGithubDeps` and `workerLocalDeps` in the two wiring files.
 */

import * as path from 'node:path'
import type { CardLite, EventSourceDeps } from './event-sources'
import {
  cardMovedEvent,
  hashOf,
  prDiffEvents,
  REPO_RE,
  rollupOf,
  safeToken,
  stepDoneEvents,
  type CheckRollup
} from './events-core'
import { prConversation, readPages } from './github-confirm'
import { newReplies, parseComments, parseReviews } from './github-confirm-core'
import type { GithubReader } from './github-reader'
import { GITHUB_LOGIN_RE, parseCollaborators, type ReaderPr } from './github-reader-core'
import type {
  FinishOutcome,
  JobFacts,
  JobInput,
  JobReading,
  WakeEvent,
  WorkerJob
} from './jobs-types'
import { missedTime } from './times-core'

/** The derived step states of one mission. */
export interface MissionSteps {
  missionId: string
  states: Readonly<Record<string, string>>
}

/**
 * Derive each of `ids`, leaving out the ones that fail, so one bad mission holds no other job. Rejects
 * when `also`, a job's finish mission, is the one that failed or its file is among `unreadable`.
 */
export async function settleMissionSteps(
  ids: readonly string[],
  derive: (missionId: string) => Promise<MissionSteps['states']>,
  also?: string,
  unreadable: readonly string[] = []
): Promise<MissionSteps[]> {
  if (also && unreadable.some((n) => n.startsWith(`${also}-`) || n.startsWith(`${also}.`))) {
    throw new Error(`the record of ${also} cannot be read`)
  }
  const settled = await Promise.allSettled(ids.map((id) => derive(id)))
  return settled.flatMap((r, i) => {
    if (r.status === 'fulfilled') return [{ missionId: ids[i], states: r.value }]
    if (ids[i] === also) throw r.reason
    console.warn(`[workers] could not derive the steps of ${ids[i]}:`, r.reason)
    return []
  })
}

export interface JobSourceDeps {
  /** The reader as a consumer of its own (`shareDemand`): its demand and stop touch no one else's. */
  reader: Pick<GithubReader, 'setDemand' | 'onRead' | 'stop' | 'prs' | 'rest'>
  /** The stored jobs as they are now. */
  jobs(): readonly WorkerJob[]
  /** Run `step(job, input)` in the store's transaction and carry out its effects. */
  apply(jobId: string, input: JobInput): void | Promise<void>
  /** The operator's `gh` login, or `null` while it is not known. */
  viewer(): string | null
  /** The main checkout of a folder: the reader's key for its repo. */
  mainCheckout(folder: string): string
  missionRoot(folder: string): string
  observeSteps: EventSourceDeps['observeSteps']
  watchCards: EventSourceDeps['watchCards']
  /** The board of `folder` as it is now, for the boot read. */
  readCards(folder: string): Promise<CardLite[]>
  /**
   * The open missions of `root` (and mission `also`, open or not) as they derive now, for the boot
   * read and a held job's retry. A mission that cannot be read is left out; rejects when `also` is
   * that one, or when none can be read.
   */
  readSteps(root: string, also?: string): Promise<MissionSteps[]>
  now(): number
  /** IANA name of the zone a time of day is read in. */
  timeZone(): string
  log?(line: string): void
}

export interface JobSources {
  /**
   * Read once for every stored job and feed each one `boot`, then keep watching. Everything a job
   * hears afterwards waits behind its `boot`. Resolves once every `boot` is fed.
   */
  start(): Promise<void>
  /** Set the demand and the watches from the stored jobs, on every change of the store. */
  reconcile(): void
  /**
   * The times of day, and another read for every held job. Call on the engine's 30 s beat; it
   * resolves when those reads do, so the beat need not wait for it.
   */
  beat(): Promise<void>
  /** Resolves once every read in flight was applied. */
  idle(): Promise<void>
  dispose(): void
}

const HOUR_MS = 60 * 60_000
/** The collaborators read is cached this long (R-10), and a failed one is not repeated this long. */
const PEOPLE_TTL_MS = 24 * HOUR_MS
const PEOPLE_RETRY_MS = 15 * 60_000
/** How far before the last read's `updatedAt` the conversation is read again, for a late listing. */
const CURSOR_OVERLAP_MS = 5 * 60_000
const FULL_SHA = /^[0-9a-f]{40}$/

type Reading = Required<Pick<JobReading, 'events'>> & JobReading & { facts: Partial<JobFacts> }

const empty = (): Reading => ({ facts: {}, events: [] })

function merge(into: Reading, from: JobReading): void {
  Object.assign(into.facts, from.facts)
  if (from.finish) into.finish = from.finish
  if (from.quiet) into.quiet = true
  into.events.push(...(from.events ?? []))
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}

function json(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

/** A login a wake line may carry: GitHub's shape, and a plain token (so no `[bot]`). */
const lineLogin = (v: unknown): string | undefined =>
  typeof v === 'string' && GITHUB_LOGIN_RE.test(v) ? safeToken(v) : undefined

const sameLogin = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase()

const joined = (...parts: Array<string | undefined>): string => parts.filter(Boolean).join(' · ')

/** A repo that may be written into a REST path. */
const validRepo = (repo: string): boolean => REPO_RE.test(repo) && !/\/\.{1,2}$/.test(repo)

const isLive = (job: WorkerJob): boolean => job.state !== 'finished'

type PrWake = Extract<WorkerJob['wakes'][number], { kind: 'pr' }>['on']

const wakesOnPr = (job: WorkerJob, ...ons: PrWake[]): boolean =>
  job.wakes.some((w) => w.kind === 'pr' && ons.includes(w.on))

type Target = { repo: string; number?: number; branch?: string }

/** The PR a job is about: its finish's, the one it was handed, or its checks branch's. */
function target(job: WorkerJob): Target | null {
  const f = job.finish
  const t: Target | null =
    f.kind === 'pr'
      ? { repo: f.repo, number: f.number }
      : job.pr
        ? { repo: job.pr.repo, number: job.pr.number }
        : f.kind === 'checks'
          ? job.facts.prNumber !== undefined
            ? { repo: f.repo, number: job.facts.prNumber }
            : { repo: f.repo, branch: f.branch }
          : null
  if (!t || !validRepo(t.repo)) return null
  if (t.number !== undefined && !(Number.isSafeInteger(t.number) && t.number > 0)) return null
  return t
}

const needsPr = (job: WorkerJob): boolean =>
  target(job) !== null &&
  (job.finish.kind === 'pr' ||
    job.finish.kind === 'checks' ||
    job.wakes.some((w) => w.kind === 'pr'))

/** Whether a PR record belongs to `repo`, by its URL when it has one. */
function ofRepo(p: ReaderPr, repo: string): boolean {
  const m = typeof p.url === 'string' ? /\/\/[^/]+\/([^/]+\/[^/]+)\/pull\//.exec(p.url) : null
  return !m || m[1].toLowerCase() === repo.toLowerCase()
}

/** A `repos/{repo}/pulls/{n}` answer as the reader's PR record. It has no check rollup. */
function restPr(body: string, number: number): ReaderPr | undefined {
  const p = obj(json(body))
  if (p.number !== number || typeof p.state !== 'string') return undefined
  return {
    number,
    state: p.merged === true ? 'MERGED' : p.state === 'closed' ? 'CLOSED' : 'OPEN',
    headRefOid: obj(p.head).sha,
    mergeable: p.mergeable === true ? 'MERGEABLE' : p.mergeable === false ? 'CONFLICTING' : null,
    updatedAt: p.updated_at,
    url: p.html_url,
    mergedBy: obj(p.merged_by)
  }
}

/** A rollup as `statusCheckRollup` entries, so `prDiffEvents` can read the last known one. */
const ROLLUP_ENTRIES: Record<string, unknown[]> = {
  failing: [{ conclusion: 'FAILURE' }],
  passing: [{ conclusion: 'SUCCESS' }],
  pending: [{ status: 'PENDING' }]
}

/**
 * What one read of its PR says to one job, against the job's stored facts. The first read is the
 * baseline: it wakes nothing and counts no green, since the worker's first turn sees that PR itself.
 */
function prReading(job: WorkerJob, p: ReaderPr, repo: string, now: number): Reading {
  const out = empty()
  const was = job.facts
  const baseline = was.pr === undefined
  const state = p.state === 'MERGED' || p.state === 'CLOSED' ? p.state : 'OPEN'
  const head =
    typeof p.headRefOid === 'string' && FULL_SHA.test(p.headRefOid) ? p.headRefOid : undefined
  const sameHead = head !== undefined && head === was.headSha
  const read = rollupOf(p)
  // No rollup on the same head is a gap in the read, not a change.
  const checks = (read === 'unknown' && sameHead ? (was.checks ?? read) : read) as CheckRollup
  const mergeable =
    p.mergeable === 'CONFLICTING' || p.mergeable === 'MERGEABLE' ? p.mergeable : undefined

  out.facts.pr = state
  out.facts.checks = checks
  if (head) out.facts.headSha = head
  if (mergeable) out.facts.mergeable = mergeable
  if (mergeable === 'CONFLICTING' && head) out.facts.conflictSha = head
  const over: FinishOutcome | undefined =
    state === 'OPEN' ? undefined : state === 'MERGED' ? 'done' : 'closed-unmerged'

  if (job.finish.kind === 'pr' && p.number === job.finish.number && over) out.finish = over
  if (job.finish.kind === 'checks') {
    // Kept, so the PR is still found by its number once it is merged or closed.
    out.facts.prNumber = p.number
    const before = was.greens ?? 0
    const completed =
      !baseline && checks === 'passing' && !(was.checks === 'passing' && head === was.headSha)
    const greens = checks === 'failing' || baseline ? 0 : completed ? before + 1 : before
    out.facts.greens = greens
    if (completed && head) out.facts.greenSha = head
    if (greens >= Math.max(1, job.finish.times)) out.finish = 'done'
    // No more checks will run on it.
    else if (over) out.finish = over
  }
  if (out.finish || baseline || state !== 'OPEN') return out

  const about = `PR #${p.number}`
  const short = head?.slice(0, 7)
  if (wakesOnPr(job, 'check-red')) {
    const prev: ReaderPr = {
      number: p.number,
      state: was.pr,
      headRefOid: was.headSha,
      statusCheckRollup: ROLLUP_ENTRIES[was.checks ?? ''] ?? []
    }
    const next: ReaderPr = { ...p, statusCheckRollup: ROLLUP_ENTRIES[checks] ?? [] }
    const red = prDiffEvents([prev], [next], {
      folder: job.folder,
      repo,
      viewer: null,
      at: now
    }).find((e) => e.on === 'check-red')
    if (red) {
      out.events.push({
        // One per completion: a re-run of the same head that fails again wakes again.
        key: `${red.key}:${now}`,
        line: joined('check failed', about, short),
        label: 'check failed',
        about
      })
    }
  }
  // `UNKNOWN` is not kept, so a push that conflicts again shows only in its head.
  const newConflict =
    was.mergeable !== 'CONFLICTING' ||
    (head !== undefined && was.conflictSha !== undefined && was.conflictSha !== head)
  if (wakesOnPr(job, 'conflict') && mergeable === 'CONFLICTING' && newConflict) {
    out.events.push({
      key: `pr:${repo}#${p.number}:conflict:${short ?? 'nosha'}:${now}`,
      line: joined('conflict', about, short),
      label: 'conflict',
      about
    })
  }
  return out
}

/** Each review's state as the enum word a line may carry. */
function reviewWords(bodies: readonly string[]): Map<number, string> {
  const out = new Map<number, string>()
  for (const body of bodies) {
    const list = json(body)
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      const r = obj(raw)
      if (typeof r.id !== 'number') continue
      out.set(
        r.id,
        r.state === 'CHANGES_REQUESTED'
          ? 'changes requested'
          : r.state === 'APPROVED'
            ? 'approval'
            : 'review'
      )
    }
  }
  return out
}

/** A time of day that passed since the job started: the latest one, once. */
function timeEvents(job: WorkerJob, now: number, tz: string): WakeEvent[] {
  let latest: number | null = null
  for (const t of job.wakes) {
    if (t.kind !== 'times') continue
    try {
      const at = missedTime(t, job.startedAt, now, tz)
      if (at !== null && (latest === null || at > latest)) latest = at
    } catch {
      // A trigger written wrong wakes nothing.
    }
  }
  if (latest === null) return []
  const t = target(job)
  const about = t?.number !== undefined ? `PR #${t.number}` : undefined
  const event: WakeEvent = {
    key: `time:${latest}`,
    line: joined('time of day', about),
    label: 'time of day'
  }
  return [about ? { ...event, about } : event]
}

const needsSteps = (job: WorkerJob): boolean =>
  job.finish.kind === 'step' || job.wakes.some((w) => w.kind === 'mission')

const isDone = (card: CardLite): boolean => card.status === 'done' && !card.botMoved

const hearsCards = (job: WorkerJob): boolean => job.wakes.some((w) => w.kind === 'card')

/** A stored digest back as an object; empty when there is none or it is not one. */
const parsed = (digest: string | undefined): Record<string, unknown> => obj(json(digest ?? ''))

/** One spelling per content, since facts are compared as strings. */
const digestOf = (entries: Record<string, unknown>): string =>
  JSON.stringify(Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : 1))))

/**
 * What one mission's step states say to one job: its step finish, and for a mission wake the steps that
 * moved into done since the states in `facts.stepsSeen`. A mission not seen before is the baseline.
 */
function stepReading(
  job: WorkerJob,
  missionId: string,
  states: MissionSteps['states'],
  now: number
): Reading {
  const out = empty()
  const f = job.finish
  if (f.kind === 'step' && f.missionId === missionId) {
    if (states[f.stepId] === 'done') out.finish = 'done'
    if (job.facts.stepUnread) out.facts.stepUnread = false
  }
  // A step worker hears its own mission's other steps; any other worker hears every mission.
  const hears =
    job.wakes.some((w) => w.kind === 'mission') && (f.kind !== 'step' || f.missionId === missionId)
  if (!hears) return out
  const seen = parsed(job.facts.stepsSeen)
  const last = seen[missionId]
  const prev = last
    ? Object.fromEntries(
        Object.entries(obj(last)).map(([id, done]) => [id, done ? 'done' : 'todo'])
      )
    : undefined
  out.events = stepDoneEvents(prev, states, { folder: job.folder, missionId, at: now })
    .filter((e) => f.kind !== 'step' || !e.subject.endsWith(`#${f.stepId}`))
    .map((e) => ({
      key: e.key,
      line: joined('step done', ...e.subject.slice('mission:'.length).split('#')),
      label: 'step done'
    }))
  seen[missionId] = parsed(
    digestOf(
      Object.fromEntries(Object.entries(states).map(([id, s]) => [id, s === 'done' ? 1 : 0]))
    )
  )
  out.facts.stepsSeen = digestOf(seen)
  return out
}

/**
 * The cards of a job's folder that changed status since `facts.cardsSeen`, those its deal names. A card
 * not seen before wakes nothing, nor does a bot's move. An empty read keeps what was seen.
 */
function cardReading(job: WorkerJob, cards: readonly CardLite[], now: number): Reading {
  const out = empty()
  if (!hearsCards(job) || cards.length === 0) return out
  const seen = parsed(job.facts.cardsSeen)
  const next: Record<string, unknown> = {}
  for (const card of cards) {
    const key = hashOf(card.slug)
    next[key] = card.status
    const before = seen[key]
    if (typeof before !== 'string' || card.botMoved) continue
    const moved = cardMovedEvent({ status: before }, card, job.folder, now)
    if (!moved) continue
    if (!job.wakes.some((w) => w.kind === 'card' && (!w.to || w.to === moved.to))) continue
    out.events.push({
      // The digest already stops repeats, so the same move made twice wakes twice.
      key: `${moved.key}:${now}`,
      line: joined('card moved', moved.subject.slice('card:'.length), moved.to),
      label: 'card moved'
    })
  }
  out.facts.cardsSeen = digestOf(next)
  return out
}

/** The events the job has not heard yet. */
function unheard(job: WorkerJob, events: readonly WakeEvent[]): WakeEvent[] {
  const seen = new Set(job.seenKeys.map((s) => s.key))
  return events.filter((e) => !seen.has(e.key))
}

export function createJobSources(deps: JobSourceDeps): JobSources {
  const log = deps.log ?? ((line: string) => console.warn(line))
  let started = false
  let disposed = false
  /** Job id to the last of its reads: a job's facts are read and written one read at a time. */
  const chains = new Map<string, Promise<void>>()
  /** Repo key to its newest PR list. */
  const latest = new Map<string, ReaderPr[]>()
  /** Repo to when its collaborators could not be read. */
  const unreadable = new Map<string, number>()
  let offRead: (() => void) | null = null
  let offSteps: (() => void) | null = null
  const boards = new Map<string, { stop: () => void; cards: Map<string, CardLite> | null }>()
  let demanded = '[]'

  const live = (id: string): WorkerJob | undefined =>
    deps.jobs().find((j) => j.id === id && isLive(j))
  const liveJobs = (): WorkerJob[] => deps.jobs().filter(isLive)
  const repoKey = (job: WorkerJob): string => path.resolve(deps.mainCheckout(job.folder))

  function enqueue(id: string, task: (job: WorkerJob) => Promise<void>): Promise<void> {
    const next = (chains.get(id) ?? Promise.resolve()).then(async () => {
      const job = live(id)
      if (disposed || !job) return
      try {
        await task(job)
      } catch (err) {
        log(`[workers] a source read of ${id} failed: ${String(err)}`)
      }
    })
    chains.set(id, next)
    return next
  }

  /** Feed a reading only when it says something new. */
  async function feed(job: WorkerJob, reading: JobReading): Promise<void> {
    const now = live(job.id)
    if (!now) return
    const facts = Object.entries(reading.facts ?? {}).filter(
      ([key, value]) => now.facts[key as keyof JobFacts] !== value
    )
    const events = unheard(now, reading.events ?? [])
    if (facts.length === 0 && !reading.finish && events.length === 0) return
    await deps.apply(job.id, { type: 'facts', ...reading, events })
  }

  // ---- GitHub -----------------------------------------------------------------------------

  /** A reader whose every page is asked again with its ETag, so a moved PR is never read stale. */
  const freshPages = {
    rest: (apiPath: string) => deps.reader.rest(apiPath, { maxAgeMs: 0 })
  }

  async function byNumber(repo: string, number: number): Promise<ReaderPr | undefined> {
    const page = await freshPages.rest(`repos/${repo}/pulls/${number}`)
    return page.status === 'ok' ? restPr(page.body, number) : undefined
  }

  /** The operator's login: the budget's, else `gh`'s own answer. */
  async function operator(): Promise<string | null> {
    const known = deps.viewer()
    if (known !== null) return known
    const page = await deps.reader.rest('user', { maxAgeMs: PEOPLE_TTL_MS })
    if (page.status !== 'ok') return null
    return lineLogin(obj(json(page.body)).login) ?? null
  }

  async function findPr(t: Target, prs: readonly ReaderPr[]): Promise<ReaderPr | undefined> {
    if (t.number !== undefined) {
      const hit = prs.find((p) => p.number === t.number && ofRepo(p, t.repo))
      return hit ?? (await byNumber(t.repo, t.number))
    }
    // A branch name is anyone's to reuse in a fork, so only the operator's own open PR counts.
    const me = await operator()
    if (me === null) return undefined
    return prs
      .filter(
        (p) =>
          p.headRefName === t.branch &&
          p.state === 'OPEN' &&
          ofRepo(p, t.repo) &&
          sameLogin(obj(p.author).login, me)
      )
      .sort((a, b) => b.number - a.number)[0]
  }

  async function mergedByOperator(repo: string, p: ReaderPr): Promise<boolean> {
    const full = p.mergedBy !== undefined ? p : await byNumber(repo, p.number)
    const by = obj(full?.mergedBy).login
    const me = await operator()
    return me !== null && sameLogin(by, me)
  }

  /** Who may wake a worker of `repo` with a review or comment: everyone who can push to it. */
  async function collaborators(repo: string): Promise<Set<string> | 'unreadable' | 'paused'> {
    const failed = unreadable.get(repo)
    if (failed !== undefined && deps.now() - failed < PEOPLE_RETRY_MS) return 'unreadable'
    let paused = false
    const bodies = await readPages(
      {
        rest: async (apiPath) => {
          const page = await deps.reader.rest(apiPath, { maxAgeMs: PEOPLE_TTL_MS })
          if (page.status === 'paused') paused = true
          return page
        }
      },
      `repos/${repo}/collaborators?permission=push&per_page=100`
    )
    if (bodies === null) {
      if (paused) return 'paused'
      unreadable.set(repo, deps.now())
      return 'unreadable'
    }
    unreadable.delete(repo)
    return new Set(bodies.flatMap(parseCollaborators).map((l) => l.toLowerCase()))
  }

  /**
   * The new reviews and comments, read when the PR's `updatedAt` moved. `facts.prUpdatedAt` moves only
   * after a whole read, so anything that could not be read is read again on the next poll.
   */
  async function conversation(job: WorkerJob, repo: string, p: ReaderPr): Promise<JobReading> {
    if (!wakesOnPr(job, 'review', 'reply') || p.state !== 'OPEN') return {}
    const people = await collaborators(repo)
    if (people === 'paused') return {}
    if (people === 'unreadable') return { facts: { collaboratorsUnreadable: true } }
    const facts: Partial<JobFacts> = job.facts.collaboratorsUnreadable
      ? { collaboratorsUnreadable: false }
      : {}
    const updated = typeof p.updatedAt === 'string' ? p.updatedAt : ''
    const moved = Date.parse(updated)
    if (!Number.isFinite(moved) || updated === job.facts.prUpdatedAt) return { facts }
    if (job.facts.prUpdatedAt === undefined && moved <= job.startedAt) {
      return { facts: { ...facts, prUpdatedAt: updated } }
    }
    const me = await operator()
    if (me === null) return { facts }
    // Overlapped, since REST may list an item after the read its time belongs to; keys stop repeats.
    // Never before the job started: what was there at the hand-off is in the brief.
    const cursor = Date.parse(job.facts.prUpdatedAt ?? '') || 0
    const sinceMs = Math.max(cursor - CURSOR_OVERLAP_MS, job.startedAt)
    // Inclusive of `since` itself.
    const after = sinceMs - 1
    const read = await prConversation(
      freshPages,
      repo,
      p.number,
      new Date(sinceMs).toISOString(),
      after
    )
    if (read === null) return { facts }
    const words = reviewWords(read.reviews)
    const replies = newReplies(
      {
        inline: read.inline.flatMap(parseComments),
        issue: read.issue.flatMap(parseComments),
        reviews: read.reviews.flatMap(parseReviews)
      },
      me,
      after
    )
    const about = `PR #${p.number}`
    const events = replies.flatMap((reply): WakeEvent[] => {
      const by = lineLogin(reply.login)
      if (!by || !people.has(by.toLowerCase())) return []
      const [from, id] = reply.version.split('-')
      const noun = from === 'review' ? 'review' : 'comment'
      const label = from === 'review' ? (words.get(Number(id)) ?? 'review') : 'comment'
      return [
        {
          key: `pr:${repo}#${p.number}:review:${reply.version}`,
          line: joined(label, about, `by ${by}`, `${noun} ${id}`),
          label,
          about
        }
      ]
    })
    return { facts: { ...facts, prUpdatedAt: updated }, events }
  }

  async function githubReading(job: WorkerJob, prs: readonly ReaderPr[]): Promise<Reading> {
    const t = target(job)
    if (!t) return empty()
    const p = await findPr(t, prs)
    const out = p ? prReading(job, p, t.repo, deps.now()) : empty()
    // A branch with no open PR is an answer too; a numbered PR has to be found.
    if (job.facts.prUnread && (p || t.number === undefined)) out.facts.prUnread = false
    if (!p) return out
    if (out.finish === 'done' && p.state === 'MERGED') {
      out.quiet = await mergedByOperator(t.repo, p)
    }
    if (!out.finish) {
      try {
        merge(out, await conversation(job, t.repo, p))
      } catch (err) {
        log(`[workers] could not read the conversation for ${job.id}: ${String(err)}`)
      }
    }
    return out
  }

  // ---- the board and the mission pass ------------------------------------------------------

  /** Every job the board of `folder` concerns, against the cards as they are now. */
  function judgeCards(folder: string): void {
    const board = boards.get(folder)
    if (!board?.cards) return
    const cards = [...board.cards.values()]
    for (const job of liveJobs()) {
      const f = job.finish
      const its = f.kind === 'card' && f.folder === folder ? board.cards.get(f.slug) : undefined
      const done = its !== undefined && isDone(its)
      const hears = job.folder === folder && hearsCards(job)
      if (!done && !hears) continue
      void enqueue(job.id, (j) => {
        const reading = hears ? cardReading(j, cards, deps.now()) : empty()
        return feed(j, done ? { ...reading, finish: 'done' } : reading)
      })
    }
  }

  function watchBoard(folder: string): void {
    const board = { stop: (): void => undefined, cards: null as Map<string, CardLite> | null }
    boards.set(folder, board)
    board.stop = deps.watchCards(folder, {
      seed(cards) {
        board.cards = new Map(cards.map((c) => [c.slug, c]))
        judgeCards(folder)
      },
      card(card) {
        if (!board.cards) return
        board.cards.set(card.slug, card)
        judgeCards(folder)
      }
    })
  }

  function onSteps(root: string, missionId: string, states: MissionSteps['states']): void {
    const snapshot = { ...states }
    for (const job of liveJobs()) {
      if (!needsSteps(job) || deps.missionRoot(job.folder) !== root) continue
      void enqueue(job.id, (j) => feed(j, stepReading(j, missionId, snapshot, deps.now())))
    }
  }

  // ---- demand and watches ------------------------------------------------------------------

  function reconcile(): void {
    if (!started || disposed) return
    const jobs = liveJobs()
    const prRepos = [...new Set(jobs.filter(needsPr).map(repoKey))].sort()
    const wanted = JSON.stringify(prRepos)
    if (wanted !== demanded) {
      demanded = wanted
      deps.reader.setDemand({ prRepos, issueRepos: [], notificationRepos: [] })
    }
    // A job held for a PR its deal no longer names would never be read again.
    for (const job of jobs.filter((j) => j.facts.prUnread && !needsPr(j))) {
      void enqueue(job.id, (j) => feed(j, { facts: { prUnread: false } }))
    }
    const wantsSteps = jobs.some(needsSteps)
    if (wantsSteps && !offSteps) offSteps = deps.observeSteps(onSteps)
    else if (!wantsSteps && offSteps) {
      offSteps()
      offSteps = null
    }
    const folders = new Set<string>()
    for (const j of jobs) {
      if (j.finish.kind === 'card') folders.add(j.finish.folder)
      if (hearsCards(j)) folders.add(j.folder)
    }
    for (const [folder, board] of [...boards]) {
      if (folders.has(folder)) continue
      boards.delete(folder)
      board.stop()
    }
    for (const folder of folders) {
      if (boards.has(folder)) judgeCards(folder)
      else watchBoard(folder)
    }
  }

  // ---- boot and the beat -------------------------------------------------------------------

  async function attempt(job: WorkerJob, what: string, source: () => Promise<void>): Promise<void> {
    try {
      await source()
    } catch (err) {
      log(`[workers] could not read ${what} of ${job.id}: ${String(err)}`)
    }
  }

  /**
   * A job's PR, read now rather than waited for: at boot, and for a held job on the beat. A numbered
   * PR has to be found; for a branch the list is the answer. Unanswered, it may be merged: hold.
   */
  async function prNow(job: WorkerJob): Promise<Reading> {
    const reading = empty()
    let listed = false
    await attempt(job, 'the PR', async () => {
      const list = await deps.reader.prs(repoKey(job)).catch(() => null)
      const prs = list?.status === 'ok' && list.current ? list.current.prs : null
      listed = prs !== null
      // With no list, a numbered PR is still asked for by number.
      if (prs || target(job)?.number !== undefined) {
        merge(reading, await githubReading(job, prs ?? []))
      }
    })
    const answered = target(job)?.number === undefined ? listed : reading.facts.pr !== undefined
    if (!answered) reading.facts.prUnread = true
    return reading
  }

  /** A job's missions, read now. An unreadable step finish holds its wakes. */
  async function stepsNow(job: WorkerJob): Promise<Reading> {
    const reading = empty()
    const finishing = job.finish.kind === 'step' ? job.finish.missionId : undefined
    try {
      let seen = job
      for (const m of await deps.readSteps(deps.missionRoot(job.folder), finishing)) {
        const one = stepReading(seen, m.missionId, m.states, deps.now())
        merge(reading, one)
        seen = { ...seen, facts: { ...seen.facts, ...one.facts } }
      }
      if (job.facts.stepUnread) reading.facts.stepUnread = false
    } catch (err) {
      log(`[workers] could not read the missions of ${job.id}: ${String(err)}`)
      if (finishing !== undefined) reading.facts.stepUnread = true
    }
    return reading
  }

  /** The one `boot` input of a job: finish facts and what changed, from every source that answers. */
  async function boot(job: WorkerJob): Promise<void> {
    const reading = empty()
    if (needsPr(job)) merge(reading, await prNow(job))
    if (needsSteps(job)) merge(reading, await stepsNow(job))
    const f = job.finish
    if (f.kind === 'card') {
      await attempt(job, 'the card', async () => {
        const cards = await deps.readCards(f.folder)
        if (cards.some((c) => c.slug === f.slug && isDone(c))) reading.finish = 'done'
      })
    }
    if (hearsCards(job)) {
      await attempt(job, 'the board', async () => {
        merge(reading, cardReading(job, await deps.readCards(job.folder), deps.now()))
      })
    }
    reading.events.push(...timeEvents(job, deps.now(), deps.timeZone()))
    await deps.apply(job.id, { type: 'boot', ...reading, events: unheard(job, reading.events) })
  }

  return {
    start() {
      // Queued before anything can be heard, so every job's `boot` is its first input.
      const booted = liveJobs().map((job) => enqueue(job.id, boot))
      started = true
      offRead = deps.reader.onRead((e) => {
        if (disposed || e.kind !== 'prs' || e.read.status !== 'ok' || !e.read.current) return
        latest.set(e.repo, e.read.current.prs)
        for (const job of liveJobs()) {
          if (!needsPr(job) || repoKey(job) !== e.repo) continue
          void enqueue(job.id, async (j) => feed(j, await githubReading(j, latest.get(e.repo)!)))
        }
      })
      reconcile()
      return Promise.all(booted).then(() => undefined)
    },

    reconcile,

    async beat() {
      const due = liveJobs().filter(
        (job) =>
          job.facts.prUnread || job.facts.stepUnread || job.wakes.some((w) => w.kind === 'times')
      )
      await Promise.all(
        due.map((job) =>
          enqueue(job.id, async (j) => {
            const reading = empty()
            // A held job is read again here: no poll or pass may ever come for it.
            if (j.facts.prUnread && needsPr(j)) merge(reading, await prNow(j))
            if (j.facts.stepUnread) merge(reading, await stepsNow(j))
            reading.events.push(...timeEvents(j, deps.now(), deps.timeZone()))
            await feed(j, reading)
          })
        )
      )
    },

    async idle() {
      let pending = [...chains.values()]
      for (;;) {
        await Promise.all(pending)
        const next = [...chains.values()]
        if (next.every((p, i) => p === pending[i]) && next.length === pending.length) return
        pending = next
      }
    },

    dispose() {
      disposed = true
      offRead?.()
      offRead = null
      offSteps?.()
      offSteps = null
      for (const board of boards.values()) board.stop()
      boards.clear()
      latest.clear()
      deps.reader.stop()
    }
  }
}
