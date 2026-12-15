/**
 * Automations P4 S-7 — the automation dialog's pure part (design.md §6 "Automation dialog").
 *
 * The dialog edits a local **draft**, never the stored automation: nothing is written until Save,
 * unlike phase 3's write-through form. This module turns an automation into a draft and back, says
 * what refuses a save, keeps the day buttons' one rule (one day stays on) and counts the runs a
 * week. Pure, so it unit-tests in the plain `node` vitest environment.
 *
 * The day toggles, times and _Only between these hours_ logic phase 3 wrote in the old Scheduler
 * form moved here and into `AutomationDialog.vue`; slice S-8 deleted that form.
 */

import type { AutomationView, Effort, NotifyOn } from '../../../preload'
import {
  DEFAULT_INTERVAL,
  hoursCondition,
  normalizeTime,
  type AutomationCondition,
  type AutomationTrigger,
  type ClockTrigger,
  type IfMissed,
  type IntervalTrigger
} from './automations-view'

export type Subject = AutomationView['subject']
export type Mode = AutomationView['mode']

/** What the dialog edits. `prompt` is the Do field; a worker's `do` (phase 6) is kept as stored. */
export interface AutomationDraft {
  id?: string
  name: string
  enabled: boolean
  subject: Subject
  /** Every trigger, in stored order. The dialog draws and edits the clock ones. */
  triggers: AutomationTrigger[]
  /** Every condition, in stored order. The dialog draws and edits the hours one. */
  conditions: AutomationCondition[]
  prompt: string
  /** A `do` that is not a prompt, kept as it is. */
  otherDo?: Exclude<AutomationView['do'], { kind: 'prompt' }>
  folders: string[]
  mode: Mode
  model: string
  effort: Effort
  timeoutSeconds: number
  carryLastResult: boolean
  allowNetwork: boolean
  systemPrompt?: string
  ifMissed: IfMissed
  runOnBoot: boolean
  notifyOn: NotifyOn
}

/** What a new automation starts with: main's own defaults (`automations/ipc.ts` `merge`), on. */
export const NEW_AUTOMATION = {
  enabled: true,
  subject: 'upkeep',
  mode: 'observe',
  model: 'haiku',
  effort: 'low',
  timeoutSeconds: 300,
  carryLastResult: false,
  allowNetwork: false,
  ifMissed: 'skip',
  runOnBoot: false,
  notifyOn: 'silent'
} as const satisfies Partial<AutomationDraft>

/** An automation holds 1 to 5 triggers (`automations/ipc.ts` `assertValid`). */
export const MAX_TRIGGERS = 5

const ALL_DAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6]

/** The draft of `a`, or of a new automation in `folder` (New here) when `a` is absent. */
export function draftFrom(a?: AutomationView | null, folder?: string): AutomationDraft {
  if (!a) {
    return {
      ...NEW_AUTOMATION,
      name: '',
      triggers: [{ ...DEFAULT_INTERVAL }],
      conditions: [],
      prompt: '',
      folders: folder ? [folder] : []
    }
  }
  return {
    id: a.id,
    name: a.name,
    enabled: a.enabled,
    subject: a.subject,
    triggers: a.triggers.map((t) => ({ ...t })),
    conditions: a.conditions.map((c) => ({ ...c })),
    prompt: a.do.kind === 'prompt' ? a.do.prompt : '',
    ...(a.do.kind === 'prompt' ? {} : { otherDo: a.do }),
    folders: [...a.folders],
    mode: a.mode,
    model: a.model,
    effort: a.effort,
    timeoutSeconds: a.timeoutSeconds,
    carryLastResult: a.carryLastResult,
    // BUG-166: only the literal `true` is on.
    allowNetwork: a.allowNetwork === true,
    ...(a.systemPrompt !== undefined ? { systemPrompt: a.systemPrompt } : {}),
    ifMissed: a.ifMissed,
    runOnBoot: a.runOnBoot,
    notifyOn: a.notifyOn
  }
}

/** What `automations:save` gets: every field the window may write. An every-day interval has no days. */
export function draftToSave(d: AutomationDraft): Partial<AutomationView> {
  return {
    ...(d.id ? { id: d.id } : {}),
    name: d.name.trim(),
    enabled: d.enabled,
    subject: d.subject,
    triggers: d.triggers.map((t) => (t.kind === 'interval' ? withIntervalDays(t, t.days) : t)),
    conditions: d.conditions,
    do: d.otherDo ?? { kind: 'prompt', prompt: d.prompt },
    folders: d.folders,
    mode: d.mode,
    model: d.model,
    effort: d.effort,
    timeoutSeconds: d.timeoutSeconds,
    carryLastResult: d.carryLastResult,
    allowNetwork: d.allowNetwork,
    ...(d.systemPrompt !== undefined ? { systemPrompt: d.systemPrompt } : {}),
    ifMissed: d.ifMissed,
    runOnBoot: d.runOnBoot,
    notifyOn: d.notifyOn
  }
}

