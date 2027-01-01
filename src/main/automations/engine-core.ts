/**
 * Automations phase 3, S-4: the engine's decisions (spec "Due instants", "Engine").
 *
 * `plan` answers what one look at the clock owes: the runs to start, the slots to consume as skipped
 * and the project state to keep. `scheduler-shell.ts` only spawns, writes and notifies.
 *
 * Everything counts due instants, never beats: an interval's instants are `lastRunAt + k · period`
 * that fall on one of its days, a `times` trigger's are its slots, and each is consumed once per
 * project by moving that project's `lastRunAt`. Pure: no Electron, no fs, no clock of its own.
 *
 * Automations P5 S-4 adds events (spec R-2 to R-6, R-8): a look may carry the events that just
 * arrived. Each one that matches a project (R-2) and is new (R-3) and whose fact conditions hold (R-5)
 * is written to that project's per-subject queue (R-4, R-8); a queued run starts once its 30 s join
 * has closed and a slot is free. Runs are keyed per subject, so two PRs can run at once.
 */

import { MAX_CONCURRENT_TICKS } from '../scheduler-core'
import { holdsRuns, pauseGate } from '../scheduler-failure-core'
import {
  evaluateConditions,
  needsPeople,
  type AutomationEvent,
  type ConditionContext
} from './events-core'
import {
  missedTime,
  nextIntervalDayStart,
  nextTime,
  onIntervalDay,
  shouldCatchUp
} from './times-core'
import type { StoredAutomation } from './store'
import type {
  Automation,
  Condition,
  FolderState,
  OwnProbe,
  QueuedRun,
  SeenKey,
  SkipReason,
  StartedBy,
  Trigger
} from './types'

/**
 * What asked: the 30-second beat, the computer waking, the app starting, a run ending (which only
 * serves what waits), or events arriving or a join closing (which admit them and serve what waits).
 */
export type PlanReason = 'beat' | 'resume' | 'boot' | 'tick-end' | 'event'

export interface EngineState {
  reason: PlanReason
  /** Project folders that are not on disk right now. */
  missing: ReadonlySet<string>
  /** When the engine looked last, `undefined` since the app started: a long gap is a sleep. */
  lookedAt?: number
  /** The store cannot be written, so no slot can be consumed and nothing may start. */
  readOnly?: boolean
  /** Automations P5 S-4: the events that arrived since the last look, oldest first. */
  events?: readonly AutomationEvent[]
  /** T90: the run ledger's answers. Without it no event is held or judged the run's own. */
  guard?: OwnRunGuard
  /**
   * P8: a worker has its turn in this folder. A bot's routine waits for the end of it, as a worker waits for
   * the bot's. At boot no worker has one yet, so a run on boot does not ask.
   */
  workerIn?(folder: string): boolean
}

/**
 * T90: what the run ledger answers the engine (`run-ledger.ts`), so this module stays pure. `busy`:
 * a run of the automation is live in the project, or ended less than the tail ago. `own`: every probe
 * is a write or a settle of one of that automation's runs in that project.
 */
export interface OwnRunGuard {
  busy(automationId: string, folder: string): boolean
  own(automationId: string, folder: string, probes: readonly OwnProbe[]): boolean
}

export interface ProjectRef {
  automationId: string
  folder: string
}

/** What an event run stands for (`Run.trigger`, R-6). `also` only when other events joined it. */
export interface RunTrigger {
  key: string
  line: string
  also?: string[]
}

/**
 * A run to start. An event run names its subject and trigger; a clock run has neither. Without
 * `startedBy` it tries the project's last run again, and is for what that one was for.
 */
export type PlannedStart = ProjectRef & {
  subject?: string
  trigger?: RunTrigger
  startedBy?: StartedBy
}

export type PlannedSkip = ProjectRef & {
  skipReason: SkipReason
  trigger?: RunTrigger
}

export interface Plan {
  start: PlannedStart[]
  skip: PlannedSkip[]
  /** Due runs that stay waiting for a free slot. */
  pending: ProjectRef[]
  /** Projects this look has just paused because their folder is not on disk. */
  gone: ProjectRef[]
  /** The projects whose stored state changes. Written before anything starts. */
  update: Array<ProjectRef & { state: FolderState }>
}

