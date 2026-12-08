/**
 * Automations phase 3: the pure rules on what an automation reacts to. Phase 5 extends this module
 * with event matching, dedupe keys and joins.
 *
 * Framework-free and side-effect-free, per ADR-0001.
 */

import { globToRegExp, matchesGlob } from '../review-core'
import type { Automation, Condition, Trigger, Trust } from './types'

/**
 * The facts conditions are checked against. Every field is optional: a clock run knows only `now`
 * and `timeZone`, so a stored event condition fails instead of letting it through.
 */
export interface ConditionContext {
  /** Epoch-ms of the run. */
  now?: number
  /** IANA name of the time zone `hours` is read in. */
  timeZone?: string
  draft?: boolean
  /** GitHub login of whoever caused the event. */
  login?: string
  branch?: string
  labels?: readonly string[]
  /** Changed files, relative to the repo root. */
  paths?: readonly string[]
  /** Failures in a row. */
  failedTimes?: number
}

/** Whether all of `conditions` hold. None of them is no restriction. */
export function evaluateConditions(
  conditions: readonly Condition[],
  context: ConditionContext
): boolean {
  return conditions.every((condition) => holds(condition, context))
}

function holds(condition: Condition, context: ConditionContext): boolean {
  switch (condition.kind) {
    case 'not-draft':
      return context.draft === false
    case 'people':
      return context.login !== undefined && includesName(condition.logins, context.login)
    case 'branch':
      // The whole name: `matchesGlob` would also let `main` match `fork/main` by its basename.
      return context.branch !== undefined && globToRegExp(condition.glob).test(context.branch)
    case 'label':
      return (
        context.labels !== undefined &&
        includesName(context.labels, condition.name) === condition.has
      )
    case 'paths':
      return (
        context.paths !== undefined &&
        context.paths.some((path) => condition.globs.some((glob) => matchesGlob(glob, path)))
      )
    case 'failed-times':
      return context.failedTimes !== undefined && context.failedTimes >= condition.n
    case 'hours':
      return withinHours(condition, context)
    default:
      // A kind written by a newer Harnu.
      return false
  }
}

/** GitHub logins and label names ignore case. */
function includesName(names: readonly string[], name: string): boolean {
  const wanted = name.toLowerCase()
  return names.some((n) => n.toLowerCase() === wanted)
}

/** `from` is inside the window and `to` is not, so equal ends make an empty window. */
function withinHours(window: { from: string; to: string }, context: ConditionContext): boolean {
  const { now, timeZone } = context
  if (now === undefined || timeZone === undefined) return false
  const from = minuteOfDay(window.from)
  const to = minuteOfDay(window.to)
  const at = minuteOfDay(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).format(now)
  )
  if (from === undefined || to === undefined || at === undefined) return false
  return from <= to ? at >= from && at < to : at >= from || at < to
}

function minuteOfDay(time: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time)
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined
}

/**
 * Who can cause `trigger`: the "Who writes it" column of PRD §6. Any `pr` event but a merge counts
 * as `others`, even with `mine`; only repo members merge.
 */
export function triggerTrust(trigger: Trigger): Trust {
  switch (trigger.kind) {
    case 'interval':
    case 'times':
    case 'session':
    case 'mission':
    case 'card':
    case 'file':
      return 'self'
    case 'pr':
      return trigger.on === 'merged' ? 'self' : 'others'
    case 'issue':
    default:
      // `default` is a kind written by a newer Harnu.
      return 'others'
  }
}

/**
 * PRD §5.10 rule 2: an automation that can make changes, and that a stranger can start, must say
 * whose events count. Phase 5 enforces it; nothing calls this before then (D-2).
 */
export function needsPeople(
  automation: Pick<Automation, 'mode' | 'triggers' | 'conditions'>
): boolean {
  return (
    automation.mode === 'act' &&
    automation.triggers.some((trigger) => triggerTrust(trigger) === 'others') &&
    !automation.conditions.some((condition) => condition.kind === 'people')
  )
}
