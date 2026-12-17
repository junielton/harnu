/**
 * Automations P5 S-6 (stp-8) — the form's pure part for event triggers (spec § Verbs and form,
 * § What each condition reads, R-10, D-6).
 *
 * - every trigger kind is described by one function, so a row never reads empty;
 * - _Only if_ offers only what the chosen triggers carry, never `failed-times`, and `paths` never
 *   with a PR trigger;
 * - Save is refused for Make changes on a trigger others can cause without people (AC-9), an empty
 *   people list, a file path that leaves the project, a GitHub trigger in a project not on GitHub,
 *   and a condition no trigger offers any more;
 * - the renderer's copies of main's rules stay equal to main's.
 */
import { describe, expect, it } from 'vitest'
import { i18n } from '../../src/renderer/src/i18n'
import en from '../../src/renderer/src/i18n/en.json'
import ptBR from '../../src/renderer/src/i18n/pt-BR.json'
import {
  CARD_COLUMNS,
  conditionsOffered,
  peopleChecksAuthor,
  draftFrom,
  LOGIN_RE,
  needsPeopleDraft,
  refusals,
  TRIGGER_GROUPS,
  triggerHasDetail,
  triggerTrustOf,
  type AutomationDraft
} from '../../src/renderer/src/lib/automation-form'
import {
  describeAutomation,
  describeTrigger,
  type AutomationTrigger,
  type Translate
} from '../../src/renderer/src/lib/automations-view'
import { needsPeople, triggerTrust } from '../../src/main/automations/events-core'
import { automationRuleRefusal } from '../../src/main/automations/rules-core'
import { COLUMN_ORDER } from '../../src/main/roadmap-core'
import { GITHUB_LOGIN_RE } from '../../src/main/automations/github-reader-core'
import type { Condition, Trigger } from '../../src/main/automations/types'

const t = ((key: string, named?: Record<string, unknown>, n?: number) =>
  n === undefined
    ? (i18n.global.t as (k: string, v?: Record<string, unknown>) => string)(key, named ?? {})
    : (i18n.global.t as (k: string, v: Record<string, unknown>, p: number) => string)(
        key,
        named ?? {},
        n
      )) as Translate

const PR_ONS = [
  'review-requested',
  'updated-after-review',
  'reply',
  'opened',
  'check-red',
  'check-green',
  'merged'
] as const

/** Every trigger shape the form can hold. */
const EVERY_TRIGGER: AutomationTrigger[] = [
  { kind: 'interval', everyMinutes: 30 },
  { kind: 'times', days: [1, 2, 3, 4, 5], at: ['09:00'] },
  ...PR_ONS.map((on) => ({ kind: 'pr' as const, on })),
  ...PR_ONS.map((on) => ({ kind: 'pr' as const, on, mine: true })),
  { kind: 'issue', on: 'opened' },
  { kind: 'session', on: 'stopped' },
  { kind: 'session', on: 'needs-input' },
  { kind: 'session', on: 'failed' },
  { kind: 'mission', on: 'step-done' },
  { kind: 'card', on: 'moved' },
  { kind: 'card', on: 'moved', to: 'review' },
  { kind: 'file', path: 'docs/plan.md' }
]

function draft(over: Partial<AutomationDraft>): AutomationDraft {
  return { ...draftFrom(null, '/work/example-web'), name: 'n', prompt: 'p', ...over }
}

describe('describeTrigger', () => {
  it('says something for every trigger kind', () => {
    for (const tr of EVERY_TRIGGER) {
      const text = describeTrigger(tr, t)
      expect(text, JSON.stringify(tr)).not.toBe('')
      expect(text, JSON.stringify(tr)).not.toMatch(/automations\./)
    }
  })

  it('names the details: the column, the path and your own PRs', () => {
    expect(describeTrigger({ kind: 'card', on: 'moved', to: 'review' }, t)).toBe(
      'A card moves to Review'
    )
    expect(describeTrigger({ kind: 'card', on: 'moved' }, t)).toBe('A card moves')
    expect(describeTrigger({ kind: 'file', path: 'docs/plan.md' }, t)).toBe('docs/plan.md changes')
    expect(describeTrigger({ kind: 'pr', on: 'check-red', mine: true }, t)).toBe(
      'A check turns red on a PR you wrote'
    )
    expect(describeTrigger({ kind: 'pr', on: 'review-requested' }, t)).toBe(
      'A review is requested from you'
    )
  })

  it('describes an automation with only event triggers by its first one', () => {
    expect(describeAutomation({ triggers: [{ kind: 'session', on: 'needs-input' }] }, t)).toBe(
      'A session needs you'
    )
  })
})

