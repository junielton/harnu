/**
 * Automations phase 3, S-4: the engine's decisions (spec "Due instants", "Engine").
 *
 * `plan` answers what one look at the clock owes: the runs to start, the slots to consume as skipped
 * and the project state to keep. `scheduler-shell.ts` only spawns, writes and notifies.
 *
 * Everything counts due instants, never beats: an interval's instants are `lastRunAt + k · period`,
 * a `times` trigger's are its slots, and each is consumed once per project by moving that project's
 * `lastRunAt`. Pure: no Electron, no fs, no clock of its own.
 */

import { pauseGate } from '../scheduler-failure-core'
import { evaluateConditions } from './events-core'
import { missedTime, nextTime, shouldCatchUp } from './times-core'
import type { StoredAutomation } from './store'
import type { Automation, FolderState, Trigger } from './types'

/** What asked: the 30-second beat, the computer waking, or the app starting. */
export type PlanReason = 'beat' | 'resume' | 'boot'

export interface EngineState {
  reason: PlanReason
  /** Project folders that are not on disk right now. */
  missing: ReadonlySet<string>
}

export interface ProjectRef {
  automationId: string
  folder: string
}

export type PlannedSkip = ProjectRef & { skipReason: 'condition' | 'queued' }

export interface Plan {
  start: ProjectRef[]
  skip: PlannedSkip[]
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

/** A trigger phase 3 cannot fire, or a hand-edited one that is not valid, holds nothing. */
function owedBy(
  trigger: Trigger,
  lastRunAt: number | undefined,
  ifMissed: Automation['ifMissed'],
  now: number,
  tz: string
): Owed {
  if (trigger.kind === 'interval') {
    if (lastRunAt === undefined) return { due: now }
    const period = trigger.everyMinutes * MIN_MS
    if (now < lastRunAt + period) return {}
    // Slept past a whole period: with Skip it, the next instant is one period from now.
    if (ifMissed === 'skip' && now - lastRunAt > 2 * period) return { missed: now }
    return { due: now }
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
    if (t.kind === 'interval') return [last === undefined ? 0 : last + t.everyMinutes * MIN_MS]
    if (t.kind !== 'times') return []
    try {
      return [nextTime(t, Math.max(now, last ?? now), tz)]
    } catch {
      return []
    }
  })
  return next.length > 0 ? Math.min(...next) : undefined
}

/** The instants one project's triggers hold: whether any runs, and the latest one consumed. */
function evaluate(
  a: StoredAutomation,
  lastRunAt: number | undefined,
  now: number,
  tz: string
): { due: boolean; lastRunAt: number | undefined } {
  const owed = a.triggers.map((t) => owedBy(t, lastRunAt, a.ifMissed, now, tz))
  const consumed = owed.flatMap((o) => o.due ?? o.missed ?? [])
  // First sight of a project with days and times: remember it, so a later one can be missed.
  if (consumed.length === 0 && lastRunAt === undefined) consumed.push(now)
  return {
    due: owed.some((o) => o.due !== undefined),
    lastRunAt: consumed.length > 0 ? Math.max(...consumed) : lastRunAt
  }
}

export function plan(
  automations: readonly StoredAutomation[],
  state: EngineState,
  now: number,
  tz: string,
  running: readonly string[]
): Plan {
  const out: Plan = { start: [], skip: [], gone: [], update: [] }
  for (const a of automations) {
    const armed = a.enabled && a.do.kind === 'prompt' && a.do.prompt.trim().length > 0
    for (const folder of a.folders) {
      const project = { automationId: a.id, folder }
      const stored = a.perFolder[folder]
      const prev = stored ?? emptyState()
      let next = prev

      if (state.missing.has(folder)) {
        // A pause only someone can lift stays: the folder coming back must not lift it.
        if (a.enabled && (!prev.paused || prev.paused.why === 'transient')) {
          out.gone.push(project)
          out.update.push({
            ...project,
            state: { ...prev, paused: { why: 'folder-gone', since: now } }
          })
        }
        continue
      }
      if (next.paused?.why === 'folder-gone') next = withoutPause(next)

      const gate = pauseGate(next.paused, now)
      if (armed && !gate.blocked && !running.includes(projectKey(a.id, folder))) {
        // A transient retry whose time has come runs even when no trigger is due.
        const seen = gate.due ? { due: true, lastRunAt: now } : evaluate(a, next.lastRunAt, now, tz)
        if (seen.due) {
          if (evaluateConditions(a.conditions, { now, timeZone: tz })) out.start.push(project)
          else out.skip.push({ ...project, skipReason: 'condition' })
        }
        if (seen.lastRunAt !== next.lastRunAt) next = { ...next, lastRunAt: seen.lastRunAt }
      }
      if (next !== prev) out.update.push({ ...project, state: next })
    }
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
