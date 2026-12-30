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
  /** The projects picked in this form: one that was there and is picked again is chosen again. */
  chosen?: string[]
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
export function draftToSave(
  d: AutomationDraft
): Partial<AutomationView> & Pick<AutomationDraft, 'chosen'> {
  return {
    ...(d.id ? { id: d.id } : {}),
    name: d.name.trim(),
    enabled: d.enabled,
    subject: d.subject,
    triggers: d.triggers.map((t) => (t.kind === 'interval' ? withIntervalDays(t, t.days) : t)),
    conditions: d.conditions,
    do: d.otherDo ?? { kind: 'prompt', prompt: d.prompt },
    folders: d.folders,
    ...(d.chosen?.length ? { chosen: d.chosen } : {}),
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

/**
 * A field the save is refused for. P5 S-6 adds `path` (a file trigger's path leaves the project),
 * `github` (a GitHub trigger in a project not on GitHub), `condition` (a condition no trigger offers),
 * `people` (R-10: Make changes on a trigger others can cause, without people) and `peopleEmpty`.
 */
export type Refusal =
  | 'name'
  | 'trigger'
  | 'times'
  | 'path'
  | 'github'
  | 'hours'
  | 'condition'
  | 'conditionDetail'
  | 'people'
  | 'peopleEmpty'
  | 'prompt'
  | 'project'

/**
 * What the dialog's own fields hold that the draft does not: a time or an hours field that does not
 * read as HH:MM never reaches the draft, so saving would keep the old value without a word.
 * `notOnGithub` lists the projects whose origin was read and is not on GitHub.
 */
export interface PendingFields {
  badTime?: boolean
  badHours?: boolean
  notOnGithub?: readonly string[]
}

/** Why Save is refused, in the order of the fields; empty when it can save. */
export function refusals(d: AutomationDraft, pending: PendingFields = {}): Refusal[] {
  const out: Refusal[] = []
  if (d.name.trim() === '') out.push('name')
  if (d.triggers.length === 0) out.push('trigger')
  if (pending.badTime) out.push('times')
  if (d.triggers.some((t) => t.kind === 'file' && !filePathOk(t.path))) out.push('path')
  if ((pending.notOnGithub?.length ?? 0) > 0 && d.triggers.some(readsGithub)) out.push('github')
  if (pending.badHours) out.push('hours')
  if (unofferedConditions(d).length > 0) out.push('condition')
  if (d.conditions.some(conditionDetailMissing)) out.push('conditionDetail')
  if (needsPeopleDraft(d)) out.push('people')
  if (d.conditions.some((c) => c.kind === 'people' && c.logins.length === 0)) {
    out.push('peopleEmpty')
  }
  if (!d.otherDo && d.prompt.trim() === '') out.push('prompt')
  if (d.folders.length === 0) out.push('project')
  return out
}

// ── Event triggers (P5 S-6) ──────────────────────────────────────────────────────────────────────

/** A group of the trigger list (design.md §6 "Trigger list"), in the mockup's order. */
export interface TriggerGroup {
  id: 'time' | 'sessions' | 'board' | 'files' | 'github'
  /** The eyebrow's key. */
  label: string
  /** Which of the list's two columns it sits in. */
  column: 0 | 1
  /** What picking each item adds, and its label's key. */
  items: { trigger: AutomationTrigger; label: string }[]
}

const PR_LABEL = (on: string): string => `automations.trigger.pr.${on}`

export const TRIGGER_GROUPS: readonly TriggerGroup[] = [
  {
    id: 'time',
    label: 'automations.trigger.time',
    column: 0,
    items: [
      { trigger: { kind: 'interval', everyMinutes: 30 }, label: 'automations.trigger.interval' },
      {
        trigger: { kind: 'times', days: [1, 2, 3, 4, 5], at: ['09:00'] },
        label: 'automations.trigger.times'
      }
    ]
  },
  {
    id: 'sessions',
    label: 'automations.trigger.sessions',
    column: 0,
    items: (['stopped', 'needs-input', 'failed'] as const).map((on) => ({
      trigger: { kind: 'session', on },
      label: `automations.trigger.session.${on}`
    }))
  },
  {
    id: 'board',
    label: 'automations.trigger.board',
    column: 0,
    items: [
      { trigger: { kind: 'mission', on: 'step-done' }, label: 'automations.trigger.mission' },
      { trigger: { kind: 'card', on: 'moved' }, label: 'automations.trigger.card' }
    ]
  },
  {
    id: 'files',
    label: 'automations.trigger.files',
    column: 0,
    items: [{ trigger: { kind: 'file', path: '' }, label: 'automations.trigger.file' }]
  },
  {
    id: 'github',
    label: 'automations.trigger.github',
    column: 1,
    items: [
      ...(
        [
          'review-requested',
          'updated-after-review',
          'reply',
          'opened',
          'check-red',
          'check-green',
          'merged'
        ] as const
      ).map((on) => ({ trigger: { kind: 'pr', on } as AutomationTrigger, label: PR_LABEL(on) })),
      { trigger: { kind: 'issue', on: 'opened' }, label: 'automations.trigger.issue' }
    ]
  }
]

/** The board's columns, in order: main's `COLUMN_ORDER` (`roadmap-core.ts`), held equal by a test. */
export const CARD_COLUMNS = ['backlog', 'ready', 'in-progress', 'review', 'done'] as const

/** Whether a trigger reads GitHub, so every project must be on GitHub (main's `needsGithub`). */
export const readsGithub = (t: Pick<AutomationTrigger, 'kind'>): boolean =>
  t.kind === 'pr' || t.kind === 'issue'

/** Whether a trigger opens a small form: a clock, a card column, a file path, a check's "yours". */
export function triggerHasDetail(t: AutomationTrigger): boolean {
  if (t.kind === 'pr') return t.on === 'check-red' || t.on === 'check-green'
  return t.kind === 'interval' || t.kind === 'times' || t.kind === 'card' || t.kind === 'file'
}

/** A file trigger's path is filled in, relative, and stays inside the project (main's `isProjectPath`). */
export function filePathOk(p: string): boolean {
  if (p.trim() === '' || p.includes('\u0000')) return false
  if (/^[\\/]/.test(p) || /^[A-Za-z]:/.test(p)) return false
  let depth = 0
  for (const part of p.split(/[\\/]+/)) {
    if (part === '..') depth--
    else if (part !== '' && part !== '.') depth++
    if (depth < 0) return false
  }
  return true
}

/** Who can cause a trigger: the renderer's copy of main's `triggerTrust`, held equal by a test. */
export function triggerTrustOf(t: AutomationTrigger): 'self' | 'others' {
  if (t.kind === 'issue') return 'others'
  if (t.kind !== 'pr') return 'self'
  if (t.on === 'merged') return 'self'
  return t.mine === true && (t.on === 'check-red' || t.on === 'check-green') ? 'self' : 'others'
}

/** R-10: Make changes plus a trigger others can cause, without people (main's `needsPeople`). */
export function needsPeopleDraft(
  d: Pick<AutomationDraft, 'mode' | 'triggers' | 'conditions'>
): boolean {
  return (
    d.mode === 'act' &&
    d.triggers.some((t) => triggerTrustOf(t) === 'others') &&
    !d.conditions.some((c) => c.kind === 'people')
  )
}

/** The condition kinds the form offers, in the order of its menu. Never `failed-times`. */
export type OfferedCondition = 'hours' | 'people' | 'not-draft' | 'label' | 'branch' | 'paths'

/** Which trigger kinds carry the fact each condition reads (spec § What each condition reads). */
const OFFERED_ON: Record<Exclude<OfferedCondition, 'hours'>, readonly string[]> = {
  people: ['pr', 'issue'],
  'not-draft': ['pr'],
  label: ['pr', 'issue'],
  branch: ['pr'],
  paths: ['file']
}

/**
 * Whether _From these people_ also checks the PR's author (D-6): only a review request and a reply
 * do, so the picker says so only when one of them is among `triggers`.
 */
export function peopleChecksAuthor(triggers: readonly AutomationTrigger[]): boolean {
  return triggers.some((t) => t.kind === 'pr' && (t.on === 'review-requested' || t.on === 'reply'))
}

/** What _Only if_ offers for `triggers`: hours always; `paths` never beside a PR trigger. */
export function conditionsOffered(
  triggers: readonly Pick<AutomationTrigger, 'kind'>[]
): OfferedCondition[] {
  const kinds = new Set(triggers.map((t) => t.kind))
  const out: OfferedCondition[] = ['hours']
  for (const [kind, on] of Object.entries(OFFERED_ON) as [
    Exclude<OfferedCondition, 'hours'>,
    readonly string[]
  ][]) {
    if (kind === 'paths' && kinds.has('pr')) continue
    if (on.some((k) => kinds.has(k as AutomationTrigger['kind']))) out.push(kind)
  }
  return out
}

/** The draft's conditions no trigger offers any more (a trigger was removed, or a newer kind). */
export function unofferedConditions(
  d: Pick<AutomationDraft, 'triggers' | 'conditions'>
): AutomationCondition[] {
  const offered = conditionsOffered(d.triggers) as string[]
  return d.conditions.filter((c) => !offered.includes(c.kind))
}

/** A label, branch or paths condition with nothing filled in, which would match nothing. */
export function conditionDetailMissing(c: AutomationCondition): boolean {
  if (c.kind === 'label') return c.name.trim() === ''
  if (c.kind === 'branch') return c.glob.trim() === ''
  if (c.kind === 'paths') return c.globs.length === 0
  return false
}

/** What a condition's chip says ("From 3 people", "Has the label bug"); `hours` is drawn apart. */
export function conditionChip(
  c: AutomationCondition,
  t: (key: string, named?: Record<string, unknown>, n?: number) => string
): string {
  switch (c.kind) {
    case 'people':
      return t('automations.cond.peopleChip', { n: c.logins.length }, c.logins.length)
    case 'label':
      return c.name.trim() === ''
        ? t('automations.cond.label')
        : t(c.has ? 'automations.cond.labelChip' : 'automations.cond.labelNotChip', {
            name: c.name
          })
    case 'branch':
      return c.glob.trim() === ''
        ? t('automations.cond.branch')
        : t('automations.cond.branchChip', { glob: c.glob })
    case 'paths':
      return c.globs.length === 0
        ? t('automations.cond.paths')
        : t('automations.cond.pathsChip', { globs: c.globs.join(', ') })
    default:
      return conditionName(c.kind, t)
  }
}

/** A condition kind's name, as the menu lists it ("From these people"); a newer kind reads as itself. */
export function conditionName(
  kind: string,
  t: (key: string, named?: Record<string, unknown>) => string
): string {
  const offered: readonly string[] = ['hours', 'people', 'not-draft', 'label', 'branch', 'paths']
  return offered.includes(kind) ? t(`automations.cond.${kind}`) : kind
}

/** GitHub's login pattern, a bot's `[bot]` too: main's `GITHUB_LOGIN_RE`, held equal by a test. */
export const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/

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