const MIN_MS = 60_000
/** A slot starts on its own only this late (two beats). An older one is a missed one. */
const ON_TIME_MS = 60_000

export const projectKey = (automationId: string, folder: string): string =>
  `${automationId}\n${folder}`

/** The subject of a clock run (a due time, a run on boot, Run now): one slot per project (R-8). */
export const CLOCK_SUBJECT = 'clock'

/**
 * What one live run is keyed by: its project for a clock run, its project and subject for an event
 * run, so one PR never runs twice at once and two PRs can (D-1).
 */
export const runKey = (automationId: string, folder: string, subject?: string): string =>
  subject === undefined || subject === CLOCK_SUBJECT
    ? projectKey(automationId, folder)
    : `${projectKey(automationId, folder)}\n${subject}`

/** Events on one subject inside this of the first become one run (R-4). */
export const JOIN_MS = 30_000
/** A seen key is kept this long (R-3). */
export const SEEN_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
/** And at most this many per automation and project, the oldest out first (R-3). */
export const SEEN_MAX = 2_000
/** At most this many joined keys ride one queued run; the oldest leave first. */
export const ALSO_MAX = 100
/** Over this many queued runs in one project, the many-events row stands (R-8, R-11). */
export const MANY_EVENTS_AFTER = 20
/** While it stands, only this many of the newest queued runs may start. */
export const MANY_EVENTS_KEEP = 5

const emptyState = (): FolderState => ({ failureStreak: 0, seenKeys: [] })

function withoutPause(s: FolderState): FolderState {
  const { paused: _paused, ...rest } = s
  void _paused
  return rest
}

/** What one trigger holds at `now`: an instant to run, or one that is only consumed. */
interface Owed {
  due?: number
  missed?: number
}

/** An interval's period. A hand-edited store can hold anything: not a number, no instants. */
function periodOf(everyMinutes: number): number | undefined {
  return Number.isFinite(everyMinutes) ? Math.max(everyMinutes, 1) * MIN_MS : undefined
}

/** The kind of look: whether it is a beat, and whether the engine was away before it. */
interface Look {
  onBeat: boolean
  slept: boolean
}

/** A trigger phase 3 cannot fire, or a hand-edited one that is not valid, holds nothing. */
function owedBy(
  trigger: Trigger,
  lastRunAt: number | undefined,
  ifMissed: Automation['ifMissed'],
  now: number,
  tz: string,
  look: Look
): Owed {
  if (trigger.kind === 'interval') {
    const period = periodOf(trigger.everyMinutes)
    if (period === undefined) return {}
    // On a day it does not hold, an interval owes nothing: the next chosen day starts it again.
    if (!onIntervalDay(trigger.days, now, tz)) return {}
    if (lastRunAt !== undefined) {
      if (now < lastRunAt + period) return {}
      // Slept past a whole period: with Skip it, the next instant is one period from now.
      if (look.slept && ifMissed === 'skip' && now - lastRunAt > 2 * period) return { missed: now }
    }
    // An interval starts on a beat only, also after a boot or a wake: the instants it had before.
    return look.onBeat ? { due: now } : {}
  }
  if (trigger.kind !== 'times') return {}
  try {
    // A project that never ran has no past to catch up.
    const at = missedTime(trigger, lastRunAt ?? now - ON_TIME_MS, now, tz)
    if (at === null) return {}
    const runs =
      now - at <= ON_TIME_MS || shouldCatchUp(at, nextTime(trigger, at, tz), now, ifMissed)
    return runs ? { due: at } : { missed: at }
  } catch {
    return {}
  }
}

/**
 * What an edit means for what the projects remember. A project taken off the list no longer waits
 * for its folder. Days and times count from the moment they are saved or switched on, never from
 * before: a time cannot be missed by an automation that was not on.
 */
