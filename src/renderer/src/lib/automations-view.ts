/**
 * Automations P4 — `describeAutomation`: the sentences about an automation's rule.
 *
 * Built only from the `automations.rule.*` keys, with named placeholders and plural forms, never by
 * joining English words in code, so `pt-BR` can reorder them (design.md "Rule sentences
 * (`describeAutomation`)"). Pure: the translate function is an argument, so it unit-tests in the
 * plain `node` vitest environment.
 *
 * Today it draws the When of the first clock trigger; the other lines of _The rule_ join it as the
 * screens that show them are built.
 *
 * Slice S-4 adds what the main screen draws (design.md §6 "Automations (takeover)"): the header
 * summary, the two groupings, the order of the rows, the right slot, the search and the 14-day bars.
 * Every input is the `automations:list` view, which main builds from the day counts in memory, so
 * nothing here needs a run file (R-13).
 */

import type { AutomationRun, AutomationView, NeedsAction, NeedsRow } from '../../../preload'
import { folderHue, type FolderHue } from './folder-hue'

/** vue-i18n's `t`, as far as these sentences use it. */
/** The board's columns, the ones `automations.trigger.column.*` names; any other reads raw. */
const BOARD_COLUMNS: ReadonlySet<string> = new Set([
  'backlog',
  'ready',
  'in-progress',
  'review',
  'done'
])

export type Translate = (key: string, named?: Record<string, unknown>, plural?: number) => string

/** `rule`: _The rule_ and the dialog's preview. `row`: a list row, where a list would not fit. */
export type RulePlace = 'rule' | 'row'

const ALL_DAYS = 7

function rule(t: Translate, key: string, named: Record<string, unknown> = {}, n?: number): string {
  return n === undefined
    ? t(`automations.rule.${key}`, named)
    : t(`automations.rule.${key}`, named, n)
}

/** "a", "a and b", "a, b and c": `listItem` folds every item but the last, `list` adds the last. */
function list(t: Translate, items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? ''
  const head = items
    .slice(1, -1)
    .reduce((acc, next) => rule(t, 'listItem', { items: acc, next }), items[0])
  return rule(t, 'list', { items: head, last: items[items.length - 1] })
}

/** The chosen days in the order of the dialog's day buttons, Monday first. */
const inWeekOrder = (days: readonly number[]): number[] =>
  WEEK_ORDER.filter((d) => days.includes(d))

/** The days that start a sentence: "Every day", "Weekdays", "Mondays and Thursdays". */
function lead(t: Translate, days: readonly number[]): string {
  const kind = daysSummary(days)
  if (kind === 'daily') return rule(t, 'lead.everyDay')
  if (kind !== 'list') return rule(t, `lead.${kind}`)
  const names = inWeekOrder(days).map((d) => rule(t, `dayLead.${d}`))
  return rule(t, 'lead.days', { days: list(t, names) })
}

/** The days that end a sentence: "on weekdays", "on Mondays and Thursdays". */
function on(t: Translate, days: readonly number[]): string {
  const kind = daysSummary(days)
  if (kind === 'weekdays' || kind === 'weekends') return rule(t, `on.${kind}`)
  const names = inWeekOrder(days).map((d) => rule(t, `day.${d}`))
  return rule(t, 'on.days', { days: list(t, names) })
}

/** Whether an interval runs on every day: no days stored, or all seven. */
const everyDay = (days: readonly number[] | undefined): boolean =>
  days === undefined || new Set(days).size >= ALL_DAYS

function describeInterval(
  t: Translate,
  everyMinutes: number,
  days: readonly number[] | undefined,
  place: RulePlace
): string {
  // A whole number of hours reads in hours; anything else in minutes.
  const hours = everyMinutes % 60 === 0
  const n = hours ? everyMinutes / 60 : everyMinutes
  const plural = hours ? n : undefined
  if (everyDay(days)) return rule(t, hours ? 'everyHours' : 'everyMinutes', { n }, plural)
  const chosen = days as readonly number[]
  if (place === 'row') {
    return rule(t, hours ? 'leadHours' : 'leadMinutes', { lead: lead(t, chosen), n }, plural)
  }
  return rule(t, hours ? 'everyHoursOn' : 'everyMinutesOn', { n, on: on(t, chosen) }, plural)
}

