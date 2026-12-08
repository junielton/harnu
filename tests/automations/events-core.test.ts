import { describe, it, expect } from 'vitest'
import { evaluateConditions, type ConditionContext } from '../../src/main/automations/events-core'
import type { Condition } from '../../src/main/automations/types'

/** `HH:MM` on a fixed June day, in UTC. */
function utc(time: string): number {
  return Date.parse(`2026-06-15T${time}:00Z`)
}

const at = (time: string): ConditionContext => ({ now: utc(time), timeZone: 'UTC' })

describe('conditions', () => {
  const office: Condition[] = [{ kind: 'hours', from: '09:00', to: '17:00' }]
  const night: Condition[] = [{ kind: 'hours', from: '22:00', to: '06:00' }]

  it.each([
    ['08:59', false],
    ['09:00', true],
    ['12:00', true],
    ['16:59', true],
    ['17:00', false],
    ['23:00', false]
  ])('hours 09:00 to 17:00 at %s is %s', (time, holds) => {
    expect(evaluateConditions(office, at(time))).toBe(holds)
  })

  it.each([
    ['21:59', false],
    ['22:00', true],
    ['23:59', true],
    ['00:00', true],
    ['05:59', true],
    ['06:00', false],
    ['12:00', false]
  ])('hours 22:00 to 06:00, across midnight, at %s is %s', (time, holds) => {
    expect(evaluateConditions(night, at(time))).toBe(holds)
  })

  it('reads the hours in the given time zone', () => {
    const morning: Condition[] = [{ kind: 'hours', from: '09:00', to: '10:00' }]
    const now = utc('12:30')
    expect(evaluateConditions(morning, { now, timeZone: 'America/Sao_Paulo' })).toBe(true)
    expect(evaluateConditions(morning, { now, timeZone: 'UTC' })).toBe(false)
  })

  it.each([
    ['an empty window', '09:00', '09:00'],
    ['a malformed from', '9am', '17:00'],
    ['a malformed to', '09:00', '25:00']
  ])('hours fails for %s', (_name, from, to) => {
    expect(evaluateConditions([{ kind: 'hours', from, to }], at('12:00'))).toBe(false)
  })

  /** Data for every kind, so removing one key shows that its condition needs it. */
  const full: ConditionContext = {
    now: utc('12:00'),
    timeZone: 'UTC',
    draft: false,
    login: 'octocat',
    branch: 'release/2.0',
    labels: ['bug'],
    paths: ['src/main/index.ts'],
    failedTimes: 3
  }

  const kinds: [string, Condition, (keyof ConditionContext)[]][] = [
    ['not-draft', { kind: 'not-draft' }, ['draft']],
    ['people', { kind: 'people', logins: ['OctoCat'] }, ['login']],
    ['branch', { kind: 'branch', glob: 'release/*' }, ['branch']],
    ['label is', { kind: 'label', name: 'Bug', has: true }, ['labels']],
    ['label is not', { kind: 'label', name: 'wip', has: false }, ['labels']],
    ['paths', { kind: 'paths', globs: ['docs/**', 'src/**'] }, ['paths']],
    ['failed-times', { kind: 'failed-times', n: 3 }, ['failedTimes']],
    ['hours', { kind: 'hours', from: '09:00', to: '17:00' }, ['now', 'timeZone']]
  ]

  it.each(kinds)('%s holds with its data', (_name, condition) => {
    expect(evaluateConditions([condition], full)).toBe(true)
  })

  it.each(kinds)('%s fails when the context lacks its data', (_name, condition, keys) => {
    for (const key of keys) {
      const lacking = { ...full }
      delete lacking[key]
      expect(evaluateConditions([condition], lacking)).toBe(false)
    }
    expect(evaluateConditions([condition], {})).toBe(false)
  })

  it.each<[string, Condition, ConditionContext]>([
    ['a draft', { kind: 'not-draft' }, { draft: true }],
    ['someone else', { kind: 'people', logins: ['octocat'] }, { login: 'mallory' }],
    ['another branch', { kind: 'branch', glob: 'release/*' }, { branch: 'main' }],
    ['a branch that only ends alike', { kind: 'branch', glob: 'main' }, { branch: 'fork/main' }],
    ['a missing label', { kind: 'label', name: 'bug', has: true }, { labels: [] }],
    ['a present label', { kind: 'label', name: 'wip', has: false }, { labels: ['WIP'] }],
    ['other paths', { kind: 'paths', globs: ['docs/**'] }, { paths: ['src/a.ts'] }],
    ['too few failures', { kind: 'failed-times', n: 3 }, { failedTimes: 2 }]
  ])('fails for %s', (_name, condition, context) => {
    expect(evaluateConditions([condition], context)).toBe(false)
  })

  it('holds with no conditions and needs all of them to hold', () => {
    expect(evaluateConditions([], {})).toBe(true)
    const both: Condition[] = [{ kind: 'not-draft' }, ...office]
    expect(evaluateConditions(both, full)).toBe(true)
    expect(evaluateConditions(both, { ...full, draft: true })).toBe(false)
  })

  it('fails a condition kind it does not know', () => {
    const unknown = { kind: 'moon-phase' } as unknown as Condition
    expect(evaluateConditions([unknown], full)).toBe(false)
  })
})