export function settleEdit(
  prev: StoredAutomation | undefined,
  next: StoredAutomation,
  now: number
): StoredAutomation {
  const perFolder = { ...next.perFolder }
  let changed = false
  for (const f of prev?.folders ?? []) {
    if (next.folders.includes(f) || perFolder[f]?.paused?.why !== 'folder-gone') continue
    perFolder[f] = withoutPause(perFolder[f])
    changed = true
  }
  // Read only needs no sandbox; back to Make changes, the next check says.
  if (prev && prev.mode !== next.mode) {
    for (const f of next.folders.filter((f) => perFolder[f]?.paused?.why === 'no-sandbox')) {
      perFolder[f] = withoutPause(perFolder[f])
      changed = true
    }
  }
  const timesOf = (a: StoredAutomation | undefined): string =>
    JSON.stringify(a?.triggers.filter((t) => t.kind === 'times') ?? [])
  if (next.enabled && next.triggers.some((t) => t.kind === 'times')) {
    const restart = !prev?.enabled || timesOf(prev) !== timesOf(next)
    for (const f of next.folders.filter((f) => restart || !prev?.folders.includes(f))) {
      perFolder[f] = { ...(perFolder[f] ?? emptyState()), lastRunAt: now }
      changed = true
    }
  }
  return changed ? { ...next, perFolder } : next
}

/**
 * When a project runs next: `0` means on the next beat, `undefined` that nothing is scheduled. After
 * a clock moves back, a time already run is not offered again.
 */
export function nextRunAt(
  a: StoredAutomation,
  folder: string,
  now: number,
  tz: string
): number | undefined {
  if (!a.enabled || a.do.kind !== 'prompt') return undefined
  const project = a.perFolder[folder]
  // A transient pause knows its retry time; any other pause waits for someone.
  if (project?.paused) {
    return project.paused.why === 'transient' ? project.paused.retryAt : undefined
  }
  const last = project?.lastRunAt
  const next = a.triggers.flatMap((t) => {
    if (t.kind === 'interval') {
      const period = periodOf(t.everyMinutes)
      if (period === undefined) return []
      const due = last === undefined ? 0 : last + period
      if (!Array.isArray(t.days)) return [due]
      // A due instant on a day the interval does not hold moves to the start of its next day.
      const from = Math.max(due, now)
      const start = nextIntervalDayStart(t.days, from, tz)
      if (start === undefined) return []
      return [start === from ? due : start]
    }
    if (t.kind !== 'times') return []
    try {
      return [nextTime(t, Math.max(now, last ?? now), tz)]
    } catch {
      return []
    }
  })
  return next.length > 0 ? Math.min(...next) : undefined
}

/** A run that is owed: when, and what owes it. */
interface DueRun {
  at: number
  line: 'interval' | 'times'
}

/** What a waiting run, or one that would wait, is for. */
export function causeOf(p: NonNullable<FolderState['pending']>): StartedBy {
  if (p.key === 'manual') return { by: 'now', at: p.at }
  return p.line === 'times' ? { by: 'time', at: p.at } : { by: 'interval' }
}

/**
 * The instants `triggers` hold for one project: the run owed, and the latest instant consumed. A time
 * that is due together with an interval is what the run is for.
 */
function evaluate(
  triggers: Trigger[],
  lastRunAt: number | undefined,
  ifMissed: Automation['ifMissed'],
  now: number,
  tz: string,
  look: Look
): { due?: DueRun; lastRunAt: number | undefined } {
  let due: DueRun | undefined
  const consumed: number[] = []
  for (const t of triggers) {
    const owed = owedBy(t, lastRunAt, ifMissed, now, tz, look)
    const at = owed.due ?? owed.missed
    if (at !== undefined) consumed.push(at)
    if (owed.due === undefined) continue
    const line = t.kind === 'times' ? 'times' : 'interval'
    if (!due || (line === due.line ? owed.due >= due.at : line === 'times')) {
      due = { at: owed.due, line }
    }
  }
  // First sight of a project with days and times only: remember it, so a later one can be missed.
  const timesOnly = triggers.length > 0 && !triggers.some((t) => t.kind === 'interval')
  if (consumed.length === 0 && lastRunAt === undefined && timesOnly) consumed.push(now)
  return { due, lastRunAt: consumed.length > 0 ? Math.max(...consumed) : lastRunAt }
}

/**
 * The planned time a project still has to run, as the run that would wait for it: one that waits
 * already, or one that is due and that no look at the clock has taken yet.
 */