function describeTimes(
  t: Translate,
  days: readonly number[],
  at: readonly string[],
  place: RulePlace
): string {
  const sorted = [...at].sort()
  if (sorted.length > 1 && place === 'row') {
    return daysSummary(days) === 'daily'
      ? rule(t, 'timesADayAll', { n: sorted.length })
      : rule(t, 'timesADay', { lead: lead(t, days), n: sorted.length })
  }
  return rule(t, 'at', { lead: lead(t, days), times: list(t, sorted) })
}

/**
 * When a clock trigger runs. An interval names its days only when they are not every day:
 * "Every 30 minutes" / "Every 30 minutes, on weekdays" (a row: "Weekdays, every 30 minutes").
 */
export function describeWhen(
  trigger: ClockTrigger,
  t: Translate,
  place: RulePlace = 'rule'
): string {
  if (trigger.kind === 'interval') {
    return describeInterval(t, trigger.everyMinutes, trigger.days, place)
  }
  return describeTimes(t, trigger.days, trigger.at, place)
}

/**
 * Automations P5 S-6: what any trigger listens to, in the trigger list's own words ("A review is
 * requested from you", "A card moves to Review", "docs/plan.md changes"). A clock trigger reads as
 * `describeWhen`. A kind a newer Harnu wrote reads as its kind.
 */
export function describeTrigger(
  trigger: AutomationTrigger,
  t: Translate,
  place: RulePlace = 'rule'
): string {
  switch (trigger.kind) {
    case 'interval':
    case 'times':
      return describeWhen(trigger, t, place)
    case 'session':
      return t(`automations.trigger.session.${trigger.on}`)
    case 'mission':
      return t('automations.trigger.mission')
    case 'card':
      return trigger.to
        ? t('automations.trigger.cardTo', {
            column: BOARD_COLUMNS.has(trigger.to)
              ? t(`automations.trigger.column.${trigger.to}`)
              : trigger.to
          })
        : t('automations.trigger.card')
    case 'file':
      return trigger.path.trim()
        ? t('automations.trigger.fileAt', { path: trigger.path.trim() })
        : t('automations.trigger.file')
    case 'issue':
      return t('automations.trigger.issue')
    case 'pr': {
      const what = t(`automations.trigger.pr.${trigger.on}`)
      return trigger.mine === true ? t('automations.trigger.mine', { what }) : what
    }
    default:
      return String((trigger as { kind: unknown }).kind)
  }
}

/** An automation's When: its first clock trigger, else its first trigger; empty when it has none. */
export function describeAutomation(
  automation: Pick<AutomationView, 'triggers'>,
  t: Translate,
  place: RulePlace = 'rule'
): string {
  const trigger = clockTrigger(automation.triggers) ?? automation.triggers[0]
  return trigger ? describeTrigger(trigger, t, place) : ''
}

// ── The main screen (slice S-4) ─────────────────────────────────────────────────────────────────

/** How the Automations section groups its cards. By project is the default (PRD D-7). */
export type Grouping = 'project' | 'subject'

export type Subject = AutomationView['subject']

/** The subjects in the order their cards show. */
export const SUBJECTS: readonly Subject[] = ['prs', 'upkeep', 'alerts', 'personal']

/**
 * Each subject's colour: a `--term-ansi-*` hue the theme already has, through the `.fh-<name>`
 * helper classes, so no colour token is added (design.md "Automations section").
 */
export const SUBJECT_HUE: Record<Subject, FolderHue> = {
  prs: 'blue',
  upkeep: 'cyan',
  alerts: 'yellow',
  personal: 'magenta'
}

/** The word in a row's right slot, or the time since its last useful run. */
export type RightSlot =
  | { kind: 'running' }
  | { kind: 'paused' }
  | { kind: 'off' }
  | { kind: 'ago'; text: string }
  | { kind: 'none' }

const MINUTE = 60_000

