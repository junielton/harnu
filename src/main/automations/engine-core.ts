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
import { missedTime } from './times-core'
import type { StoredAutomation } from './store'
import type { FolderState, Trigger } from './types'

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

export const projectKey = (automationId: string, folder: string): string =>
  `${automationId}\n${folder}`

const emptyState = (): FolderState => ({ failureStreak: 0, seenKeys: [] })

/** The instant `trigger` owes a run for, or `undefined`. A trigger phase 3 cannot fire owes none. */
function dueInstant(
  trigger: Trigger,
  lastRunAt: number | undefined,
  now: number,
  tz: string
): number | undefined {
  if (trigger.kind === 'interval') {
    const due = lastRunAt === undefined || lastRunAt + trigger.everyMinutes * MIN_MS <= now
    return due ? now : undefined
  }
  if (trigger.kind !== 'times') return undefined
  return missedTime(trigger, lastRunAt ?? now, now, tz) ?? undefined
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
      const due = a.triggers
        .map((t) => dueInstant(t, prev.lastRunAt, now, tz))
        .filter((t): t is number => t !== undefined)
      if (due.length === 0) continue
      if (evaluateConditions(a.conditions, { now, timeZone: tz })) out.start.push(project)
      else out.skip.push({ ...project, skipReason: 'condition' })
      out.update.push({ ...project, state: { ...prev, lastRunAt: Math.max(...due) } })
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
