/**
 * Automations phase 3: the stored data (`docs/prds/automations.md` §8.1, plus the amendments of
 * `docs/specs/2026-12-06-automations-p3-automations/spec.md`). Types only.
 *
 * Every trigger and condition kind of the PRD is here, so `automations.json` does not change shape
 * again in phases 4 and 5. The phase 3 engine fires only `interval` and `times` and evaluates only
 * `hours`; a stored trigger it cannot fire yet is kept and ignored.
 */

import type { Effort, Run as SchedulerRun } from '../scheduler-core'
import type { PauseReason, WorkerPause } from '../scheduler-failure-core'
import type { NetworkLossNotice } from '../scheduler-store'

export type Subject = 'prs' | 'upkeep' | 'alerts' | 'personal'

/** Who can cause a trigger. Derived from the trigger (`events-core.ts`), never stored. */
export type Trust = 'self' | 'others'

export type Trigger =
  /**
   * `days` are 0 to 6 (Sunday is 0), read in the computer's time zone; a run belongs to the day it
   * starts. Absent means every day, and all seven are stored as absent.
   */
  | { kind: 'interval'; everyMinutes: number; days?: number[] }
  /** `days` are 0 to 6 (Sunday is 0), `at` is `HH:MM` in the computer's time zone. */
  | { kind: 'times'; days: number[]; at: string[] }
  | {
      kind: 'pr'
      on:
        | 'review-requested'
        | 'updated-after-review'
        | 'reply'
        | 'opened'
        | 'check-red'
        | 'check-green'
        | 'merged'
      mine?: boolean
    }
  | { kind: 'issue'; on: 'opened' }
  | { kind: 'session'; on: 'stopped' | 'needs-input' | 'failed' }
  | { kind: 'mission'; on: 'step-done' }
  | { kind: 'card'; on: 'moved'; to?: string }
  /** `path` is inside the project. */
  | { kind: 'file'; path: string }

export type Condition =
  | { kind: 'not-draft' }
  | { kind: 'people'; logins: string[] }
  | { kind: 'branch'; glob: string }
  | { kind: 'label'; name: string; has: boolean }
  | { kind: 'paths'; globs: string[] }
  | { kind: 'failed-times'; n: number }
  /** `from` and `to` are `HH:MM`; a window with `from` after `to` crosses midnight. */
  | { kind: 'hours'; from: string; to: string }

export type Origin =
  | { by: 'operator' }
  /** `sessionId` is self-reported. */
  | { by: 'session'; sessionId?: string }
  | { by: 'automation' | 'bot' | 'idea'; id: string }
  | { by: 'migrated' }

/** What ends a worker an automation starts (phase 6). */
export type FinishKind = 'pr' | 'checks' | 'step' | 'card' | 'confirm'

export interface Limits {
  days: number
  wakes: number
}

/** Phase 1's pause, per project. `folder-gone` holds a project until its folder is back. */
export type FolderPause = Omit<WorkerPause, 'why'> & { why: PauseReason | 'folder-gone' }

/**
 * Automations P5 S-4 (R-4, R-8): one queued event run. A project holds at most one per `subject`;
 * the events that join it before it starts go to `also`.
 */
export interface QueuedRun {
  /** What the run stands for: `pr:org/repo#418`, `session:<id>`, `card:T12`, `file:<path>`. */
  subject: string
  /** The latest event's key and line name the run (R-4). */
  key: string
  line: string
  /** The other keys that joined it, oldest first. */
  also: string[]
  /** When its first event arrived. */
  at: number
  /** `at` plus the join window: it may start from here on. */
  closesAt: number
  /**
   * P5 S-5 (R-11): waiting behind the many-events row. It keeps its place and still joins events on
   * its subject, but never starts until the operator answers.
   */
  held?: true
  /**
   * T90: it arrived while a run of its own automation was live in the project, so it never starts
   * until that run has ended and its tail has passed. Then the run ledger judges `probes`: all the
   * run's own and the entry is an own-run skip, else it loses this field and waits like any other.
   */
  ownHold?: { probes: OwnProbe[] }
}

/**
 * T90: what the run ledger judges an event by. `write` is a file the event saw change (a watched
 * file, a card file), absolute, with the mtime it saw. `settle` is the session that made the stored
 * settle closing a step that has no fact criterion.
 */
export type OwnProbe =
  { kind: 'write'; file: string; mtimeMs: number } | { kind: 'settle'; by: string }

/** A dedupe key already used (R-3), and when. */
export interface SeenKey {
  key: string
  at: number
}

/** What one automation remembers about one of its projects. */
export interface FolderState {
  lastRunAt?: number
  failureStreak: number
  paused?: FolderPause
  /**
   * The `clock` subject's one waiting run (a due time or Run now). Event runs wait in `queue`, so
   * this phase 3 slot is the clock's entry of the per-subject queue (R-8) and reads as it always did.
   */
  pending?: { key: string; line: string; at: number }
  /** Automations P5 S-4: event runs waiting for their join to close or for a free slot (R-8). */
  queue?: QueuedRun[]
  /**
   * P5 S-5 (R-11): the queue went over 20 at `since`. Without `answer` the many-events row stands and
   * every queued run but the 5 newest is held; `answer: 'all'` (Run all) keeps the row away until the
   * queue is 20 or fewer again.
   */
  manyEvents?: { since: number; answer?: 'all' }
  /** Dedupe keys already used (R-3): every key younger than 14 days, at most 2,000. */
  seenKeys: SeenKey[]
  /**
   * Skills the prompt named that did not stage at this project's last spawn (stp-12, PRD §10). The
   * row says "Skill not found: /name"; the run still starts. Absent when every one staged.
   */
  missingSkills?: string[]
}