export function owedTime(
  a: StoredAutomation,
  state: FolderState,
  now: number,
  tz: string
): NonNullable<FolderState['pending']> | undefined {
  if (!a.enabled) return undefined
  if (state.pending?.line === 'times') return state.pending
  const times = a.triggers.filter((t) => t.kind === 'times')
  const look: Look = { onBeat: false, slept: false }
  const { due } = evaluate(times, state.lastRunAt, a.ifMissed, now, tz, look)
  return due && { key: `time:${due.at}`, ...due }
}

/** A project that may start in this look. */
interface Candidate {
  a: StoredAutomation
  project: ProjectRef
  state: FolderState
  /** It was already waiting before this look. */
  waiting?: boolean
  /** What to keep as waiting if there is no free slot. Without it the run is simply tried again. */
  keep?: NonNullable<FolderState['pending']>
  /** A run on boot: it starts also past the cap. */
  boot?: boolean
  /** An event run whose join has closed (R-4). */
  event?: QueuedRun
  /** The time a run on boot or a retry serves, when one was owed. */
  owed?: FolderState['pending']
}

function withoutPending(s: FolderState): FolderState {
  const { pending: _pending, ...rest } = s
  void _pending
  return rest
}

/** `s` with `queue` as its queue; an empty queue is no field at all. */
function withQueue(s: FolderState, queue: readonly QueuedRun[]): FolderState {
  const { queue: _queue, ...rest } = s
  void _queue
  return queue.length > 0 ? { ...rest, queue: [...queue] } : rest
}

// ---- Automations P5 S-4: events -------------------------------------------------------------

const isHours = (c: Condition): boolean => c.kind === 'hours'

/**
 * The fact conditions (everything but `hours`) against one event's own facts (R-5). They apply to
 * event runs only (D-5).
 */
function factsHold(conditions: readonly Condition[], facts: ConditionContext): boolean {
  return evaluateConditions(
    conditions.filter((c) => !isHours(c)),
    facts
  )
}

/** `hours` alone: what a clock run checks (D-5), and what an event run checks when its join closes. */
function hoursHold(conditions: readonly Condition[], now: number, tz: string): boolean {
  return evaluateConditions(conditions.filter(isHours), { now, timeZone: tz })
}

const runnableOf = (a: Pick<Automation, 'do'>): boolean =>
  a.do.kind === 'prompt' && a.do.prompt.trim().length > 0

/** Whether `trigger` listens to `ev` (R-2): same kind and `on`, and `to`, `path` and `mine`. */
export function triggerMatches(trigger: Trigger, ev: AutomationEvent): boolean {
  if (trigger.kind !== ev.kind) return false
  switch (trigger.kind) {
    case 'interval':
    case 'times':
      return false
    case 'file':
      return ev.on === 'changed' && ev.path === trigger.path
    case 'card':
      return trigger.on === ev.on && (trigger.to === undefined || trigger.to === ev.to)
    case 'pr':
      return trigger.on === ev.on && (trigger.mine !== true || ev.mine === true)
    default:
      return trigger.on === ev.on
  }
}

/**
 * Whether `trigger` may start `a` at all (R-10): a trigger others can cause on a Make changes
 * automation with no people condition starts nothing. The verbs and the form refuse to save one; this
 * holds for a store edited by hand.
 */
const trusted = (a: StoredAutomation, trigger: Trigger): boolean =>
  !needsPeople({ mode: a.mode, triggers: [trigger], conditions: a.conditions })

function matchesIn(
  a: StoredAutomation,
  folder: string,
  state: FolderState | undefined,
  ev: AutomationEvent
): boolean {
  return (
    a.enabled &&
    runnableOf(a) &&
    ev.folder === folder &&
    a.folders.includes(folder) &&
    !holdsRuns(state?.paused) &&
    a.triggers.some((t) => triggerMatches(t, ev) && trusted(a, t))
  )
}

/**
 * R-2: `ev` matches automation `a` in `folder` when the automation is on and has something to run,
 * the event belongs to that project, the project is not paused there, and a trigger listens to it.
 */
export function eventMatches(a: StoredAutomation, folder: string, ev: AutomationEvent): boolean {
  return matchesIn(a, folder, a.perFolder[folder], ev)
}

/**
 * `seen` with `keys` added at `now` (R-3): a key seen again moves to the end, a key older than 14
 * days leaves, and at most 2,000 stay, the oldest out first.
 */
