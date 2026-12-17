import { describe, expect, it } from 'vitest'
import {
  AutomationRuleError,
  automationRuleRefusal,
  githubRefusal,
  needsGithub
} from '../../src/main/automations/rules-core'
import type { Condition, Trigger } from '../../src/main/automations/types'

const times: Trigger = { kind: 'times', days: [1], at: ['08:30'] }
const opened: Trigger = { kind: 'pr', on: 'opened' }
const issue: Trigger = { kind: 'issue', on: 'opened' }
const session: Trigger = { kind: 'session', on: 'stopped' }
const file: Trigger = { kind: 'file', path: 'docs' }
const people: Condition = { kind: 'people', logins: ['octocat'] }

const judge = (
  triggers: readonly unknown[],
  conditions: readonly unknown[] = [],
  mode: 'observe' | 'act' = 'observe'
): ReturnType<typeof automationRuleRefusal> =>
  automationRuleRefusal({
    mode,
    triggers: triggers as Trigger[],
    conditions: conditions as Condition[]
  })

describe('the kinds the verbs take (S-5, § Verbs and form)', () => {
  it.each<[string, Trigger]>([
    ['interval', { kind: 'interval', everyMinutes: 30 }],
    ['times', times],
    ['pr', { kind: 'pr', on: 'review-requested' }],
    ['issue', issue],
    ['session', session],
    ['mission', { kind: 'mission', on: 'step-done' }],
    ['card', { kind: 'card', on: 'moved', to: 'review' }],
    ['file', file]
  ])('takes a %s trigger', (_kind, trigger) => {
    expect(judge([trigger])).toBeUndefined()
  })

  it('refuses a trigger kind it does not run TRIGGER_NOT_AVAILABLE, naming the kinds that run', () => {
    const r = judge([{ kind: 'webhook' }])
    expect(r?.code).toBe('TRIGGER_NOT_AVAILABLE')
    expect(r?.message).toContain('"webhook"')
    for (const k of ['interval', 'times', 'pr', 'issue', 'session', 'mission', 'card', 'file']) {
      expect(r?.message).toContain(k)
    }
  })

  it.each<[string, Trigger[], Condition]>([
    ['hours on a clock', [times], { kind: 'hours', from: '09:00', to: '17:00' }],
    ['people on a PR', [opened], people],
    ['people on an issue', [issue], people],
    ['label on an issue', [issue], { kind: 'label', name: 'bug', has: true }],
    ['branch on a PR', [opened], { kind: 'branch', glob: 'main' }],
    ['not-draft on a PR', [opened], { kind: 'not-draft' }],
    ['paths on a file', [file], { kind: 'paths', globs: ['docs/**'] }]
  ])('takes %s', (_what, triggers, condition) => {
    expect(judge(triggers, [condition])).toBeUndefined()
  })

  it('refuses a condition kind it does not know, naming the ones it evaluates', () => {
    const r = judge([times], [{ kind: 'weather' }])
    expect(r?.code).toBe('CONDITION_NOT_AVAILABLE')
    expect(r?.message).toContain('"weather"')
    expect(r?.message).toContain('hours')
  })

  it('refuses failed-times, saying nothing counts failures yet', () => {
    const r = judge([opened], [{ kind: 'failed-times', n: 3 }, people])
    expect(r?.code).toBe('CONDITION_NOT_AVAILABLE')
    expect(r?.message).toContain('"failed-times"')
    expect(r?.message).toMatch(/count/)
  })

  it('refuses paths with a PR trigger, saying the PR read has no changed files', () => {
    const r = judge([file, opened], [{ kind: 'paths', globs: ['src/**'] }])
    expect(r?.code).toBe('CONDITION_NOT_AVAILABLE')
    expect(r?.message).toContain('"paths"')
    expect(r?.message).toMatch(/PR/)
  })

  it('refuses people where no trigger carries who caused it', () => {
    const r = judge([session], [people])
    expect(r?.code).toBe('CONDITION_NOT_AVAILABLE')
    expect(r?.message).toContain('"people"')
    expect(r?.message).toMatch(/pr or issue/)
  })

  it('refuses branch and not-draft on an issue alone', () => {
    expect(judge([issue], [{ kind: 'branch', glob: 'main' }])?.code).toBe('CONDITION_NOT_AVAILABLE')
    expect(judge([issue], [{ kind: 'not-draft' }])?.code).toBe('CONDITION_NOT_AVAILABLE')
  })

  it('refuses paths without a file trigger', () => {
    expect(judge([session], [{ kind: 'paths', globs: ['x'] }])?.code).toBe(
      'CONDITION_NOT_AVAILABLE'
    )
  })
})

