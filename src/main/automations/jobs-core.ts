/**
 * Automations phase 6, S-1: the worker state machine (PRD §5.2;
 * `docs/specs/2026-12-22-automations-p6-workers/spec.md` § The job, § One wake).
 *
 * `step(job, input, now)` answers the next job and what the shell must do about it: start or wake a
 * session, park it, or send a notice. The job's `state` is the whole truth the screen and Needs you
 * read. Facts are judged before wakes, so a finish that arrives with an event wakes nothing.
 *
 * A wake leaves the queue only once delivery answers: the step that takes it marks it `sending`, and
 * `delivered` or `delivery-failed` closes it. Pure: no Electron, no fs, no clock of its own.
 */

import { MESSAGE_MAX_CHARS } from '../messaging-socket'
import { FAILURE_STREAK_LIMIT, transientDelayMs } from '../scheduler-failure-core'
import { ALSO_MAX, JOIN_MS, SEEN_MAX, SEEN_MAX_AGE_MS } from './engine-core'
import {
  CONTEXT_FRESH_PERCENT,
  DEFAULT_LIMITS,
  EVENTS_KEPT,
  EXTEND_DAYS,
  EXTEND_WAKES,
  MAX_AWAKE,
  NO_ANSWER_MS,
  WAKE_MESSAGES_MAX,
  type Ask,
  type FinishOutcome,
  type JobEffect,
  type JobEventKind,
  type JobFacts,
  type JobInput,
  type JobReading,
  type JobSession,
  type JobStep,
  type NewJob,
  type QueueItem,
  type TreeFile,
  type WaitingFor,
  type WakeEnv,
  type WakeEvent,
  type WorkerJob,
  type DealPatch
} from './jobs-types'

const DAY_MS = 24 * 60 * 60_000
const INTERRUPTED = 'Harnu was closed while you were working'
const WAKE_PREFIX = '[harnu-wake] '
/** Room for the lines `message_session` puts before a worker's message, whose own cap is the verb's. */
const SENDER_HEADER_MAX = 1024

/** A new job: asleep, with its first turn queued. Feed it a beat to start it. */
export function createJob(input: NewJob, now: number): WorkerJob {
  return {
    ...input,
    limits: { ...(input.limits ?? DEFAULT_LIMITS) },
    state: 'asleep',
    queue: [
      { key: 'start', kind: 'event', line: 'start', at: now, now: true as const, counted: true }
    ],
    seenKeys: [],
    sessions: [],
    facts: { at: now },
    events: [],
    wakeCount: 0,
    startedAt: now
  }
}

/** The session it runs in now. */
export const currentSession = (job: WorkerJob): JobSession | undefined => job.sessions.at(-1)

/** Whether it takes one of the {@link MAX_AWAKE} slots. A pending prompt does not. */
export const holdsSlot = (job: WorkerJob): boolean =>
  job.state === 'working' || job.sending !== undefined

/**
 * It stopped at a prompt before its first turn ("Trust this folder?", or only a slow start): it may
 * begin that turn at any moment.
 */
const beforeFirstTurn = (job: WorkerJob): boolean =>
  job.state === 'needs-you' && job.ask?.kind === 'approval' && currentSession(job)?.begun !== true

/** Whether no other worker may be woken in its folder. */
export const holdsFolder = (job: WorkerJob): boolean => holdsSlot(job) || beforeFirstTurn(job)

/** Names the pending prompt of a job, so an answer read a moment ago is not taken for another's. */
export const promptId = (job: WorkerJob): string =>
  JSON.stringify([job.ask, job.events.filter((e) => e.kind === 'asked').at(-1)?.at])

/** What only the operator can get it out of, or `undefined`: a message to it waits for them. */
export function heldFor(job: WorkerJob): 'stopped' | Ask['kind'] | undefined {
  if (job.state === 'stopped') return 'stopped'
  return job.state === 'needs-you' ? job.ask?.kind : undefined
}

/** Whether its process must be left running. */
export const keepsProcess = (job: WorkerJob): boolean =>
  holdsSlot(job) || (job.state === 'needs-you' && isPrompt(job.ask))

/** What a worker that is not healthy waits for: its next try, and what failed. */
export interface Retry {
  at: number
  since: number
  /** It could not be started, or woken; its turn failed; its turn met the usage limit. */
  why: 'start' | 'wake' | 'turn' | 'limit'
}