/** A field the save is refused for. */
export type Refusal = 'name' | 'trigger' | 'times' | 'hours' | 'prompt' | 'project'

/**
 * What the dialog's own fields hold that the draft does not: a time or an hours field that does not
 * read as HH:MM never reaches the draft, so saving would keep the old value without a word.
 */
export interface PendingFields {
  badTime?: boolean
  badHours?: boolean
}

/** Why Save is refused, in the order of the fields; empty when it can save. */
export function refusals(d: AutomationDraft, pending: PendingFields = {}): Refusal[] {
  const out: Refusal[] = []
  if (d.name.trim() === '') out.push('name')
  if (d.triggers.length === 0) out.push('trigger')
  if (pending.badTime) out.push('times')
  if (pending.badHours) out.push('hours')
  if (!d.otherDo && d.prompt.trim() === '') out.push('prompt')
  if (d.folders.length === 0) out.push('project')
  return out
}

/** An interval on `days`; all seven (or none given) is stored as no days at all. */
export function withIntervalDays(
  t: IntervalTrigger,
  days: readonly number[] | undefined
): IntervalTrigger {
  const { days: _old, ...rest } = t
  void _old
  if (days === undefined || new Set(days).size >= ALL_DAYS.length) return rest
  return { ...rest, days: [...days].sort((a, b) => a - b) }
}

/** The days a trigger runs on: an interval with no days runs every day. */
export function triggerDays(t: ClockTrigger): readonly number[] {
  return t.days ?? ALL_DAYS
}

/** `days` with `day` pressed or released; `null` when it would release the last one. */
export function toggleDay(days: readonly number[], day: number): number[] | null {
  const next = days.includes(day)
    ? days.filter((d) => d !== day)
    : [...days, day].sort((a, b) => a - b)
  return next.length === 0 ? null : next
}

/** Low, Medium and High, plus a stored `xhigh` or `max` so it is shown instead of dropped. */
export function effortOptions(stored: Effort): Effort[] {
  const base: Effort[] = ['low', 'medium', 'high']
  return base.includes(stored) ? base : [...base, stored]
}

const minuteOf = (hhmm: string): number => {
  const n = normalizeTime(hhmm) ?? '00:00'
  return Number(n.slice(0, 2)) * 60 + Number(n.slice(3))
}

/** The `[from, to)` window of _Only between these hours_ in minutes, or null for the whole day. */
function windowOf(conditions: readonly AutomationCondition[]): { from: number; to: number } | null {
  const h = hoursCondition(conditions)
  if (!h || normalizeTime(h.from) === null || normalizeTime(h.to) === null) return null
  const from = minuteOf(h.from)
  const to = minuteOf(h.to)
  return from === to ? null : { from, to }
}

const windowMinutes = (w: { from: number; to: number } | null): number =>
  w === null ? 1440 : (w.to - w.from + 1440) % 1440

/** Whether a minute of the day falls inside the window (one that crosses midnight too). */
function inWindow(minute: number, w: { from: number; to: number } | null): boolean {
  if (w === null) return true
  return w.from < w.to ? minute >= w.from && minute < w.to : minute >= w.from || minute < w.to
}

/**
 * "About {n} runs a week": every clock trigger's runs in a week, inside the hours window, once in
 * every project (design.md §6 "Automation dialog", "The estimate"). An interval counts only its
 * chosen days. A draft with no project yet counts one.
 */
export function runsPerWeek(
  d: Pick<AutomationDraft, 'triggers' | 'conditions' | 'folders'>
): number {
  const w = windowOf(d.conditions)
  let perWeek = 0
  for (const t of d.triggers) {
    if (t.kind === 'interval' && t.everyMinutes >= 1) {
      perWeek += (windowMinutes(w) / t.everyMinutes) * triggerDays(t).length
    } else if (t.kind === 'times') {
      const inside = t.at.filter((at) => normalizeTime(at) !== null && inWindow(minuteOf(at), w))
      perWeek += inside.length * t.days.length
    }
  }
  return Math.round(perWeek * Math.max(1, d.folders.length))
}