describe('R-10 trust', () => {
  it('refuses Make changes with a PR trigger and no people TRIGGER_NEEDS_PEOPLE (AC-9)', () => {
    const r = judge([opened], [], 'act')
    expect(r?.code).toBe('TRIGGER_NEEDS_PEOPLE')
    expect(r?.message).toContain('people')
  })

  it('refuses Make changes with an issue trigger and no people', () => {
    expect(judge([issue], [], 'act')?.code).toBe('TRIGGER_NEEDS_PEOPLE')
  })

  it('takes Make changes with a PR trigger and people', () => {
    expect(judge([opened], [people], 'act')).toBeUndefined()
  })

  it('takes Look only with a PR trigger and no people', () => {
    expect(judge([opened], [], 'observe')).toBeUndefined()
  })

  it('takes Make changes on checks of your own PRs without people (trust self)', () => {
    expect(judge([{ kind: 'pr', on: 'check-red', mine: true }], [], 'act')).toBeUndefined()
    expect(judge([{ kind: 'pr', on: 'check-green', mine: true }], [], 'act')).toBeUndefined()
  })

  it('takes Make changes on merged, sessions, files and the clock without people', () => {
    expect(judge([{ kind: 'pr', on: 'merged' }, session, file, times], [], 'act')).toBeUndefined()
  })

  it('judges the kinds before trust', () => {
    expect(judge([opened], [{ kind: 'failed-times', n: 2 }], 'act')?.code).toBe(
      'CONDITION_NOT_AVAILABLE'
    )
  })
})

describe('GitHub triggers', () => {
  it('needs GitHub for a PR or an issue trigger only', () => {
    expect(needsGithub([opened])).toBe(true)
    expect(needsGithub([issue])).toBe(true)
    expect(needsGithub([times, session, file])).toBe(false)
  })

  it('names the project and why when it has no GitHub remote', () => {
    const r = githubRefusal([opened, issue], '/work/example-web')
    expect(r.code).toBe('TRIGGER_NOT_AVAILABLE')
    expect(r.message).toContain('"pr"')
    expect(r.message).toContain('/work/example-web')
    expect(r.message).toMatch(/GitHub remote/)
  })

  it('carries its code on the error it throws', () => {
    const err = new AutomationRuleError(githubRefusal([issue], '/x'))
    expect(err.code).toBe('TRIGGER_NOT_AVAILABLE')
    expect(err.message.startsWith('TRIGGER_NOT_AVAILABLE: ')).toBe(true)
  })
})

describe('kindRefusal (an update set, judged before the stored automation is read)', () => {
  it('refuses an unknown trigger, an unknown condition and failed-times, and nothing else', async () => {
    const { kindRefusal } = await import('../../src/main/automations/rules-core')
    expect(kindRefusal([{ kind: 'webhook' }], [])?.code).toBe('TRIGGER_NOT_AVAILABLE')
    expect(kindRefusal([], [{ kind: 'weather' }])?.code).toBe('CONDITION_NOT_AVAILABLE')
    expect(kindRefusal([], [{ kind: 'failed-times' }])?.code).toBe('CONDITION_NOT_AVAILABLE')
    // People with no trigger in the set: the stored triggers may offer it.
    expect(kindRefusal([], [{ kind: 'people' }])).toBeUndefined()
  })
})
