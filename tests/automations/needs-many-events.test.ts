/**
 * Automations P5 S-5 (R-11, AC-8): the many-events row of Needs you and its two answers.
 */
import { describe, expect, it } from 'vitest'
import { needsRows, planNeedsAct } from '../../src/main/automations/needs-core'
import type { Automation, FolderState, QueuedRun } from '../../src/main/automations/types'

const T = Date.UTC(2026, 11, 13, 9, 0, 0)
const WWW = '/org/proj/www'
const API = '/org/proj/api-gateway'

function auto(id: string, folders: string[], perFolder: Record<string, FolderState>): Automation {
  return {
    id,
    name: `Automation ${id}`,
    enabled: true,
    subject: 'prs',
    origin: { by: 'operator' },
    triggers: [{ kind: 'pr', on: 'opened' }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'look' },
    folders,
    mode: 'observe',
    model: 'haiku',
    effort: 'low',
    timeoutSeconds: 300,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'silent',
    perFolder
  }
}

/** `n` queued runs, all but the last 5 held. */
function crowded(n: number, since = T, answer?: 'all'): FolderState {
  const queue: QueuedRun[] = Array.from({ length: n }, (_, i) => ({
    subject: `pr:org/repo#${i + 1}`,
    key: `pr:org/repo#${i + 1}:opened:sha`,
    line: 'Trigger: PR opened',
    also: [],
    at: since,
    closesAt: since + 30_000,
    ...(i < n - 5 && answer === undefined ? { held: true as const } : {})
  }))
  return {
    failureStreak: 0,
    seenKeys: [],
    queue,
    manyEvents: answer ? { since, answer } : { since }
  }
}

describe('the many-events row (R-11)', () => {
  it('raises exactly one row for 50 queued runs, with the copy and both answers (AC-8)', () => {
    const rows = needsRows({ automations: [auto('a1', [WWW], { [WWW]: crowded(50) })], now: T })
    expect(rows).toHaveLength(1)
    const [row] = rows
    expect(row.id).toBe('many-events:a1')
    expect(row.kind).toBe('many-events')
    expect(row.tone).toBe('amber')
    expect(row.since).toBe(T)
    expect(row.actions).toEqual(['runAll', 'onlyNewest'])
    expect(row.text).toEqual({ key: 'automations.needs.manyEvents', params: { n: '50' } })
    expect(row.ask).toBe('50 PRs at once. Run all, or only the newest 5?')
    expect(row.subjects).toEqual([{ automationId: 'a1', name: 'Automation a1', folders: [WWW] }])
  })

  it('is one row per automation, counting the runs of every project it holds', () => {
    const a = auto('a1', [WWW, API], { [WWW]: crowded(30, T + 5), [API]: crowded(25, T) })
    const rows = needsRows({ automations: [a], now: T })
    expect(rows).toHaveLength(1)
    expect(rows[0].text.params.n).toBe('55')
    expect(rows[0].since).toBe(T)
    expect(rows[0].subjects[0].folders).toEqual([WWW, API])
  })

  it('raises nothing once Run all answered, nor for an automation that is off', () => {
    expect(
      needsRows({ automations: [auto('a1', [WWW], { [WWW]: crowded(50, T, 'all') })], now: T })
    ).toEqual([])
    const off = { ...auto('a1', [WWW], { [WWW]: crowded(50) }), enabled: false }
    expect(needsRows({ automations: [off], now: T })).toEqual([])
  })

  it('Only the newest 5 rewrites the project to its 5 newest and clears the row', () => {
    const input = { automations: [auto('a1', [WWW], { [WWW]: crowded(50) })], now: T + 1 }
    const plan = planNeedsAct(input, { rowId: 'many-events:a1', action: 'onlyNewest' })
    if (!('write' in plan)) throw new Error(JSON.stringify(plan))
    const s = plan.write[0].perFolder[WWW]
    expect(s.queue).toHaveLength(5)
    expect(s.manyEvents).toBeUndefined()
    expect(s.seenKeys).toHaveLength(45)
    expect(needsRows({ automations: plan.write, now: T + 1 })).toEqual([])
  })

  it('Run all releases every run and clears the row', () => {
    const input = { automations: [auto('a1', [WWW], { [WWW]: crowded(50) })], now: T + 1 }
    const plan = planNeedsAct(input, { rowId: 'many-events:a1', action: 'runAll' })
    if (!('write' in plan)) throw new Error(JSON.stringify(plan))
    const s = plan.write[0].perFolder[WWW]
    expect(s.queue).toHaveLength(50)
    expect(s.queue!.some((q) => q.held)).toBe(false)
    expect(s.manyEvents).toEqual({ since: T, answer: 'all' })
    expect(needsRows({ automations: plan.write, now: T + 1 })).toEqual([])
  })

  it('refuses an action the row does not have', () => {
    const input = { automations: [auto('a1', [WWW], { [WWW]: crowded(50) })], now: T }
    expect(planNeedsAct(input, { rowId: 'many-events:a1', action: 'tryAgain' })).toEqual({
      error: 'NOT_AN_ACTION'
    })
  })
})