/** The next try of a sleeping job whose last start, wake or turn failed. */
export function retryOf(job: WorkerJob): Retry | undefined {
  const b = job.backoff
  if (!b || job.state !== 'asleep' || job.sending) return undefined
  const delivery = job.sessions.length > 0 ? 'wake' : 'start'
  return {
    at: b.retryAt,
    since: b.since ?? b.retryAt,
    why: b.resetAt !== undefined ? 'limit' : b.turn ? 'turn' : delivery
  }
}

/** Whether a message to it waits in the queue, whether or not a question of its is open. */
export const messageWaits = (job: WorkerJob): boolean =>
  job.state !== 'finished' && job.state !== 'working'

/** Why the worker may not send another message now, or `undefined`. */
export function messageRefusal(job: WorkerJob): 'TALK_OPEN' | 'WAKE_MESSAGE_LIMIT' | undefined {
  if (job.talk) return 'TALK_OPEN'
  if ((job.wakeSent ?? 0) >= WAKE_MESSAGES_MAX) return 'WAKE_MESSAGE_LIMIT'
  return undefined
}

export function step(job: WorkerJob, input: JobInput, now: number): JobStep {
  if (job.state === 'finished') {
    // A wake that was in flight when it ended started a session nobody is watching.
    const effects: JobEffect[] =
      input.type === 'delivered' ? [{ type: 'park', sessionId: input.sessionId, force: true }] : []
    return { job, effects }
  }
  const d = structuredClone(job)
  const effects: JobEffect[] = []
  apply(d, input, now, effects)
  if (input.env && d.state !== 'finished') pump(d, input.env, now, effects)
  if (d.waiting !== 'usage-limit') delete d.limited
  return { job: JSON.stringify(d) === JSON.stringify(job) ? job : d, effects }
}

function apply(d: WorkerJob, input: JobInput, now: number, effects: JobEffect[]): void {
  switch (input.type) {
    case 'events':
      addEvents(d, input.events, now, false)
      return
    case 'facts':
      if (judge(d, input, now, effects)) return
      addEvents(d, input.events ?? [], now, false)
      return
    case 'beat':
      noAnswer(d, now)
      checkDays(d, now, effects)
      return
    case 'boot':
      boot(d, input, now, effects)
      return
    case 'delivered':
      delivered(d, input, now, effects)
      return
    case 'body':
      bodyAnswered(d, input)
      return
    case 'delivery-failed':
      if (d.sending?.key !== input.key) return
      delete d.sending
      // A busy folder is not a failure: it waits its turn, with no delay of its own.
      if (!input.busy) backOff(d, now, {})
      park(d, effects)
      return
    case 'turn-start':
      if (outdated(d, input)) return
      delete d.held
      d.turn = { startedAt: now, foreign: input.foreign ?? [] }
      begun(d)
      delete d.waiting
      if (d.state === 'stopped') return
      dropPrompt(d)
      d.state = 'working'
      return
    case 'turn-end':
      turnEnd(d, input, now, effects)
      return
    case 'tree':
      d.tree = input.tree
      return
    case 'question':
      if (outdated(d, input)) return
      asks(
        d,
        {
          kind: 'question',
          text: input.text,
          ...(input.options ? { options: input.options } : {})
        },
        now
      )
      return
    case 'approval':
      if (outdated(d, input)) return
      if (input.beforeTurn && (d.state !== 'working' || currentSession(d)?.begun)) return
      asks(d, { kind: 'approval', text: input.text }, now, input.beforeTurn)
      return
    case 'answered':
      if (d.state !== 'needs-you' || !isPrompt(d.ask)) return
      if (input.prompt !== undefined && input.prompt !== promptId(d)) return
      dropPrompt(d)
      d.state = 'working'
      log(d, 'answered', '', now)
      return
    case 'finish-requested':
      if (d.finish.kind !== 'confirm' || d.state === 'stopped') return
      log(d, 'confirm', '', now)
      // A prompt of the same turn still waits: this one comes up when it is answered.
      if (isPrompt(d.ask)) {
        d.heldAsk = { kind: 'confirm', text: input.summary }
        return
      }
      d.ask = { kind: 'confirm', text: input.summary }
      // While it works, the turn's end files the row.
      if (d.state === 'working') return
      d.state = 'needs-you'
      delete d.waiting
      park(d, effects)
      return
    case 'talk':
      talk(d, input.sessionId, input.files, now)
      return
    case 'talk-failed':
      talkFailed(d, input.sessionId, input.asked)
      return
    case 'message':
      message(d, input.text, now)
      return
    case 'update':
      update(d, input, now)
      return
    case 'end':
      finish(d, 'you', true, now, effects)
      return
    case 'extend':
      extend(d, now)
      return
    case 'confirm':
      if (d.ask?.kind !== 'confirm') return
      if (input.yes) {
        finish(d, 'fact', true, now, effects)
        return
      }
      delete d.ask
      if (d.state === 'needs-you') d.state = 'asleep'
      return
    case 'wake-now':
      if (d.state !== 'asleep') return
      delete d.backoff
      wakeAtOnce(d, 'wake now', now)
      if (input.force) d.queue[0].force = true
      return
    case 'try-again':
      if (d.state !== 'stopped') return
      d.state = 'asleep'
      d.failureStreak = 0
      delete d.stoppedWhy
      delete d.backoff
      wakeAtOnce(d, 'try again', now)
      return
    case 'stop': {
      if (d.state !== 'working') return
      const session = currentSession(d)
      if (session) session.stoppedAt = now
      d.held = true
      // Its timer would end the hold. A late reply still arrives, as a plain message.
      delete d.talk
      // The turn being stopped is the wake in flight: stopping it must not deliver it again.
      takeSent(d, now)
      delete d.turn
      delete d.current
      delete d.backoff
      park(d, effects, true)
      if (unsaved(d, input.noTranscript)) dropSession(d)
      settle(d, now, effects)
      return
    }
    case 'folder-gone':
      if (d.stoppedWhy === 'folder-gone') return
      delete d.turn
      delete d.current
      delete d.sending
      park(d, effects, true)
      stopped(d, 'folder-gone', now)
      return
  }
}