export function markSeen(
  seen: readonly SeenKey[],
  keys: readonly string[],
  now: number
): SeenKey[] {
  const fresh = new Set(keys)
  const kept = seen.filter((k) => now - k.at <= SEEN_MAX_AGE_MS && !fresh.has(k.key))
  return [...kept, ...[...fresh].map((key) => ({ key, at: now }))].slice(-SEEN_MAX)
}

const triggerOf = (q: Pick<QueuedRun, 'key' | 'line' | 'also'>): RunTrigger =>
  q.also.length > 0 ? { key: q.key, line: q.line, also: [...q.also] } : { key: q.key, line: q.line }

/**
 * One matching event into one project's state (R-3, R-5, R-4, R-8): a key already seen or already
 * queued changes nothing; one whose fact conditions fail is marked seen at once and answers the skip;
 * anything else joins its subject's queued run, or opens one that closes `JOIN_MS` from now.
 */
function admitEvent(
  state: FolderState,
  conditions: readonly Condition[],
  ev: AutomationEvent,
  now: number,
  ownRun?: { busy: boolean; own: (probes: readonly OwnProbe[]) => boolean }
): { state: FolderState; skip?: RunTrigger; skipReason?: SkipReason } {
  if (state.seenKeys.some((k) => k.key === ev.key)) return { state }
  const queue = state.queue ?? []
  if (queue.some((q) => q.key === ev.key || q.also.includes(ev.key))) return { state }
  const probes = ev.probes ?? []
  // T90: an event that is the change of a run of this automation, judged when it arrives after that
  // run and its tail. One that arrives during them is held below and judged when they end.
  if (ownRun && probes.length > 0 && !ownRun.busy && ownRun.own(probes)) {
    return {
      state: { ...state, seenKeys: markSeen(state.seenKeys, [ev.key], now) },
      skip: { key: ev.key, line: ev.line },
      skipReason: 'own-run'
    }
  }
  if (!factsHold(conditions, ev.facts)) {
    return {
      state: { ...state, seenKeys: markSeen(state.seenKeys, [ev.key], now) },
      skip: { key: ev.key, line: ev.line },
      skipReason: 'condition'
    }
  }
  const hold = ownRun?.busy === true && probes.length > 0
  const i = queue.findIndex((q) => q.subject === ev.subject)
  const next =
    i >= 0
      ? queue.map((q, j) => {
          if (j !== i) return q
          const joined = {
            ...q,
            key: ev.key,
            line: ev.line,
            also: [...q.also, q.key].slice(-ALSO_MAX)
          }
          // A held entry stays held only while everything joining it is held too: an event no run
          // can own (another writer, no probes) makes the subject's run due as it always was.
          return hold && q.ownHold
            ? { ...joined, ownHold: { probes: [...q.ownHold.probes, ...probes] } }
            : withoutOwnHold(joined)
        })
      : [
          ...queue,
          {
            subject: ev.subject,
            key: ev.key,
            line: ev.line,
            also: [],
            at: now,
            closesAt: now + JOIN_MS,
            ...(hold ? { ownHold: { probes: [...probes] } } : {})
          }
        ]
  return { state: withQueue(state, next) }
}

function withoutOwnHold(q: QueuedRun): QueuedRun {
  const { ownHold: _hold, ...rest } = q
  void _hold
  return rest
}

/**
 * T90: once the automation's run and its tail are over in this project, judge every held entry: all
 * its probes the run's own and it is an own-run skip, its keys seen; else it loses its hold and waits
 * like any other entry. Nothing happens while the project is still busy.
 */
function releaseOwnHolds(
  state: FolderState,
  ownRun: { busy: boolean; own: (probes: readonly OwnProbe[]) => boolean },
  now: number
): { state: FolderState; skipped: RunTrigger[] } {
  const queue = state.queue ?? []
  if (ownRun.busy || !queue.some((q) => q.ownHold)) return { state, skipped: [] }
  const skipped: RunTrigger[] = []
  const seen: string[] = []
  const kept: QueuedRun[] = []
  for (const q of queue) {
    if (!q.ownHold) kept.push(q)
    else if (ownRun.own(q.ownHold.probes)) {
      skipped.push(triggerOf(q))
      seen.push(q.key, ...q.also)
    } else kept.push(withoutOwnHold(q))
  }
  const next = withQueue(state, kept)
  return {
    state: seen.length > 0 ? { ...next, seenKeys: markSeen(next.seenKeys, seen, now) } : next,
    skipped
  }
}