/** "21m", "3h", "4d": the Number role of the right slot. Under a minute reads "1m". */
export function sinceShort(then: number, now: number): string {
  const minutes = Math.max(1, Math.floor((now - then) / MINUTE))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/** "21m ago": `sinceShort` through `automations.ago`, so a locale can put the word first ("há 21m"). */
export function sinceAgo(then: number, now: number, t: Translate): string {
  return t('automations.ago', { n: sinceShort(then, now) })
}

/**
 * What a refused change says after "Not saved.": main's own message, without the wrapper
 * `ipcRenderer.invoke` puts around an error thrown in main ("Error invoking remote method
 * 'automations:setEnabled': Error: …"). A refusal main answers as a code (`{ ok: false, error }`)
 * comes through as that code.
 */
export function refusalText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^(?:[A-Za-z]*Error:\s*)+/, '')
    .trim()
}

/** The projects a row stands for: its own one By project, every one By subject. */
function rowFolders(a: AutomationView, folder: string | null): string[] {
  return folder === null ? a.folders : [folder]
}

/**
 * The skills the prompt names that did not stage in the row's projects (stp-12, PRD §10), each
 * once, in the order main sent them. The row says "Skill not found: /name" for them.
 */
export function skillsNotFoundOf(a: AutomationView, folder: string | null): string[] {
  const folders = rowFolders(a, folder)
  const out: string[] = []
  for (const p of a.projects) {
    if (!folders.includes(p.folder)) continue
    for (const name of p.missingSkills ?? []) if (!out.includes(name)) out.push(name)
  }
  return out
}

/**
 * A row's right slot. A word only when the automation is not normal: Off, then Paused (a project
 * paused by failures, a sign-in or a missing folder; a transient back-off is not a pause the
 * operator must act on), then Running. Otherwise the time since the
 * last useful run, and nothing before the first one.
 */
export function rightSlot(a: AutomationView, folder: string | null, now: number): RightSlot {
  if (!a.enabled) return { kind: 'off' }
  const folders = rowFolders(a, folder)
  // A transient pause retries by itself (phase 1's back-off), so it is not the operator's word.
  const paused = folders.some((f) => {
    const why = a.perFolder[f]?.paused?.why
    return why !== undefined && why !== 'transient'
  })
  if (paused) return { kind: 'paused' }
  if (a.projects.some((p) => p.running && folders.includes(p.folder))) return { kind: 'running' }
  if (a.lastUsefulAt === undefined) return { kind: 'none' }
  return { kind: 'ago', text: sinceShort(a.lastUsefulAt, now) }
}

/** One row of a card: an automation, in one project (By project) or in all of them (By subject). */
export interface AutomationRowModel {
  /** Unique on the screen: the automation id, and the project By project. */
  key: string
  automation: AutomationView
  /** The card's project By project; `null` By subject. */
  folder: string | null
  off: boolean
  slot: RightSlot
  /** The hue of the row's avatar and bars: the folder's By project, the subject's By subject. */
  hue: FolderHue
}

/** One card of the Automations section. */
export interface AutomationGroupModel {
  key: string
  kind: Grouping
  /** By project: the folder. */
  folder?: string
  /** By subject: the subject. */
  subject?: Subject
  /** By project: the project's name. By subject the card translates `automations.subject.*`. */
  name: string
  hue: FolderHue
  /** How many rows are on (By project's "{n} on"). */
  onCount: number
  /** By subject's "{n} useful runs this week". */
  usefulThisWeek: number
  rows: AutomationRowModel[]
}

// One collator: `localeCompare` with options builds a new one on every comparison (AC-12).
const collator = new Intl.Collator(undefined, { sensitivity: 'base' })

const byName = (a: string, b: string): number =>
  collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)

/** On rows first, then the off ones; by name inside each. */
function orderRows(rows: AutomationRowModel[]): AutomationRowModel[] {
  return [...rows].sort(
    (x, y) =>
      Number(x.off) - Number(y.off) ||
      byName(x.automation.name, y.automation.name) ||
      byName(x.key, y.key)
  )
}

function row(
  a: AutomationView,
  folder: string | null,
  hue: FolderHue,
  now: number
): AutomationRowModel {
  return {
    key: folder === null ? a.id : `${a.id}\u0000${folder}`,
    automation: a,
    folder,
    off: !a.enabled,
    slot: rightSlot(a, folder, now),
    hue
  }
}