/** Seen in a session Stop has dropped since, or whose process it has ended since. */
function outdated(d: WorkerJob, seen: { sessionId?: string; at?: number }): boolean {
  const session = currentSession(d)
  if (seen.sessionId !== undefined && session?.id !== seen.sessionId) return true
  return seen.at !== undefined && session?.stoppedAt !== undefined && seen.at <= session.stoppedAt
}

// ── the queue ───────────────────────────────────────────────────────────────

const isContinuation = (q: QueueItem): boolean => q.kind === 'reply' || q.kind === 'no-answer'

/** Whether delivering it uses one of the job's wakes. */
const isCounted = (q: QueueItem): boolean => !q.counted && !isContinuation(q)

const eligible = (q: QueueItem, now: number): boolean =>
  q.kind !== 'event' || q.now === true || now >= q.at + JOIN_MS

/** A continuation goes behind the other continuations and ahead of everything else. */
function insert(d: WorkerJob, item: QueueItem): void {
  delete d.held
  if (!isContinuation(item)) {
    d.queue.push(item)
    return
  }
  const at = d.queue.findIndex((q) => !isContinuation(q))
  d.queue.splice(at < 0 ? d.queue.length : at, 0, item)
}

function aboutOf(d: WorkerJob): string | undefined {
  const pr = d.pr ?? (d.finish.kind === 'pr' ? d.finish : undefined)
  return pr ? `PR #${pr.number}` : undefined
}

const joined = (parts: ReadonlyArray<string | undefined>): string =>
  parts.filter(Boolean).join(' · ')

/** The line of an event item that holds more than one thing. */
function composed(item: QueueItem): string {
  const labels = [...new Set(item.labels ?? [])].join(', ')
  const count = 1 + (item.also?.length ?? 0)
  const head = item.interrupted
    ? INTERRUPTED
    : item.closed
      ? `${count} events while Harnu was closed`
      : `${count} events`
  return joined([head, item.about, labels, ...(item.extra ?? [])])
}

/** The retry of a failed wake: first of its class, behind any reply or no-answer. */
function requeue(d: WorkerJob, item: QueueItem): void {
  const at = isContinuation(item) ? 0 : d.queue.findIndex((q) => !isContinuation(q))
  d.queue.splice(at < 0 ? d.queue.length : at, 0, { ...item, now: true })
}

/**
 * Several waiting items as one: the others' lines at the base's end and every message body kept
 * whole (the cap is per message). The base is the first turn if it is among them, so it keeps its
 * key; it is uncounted only if every item is, or it is the first turn.
 */