export interface Automation {
  id: string
  name: string
  enabled: boolean
  subject: Subject
  origin: Origin
  /** 1 to 5; any one of them starts it. */
  triggers: Trigger[]
  /** 0 to 8; all must hold. */
  conditions: Condition[]
  do:
    | { kind: 'prompt'; prompt: string }
    | { kind: 'worker'; goal: string; brief: string; finish: FinishKind; limits: Limits }
  /** 1 to 20 projects. */
  folders: string[]
  /**
   * A bot's routine: the real path each project led to when the operator chose it, by its name in `folders`. A start
   * needs it to lead there still, so only a new choice changes it (`keepChosen`). One without it has none kept.
   */
  realFolders?: Record<string, string>
  mode: 'observe' | 'act'
  model: string
  effort: Effort
  timeoutSeconds: number
  carryLastResult: boolean
  allowNetwork?: boolean
  systemPrompt?: string
  ifMissed: 'run-once' | 'skip'
  /** Beyond PRD §8.1: today's workers use it, and nothing may change on update day. */
  runOnBoot: boolean
  notifyOn: 'silent' | 'failure' | 'found' | 'every'
  ownerBot?: string
  pinnedAt?: number
  /** Automations P8: when it was first saved. Absent on one from before that was stored. */
  createdAt?: number
  /** Keyed by the project folder, as listed in `folders`. */
  perFolder: Record<string, FolderState>
}

/** A stored entry the migration could not turn into an automation, kept as it was. */
export interface UnmigratedEntry {
  raw: unknown
  /** The parse error, or why it is not migrated (`steward-retired`). */
  reason: string
}

/** Automations P8: a folder of notes plus the automations it owns (`ownerBot`), its routines. */
export interface Bot {
  id: string
  /** 1 to 40 characters after trim. */
  name: string
  home: 'general' | 'repo'
  /** general: `~/Harnu/bots/<slug>`; repo: the project's folder (`botHome` gives the home). */
  folder: string
  /**
   * The real path `folder` led to when the operator chose it. A start needs it to lead there still, so only a new
   * choice changes it. One that was made before Harnu kept it has none.
   */
  real?: string
  /** From the name when the bot is created, and never changed. */
  slug: string
  hue?: string
  /** Always empty until connectors ship. */
  connectors: string[]
}

/** What a suggestion may set on a routine, and nothing else. */
export interface RoutineSet {
  days?: number[]
  at?: string[]
  everyMinutes?: number
  prompt?: string
  enabled?: boolean
}

export type Change =
  | { target: 'bot.md'; find: string; replace: string }
  | { target: 'routine'; routineId: string; set: RoutineSet }

/** Automations P8: a change a bot suggested, as Harnu copied it when it first read the file. */
export interface BotProposal {
  id: string
  botId: string
  /** Its name in `proposals/`: how Harnu knows it read it. */
  file: string
  title: string
  reason: string
  change: Change
  /** sha256 of what it would change, as it was. */
  targetHash: string
  state: 'open' | 'moved' | 'unfit' | 'accepted' | 'refused'
  readAt: number
  answeredAt?: number
}

export interface RemovedBot {
  id: string
  /** Real path of its home, when that could be asked. */
  home: string
}

/** `<userData>/automations.json`. */
export interface AutomationsFile {
  /** 2 from the save that adds the first bot, and never 1 again: an older Harnu opens it read-only. */
  version: 1 | 2
  automations: Automation[]
  bots?: Bot[]
  /** Each bot that was removed: its folder and its notes stay, and no other bot may read them. */
  removedBots?: RemovedBot[]
  botProposals?: BotProposal[]
  unmigrated?: UnmigratedEntry[]
  /** The notice owed by the BUG-166 heal, carried over from `schedulers.json`. */
  pendingNetworkNotice?: NetworkLossNotice[]
}

/** Why a run was skipped. `own-run` (T90): the event was a change its own automation's run made. */
export type SkipReason = 'condition' | 'queued' | 'own-run'

/**
 * Automations P8: what started a run. `at` is the planned time it is for, also when it was made up
 * later, or the moment Run now was pressed. `boot` is Run when Harnu starts.
 */
export type StartedBy =
  | { by: 'time'; at: number }
  | { by: 'interval' }
  | { by: 'event' }
  | { by: 'boot' }
  | { by: 'now'; at: number }

/** One line of a run history: today's fields plus optional ones, so old lines still read. */
export interface Run extends SchedulerRun {
  folder?: string
  trigger?: { key: string; line: string; also?: string[] }
  /** Absent on a skip, and on runs from before it was stored. */
  startedBy?: StartedBy
  /**
   * Only on a `skipped` run: a condition did not hold, one run was already waiting, or (T90) the
   * automation's own run made the change.
   */
  skipReason?: SkipReason
  /** Automations P4: the run was asked for the `result:` line. Absent on runs from before. */
  asked?: boolean
  /** Only on an asked run: it did or found something (`runKind`, `scheduler-core.ts`). */
  useful?: boolean
  /** The sentence of the run's `result:` line, when it gave one other than `nothing`. */
  summary?: string
  failureClass?: 'transient' | 'sign-in' | 'real'
}
