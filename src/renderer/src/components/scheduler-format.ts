/**
 * T294 (T291 U4) — pure display helpers for the Scheduler takeover.
 *
 * No Vue import so this unit-tests in the plain `node` vitest environment,
 * matching `system-monitor-format.ts`. `formatCost(undefined)` follows that
 * same module's rule: an unknown reading reads as an em-dash, never a false
 * `$0.000` — a worker that has never run has no cost yet, and zero is a lie.
 */

import type { AutomationView, RunStatus } from '../../../preload'

/**
 * Mirrors `FAILURE_STREAK_LIMIT` in `src/main/scheduler-failure-core.ts` (the
 * pure core is main-process-only and never bundled into the renderer, per the
 * process-boundary rule in CLAUDE.md — every other cross-boundary reference
 * here goes through the preload's re-exported TYPES only, never a runtime
 * value from main). Before Automations P1 the third failure turned a worker
 * off; such a worker still reads as `disabled`. Today it pauses instead.
 */
const FAILURE_STREAK_LIMIT = 3

export type WorkerDisplayState = 'running' | 'failed' | 'disabled' | 'paused' | 'off' | 'waiting'

export type FolderPause = NonNullable<AutomationView['perFolder'][string]['paused']>

/** One project of an automation: the switch is the automation's, the rest is that project's. */
export interface ProjectStatus {
  enabled: boolean
  failureStreak: number
  paused?: FolderPause
}

export function projectStatus(a: AutomationView, folder: string): ProjectStatus {
  const state = a.perFolder[folder]
  return {
    enabled: a.enabled,
    failureStreak: state?.failureStreak ?? 0,
    ...(state?.paused ? { paused: state.paused } : {})
  }
}

/** Everything `workerState` needs beyond the project's own persisted fields. */
export interface WorkerRuntimeInfo {
  /** A tick for this worker is alive right now. */
  running: boolean
  /** Epoch-ms of the worker's next scheduled tick, when known. */
  nextAt?: number
  /** The status of the most recent finished run, when there is one. */
  lastStatus?: RunStatus
}

/**
 * The six states the list draws, in precedence order: running beats
 * everything (it's happening right now); a disabled worker that hit the
 * failure-streak limit reads as `disabled`, not `off`, so the operator can
 * tell "I turned this off" from "this turned itself off" at a glance; a
 * worker the operator switched off reads as `off`; an armed worker Harnu is
 * holding back reads as `paused`; a still-armed worker whose last tick failed
 * reads as `failed`; otherwise it's just `waiting`
 * for its next cadence.
 */
export function workerState(worker: ProjectStatus, info: WorkerRuntimeInfo): WorkerDisplayState {
  if (info.running) return 'running'
  if (!worker.enabled) {
    // A worker the operator switched off while paused is just off: only the pre-P1 rule
    // turned a worker off by itself, and it left no pause behind.
    return worker.failureStreak >= FAILURE_STREAK_LIMIT && !worker.paused ? 'disabled' : 'off'
  }
  // Automations P1: Harnu is holding an armed worker back (a sign-in, three failures, a
  // transient back-off). Not `off` — that is the operator's switch, and it stays on.
  if (worker.paused) return 'paused'
  if (info.lastStatus === 'error' || info.lastStatus === 'timeout') return 'failed'
  return 'waiting'
}

/**
 * A countdown to the next tick, at the coarsest unit that stays legible: `now`
 * for anything already due, seconds under a minute (the 30s ticker beat is
 * otherwise invisible), then minutes, then hours, then days from 48 hours on
 * (a weekly time is days away).
 */
export function formatCountdown(ms: number): string {
  if (ms <= 0) return 'now'
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const totalMinutes = Math.floor(ms / 60_000)
  if (totalMinutes < 60) return `${totalMinutes}m`
  const totalHours = Math.floor(ms / 3_600_000)
  return totalHours < 48 ? `${totalHours}h` : `${Math.floor(totalHours / 24)}d`
}