function merged(items: readonly QueueItem[], now: number): QueueItem {
  const counted = items.filter(isCounted)
  const pool = counted.length > 0 ? counted : items
  const base =
    items.find((q) => q.key === 'start') ??
    pool.find((q) => q.interrupted) ??
    pool.find((q) => q.kind === 'event') ??
    pool[0]
  const rest = items.filter((q) => q !== base)
  if (rest.length === 0) return base
  const words = rest.map((q) => q.line)
  const bodies = items.flatMap((q) => q.text ?? [])
  if (rest.some((q) => eligible(q, now))) base.now = true
  base.line = joined([base.line, ...words])
  base.extra = [...(base.extra ?? []), ...words]
  if (bodies.length > 0) base.text = bodies.join('\n\n')
  delete base.sentTo
  return base
}

/**
 * Everything that waits after a boot becomes one wake. With no wake left it is two items: what is
 * already paid for (a reply, no answer, a retry) goes now, and what needs a new wake stays behind it
 * until the operator gives more.
 */
function fold(d: WorkerJob, now: number): void {
  if (d.queue.length < 2) return
  const spent = d.wakeCount >= d.limits.wakes
  const groups = spent
    ? [d.queue.filter((q) => !isCounted(q)), d.queue.filter(isCounted)]
    : [d.queue]
  d.queue = groups.filter((g) => g.length > 0).map((g) => merged(g, now))
}

/** The one waiting event item new events join: not the one in flight, nor a retry. */
const openItem = (d: WorkerJob): QueueItem | undefined =>
  d.queue.find((q) => q.kind === 'event' && !q.counted && q.key !== d.sending?.key)

/** Dedupe by key, then join everything that waits into one wake (D-6). */
function addEvents(d: WorkerJob, events: readonly WakeEvent[], now: number, closed: boolean): void {
  const seen = new Set(d.seenKeys.map((s) => s.key))
  const fresh = events.filter((e) => {
    if (seen.has(e.key)) return false
    seen.add(e.key)
    return true
  })
  if (fresh.length === 0) return
  delete d.held
  d.seenKeys = [
    ...d.seenKeys.filter((s) => now - s.at < SEEN_MAX_AGE_MS),
    ...fresh.map((e) => ({ key: e.key, at: now }))
  ].slice(-SEEN_MAX)
  for (const e of fresh) {
    const open = openItem(d)
    if (!open) {
      insert(d, {
        key: e.key,
        kind: 'event',
        line: e.line,
        at: now,
        labels: [e.label],
        ...(e.about ? { about: e.about } : {}),
        ...(closed ? { closed: true as const } : {})
      })
      continue
    }
    open.also = [...(open.also ?? []), e.key].slice(-ALSO_MAX)
    open.labels = [...(open.labels ?? []), e.label].slice(-ALSO_MAX)
    if (e.about) open.about = e.about
    if (closed) open.closed = true
    open.line = composed(open)
  }
}

/** Wake now and Try again: what already waits goes first, else an empty wake of its own. */
function wakeAtOnce(d: WorkerJob, label: string, now: number): void {
  delete d.held
  if (d.queue.length > 0) {
    d.queue[0].now = true
    return
  }
  const about = aboutOf(d)
  insert(d, {
    key: `${label}:${now}`,
    kind: 'event',
    line: joined([label, about]),
    at: now,
    labels: [label],
    ...(about ? { about } : {}),
    now: true
  })
}

