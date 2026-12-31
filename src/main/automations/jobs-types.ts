/**
 * Automations phase 6, S-1: the worker job's types (`docs/prds/automations.md` §8.1 plus the
 * `WorkerJobExtra` of `docs/specs/2026-12-22-automations-p6-workers/spec.md`), and the inputs and
 * effects of the state machine in `jobs-core.ts`. Types and constants only.
 *
 * A "worker" here is a `WorkerJob`: the old Scheduler's `Worker` is now an automation.
 */

import type { FailureClass } from '../scheduler-failure-core'
import type { Limits, Origin, Trigger } from './types'

export type { Limits, Origin } from './types'

const MIN_MS = 60_000
const DAY_MS = 24 * 60 * MIN_MS

/** What a new worker gives up after (PRD D-3). */
export const DEFAULT_LIMITS: Readonly<Limits> = { days: 7, wakes: 10 }
/** Workers awake at once, a pool of their own (PRD D-4). */
export const MAX_AWAKE = 2
/** What "Give it 5 more wakes" adds; the days only when they ran out. */
export const EXTEND_WAKES = 5
export const EXTEND_DAYS = 2
/** How long a message to another session waits for its reply. */
export const NO_ANSWER_MS = 15 * MIN_MS
/** Over this share of context used, the next wake starts a new session. */
export const CONTEXT_FRESH_PERCENT = 60
/** Messages a worker may send in one wake, its continuations included. */
export const WAKE_MESSAGES_MAX = 2
/** A finished job is kept this long. */
export const FINISHED_KEPT_MS = 90 * DAY_MS
/** History entries kept per job (PRD §8.1). */
export const EVENTS_KEPT = 200

/** What ends a worker (spec § Ends when). */
export type Finish =
  | { kind: 'pr'; repo: string; number: number }
  | { kind: 'checks'; repo: string; branch: string; times: number }
  | { kind: 'step'; missionId: string; stepId: string }
  | { kind: 'card'; folder: string; slug: string }
  | { kind: 'confirm' }

/** What wakes a worker: the PRD's triggers, plus a conflict and a review or comment on its PR. */
export type WorkerTrigger = Trigger | { kind: 'pr'; on: 'conflict' | 'review' }

export type JobState = 'working' | 'asleep' | 'needs-you' | 'stopped' | 'finished'

/**
 * Why it needs the operator. `text` is the question, the thing to approve or the worker's summary;
 * for a `limit` it says which one ran out: `wakes` or `days`.
 */
export interface Ask {
  kind: 'question' | 'approval' | 'limit' | 'confirm'
  text: string
  options?: string[]
}

export interface JobSession {
  id: string
  startedAt: number
  endedAt?: number
  /** A turn of it is known to have run. */
  begun?: boolean
  /** Stop ended its process then: a hook from before that says nothing any more. */
  stoppedAt?: number
  /** What it had used when another session replaced it. */
  contextPercent?: number
}

/** The last known facts about what it watches. The sources write them; a restart compares them. */
export interface JobFacts {
  /** The PR's state: `OPEN`, `MERGED`, `CLOSED`. */
  pr?: string
  /** The check rollup. */
  checks?: string
  reviewId?: string
  baseSha?: string
  headSha?: string
  /** The last known `mergeable`. The sources leave it out when a read says `UNKNOWN`. */
  mergeable?: string
  /** The head the last known conflict was on: a new head that conflicts too is news. */
  conflictSha?: string
  /** For a `checks` finish that names only a branch: its PR, once found. */
  prNumber?: number
  /** The PR's `updatedAt` when its comments were last read. */
  prUpdatedAt?: string
  /** A `checks` finish: green completions in a row, and the head the last one was on. */
  greens?: number
  greenSha?: string
  /** The repo's collaborators could not be read, so no comment wakes it. */
  collaboratorsUnreadable?: boolean
  /** For a mission wake: the step states last seen, as a digest the next read is compared with. */
  stepsSeen?: string
  /** For a card wake: the card statuses last seen, the same way. */
  cardsSeen?: string
  /**
   * Its PR, or the mission of its step finish, could not be read at boot: no wake is delivered until
   * one read succeeds, so nothing spawns for a job that may already be over.
   */
  prUnread?: boolean
  stepUnread?: boolean
  /** When a fact last changed. */
  at: number
}

export type JobEventKind =
  | 'woke'
  | 'slept'
  | 'asked'
  | 'answered'
  | 'limit'
  | 'confirm'
  | 'extended'
  | 'stopped'
  | 'finished'
  | 'new-session'

/** One line of What happened. `text` is ids and enum values: the screen writes the sentence. */
export interface JobEvent {
  at: number
  kind: JobEventKind
  text: string
}

export type QueueKind = 'event' | 'message' | 'reply' | 'no-answer'