describe('the trigger list', () => {
  it('has the mockup groups, in order, holding every kind once', () => {
    expect(TRIGGER_GROUPS.map((g) => g.id)).toEqual([
      'time',
      'sessions',
      'board',
      'files',
      'github'
    ])
    const kinds = TRIGGER_GROUPS.flatMap((g) => g.items.map((i) => JSON.stringify(i.trigger)))
    expect(new Set(kinds).size).toBe(kinds.length)
    expect(TRIGGER_GROUPS.find((g) => g.id === 'github')?.items.map((i) => i.trigger)).toEqual([
      { kind: 'pr', on: 'review-requested' },
      { kind: 'pr', on: 'updated-after-review' },
      { kind: 'pr', on: 'reply' },
      { kind: 'pr', on: 'opened' },
      { kind: 'pr', on: 'check-red' },
      { kind: 'pr', on: 'check-green' },
      { kind: 'pr', on: 'merged' },
      { kind: 'issue', on: 'opened' }
    ])
  })

  it('opens a small form only for a trigger with a detail', () => {
    expect(triggerHasDetail({ kind: 'file', path: '' })).toBe(true)
    expect(triggerHasDetail({ kind: 'card', on: 'moved' })).toBe(true)
    expect(triggerHasDetail({ kind: 'pr', on: 'check-red' })).toBe(true)
    expect(triggerHasDetail({ kind: 'pr', on: 'merged' })).toBe(false)
    expect(triggerHasDetail({ kind: 'session', on: 'stopped' })).toBe(false)
    expect(triggerHasDetail({ kind: 'interval', everyMinutes: 5 })).toBe(true)
  })

  it("checks logins with main's pattern", () => {
    expect(LOGIN_RE.source).toBe(GITHUB_LOGIN_RE.source)
  })

  it("lists the card columns main's board has", () => {
    expect(CARD_COLUMNS).toEqual([...COLUMN_ORDER])
  })
})

describe('peopleChecksAuthor (D-6)', () => {
  it('is true only with a review-requested or reply trigger', () => {
    expect(peopleChecksAuthor([{ kind: 'pr', on: 'review-requested' }])).toBe(true)
    expect(peopleChecksAuthor([{ kind: 'pr', on: 'reply' }])).toBe(true)
    expect(peopleChecksAuthor([{ kind: 'issue', on: 'opened' }])).toBe(false)
    expect(peopleChecksAuthor([{ kind: 'pr', on: 'opened' }])).toBe(false)
    expect(peopleChecksAuthor([{ kind: 'pr', on: 'check-red', mine: false }])).toBe(false)
    expect(
      peopleChecksAuthor([
        { kind: 'issue', on: 'opened' },
        { kind: 'pr', on: 'reply' }
      ])
    ).toBe(true)
  })
})

describe('conditionsOffered', () => {
  it('offers only hours on a clock or local trigger', () => {
    expect(conditionsOffered([{ kind: 'interval', everyMinutes: 30 }])).toEqual(['hours'])
    expect(conditionsOffered([{ kind: 'session', on: 'stopped' }])).toEqual(['hours'])
  })

  it('offers people, not-draft, label and branch on a PR trigger, never paths or failed-times', () => {
    expect(conditionsOffered([{ kind: 'pr', on: 'reply' }])).toEqual([
      'hours',
      'people',
      'not-draft',
      'label',
      'branch'
    ])
  })

  it('offers people and label on an issue, paths on a file, but no paths beside a PR', () => {
    expect(conditionsOffered([{ kind: 'issue', on: 'opened' }])).toEqual([
      'hours',
      'people',
      'label'
    ])
    expect(conditionsOffered([{ kind: 'file', path: 'a' }])).toEqual(['hours', 'paths'])
    expect(
      conditionsOffered([
        { kind: 'file', path: 'a' },
        { kind: 'pr', on: 'merged' }
      ])
    ).not.toContain('paths')
  })

  it("never offers what main's rules refuse", () => {
    const sample: Record<string, Condition> = {
      hours: { kind: 'hours', from: '09:00', to: '18:00' },
      people: { kind: 'people', logins: ['octocat'] },
      'not-draft': { kind: 'not-draft' },
      label: { kind: 'label', name: 'bug', has: true },
      branch: { kind: 'branch', glob: 'main' },
      paths: { kind: 'paths', globs: ['src/**'] }
    }
    for (const tr of EVERY_TRIGGER) {
      for (const kind of Object.keys(sample)) {
        const offered = conditionsOffered([tr]).includes(kind as never)
        const refusal = automationRuleRefusal({
          mode: 'observe',
          triggers: [tr as Trigger],
          conditions: [sample[kind]]
        })
        expect(offered, `${kind} on ${JSON.stringify(tr)}`).toBe(refusal === undefined)
      }
    }
  })
})