/** Take the head of the queue if nothing holds it back (spec § One wake, steps 1 to 3). */
function pump(d: WorkerJob, env: WakeEnv, now: number, effects: JobEffect[]): void {
  const head = d.queue[0]
  // Held, not lost and not counted. A turn already running goes on.
  if (env.blocked && d.state === 'asleep' && !d.sending) {
    if (!d.waiting) park(d, effects)
    d.waiting = 'blocked'
    return
  }
  if (d.waiting === 'blocked') delete d.waiting
  if (d.state !== 'asleep' || !head || d.held) {
    delete d.waiting
    return
  }
  // A finish fact may be unread: it is judged before anything wakes.
  if (d.facts.prUnread || d.facts.stepUnread) {
    delete d.waiting
    return
  }
  if (d.sending) return
  if (d.backoff && now < d.backoff.retryAt) return
  if (!eligible(head, now)) return
  const why: WaitingFor | undefined = !env.window
    ? 'window'
    : env.usageLimited && !head.force
      ? 'usage-limit'
      : env.awake >= MAX_AWAKE
        ? 'slot'
        : env.folderBusy
          ? 'folder'
          : undefined
  if (why) {
    if (!d.waiting) park(d, effects)
    d.waiting = why
    if (why === 'usage-limit' && env.usageResetsAt !== undefined) {
      d.limited = { since: d.limited?.since ?? now, resetAt: env.usageResetsAt }
    }
    return
  }
  delete d.waiting
  if (isCounted(head) && d.wakeCount >= d.limits.wakes) {
    toLimit(d, 'wakes', now, effects)
    return
  }
  d.sending = { key: head.key, at: now }
  delete head.force
  const delivery = {
    key: head.key,
    kind: head.kind,
    line: WAKE_PREFIX + head.line,
    ...(head.text !== undefined ? { text: head.text } : {})
  }
  const session = currentSession(d)
  const resent = head.text !== undefined && head.sentTo === session?.id
  if (!session) effects.push({ type: 'start', reason: 'first', ...delivery })
  else if ((d.contextPercent ?? 0) > CONTEXT_FRESH_PERCENT) {
    effects.push({ type: 'start', reason: 'context', ...delivery })
  } else {
    effects.push({
      type: 'wake',
      sessionId: session.id,
      ...delivery,
      ...(resent ? { resent } : {})
    })
  }
}

/** The wake in flight is known to have arrived: off the queue, counted, kept for a retry. */
function takeSent(d: WorkerJob, now: number): void {
  const key = d.sending?.key
  delete d.sending
  const item = d.queue.find((q) => q.key === key)
  if (!item) return
  d.queue = d.queue.filter((q) => q !== item)
  if (isCounted(item)) {
    d.wakeCount += 1
    delete d.wakeSent
  }
  d.current = { ...item, counted: true }
  log(d, 'woke', item.line, now)
}

/** Whether the inbox of a session just started took the body its start left out of the prompt. */
function bodyAnswered(d: WorkerJob, input: Extract<JobInput, { type: 'body' }>): void {
  const current = d.current?.key === input.key ? d.current : undefined
  const item = current ?? d.queue.find((q) => q.key === input.key)
  if (item?.text === undefined) return
  if (input.ok) {
    item.sentTo = input.sessionId
    return
  }
  // Queued again already: its text is still with it.
  if (!current) return
  const text = current.text
  delete current.text
  delete current.sentTo
  requeue(d, {
    key: `${current.key}:body`,
    kind: current.kind === 'reply' ? 'reply' : 'message',
    line: current.kind === 'reply' ? current.line : 'message',
    at: current.at,
    text,
    counted: true
  })
}

function delivered(
  d: WorkerJob,
  { key, sessionId, sent }: Extract<JobInput, { type: 'delivered' }>,
  now: number,
  effects: JobEffect[]
): void {
  if (d.sending?.key !== key) {
    // A second answer for the turn in progress is nothing. Any other wake was dropped while it was
    // on its way (Stop, a gone folder), so the session it started must not be left running.
    const current = currentSession(d)?.id === sessionId
    if (current && (d.state === 'working' || d.sending)) return
    effects.push({ type: 'park', sessionId, force: true })
    return
  }
  delete d.waiting
  const last = currentSession(d)
  if (last?.id !== sessionId) {
    if (last) {
      last.endedAt = now
      if (d.contextPercent !== undefined) last.contextPercent = d.contextPercent
      log(d, 'new-session', sessionId, now)
      // The session it replaces may still have a process.
      effects.push({ type: 'park', sessionId: last.id })
    }
    d.sessions.push({ id: sessionId, startedAt: now })
    delete d.contextPercent
  } else delete last.stoppedAt
  if (d.state === 'asleep') d.state = 'working'
  takeSent(d, now)
  if (sent && d.current?.text !== undefined) d.current.sentTo = sessionId
}

/** Phase 1's transient back-off: 1, 5, 15, then 60 minutes, or the reset time of a usage limit. */
function backOff(d: WorkerJob, now: number, met: { turn?: true; resetAt?: number }): void {
  const attempts = (d.backoff?.attempts ?? 0) + 1
  const resetAt = met.resetAt !== undefined && met.resetAt > now ? met.resetAt : undefined
  d.backoff = {
    attempts,
    retryAt: resetAt ?? now + transientDelayMs(attempts),
    since: d.backoff?.since ?? now,
    ...(resetAt !== undefined ? { resetAt } : {}),
    ...(met.turn ? { turn: true as const } : {})
  }
}

