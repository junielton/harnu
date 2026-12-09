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
 */

import type { AutomationView } from '../../../preload'
import {
  clockTrigger,
  daysSummary,
  WEEK_ORDER,
  type ClockTrigger
} from '../components/scheduler-format'

/** vue-i18n's `t`, as far as these sentences use it. */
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

/** An automation's When, from its first clock trigger; empty when it has none. */
export function describeAutomation(
  automation: Pick<AutomationView, 'triggers'>,
  t: Translate,
  place: RulePlace = 'rule'
): string {
  const trigger = clockTrigger(automation.triggers)
  return trigger ? describeWhen(trigger, t, place) : ''
}
