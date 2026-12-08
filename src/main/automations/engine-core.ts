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
  /** The projects whose stored state changes. Written before anything starts. */
  update: Array<ProjectRef & { state: FolderState }>
}

const MIN_MS = 60_000
/** A slot starts on its own only this late (two beats). An older one is a missed one. */
const ON_TIME_MS = 60_000

export const projectKey = (automationId: string, folder: string): string =>
  `${automationId}\n${folder}`

const emptyState = (): FolderState => ({ failureStreak: 0, seenKeys: [] })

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
 * What an edit means for the projects' clocks. Days and times count from the moment they are saved
 * or switched on, never from before: a time cannot be missed by an automation that was not on.
 */
export function settleEdit(
  prev: StoredAutomation | undefined,
  next: StoredAutomation,
  now: number
): StoredAutomation {
  const timesOf = (a: StoredAutomation | undefined): string =>
    JSON.stringify(a?.triggers.filter((t) => t.kind === 'times') ?? [])
  if (!next.enabled || !next.triggers.some((t) => t.kind === 'times')) return next
  const restart = !prev?.enabled || timesOf(prev) !== timesOf(next)
  const folders = next.folders.filter((f) => restart || !prev?.folders.includes(f))
  if (folders.length === 0) return next
  const perFolder = { ...next.perFolder }
  for (const f of folders) perFolder[f] = { ...(perFolder[f] ?? emptyState()), lastRunAt: now }
  return { ...next, perFolder }
}

export function plan(
  automations: readonly StoredAutomation[],
  _state: EngineState,
  now: number,
  tz: string,
  running: readonly string[]
): Plan {
  const out: Plan = { start: [], skip: [], update: [] }
  for (const a of automations) {
    if (!a.enabled || a.do.kind !== 'prompt' || a.do.prompt.trim().length === 0) continue
    for (const folder of a.folders) {
      if (running.includes(projectKey(a.id, folder))) continue
      const project = { automationId: a.id, folder }
      const prev = a.perFolder[folder] ?? emptyState()
      const owed = a.triggers.map((t) => owedBy(t, prev.lastRunAt, a.ifMissed, now, tz))
      const due = owed.some((o) => o.due !== undefined)
      const consumed = owed.flatMap((o) => o.due ?? o.missed ?? [])
      // First sight of a project with days and times: remember it, so a later one can be missed.
      if (consumed.length === 0 && prev.lastRunAt === undefined) consumed.push(now)
      if (due) {
        if (evaluateConditions(a.conditions, { now, timeZone: tz })) out.start.push(project)
        else out.skip.push({ ...project, skipReason: 'condition' })
      }
      if (consumed.length > 0) {
        out.update.push({ ...project, state: { ...prev, lastRunAt: Math.max(...consumed) } })
      }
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