// ── states ──────────────────────────────────────────────────────────────────

const isPrompt = (ask: Ask | undefined): boolean =>
  ask?.kind === 'question' || ask?.kind === 'approval'

/** The prompt is over: what the operator already owed (confirm, limit) comes back. */
function dropPrompt(d: WorkerJob): void {
  if (!isPrompt(d.ask)) return
  if (d.heldAsk) d.ask = d.heldAsk
  else delete d.ask
  delete d.heldAsk
}

function log(d: WorkerJob, kind: JobEventKind, text: string, now: number): void {
  d.events = [...d.events, { at: now, kind, text }].slice(-EVENTS_KEPT)
}

/** One park per session and step: the shell ends the process, or waits until it is off screen. */
function park(d: WorkerJob, effects: JobEffect[], force?: true): void {
  const session = currentSession(d)
  if (!session || effects.some((e) => e.type === 'park' && e.sessionId === session.id)) return
  effects.push({ type: 'park', sessionId: session.id, ...(force ? { force } : {}) })
}

const daysOver = (d: WorkerJob, now: number): boolean => now - d.startedAt >= d.limits.days * DAY_MS

function toLimit(d: WorkerJob, which: 'wakes' | 'days', now: number, effects: JobEffect[]): void {
  d.state = 'needs-you'
  d.ask = { kind: 'limit', text: which }
  delete d.waiting
  log(d, 'limit', which, now)
  park(d, effects)
}

/** The days are checked on the beat and at boot, so a quiet PR reaches its limit too. */
function checkDays(d: WorkerJob, now: number, effects: JobEffect[]): void {
  if (d.state === 'asleep' && !d.sending && daysOver(d, now)) toLimit(d, 'days', now, effects)
}

/** Where a turn that is over leaves it. */
function settle(d: WorkerJob, now: number, effects: JobEffect[]): void {
  if (d.ask?.kind === 'confirm' || d.ask?.kind === 'limit') {
    d.state = 'needs-you'
    park(d, effects)
    return
  }
  if (daysOver(d, now)) {
    toLimit(d, 'days', now, effects)
    return
  }
  const slept = d.state !== 'asleep'
  d.state = 'asleep'
  if (slept) log(d, 'slept', '', now)
}

function stopped(d: WorkerJob, why: 'failures' | 'folder-gone', now: number): void {
  d.state = 'stopped'
  d.stoppedWhy = why
  delete d.ask
  delete d.heldAsk
  delete d.waiting
  log(d, 'stopped', why, now)
}

function turnEnd(
  d: WorkerJob,
  input: Extract<JobInput, { type: 'turn-end' }>,
  now: number,
  effects: JobEffect[]
): void {
  if (input.contextPercent !== undefined) d.contextPercent = input.contextPercent
  const current = d.current
  // A turn that started, or one the transcript shows.
  const turned = d.turn !== undefined || input.ran === true
  delete d.current
  delete d.turn
  if (d.state === 'stopped') {
    park(d, effects)
    return
  }
  dropPrompt(d)
  // Only a wake's own turn says anything about the worker: a turn the operator typed neither counts
  // a failure nor clears one.
  const failure = input.failure
  // The wake was handed over and no turn of it ever began: it is still to be done.
  const unstarted = current !== undefined && failure?.kind === 'inert' && !turned
  // Esc and a closed session end a turn for good; a process that died left its wake undone.
  const undone = unstarted || input.crashed === true
  if (!unstarted) begun(d)
  if (current && failure && failure.kind !== 'ok' && (failure.kind !== 'inert' || undone)) {
    requeue(d, current)
    // A first turn that never wrote anything leaves a session that cannot be resumed.
    const drop = unstarted && unsaved(d, input.noTranscript)
    park(d, effects, drop ? true : undefined)
    if (drop) dropSession(d)
    if (failure.kind === 'real' || undone) {
      d.failureStreak = (d.failureStreak ?? 0) + 1
      // The wake stays queued for Try again.
      if (d.failureStreak >= FAILURE_STREAK_LIMIT) {
        stopped(d, 'failures', now)
        return
      }
    }
    backOff(d, now, {
      ...(unstarted ? {} : { turn: true as const }),
      ...(failure.kind === 'transient' ? { resetAt: failure.resetAt } : {})
    })
  } else if (current && (failure?.kind !== 'inert' || input.ran)) {
    if (d.failureStreak) d.failureStreak = 0
    delete d.backoff
  }
  settle(d, now, effects)
  if (d.queue.length === 0) {
    // Nothing left to try again (a retried turn was dismissed).
    delete d.backoff
    park(d, effects)
  }
}