/**
 * The cards of the Automations section. By project: one card per project, alphabetical by name,
 * so an automation in 4 projects shows in 4 cards. By subject: one card per subject that has an
 * automation, in `SUBJECTS` order.
 */
export function groupAutomations(
  list: readonly AutomationView[],
  grouping: Grouping,
  nameOf: (folder: string) => string,
  now: number
): AutomationGroupModel[] {
  if (grouping === 'subject') {
    return SUBJECTS.flatMap((subject) => {
      const members = list.filter((a) => a.subject === subject)
      if (members.length === 0) return []
      const hue = SUBJECT_HUE[subject]
      const rows = orderRows(members.map((a) => row(a, null, hue, now)))
      return [
        {
          key: `subject:${subject}`,
          kind: 'subject' as const,
          subject,
          name: subject,
          hue,
          onCount: rows.filter((r) => !r.off).length,
          usefulThisWeek: members.reduce((sum, a) => sum + (a.usefulThisWeek ?? 0), 0),
          rows
        }
      ]
    })
  }
  const byFolder = new Map<string, AutomationView[]>()
  for (const a of list) {
    for (const folder of new Set(a.folders)) {
      byFolder.set(folder, [...(byFolder.get(folder) ?? []), a])
    }
  }
  return [...byFolder.entries()]
    .map(([folder, members]) => {
      const hue = folderHue(folder)
      const rows = orderRows(members.map((a) => row(a, folder, hue, now)))
      return {
        key: `project:${folder}`,
        kind: 'project' as const,
        folder,
        name: nameOf(folder),
        hue,
        onCount: rows.filter((r) => !r.off).length,
        usefulThisWeek: members.reduce(
          (sum, a) => sum + (a.projects.find((p) => p.folder === folder)?.usefulThisWeek ?? 0),
          0
        ),
        rows
      }
    })
    .sort((x, y) => byName(x.name, y.name) || byName(x.folder, y.folder))
}

/**
 * A row's second line. By project the card already names the project, so it is the when alone;
 * By subject it is `rule.row`, with the project's name or "{n} projects".
 */
export function rowCaption(
  a: AutomationView,
  grouping: Grouping,
  t: Translate,
  nameOf: (folder: string) => string,
  locale?: string
): string {
  const when = rowWhen(a, t, locale)
  if (grouping === 'project') return when
  const where =
    a.folders.length === 1
      ? nameOf(a.folders[0])
      : t('automations.list.projects', { n: a.folders.length })
  return when ? rule(t, 'row', { when, where }) : where
}

const whenCache = new WeakMap<AutomationView['triggers'], { locale: string; when: string }>()

/**
 * A row's When. Cached per `triggers` array and locale when `locale` is given: main never mutates
 * a list it sent, and a card draws an automation once per project (AC-12).
 */
function rowWhen(a: AutomationView, t: Translate, locale?: string): string {
  const cached = locale === undefined ? undefined : whenCache.get(a.triggers)
  if (cached && cached.locale === locale) return cached.when
  const when = describeAutomation(a, t, 'row')
  if (locale !== undefined) whenCache.set(a.triggers, { locale, when })
  return when
}

/** What the search reads of an automation: its prompt, or a worker's goal and brief. */
function promptText(a: AutomationView): string {
  return a.do.kind === 'prompt' ? a.do.prompt : `${a.do.goal}\n${a.do.brief}`
}

/**
 * The automations the search keeps: the text in the name, a project's name or the prompt, case
 * and accents ignored. An empty search keeps every one.
 */
export function filterAutomations(
  list: readonly AutomationView[],
  query: string,
  nameOf: (folder: string) => string
): AutomationView[] {
  const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
  const needle = fold(query.trim())
  if (!needle) return [...list]
  return list.filter(
    (a) =>
      fold(a.name).includes(needle) ||
      a.folders.some((f) => fold(nameOf(f)).includes(needle)) ||
      fold(promptText(a)).includes(needle)
  )
}

/** How many automations are running in at least one project. */
export function runningCount(list: readonly AutomationView[]): number {
  return list.filter((a) => a.projects.some((p) => p.running)).length
}