function withoutMany(s: FolderState): FolderState {
  const { manyEvents: _many, ...rest } = s
  void _many
  return rest
}

function unheld(q: QueuedRun): QueuedRun {
  const { held: _held, ...rest } = q
  void _held
  return rest
}

/**
 * R-8, R-11: after events joined `state`'s queue. Over 20 queued runs with no answer, the
 * many-events mark stands and every run but the 5 newest is held; judged again on every arrival, so
 * a burst spread over several looks is held too, and runs that start never let the next ones loose.
 * Run all's answer holds nothing, and is forgotten once the queue is 20 or fewer.
 */
function holdMany(state: FolderState, now: number): FolderState {
  const queue = state.queue ?? []
  const mark = state.manyEvents
  if (mark?.answer === 'all' || (!mark && queue.length <= MANY_EVENTS_AFTER)) return state
  // Newest first by arrival; within one look, the later in the queue is the newer.
  const newest = new Set(
    queue
      .map((q, i) => ({ q, i }))
      .sort((x, y) => y.q.at - x.q.at || y.i - x.i)
      .slice(0, MANY_EVENTS_KEEP)
      .map((x) => x.q.subject)
  )
  const next = queue.map((q) => (newest.has(q.subject) ? unheld(q) : { ...q, held: true as const }))
  return { ...withQueue(state, next), manyEvents: mark ?? { since: now } }
}

/**
 * A project's many-events mark that no longer holds anything: the queue is empty, or Run all's
 * answer has seen it fall to 20 or fewer.
 */
function settleMany(state: FolderState): FolderState {
  const mark = state.manyEvents
  if (!mark) return state
  const n = (state.queue ?? []).length
  if (n === 0 || (mark.answer === 'all' && n <= MANY_EVENTS_AFTER)) return withoutMany(state)
  return state
}

/**
 * The operator's answer on the many-events row (R-11) for one project. `all` (Run all) releases every
 * held run; `newest` (Only the newest 5) drops them and marks their keys seen, so they never fire
 * again. Either one clears the row.
 */
export function answerManyEvents(
  state: FolderState,
  answer: 'all' | 'newest',
  now: number
): FolderState {
  const queue = state.queue ?? []
  if (answer === 'all') {
    const released = withQueue(state, queue.map(unheld))
    return settleMany({
      ...released,
      manyEvents: { since: state.manyEvents?.since ?? now, answer }
    })
  }
  const dropped = queue.filter((q) => q.held)
  const kept = withQueue(
    state,
    queue.filter((q) => !q.held)
  )
  return withoutMany({
    ...kept,
    seenKeys: markSeen(
      kept.seenKeys,
      dropped.flatMap((q) => [q.key, ...q.also]),
      now
    )
  })
}