function begun(d: WorkerJob): void {
  const session = currentSession(d)
  if (session) session.begun = true
}

/** The newest session never began a turn and saved nothing: there is no conversation to resume. */
function unsaved(d: WorkerJob, noTranscript: boolean | undefined): boolean {
  const session = currentSession(d)
  return noTranscript === true && session !== undefined && !session.begun
}

/** Forget the newest session, so the next delivery starts one. */
function dropSession(d: WorkerJob): void {
  d.sessions.pop()
  delete d.contextPercent
  const before = currentSession(d)
  if (!before) return
  // It was replaced for its context: the retry replaces it again.
  delete before.endedAt
  if (before.contextPercent !== undefined) d.contextPercent = before.contextPercent
}

/**
 * A pending question or permission prompt. It keeps its process and holds no slot. `beforeTurn`: it
 * came up before the session's first turn, so nothing says that one began.
 */
function asks(d: WorkerJob, ask: Ask, now: number, beforeTurn?: true): void {
  if (d.state === 'stopped') return
  if (d.state === 'needs-you' && !isPrompt(d.ask)) return
  if (!beforeTurn) begun(d)
  if (d.state === 'needs-you' && JSON.stringify(d.ask) === JSON.stringify(ask)) return
  if (d.ask && !isPrompt(d.ask)) d.heldAsk = d.ask
  d.state = 'needs-you'
  d.ask = ask
  delete d.waiting
  log(d, 'asked', ask.kind, now)
}

/**
 * `update_worker`. A limit raised above what ran out lets it go on, as "Give it 5 more wakes" does;
 * a limit lowered takes effect where it is judged (the next beat, the next counted wake).
 */
function update(d: WorkerJob, patch: DealPatch, now: number): void {
  if (patch.goal !== undefined) d.goal = patch.goal
  if (patch.brief !== undefined) d.brief = patch.brief
  if (patch.wakes !== undefined) d.wakes = patch.wakes
  if (patch.limits === undefined) return
  d.limits = { ...patch.limits }
  if (d.wakeCount >= d.limits.wakes || daysOver(d, now)) return
  if (d.heldAsk?.kind === 'limit') delete d.heldAsk
  if (d.ask?.kind !== 'limit') return
  delete d.ask
  delete d.held
  if (d.state === 'needs-you') d.state = 'asleep'
  log(d, 'extended', '', now)
}

function extend(d: WorkerJob, now: number): void {
  if (d.ask?.kind !== 'limit') return
  d.limits.wakes += EXTEND_WAKES
  if (daysOver(d, now)) {
    d.limits.days += EXTEND_DAYS
    // Long over (Harnu was closed, or the row was left): the two days are counted from now.
    if (daysOver(d, now)) {
      d.limits.days = Math.ceil((now - d.startedAt) / DAY_MS) + EXTEND_DAYS
    }
  }
  delete d.ask
  delete d.held
  if (d.state === 'needs-you') d.state = 'asleep'
  log(d, 'extended', '', now)
}

function finish(
  d: WorkerJob,
  how: 'fact' | 'you' | 'closed-unmerged',
  quiet: boolean,
  now: number,
  effects: JobEffect[]
): void {
  park(d, effects, true)
  if (how !== 'you' && !quiet) effects.push({ type: 'notice', notice: 'finished', how })
  const last = currentSession(d)
  if (last) last.endedAt = now
  d.state = 'finished'
  d.ended = { at: now, how }
  d.queue = []
  delete d.ask
  delete d.heldAsk
  delete d.waiting
  delete d.sending
  delete d.current
  delete d.held
  delete d.backoff
  delete d.talk
  delete d.turn
  delete d.stoppedWhy
  log(d, 'finished', how, now)
}

const HOW: Record<FinishOutcome, 'fact' | 'closed-unmerged'> = {
  done: 'fact',
  'closed-unmerged': 'closed-unmerged'
}