describe('trust (R-10), held equal to main', () => {
  it('matches triggerTrust for every trigger', () => {
    for (const tr of EVERY_TRIGGER) {
      expect(triggerTrustOf(tr), JSON.stringify(tr)).toBe(triggerTrust(tr as Trigger))
    }
  })

  it('matches needsPeople for every trigger, mode and people', () => {
    for (const tr of EVERY_TRIGGER) {
      for (const mode of ['observe', 'act'] as const) {
        for (const conditions of [[], [{ kind: 'people', logins: ['a'] }]] as Condition[][]) {
          const a = { mode, triggers: [tr as Trigger], conditions }
          expect(needsPeopleDraft(a), JSON.stringify(a)).toBe(needsPeople(a))
        }
      }
    }
  })
})

describe('refusals', () => {
  it('refuses Make changes on a PR trigger without people (AC-9), and not with them', () => {
    const base = { mode: 'act' as const, triggers: [{ kind: 'pr' as const, on: 'reply' as const }] }
    expect(refusals(draft(base))).toContain('people')
    expect(
      refusals(draft({ ...base, conditions: [{ kind: 'people', logins: ['octocat'] }] }))
    ).not.toContain('people')
    expect(refusals(draft({ ...base, mode: 'observe' }))).not.toContain('people')
  })

  it('does not ask for people on a merge or on a check of your own PR', () => {
    expect(
      refusals(draft({ mode: 'act', triggers: [{ kind: 'pr', on: 'merged' }] }))
    ).not.toContain('people')
    expect(
      refusals(draft({ mode: 'act', triggers: [{ kind: 'pr', on: 'check-red', mine: true }] }))
    ).not.toContain('people')
  })

  it('refuses a people condition with nobody on it', () => {
    expect(
      refusals(
        draft({
          triggers: [{ kind: 'pr', on: 'reply' }],
          conditions: [{ kind: 'people', logins: [] }]
        })
      )
    ).toContain('peopleEmpty')
  })

  it('refuses a file path that is empty, absolute or climbs out', () => {
    for (const path of ['', '/etc/passwd', '../outside', 'a/../../b']) {
      expect(refusals(draft({ triggers: [{ kind: 'file', path }] })), path).toContain('path')
    }
    expect(refusals(draft({ triggers: [{ kind: 'file', path: 'docs/plan.md' }] }))).not.toContain(
      'path'
    )
  })

  it('refuses a GitHub trigger while a project is not on GitHub', () => {
    const d = draft({ triggers: [{ kind: 'issue', on: 'opened' }] })
    expect(refusals(d, { notOnGithub: ['/work/example-web'] })).toContain('github')
    expect(refusals(d, { notOnGithub: [] })).not.toContain('github')
    expect(
      refusals(draft({ triggers: [{ kind: 'session', on: 'stopped' }] }), {
        notOnGithub: ['/work/example-web']
      })
    ).not.toContain('github')
  })

  it('refuses a condition no trigger offers any more', () => {
    expect(
      refusals(
        draft({
          triggers: [{ kind: 'interval', everyMinutes: 30 }],
          conditions: [{ kind: 'not-draft' }]
        })
      )
    ).toContain('condition')
  })
})

describe('a condition with nothing filled in', () => {
  it('refuses an empty label, branch or paths', () => {
    const tr = { triggers: [{ kind: 'pr' as const, on: 'opened' as const }] }
    for (const c of [
      { kind: 'label', name: ' ', has: true },
      { kind: 'branch', glob: '' }
    ] as Condition[]) {
      expect(refusals(draft({ ...tr, conditions: [c] })), c.kind).toContain('conditionDetail')
    }
    expect(
      refusals(
        draft({
          triggers: [{ kind: 'file', path: 'a' }],
          conditions: [{ kind: 'paths', globs: [] }]
        })
      )
    ).toContain('conditionDetail')
    expect(
      refusals(draft({ ...tr, conditions: [{ kind: 'branch', glob: 'release/*' }] }))
    ).not.toContain('conditionDetail')
  })
})

describe('copy', () => {
  /** Every key under `automations.trigger`, `automations.cond` and `automations.people`. */
  function keys(o: unknown, prefix: string): string[] {
    if (typeof o !== 'object' || o === null) return [prefix]
    return Object.entries(o).flatMap(([k, v]) => keys(v, `${prefix}.${k}`))
  }

  it('is in both locale files', () => {
    for (const ns of ['trigger', 'cond', 'people'] as const) {
      const a = keys((en.automations as Record<string, unknown>)[ns], ns).sort()
      const b = keys((ptBR.automations as Record<string, unknown>)[ns], ns).sort()
      expect(a.length).toBeGreaterThan(0)
      expect(b).toEqual(a)
    }
  })
})