export function plan(
  automations: readonly StoredAutomation[],
  state: EngineState,
  now: number,
  tz: string,
  running: readonly string[]
): Plan {
  const out: Plan = { start: [], skip: [], pending: [], gone: [], update: [] }
  if (state.readOnly) return out
  const look: Look = {
    onBeat: state.reason === 'beat',
    slept: state.lookedAt === undefined || now - state.lookedAt > ON_TIME_MS
  }
  const looked: Array<{ project: ProjectRef; prev: FolderState; state: FolderState }> = []
  const candidates: Candidate[] = []
  // D-5: a clock run checks `hours` alone; the fact conditions apply to event runs only.
  const holds = (a: StoredAutomation): boolean => hoursHold(a.conditions, now, tz)

  for (const a of automations) {
    const runnable = a.do.kind === 'prompt' && a.do.prompt.trim().length > 0
    for (const folder of a.folders) {
      const project = { automationId: a.id, folder }
      const prev = a.perFolder[folder] ?? emptyState()
      const entry = { project, prev, state: prev }
      looked.push(entry)

      if (state.missing.has(folder)) {
        // Only a beat says a folder is gone: at boot or on waking a drive may still be mounting.
        // A pause only someone can lift stays: the folder coming back must not lift it.
        const says = state.reason === 'beat' && a.enabled
        if (says && (!holdsRuns(prev.paused) || prev.paused.why === 'transient')) {
          out.gone.push(project)
          entry.state = { ...prev, paused: { why: 'folder-gone', since: now } }
        }
        continue
      }
      if (entry.state.paused?.why === 'folder-gone') entry.state = withoutPause(entry.state)

      // What was waiting is dropped once nothing could start it. Run now is the operator's word,
      // so it waits even for an automation that is off. After a restart only a clock time with Run
      // once is still owed: an interval is due again by itself.
      const waiting = entry.state.pending
      const wanted = a.enabled || waiting?.key === 'manual'
      const outlived =
        state.reason === 'boot' &&
        !(a.ifMissed === 'run-once' && waiting?.line === 'times' && waiting.key.startsWith('time:'))
      if (waiting && (!runnable || !wanted || outlived)) {
        entry.state = withoutPending(entry.state)
      }
      // Event runs wait across a restart (AC-6), but not for an automation that is off: nothing
      // started them, so none of their keys is seen.
      if (entry.state.queue && (!runnable || !a.enabled)) entry.state = withQueue(entry.state, [])
      entry.state = settleMany(entry.state)
      const gate = pauseGate(entry.state.paused, now)
      if (!runnable || gate.blocked) continue

      // T90: the run ledger's answers for this automation in this project, read once per look.
      const guard = state.guard
      const ownRun = guard && {
        busy: guard.busy(a.id, folder),
        own: (probes: readonly OwnProbe[]): boolean => guard.own(a.id, folder, probes)
      }
      // R-2 to R-5: the events of this look, written to the queue before anything starts (R-4).
      let arrived = false
      for (const ev of state.events ?? []) {
        if (!matchesIn(a, folder, entry.state, ev)) continue
        const admitted = admitEvent(entry.state, a.conditions, ev, now, ownRun)
        arrived ||= admitted.state.queue !== entry.state.queue && !admitted.skip
        entry.state = admitted.state
        if (admitted.skip)
          out.skip.push({
            ...project,
            skipReason: admitted.skipReason ?? 'condition',
            trigger: admitted.skip
          })
      }
      if (arrived) entry.state = holdMany(entry.state, now)
      if (ownRun) {
        const released = releaseOwnHolds(entry.state, ownRun, now)
        entry.state = released.state
        for (const trigger of released.skipped)
          out.skip.push({ ...project, skipReason: 'own-run', trigger })
      }
      // A join that has closed may start, also at boot (R-4); a held one waits for the answer (R-11),
      // and one held for its own run waits for that run's tail (T90).
      for (const q of entry.state.queue ?? []) {
        if (q.closesAt <= now && !q.held && !q.ownHold)
          candidates.push({ a, project, state: entry.state, waiting: true, event: q })
      }

      // A project that runs on boot is not checked again by If missed, so one boot starts one run.
      if (state.reason === 'boot' && a.enabled && a.runOnBoot && !holdsRuns(entry.state.paused)) {
        const owed = owedTime(a, entry.state, now, tz)
        entry.state = { ...withoutPending(entry.state), lastRunAt: now }
        if (holds(a)) candidates.push({ a, project, state: entry.state, boot: true, owed })
        else out.skip.push({ ...project, skipReason: 'condition' })
        continue
      }

      let queued: Candidate | undefined
      if (entry.state.pending) {
        queued = { a, project, state: entry.state, waiting: true }
        candidates.push(queued)
      }
      // A run ending or an event serves what waits; only the clock's own looks evaluate triggers.
      if (!a.enabled || state.reason === 'tick-end' || state.reason === 'event') continue

      if (gate.due) {
        // A transient retry whose time has come runs even when no trigger is due.
        if (!queued && state.reason === 'beat') {
          const owed = owedTime(a, entry.state, now, tz)
          entry.state = { ...entry.state, lastRunAt: now }
          candidates.push({ a, project, state: entry.state, owed })
        }
        continue
      }

      // While its own run goes, an interval is simply due again once that run ends. A clock time
      // cannot be asked for later, so it waits.
      const busy = running.includes(projectKey(a.id, folder))
      const triggers = busy ? a.triggers.filter((t) => t.kind === 'times') : a.triggers
      const seen = evaluate(triggers, entry.state.lastRunAt, a.ifMissed, now, tz, look)
      if (seen.lastRunAt !== entry.state.lastRunAt) {
        entry.state = { ...entry.state, lastRunAt: seen.lastRunAt }
        if (queued) queued.state = entry.state
      }
      if (!seen.due) continue
      if (queued) out.skip.push({ ...project, skipReason: 'queued' })
      else if (!holds(a)) out.skip.push({ ...project, skipReason: 'condition' })
      else {
        const { at, line } = seen.due
        candidates.push({ a, project, state: entry.state, keep: { key: `time:${at}`, line, at } })
      }
    }
  }

  // Runs on boot, then the oldest waiting run, then what became due now, in list order.
  const age = (c: Candidate): number => {
    if (c.boot) return -Infinity
    if (c.event) return c.event.at
    return c.waiting ? c.state.pending!.at : Infinity
  }
  const ordered = [...candidates].sort((x, y) => age(x) - age(y) || 0)
  let free = MAX_CONCURRENT_TICKS - running.length
  for (const c of ordered) {
    const entry = looked.find((l) => l.project === c.project)!
    const waits = c.a.ownerBot !== undefined && state.workerIn?.(c.project.folder) === true
    if (c.event) {
      const q = c.event
      const trigger = triggerOf(q)
      const served = (): void => {
        entry.state = withQueue(
          entry.state,
          (entry.state.queue ?? []).filter((x) => x.subject !== q.subject)
        )
        // Every key the run stands for, its own and the joined ones, and never earlier (R-5).
        entry.state = {
          ...entry.state,
          seenKeys: markSeen(entry.state.seenKeys, [q.key, ...q.also], now)
        }
      }
      if (!hoursHold(c.a.conditions, now, tz)) {
        served()
        out.skip.push({ ...c.project, skipReason: 'condition', trigger })
      } else if (
        free > 0 &&
        !waits &&
        !running.includes(runKey(c.project.automationId, c.project.folder, q.subject))
      ) {
        served()
        out.start.push({
          ...c.project,
          subject: q.subject,
          trigger,
          startedBy: { by: 'event' }
        })
        free--
      } else {
        out.pending.push(c.project)
      }
      continue
    }
    const key = projectKey(c.project.automationId, c.project.folder)
    if (((free > 0 && !waits) || c.boot) && !running.includes(key)) {
      const manual = entry.state.pending?.key === 'manual'
      if (c.waiting && !manual && !holds(c.a)) {
        out.skip.push({ ...c.project, skipReason: 'condition' })
        entry.state = withoutPending(entry.state)
        continue
      }
      const wanted = c.waiting ? entry.state.pending : (c.keep ?? c.owed)
      const startedBy = wanted ? causeOf(wanted) : c.boot && { by: 'boot' as const }
      out.start.push({ ...c.project, ...(startedBy ? { startedBy } : {}) })
      free--
      if (c.waiting) {
        entry.state = withoutPending(entry.state)
        // An interval counts from the start of its run.
        if (c.a.triggers.some((t) => t.kind === 'interval')) {
          entry.state = { ...entry.state, lastRunAt: Math.max(now, entry.state.lastRunAt ?? 0) }
        }
      }
    } else if (c.keep) {
      entry.state = { ...entry.state, pending: c.keep }
      out.pending.push(c.project)
    } else if (c.waiting) {
      out.pending.push(c.project)
    }
  }

  for (const entry of looked) {
    entry.state = settleMany(entry.state)
    const { project, prev, state: next } = entry
    if (next !== prev) out.update.push({ ...project, state: next })
  }
  return out
}

/** `automations` with the plan's project state in it; an automation it does not touch is the same object. */
export function applyPlan(
  automations: readonly StoredAutomation[],
  planned: Pick<Plan, 'update'>
): StoredAutomation[] {
  return automations.map((a) => {
    const mine = planned.update.filter((u) => u.automationId === a.id)
    if (mine.length === 0) return a
    const perFolder = { ...a.perFolder }
    for (const u of mine) perFolder[u.folder] = u.state
    return { ...a, perFolder }
  })
}