/** Take a read's facts, and end the job if its finish is true. `true`: it ended. */
function judge(d: WorkerJob, read: JobReading, now: number, effects: JobEffect[]): boolean {
  const changed = Object.entries(read.facts ?? {}).some(
    ([key, value]) => key !== 'at' && d.facts[key as keyof JobFacts] !== value
  )
  if (changed) d.facts = { ...d.facts, ...read.facts, at: now }
  if (!read.finish) return false
  finish(d, HOW[read.finish], read.quiet === true, now, effects)
  return true
}

/**
 * Finish facts first. A job that was working, or waiting on a prompt, lost its process: it gets one
 * wake. Whatever changed or waited while Harnu was closed is part of that one wake.
 */
function boot(
  d: WorkerJob,
  read: JobReading & { noTranscript?: true },
  now: number,
  effects: JobEffect[]
): void {
  if (judge(d, read, now, effects)) return
  delete d.turn
  const busy = d.state === 'working' || (d.state === 'needs-you' && isPrompt(d.ask))
  // Busy means its turn had started, so a wake still marked as in flight did arrive.
  if (busy) takeSent(d, now)
  else delete d.sending
  const lost = unsaved(d, read.noTranscript)
  // Nobody read what that session was handed: it is still to be done, and is not a cut-off turn.
  const unread = busy && lost ? d.current : undefined
  if (lost) dropSession(d)
  if (busy) {
    delete d.current
    dropPrompt(d)
    d.state = d.ask ? 'needs-you' : 'asleep'
    if (unread) requeue(d, unread)
    else if (!d.ask) interrupted(d, now)
  }
  addEvents(d, read.events ?? [], now, true)
  noAnswer(d, now)
  fold(d, now)
  checkDays(d, now, effects)
}

/** The one wake a cut-off job gets: what already waits for it becomes part of it. */
function interrupted(d: WorkerJob, now: number): void {
  const open = openItem(d)
  if (open) {
    open.closed = true
    open.interrupted = true
    open.line = composed(open)
    return
  }
  const about = aboutOf(d)
  insert(d, {
    key: `interrupted:${now}`,
    kind: 'event',
    line: joined([INTERRUPTED, about]),
    at: now,
    ...(about ? { about } : {}),
    closed: true,
    interrupted: true
  })
}

// ── talking to another session ──────────────────────────────────────────────

function talk(
  d: WorkerJob,
  sessionId: string,
  files: readonly TreeFile[] | undefined,
  now: number
): void {
  if (messageRefusal(d)) return
  d.wakeSent = (d.wakeSent ?? 0) + 1
  d.talk = { sessionId, askedAt: now, sent: d.wakeSent }
  if (!files || files.length === 0) return
  const paths = new Set(files.map((f) => f.path))
  d.asked = [...(d.asked ?? []).filter((f) => !paths.has(f.path)), ...files]
}

/** Undo a {@link talk} whose message could not be sent. */
function talkFailed(d: WorkerJob, sessionId: string, asked: TreeFile[] | undefined): void {
  if (d.talk?.sessionId !== sessionId) return
  delete d.talk
  if ((d.wakeSent ?? 0) > 1) d.wakeSent = d.wakeSent! - 1
  else delete d.wakeSent
  if (asked) d.asked = asked
  else delete d.asked
}

/**
 * While a talk is open the first message is its reply: the transport names no sender. A reply always
 * waits in the queue, also for a working worker: one sent as its turn ends would be lost at the park,
 * with the question closed and nothing left to wake it.
 */
function message(d: WorkerJob, text: string, now: number): void {
  const talking = d.talk
  // With no question open, a working worker is sent it at once.
  if (!talking && !messageWaits(d)) return
  delete d.talk
  let key = `message:${now}`
  while (d.queue.some((q) => q.key === key)) key += '+'
  insert(d, {
    key,
    kind: talking ? 'reply' : 'message',
    line: talking ? `reply · session ${talking.sessionId}` : 'message',
    at: now,
    text: text.slice(0, MESSAGE_MAX_CHARS + SENDER_HEADER_MAX)
  })
}

function noAnswer(d: WorkerJob, now: number): void {
  const open = d.talk
  if (!open || now - open.askedAt < NO_ANSWER_MS) return
  delete d.talk
  insert(d, {
    key: `no-answer:${open.askedAt}`,
    kind: 'no-answer',
    line: `no answer · session ${open.sessionId}`,
    at: now
  })
}
