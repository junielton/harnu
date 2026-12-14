/**
 * Automations P5 S-5: what an automation may hold (spec § Verbs and form, R-10).
 *
 * Judges an automation's triggers and conditions as a whole: the kinds that run, each condition
 * only where its fact exists (spec § What each condition reads), and the trust rule (R-10). The
 * verbs (`create_automation`, `update_automation`) refuse with these codes; each shape is checked
 * in `mcp/validate.ts` before this.
 *
 * Pure, per ADR-0001: the GitHub remote check reads git, so the shell does the read and this module
 * only words the refusal.
 */

import { needsPeople } from './events-core'
import type { Automation, Trigger } from './types'

/** Every trigger kind phase 5 runs. */
export const RUNNABLE_TRIGGER_KINDS = [
  'interval',
  'times',
  'pr',
  'issue',
  'session',
  'mission',
  'card',
  'file'
] as const

/** Every condition kind phase 5 evaluates. `failed-times` is a type, never evaluated yet. */
export const EVALUATED_CONDITION_KINDS = [
  'hours',
  'people',
  'label',
  'branch',
  'not-draft',
  'paths'
] as const

/** The trigger kinds that read GitHub. */
const GITHUB_KINDS: ReadonlySet<string> = new Set(['pr', 'issue'])

export type RuleCode =
  'TRIGGER_NOT_AVAILABLE' | 'CONDITION_NOT_AVAILABLE' | 'TRIGGER_NEEDS_PEOPLE' | 'BAD_ARGS'

export interface RuleRefusal {
  code: RuleCode
  /** `CODE: why`, the way every refusal of the verbs reads. */
  message: string
}

/** A refusal thrown from inside a store write, so the verb can answer with its code. */
export class AutomationRuleError extends Error {
  readonly code: RuleCode

  constructor(refusal: RuleRefusal) {
    super(refusal.message)
    this.code = refusal.code
  }
}

const refuse = (code: RuleCode, why: string): RuleRefusal => ({ code, message: `${code}: ${why}` })

/** Which triggers carry the fact a condition reads, and why the others do not. */
const OFFERED_ON: Readonly<Record<string, { kinds: readonly string[]; why: string }>> = {
  people: {
    kinds: ['pr', 'issue'],
    why: 'only a pr or issue trigger says who caused the event'
  },
  label: { kinds: ['pr', 'issue'], why: 'only a pr or issue trigger reads labels' },
  branch: { kinds: ['pr'], why: 'only a pr trigger reads a branch' },
  'not-draft': { kinds: ['pr'], why: 'only a pr trigger reads whether it is a draft' },
  paths: { kinds: ['file'], why: 'only a file trigger reads the changed paths' }
}

function triggerRefusal(triggers: readonly { kind: string }[]): RuleRefusal | undefined {
  const runs = RUNNABLE_TRIGGER_KINDS as readonly string[]
  const unknown = triggers.find((t) => !runs.includes(t.kind))
  if (!unknown) return undefined
  return refuse(
    'TRIGGER_NOT_AVAILABLE',
    `"${unknown.kind}" does not run in this version; the trigger kinds that run are ${runs.join(', ')}`
  )
}

/** A condition kind the verbs never take: one not evaluated, or `failed-times`. */
function conditionKindRefusal(c: { kind: string }): RuleRefusal | undefined {
  const evaluated = EVALUATED_CONDITION_KINDS as readonly string[]
  if (c.kind === 'failed-times') {
    return refuse(
      'CONDITION_NOT_AVAILABLE',
      '"failed-times" is not evaluated in this version: nothing counts failures per PR yet'
    )
  }
  if (evaluated.includes(c.kind)) return undefined
  return refuse(
    'CONDITION_NOT_AVAILABLE',
    `"${c.kind}" is not evaluated in this version; the condition kinds that are: ${evaluated.join(', ')}`
  )
}

function conditionRefusal(
  triggers: readonly { kind: string }[],
  conditions: readonly { kind: string }[]
): RuleRefusal | undefined {
  const kinds = new Set(triggers.map((t) => t.kind))
  for (const c of conditions) {
    const unknown = conditionKindRefusal(c)
    if (unknown) return unknown
    if (c.kind === 'paths' && kinds.has('pr')) {
      return refuse(
        'CONDITION_NOT_AVAILABLE',
        '"paths" cannot go with a pr trigger: the PR read has no changed files'
      )
    }
    const offer = OFFERED_ON[c.kind]
    if (offer && !offer.kinds.some((k) => kinds.has(k))) {
      return refuse(
        'CONDITION_NOT_AVAILABLE',
        `"${c.kind}" needs a ${offer.kinds.join(' or ')} trigger: ${offer.why}`
      )
    }
  }
  return undefined
}

/**
 * What a list of triggers and conditions breaks on its own, judged by kind alone: what an update's
 * `set` can be judged on before the stored automation is read.
 */
export function kindRefusal(
  triggers: readonly { kind: string }[],
  conditions: readonly { kind: string }[]
): RuleRefusal | undefined {
  return triggerRefusal(triggers) ?? conditions.map(conditionKindRefusal).find(Boolean)
}

/**
 * The first rule `a` breaks, or `undefined`: a trigger kind that does not run, a condition no trigger
 * offers, then R-10 (Make changes plus a trigger others can cause needs a people condition).
 */
export function automationRuleRefusal(
  a: Pick<Automation, 'mode' | 'triggers' | 'conditions'>
): RuleRefusal | undefined {
  const triggers = a.triggers as readonly { kind: string }[]
  const conditions = a.conditions as readonly { kind: string }[]
  return (
    triggerRefusal(triggers) ??
    conditionRefusal(triggers, conditions) ??
    (needsPeople(a)
      ? refuse(
          'TRIGGER_NEEDS_PEOPLE',
          'a Make changes automation with a trigger other people can cause needs a people condition ({ kind: "people", logins: [...] }) naming whose events count'
        )
      : undefined)
  )
}

/** Whether a trigger of `triggers` reads GitHub, so every project needs a GitHub remote. */
export function needsGithub(triggers: readonly Pick<Trigger, 'kind'>[]): boolean {
  return triggers.some((t) => GITHUB_KINDS.has(t.kind))
}

/** The refusal for a GitHub trigger in `folder`, a project with no GitHub remote. */
export function githubRefusal(
  triggers: readonly Pick<Trigger, 'kind'>[],
  folder: string
): RuleRefusal {
  const kind = triggers.find((t) => GITHUB_KINDS.has(t.kind))?.kind ?? 'pr'
  return refuse(
    'TRIGGER_NOT_AVAILABLE',
    `"${kind}" reads GitHub, and ${folder} has no GitHub remote (its origin is not on github.com)`
  )
}