/** Three decimals — the scale a single tick lives at. `undefined` ⇒ em-dash. */
export function formatCost(usd: number | undefined): string {
  if (usd === undefined) return '—'
  return `$${usd.toFixed(3)}`
}

/** Seconds under a minute, then `Nm Ss`. */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${seconds}s`
}

// ── the form's rules (Automations P3 S-5) ──────────────────────────────────

export type AutomationTrigger = AutomationView['triggers'][number]
export type AutomationCondition = AutomationView['conditions'][number]
export type IntervalTrigger = Extract<AutomationTrigger, { kind: 'interval' }>
export type TimesTrigger = Extract<AutomationTrigger, { kind: 'times' }>
/** The two triggers phase 3 runs, and the two the form edits. */
export type ClockTrigger = IntervalTrigger | TimesTrigger
export type HoursCondition = Extract<AutomationCondition, { kind: 'hours' }>
export type IfMissed = AutomationView['ifMissed']

export const MAX_TIMES = 12
export const MAX_PROJECTS = 20
/** Monday first on screen; stored days are 0 to 6 with Sunday as 0. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const

export const DEFAULT_INTERVAL: IntervalTrigger = { kind: 'interval', everyMinutes: 30 }
export const DEFAULT_TIMES: TimesTrigger = { kind: 'times', days: [1, 2, 3, 4, 5], at: ['09:00'] }
export const DEFAULT_HOURS: HoursCondition = { kind: 'hours', from: '09:00', to: '18:00' }

/** A typed time as `HH:MM` (`8:30` becomes `08:30`), or null when it is not one. */
export function normalizeTime(raw: string): string | null {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(raw.trim())
  if (!match || Number(match[1]) > 23) return null
  return `${match[1].padStart(2, '0')}:${match[2]}`
}

const isClock = (t: AutomationTrigger): t is ClockTrigger =>
  t.kind === 'interval' || t.kind === 'times'

/** The trigger the form shows and edits: the first clock trigger. */
export function clockTrigger(triggers: readonly AutomationTrigger[]): ClockTrigger | undefined {
  return triggers.find(isClock)
}

/** `triggers` with the edited one in the first clock trigger's place; every other one is kept. */
export function withClockTrigger(
  triggers: readonly AutomationTrigger[],
  next: ClockTrigger
): AutomationTrigger[] {
  const i = triggers.findIndex(isClock)
  return i < 0 ? [next, ...triggers] : triggers.map((t, j) => (j === i ? next : t))
}

export function hoursCondition(
  conditions: readonly AutomationCondition[]
): HoursCondition | undefined {
  return conditions.find((c): c is HoursCondition => c.kind === 'hours')
}

/** Sets the hours window, or removes it with `null`. Other conditions are kept. */
export function withHours(
  conditions: readonly AutomationCondition[],
  hours: HoursCondition | null
): AutomationCondition[] {
  if (!hours) return conditions.filter((c) => c.kind !== 'hours')
  const i = conditions.findIndex((c) => c.kind === 'hours')
  return i < 0 ? [...conditions, hours] : conditions.map((c, j) => (j === i ? hours : c))
}

const DEFAULT_IF_MISSED: Record<ClockTrigger['kind'], IfMissed> = {
  interval: 'skip',
  times: 'run-once'
}

/**
 * *If missed* after the kind of trigger changes: it follows the new kind's default, unless the
 * operator had picked something else than the old kind's default.
 */
export function ifMissedAfterSwitch(
  current: IfMissed,
  from: ClockTrigger['kind'],
  to: ClockTrigger['kind']
): IfMissed {
  return current === DEFAULT_IF_MISSED[from] ? DEFAULT_IF_MISSED[to] : current
}

export type DaysSummary = 'daily' | 'weekdays' | 'weekends' | 'list'

export function daysSummary(days: readonly number[]): DaysSummary {
  const set = new Set(days)
  if (set.size === 7) return 'daily'
  if (set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d))) return 'weekdays'
  if (set.size === 2 && set.has(0) && set.has(6)) return 'weekends'
  return 'list'
}