/** One wake not delivered yet. */
export interface QueueItem {
  key: string
  /** `reply` and `no-answer` continue the wake that asked: they are not counted. */
  kind: QueueKind
  /** The wake line without its `[harnu-wake]` prefix. */
  line: string
  at: number
  /** The keys of the events that joined it. */
  also?: string[]
  /**
   * The body of a `message` or `reply`, at most `message_session`'s 4 KiB each. A boot fold joins
   * several whole, so an item's text can be longer.
   */
  text?: string
  /** The session whose inbox took `text`: a retry there looks before it sends it again. */
  sentTo?: string
  /** Events only: the enum words the joined line lists, what they are about, and why. */
  labels?: string[]
  about?: string
  /** The lines of other wakes folded into this one at boot: kept at the end of its line. */
  extra?: string[]
  /** Some of it happened while Harnu was closed; `interrupted`: it was busy when Harnu closed. */
  closed?: true
  interrupted?: true
  /** It does not wait for the join to close (Wake now, Try again, the first turn). */
  now?: true
  /** The operator asked for one try past a known usage limit. */
  force?: true
  /** Already counted (a retry), or never to be counted (the first turn). */
  counted?: true
}

export interface TreeFile {
  path: string
  hash: string
}

export interface SeenWakeKey {
  key: string
  at: number
}

export type WaitingFor = 'window' | 'slot' | 'folder' | 'usage-limit' | 'blocked'

/** The spec's `WorkerJobExtra`. */
export interface WorkerJobExtra {
  /** Wakes not delivered yet, continuations first, then oldest first. Survives a restart. */
  queue: QueueItem[]
  /**
   * Why the queue is not moving; the card's "now" line reads it. `blocked` is said with nothing
   * queued too: nothing will wake it until the operator unblocks its folder.
   */
  waiting?: WaitingFor
  seenKeys: SeenWakeKey[]
  /** The uncommitted changes the worker itself made, never another session's. */
  tree?: TreeFile[]
  /** The turn in progress: what was someone else's when it started. Gone when the turn ends. */
  turn?: { startedAt: number; foreign: TreeFile[] }
  /** Changes of others it already asked about: not asked again while path and hash are the same. */
  asked?: TreeFile[]
  /** An unanswered message to another session. */
  talk?: { sessionId: string; askedAt: number; sent: number }
  contextPercent?: number
}

/** What the engine itself keeps between inputs, so a restart loses nothing. */
export interface WorkerJobRun {
  /** The queue item being delivered. It stays queued until delivery answers. */
  sending?: { key: string; at: number }
  /** Stop was pressed: what is queued waits until something new happens. */
  held?: true
  /** The wake of the turn in progress, kept to be tried again if the turn fails. */
  current?: QueueItem
  /**
   * A failed delivery or a failed turn: nothing is delivered before `retryAt`. `since` is the first
   * failure of the run of them, `resetAt` the reset time of a usage limit a turn met, and `turn`
   * says the last one was a turn's, not a delivery's.
   */
  backoff?: { attempts: number; retryAt: number; since?: number; resetAt?: number; turn?: true }
  /** While `waiting` is `usage-limit` and the reset is known: since when it waits, until when. */
  limited?: { since: number; resetAt: number }
  /** Real failures in a row. */
  failureStreak?: number
  stoppedWhy?: 'failures' | 'folder-gone'
  /** Messages sent since the last counted wake. */
  wakeSent?: number
  /** A `confirm` or `limit` ask set aside while a prompt is pending; it comes back after. */
  heldAsk?: Ask
}

/** The stored job: PRD §8.1's `WorkerJob` with the two extensions above. */
export interface WorkerJob extends WorkerJobExtra, WorkerJobRun {
  id: string
  goal: string
  brief: string
  folder: string
  branch?: string
  origin: Origin
  finish: Finish
  wakes: WorkerTrigger[]
  limits: Limits
  state: JobState
  ask?: Ask
  /** The last one is current. */
  sessions: JobSession[]
  facts: JobFacts
  /** The last {@link EVENTS_KEPT}. */
  events: JobEvent[]
  wakeCount: number
  startedAt: number
  ended?: { at: number; how: 'fact' | 'you' | 'closed-unmerged' }
  /** The PR it is about, whatever its finish is. */
  pr?: { repo: string; number: number }
  /** The session that handed it off. */
  sourceSessionId?: string
  /** The user cleared the brief: none is written from the source session. */
  noBrief?: boolean
}

/** What `createJob` needs. */
export interface NewJob {
  id: string
  goal: string
  brief: string
  folder: string
  branch?: string
  origin: Origin
  finish: Finish
  wakes: WorkerTrigger[]
  limits?: Limits
  pr?: { repo: string; number: number }
  sourceSessionId?: string
  noBrief?: boolean
}

/** What decides whether a queued wake may be delivered now. */
export interface WakeEnv {
  /** A Harnu window is open. */
  window: boolean
  usageLimited: boolean
  /** When that limit resets, when it is known. */
  usageResetsAt?: number
  /** The operator blocked the job's folder for agents. */
  blocked?: boolean
  /** Another session is working in the job's exact folder. */
  folderBusy: boolean
  /** Other jobs holding a slot (`holdsSlot`). */
  awake: number
}

/** One thing that happened that may wake a job. The source decides that it matters. */
export interface WakeEvent {
  /** Dedupe key: the same one never wakes twice. */
  key: string
  /** The line for this event alone, without its prefix: ids, enum values, shas and safe logins. */
  line: string
  /** Its enum word ("check failed", "conflict"), listed when several join. */
  label: string
  /** What it is about ("PR #412"), kept in the joined line. */
  about?: string
}