/**
 * The header's summary: "{n} running · {m} need you", each part alone, a zero part left out, and
 * "All quiet" when both are zero. Empty when nothing exists (the first-use screen has none).
 */
export function headerSummary(
  list: readonly AutomationView[],
  needYou: number,
  t: Translate
): string {
  if (list.length === 0 && needYou === 0) return ''
  const running = runningCount(list)
  const parts = [
    running > 0 ? t('automations.summary.running', { n: running }) : '',
    needYou > 0 ? t('automations.summary.needYou', { n: needYou }, needYou) : ''
  ].filter(Boolean)
  return parts.length === 0 ? t('automations.summary.quiet') : parts.join(' · ')
}

// ── The 14-day bars ─────────────────────────────────────────────────────────────────────────────

export type DayBarsSize = 'sm' | 'lg'

/** One day: useful (the row's hue), failed (red) or none (the 2 px grey mark). */
export interface DayBar {
  kind: 'useful' | 'failed' | 'none'
  /** CSS pixels. */
  height: number
}

/** The two sizes: 68 × 16 in a row, 109 × 32 in the detail's title block. */
export const DAY_BARS_SIZE: Record<
  DayBarsSize,
  { width: number; height: number; bar: number; gap: number }
> = {
  sm: { width: 68, height: 16, bar: 3, gap: 2 },
  lg: { width: 109, height: 32, bar: 5, gap: 3 }
}

const MIN_BAR = 6
const NONE_BAR = 2

type DayCounts = AutomationView['days'][number]

/**
 * The bars, oldest first. A day's height is its useful runs against the busiest day, at least
 * 6 px when there was one. A day that failed is red; a day with nothing, or only runs from before
 * the update (unknown), is the 2 px mark.
 */
export function dayBars(days: readonly DayCounts[], size: DayBarsSize): DayBar[] {
  // A `days` array is main's and never mutated: an automation in 4 projects draws it 4 times.
  const cached = barsCache.get(days)?.[size]
  if (cached) return cached
  const bars = computeBars(days, size)
  barsCache.set(days, { ...barsCache.get(days), [size]: bars })
  return bars
}

const barsCache = new WeakMap<readonly DayCounts[], Partial<Record<DayBarsSize, DayBar[]>>>()

function computeBars(days: readonly DayCounts[], size: DayBarsSize): DayBar[] {
  const max = DAY_BARS_SIZE[size].height
  const peak = Math.max(1, ...days.map((d) => d.useful))
  return days.map((d) => {
    const height = d.useful > 0 ? Math.max(MIN_BAR, Math.round((max * d.useful) / peak)) : MIN_BAR
    if (d.failed > 0) return { kind: 'failed', height }
    if (d.useful > 0) return { kind: 'useful', height }
    return { kind: 'none', height: NONE_BAR }
  })
}

const labelCache = new WeakMap<readonly DayCounts[], { locale: string; label: string }>()

/**
 * The bars' label: "Last 14 days: {n} useful runs, {f} failures". Both counts take their singular:
 * the message is a pipe plural on `n`, and one failure has its own message
 * (`automations.bars.labelOneFailure`), so no word is ever joined to another in code. Cached per
 * `days` array and locale when `locale` is given, since every row of every card draws one.
 */
export function dayBarsLabel(days: readonly DayCounts[], t: Translate, locale?: string): string {
  const cached = locale === undefined ? undefined : labelCache.get(days)
  if (cached && cached.locale === locale) return cached.label
  const n = days.reduce((sum, d) => sum + d.useful, 0)
  const f = days.reduce((sum, d) => sum + d.failed, 0)
  const key = f === 1 ? 'automations.bars.labelOneFailure' : 'automations.bars.label'
  const label = t(key, { n, f }, n)
  if (locale !== undefined) labelCache.set(days, { locale, label })
  return label
}

// ── The automation and project details (slice S-6) ──────────────────────────────────────────────

/** One line of _The rule_: its label and its sentence (design.md "Automation detail"). */
export interface RuleLine {
  key: 'when' | 'onlyIf' | 'do' | 'allowed' | 'tells' | 'runsOn'
  label: string
  text: string
}

const NOTIFY_LABEL: Record<AutomationView['notifyOn'], string> = {
  silent: 'automations.form.tellNever',
  failure: 'automations.form.tellFailure',
  found: 'automations.form.tellFound',
  every: 'automations.form.tellEvery'
}

/** What an automation does, in its own words: the prompt, or a worker's goal. */
export function doText(a: Pick<AutomationView, 'do'>): string {
  return (a.do.kind === 'prompt' ? a.do.prompt : a.do.goal).trim()
}

/**
 * _The rule_, in the order the detail draws it: When · Only if · Do · Allowed to · Tells you · Runs
 * on. The When is `describeAutomation`'s, so the row, the detail and the dialog's preview never
 * disagree; the other lines use the dialog's own labels. A line with nothing to say is left out
 * (Only if without a window of hours, When without a clock trigger).
 */
/**
 * `client` is the name of the client the automation runs on when it is not the default one
 * (`workerClientName`): its runs use that client's own effort, so the sentence names the client
 * instead of an effort it would ignore (T545 D6).
 */
export function describeRule(
  a: AutomationView,
  t: Translate,
  client: string | null = null
): RuleLine[] {
  const lines: RuleLine[] = []
  const when = describeAutomation(a, t, 'rule')
  if (when) lines.push({ key: 'when', label: t('automations.form.when'), text: when })
  const hours = a.conditions.find((c) => c.kind === 'hours')
  if (hours && hours.kind === 'hours') {
    lines.push({
      key: 'onlyIf',
      label: t('automations.form.onlyIf'),
      text: rule(t, 'between', { from: hours.from, to: hours.to })
    })
  }
  lines.push({ key: 'do', label: t('automations.form.do'), text: doText(a) })
  lines.push({
    key: 'allowed',
    label: t('automations.form.allowed'),
    text: a.mode === 'act' ? rule(t, 'act') : t('automations.form.readOnly')
  })
  lines.push({
    key: 'tells',
    label: t('automations.form.tells'),
    text: t(NOTIFY_LABEL[a.notifyOn] ?? NOTIFY_LABEL.silent)
  })
  // The time limit in whole minutes, rounded up.
  const n = Math.max(1, Math.ceil(a.timeoutSeconds / 60))
  lines.push({
    key: 'runsOn',
    label: t('automations.detail.runsOn'),
    text: client
      ? rule(t, 'runsOnClient', { model: a.model, client, n }, n)
      : rule(t, 'runsOn', { model: a.model, effort: rule(t, `effort.${a.effort}`), n }, n)
  })
  return lines
}

/**
 * What one run counts as on the screen: the renderer's copy of main's `runKind`
 * (`scheduler-core.ts`), which the renderer cannot import. A test holds the two equal.
 */
export type RunKind = 'useful' | 'nothing' | 'failed' | 'skipped' | 'unknown'

export function runKindOf(run: {
  status: AutomationRun['status']
  asked?: boolean
  useful?: boolean
}): RunKind {
  if (run.status === 'skipped' || run.status === 'stopped') return 'skipped'
  if (run.status !== 'ok') return 'failed'
  if (run.asked !== true) return 'unknown'
  return run.useful === true ? 'useful' : 'nothing'
}

/** T90: a skip because the automation's own run made the change: a row of its own, never red. */
export function isOwnRunSkip(run: Pick<AutomationRun, 'status' | 'skipReason'>): boolean {
  return run.status === 'skipped' && run.skipReason === 'own-run'
}

/** One day of _What it did_ (or _What happened here_), newest first. */
export interface RunDay {
  /** The local day, `YYYY-MM-DD`. */
  date: string
  /** Epoch-ms of the day's local midnight. */
  start: number
  /** The runs that get a row: the useful ones and the failed ones, newest first. */
  rows: AutomationRun[]
  /** The day's quiet line: runs that found nothing, and runs a condition skipped. */
  quiet: number
}

/** `YYYY-MM-DD` of the local day `ms` falls in. */
export function localDay(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)