export type FinishOutcome = 'done' | 'closed-unmerged'

/** What a read of the world says. The finish is judged before anything wakes. */
export interface JobReading {
  facts?: Partial<JobFacts>
  finish?: FinishOutcome
  /** The finish needs no notice (the operator merged it). */
  quiet?: boolean
  events?: WakeEvent[]
}

/** What `update_worker` may change on a live worker. */
export interface DealPatch {
  goal?: string
  brief?: string
  wakes?: WorkerTrigger[]
  limits?: Limits
}

/** Which session something was seen in, and when: it is written later, and Stop can land between. */
interface Seen {
  sessionId?: string
  at?: number
}

/**
 * Everything that happens to a job. Any input may carry `env`: with it, a wake that is due and free
 * to go is taken in the same step. Without it the queue waits for the next beat.
 */
export type JobInput = { env?: WakeEnv } & (
  | { type: 'events'; events: WakeEvent[] }
  /** One read of what it watches. */
  | ({ type: 'facts' } & JobReading)
  /** The 30 s beat. */
  | { type: 'beat'; env: WakeEnv }
  /** Harnu just started, with the first read. Feed it once per job. */
  | ({ type: 'boot'; noTranscript?: true } & JobReading)
  /** `sent`: the inbox of that session took the wake's `text`. */
  | { type: 'delivered'; key: string; sessionId: string; sent?: true }
  /** The same for a session just started, whose inbox opens later. `ok: false`: it took nothing. */
  | { type: 'body'; key: string; sessionId: string; ok: boolean }
  /** `busy`: nothing was tried, its folder was taken or blocked while the prompt was being written. */
  | { type: 'delivery-failed'; key: string; busy?: true }
  /** A turn of its session started, from a wake, a message or the operator. */
  | ({ type: 'turn-start'; foreign?: TreeFile[] } & Seen)
  /**
   * `ran`: the transcript grew since the wake was handed over, so a turn ran whatever the hooks
   * said. `noTranscript`: the session has none on disk. `crashed`: its process is gone and never
   * said that it was ending.
   */
  | {
      type: 'turn-end'
      contextPercent?: number
      failure?: FailureClass
      ran?: boolean
      noTranscript?: boolean
      crashed?: true
    }
  /** The worker's own changes, after a file tool or a shell call. */
  | { type: 'tree'; tree: TreeFile[] }
  /** A pending `AskUserQuestion` or `ExitPlanMode`. */
  | ({ type: 'question'; text: string; options?: string[] } & Seen)
  /** A pending permission prompt. */
  | ({ type: 'approval'; text: string; beforeTurn?: true } & Seen)
  /** The question or the prompt was answered. `prompt`: which one (`promptId`). */
  | { type: 'answered'; prompt?: string }
  /** `finish_worker`. */
  | { type: 'finish-requested'; summary: string }
  /** The worker sent `message_session`; `files` are the changes it asked about. */
  | { type: 'talk'; sessionId: string; files?: TreeFile[] }
  /** The message of a `talk` never left: it is not counted and nothing was asked. */
  | { type: 'talk-failed'; sessionId: string; asked?: TreeFile[] }
  /** `message_session` to this worker. */
  | { type: 'message'; text: string }
  /** `update_worker`: the parts of the deal it may change. */
  | ({ type: 'update' } & DealPatch)
  /** End it. */
  | { type: 'end' }
  /** Give it 5 more wakes. */
  | { type: 'extend' }
  /** Yes, end it / Not yet. */
  | { type: 'confirm'; yes: boolean }
  /** `force`: once past a known usage limit, whose reading may be old. */
  | { type: 'wake-now'; force?: true }
  | { type: 'try-again' }
  /** Stop the turn in progress. `noTranscript`: as at a turn's end. */
  | { type: 'stop'; noTranscript?: true }
  | { type: 'folder-gone' }
)

/** What a wake delivers. */
export interface WakeDelivery {
  /** Echoed back in `delivered` or `delivery-failed`. */
  key: string
  kind: QueueKind
  /** `[harnu-wake] …`, ids and enum values only. */
  line: string
  /** A message's or reply's body, for the session's inbox, never part of the line. */
  text?: string
  /** This session's inbox took `text` before. */
  resent?: true
}

export type JobEffect =
  /** Start a new session: the first turn, or a fresh one past 60% of context. */
  | ({ type: 'start'; reason: 'first' | 'context' } & WakeDelivery)
  /** Deliver a turn to the current session, resuming it if it is parked. */
  | ({ type: 'wake'; sessionId: string } & WakeDelivery)
  /** End the session's process. `force`: even with a turn or a prompt pending. */
  | { type: 'park'; sessionId: string; force?: true }
  | { type: 'notice'; notice: 'finished'; how: 'fact' | 'closed-unmerged' }

export interface JobStep {
  /** The same object when nothing changed, so nothing is written. */
  job: WorkerJob
  effects: JobEffect[]
}