/**
 * The runs by local day, newest day first. A useful run and a failed run are a row each; the
 * runs that found nothing and the ones a condition skipped are one quiet line per day, however
 * many (PRD §5.1 step 4). An own-run skip (T90) is a row too, so the operator sees the guard work. A
 * queued skip, a stopped run and a run from before the update (unknown) get neither: they are not
 * something it did, and not a check that found nothing.
 */
export function runDays(runs: readonly AutomationRun[]): RunDay[] {
  const days = new Map<string, RunDay>()
  const sorted = [...runs].sort((x, y) => y.startedAt - x.startedAt)
  for (const r of sorted) {
    const kind = runKindOf(r)
    const row = kind === 'useful' || kind === 'failed' || isOwnRunSkip(r)
    const quiet = kind === 'nothing' || (r.status === 'skipped' && r.skipReason === 'condition')
    if (!row && !quiet) continue
    const date = localDay(r.startedAt)
    const day = days.get(date) ?? { date, start: midnight(r.startedAt), rows: [], quiet: 0 }
    if (row) day.rows.push(r)
    else day.quiet++
    days.set(date, day)
  }
  return [...days.values()]
}

/** A day's eyebrow: Today, Yesterday, then the date in the app's language. */
export function dayLabel(day: RunDay, now: number, t: Translate, locale: string): string {
  const today = midnight(now)
  if (day.start === today) return t('automations.detail.today')
  if (midnight(today - 1) === day.start) return t('automations.detail.yesterday')
  return new Date(day.start).toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'short'
  })
}

/** `HH:MM`, local: the Number role of a run row. */
export function clockTime(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * What a run did, in one line: its `result:` sentence, else the first line of its result (a
 * failure's error), else how it ended.
 */
export function runWhat(run: AutomationRun): string {
  // The run's own `result:` sentence (a field of the run, not a session's summary).
  const { summary } = run
  const sentence = (summary ?? '').trim()
  if (sentence) return sentence
  const first = run.result
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean)
  return first ?? run.terminalReason
}

/** Paused in this project by a cause the operator must act on: not a transient back-off. */
export function pausedIn(a: AutomationView, folder: string): boolean {
  const why = a.perFolder[folder]?.paused?.why
  return why !== undefined && why !== 'transient'
}

/**
 * The detail's strip (design.md "Automation detail"), only when the automation is off or paused.
 * Off first, as on the row: its button is **Turn on**. Paused shows the Needs you row that stops
 * it, and its button is that row's solving action, the last one. A paused automation whose row
 * has not arrived yet shows no strip.
 */
export type DetailStrip = { kind: 'off' } | { kind: 'paused'; row: NeedsRow; action: NeedsAction }

const NOT_A_STRIP: ReadonlySet<NeedsRow['kind']> = new Set([
  'watchdogs',
  'transient',
  'usage-limit',
  'unmigrated',
  // P5 S-5: a burst of events holds runs back; it pauses nothing.
  'many-events'
])

export function detailStrip(a: AutomationView, needs: readonly NeedsRow[]): DetailStrip | null {
  if (!a.enabled) return { kind: 'off' }
  if (!a.folders.some((f) => pausedIn(a, f))) return null
  // The transient and usage-limit rows (stp-12) stand for a back-off, which `pausedIn` does not
  // count, so they never name the strip.
  const row = needs.find(
    (r) => !NOT_A_STRIP.has(r.kind) && r.subjects.some((s) => s.automationId === a.id)
  )
  const action = row?.actions[row.actions.length - 1]
  return row && action ? { kind: 'paused', row, action } : null
}

/** The latest time a run of this automation started, in any project: the off strip's date. */
export function lastRunAt(a: AutomationView, runs: readonly AutomationRun[]): number | undefined {
  const times = [
    ...runs.map((r) => r.startedAt),
    ...Object.values(a.perFolder).map((s) => s.lastRunAt ?? 0)
  ].filter((n) => n > 0)
  return times.length > 0 ? Math.max(...times) : undefined
}

// ── Durations and the clock triggers ─────────────────────────────────────────────────────────

/** Seconds under a minute, then `Nm Ss`. */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${seconds}s`
}

// ── The form's rules (Automations P3 S-5; moved here from `scheduler-format.ts` in P4 S-8) ──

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
