/**
 * Automations P4, mission step stp-12: the Needs you rows phase 4 still owed (spec NG-7 and its
 * 2026-12-09 Amendments row).
 *
 * - ac-2: a transient failure (no network, GitHub 5xx, the API overloaded) is Harnu's to retry, so
 *   it is no row for its first 24 hours; past them it is one row per automation (PRD §5.1).
 * - ac-3: a usage limit that gave a reset time keeps that time on the pause, and is one row only
 *   while the reset is more than 5 hours away (PRD §10). Waiting for a nearer reset is no row.
 *
 * Each row is also a Your move card, like the existing pause rows (PRD §5.4), and the shell knows
 * when the next row will appear or leave without a store change ({@link nextNeedsChangeAt}).
 */
import { describe, expect, it } from 'vitest'
import {
  needsRows,
  nextNeedsChangeAt,
  planNeedsAct,
  resetLabel,
  type NeedsRow
} from '../../src/main/automations/needs-core'
import type { Automation, FolderState } from '../../src/main/automations/types'
import {
  classifyFailure,
  nextFailureStep,
  normalizePause,
  TRANSIENT_NOTICE_AFTER_MS,
  USAGE_LIMIT_ROW_AFTER_MS
} from '../../src/main/scheduler-failure-core'
import { emptyState } from '../../src/main/your-move/core'
import {
  syncAutomationCards,
  type AutomationsCardCtx
} from '../../src/main/your-move/source-automations'

const T = Date.UTC(2026, 11, 9, 9, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

function auto(id: string, folders: string[], extra: Partial<Automation> = {}): Automation {
  return {
    id,
    name: `Automation ${id}`,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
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
    perFolder: {},
    ...extra
  }
}

function pause(a: Automation, paused: Record<string, FolderState['paused']>): Automation {
  const perFolder = { ...a.perFolder }
  for (const [f, p] of Object.entries(paused)) {
    perFolder[f] = { failureStreak: 0, seenKeys: [], ...(p ? { paused: p } : {}) }
  }
  return { ...a, perFolder }
}

const transient = (since: number, extra: Partial<NonNullable<FolderState['paused']>> = {}) =>
  ({ why: 'transient', since, retryAt: since + HOUR, attempts: 5, ...extra }) as const

const limited = (since: number, resetAt: number) =>
  ({ why: 'transient', since, retryAt: resetAt, attempts: 1, resetAt }) as const

const ids = (rows: NeedsRow[]): string[] => rows.map((r) => r.id)

describe('ac-2: a transient failure past 24 hours', () => {
  it('is no row for its first 24 hours, and one row per automation after', () => {
    const a = pause(auto('a', ['/w/api']), { '/w/api': transient(T) })
    expect(needsRows({ automations: [a], now: T + DAY - MIN })).toEqual([])
    expect(needsRows({ automations: [a], now: T + DAY })).toEqual([])
    const [row] = needsRows({ automations: [a], now: T + DAY + MIN })
    expect(row).toMatchObject({
      id: 'transient:a',
      kind: 'transient',
      tone: 'amber',
      since: T,
      subjects: [{ automationId: 'a', name: 'Automation a', folders: ['/w/api'] }],
      actions: ['open', 'tryAgain'],
      text: {
        key: 'automations.needs.transient',
        params: { name: 'Automation a', project: 'api' }
      },
      ask: 'Automation a has hit network or service errors for 24 hours in api'
    })
  })

  it('is one row for one automation in several projects, and only the projects past 24 hours', () => {
    const a = pause(auto('a', ['/w/api', '/w/web', '/w/new']), {
      '/w/api': transient(T),
      '/w/web': transient(T + HOUR),
      '/w/new': transient(T + 2 * DAY)
    })
    const rows = needsRows({ automations: [a], now: T + 2 * DAY + MIN })
    expect(ids(rows)).toEqual(['transient:a'])
    expect(rows[0].subjects[0].folders).toEqual(['/w/api', '/w/web'])
    expect(rows[0].text).toEqual({
      key: 'automations.needs.transientMany',
      params: { name: 'Automation a', n: '2' }
    })
    expect(rows[0].ask).toBe(
      'Automation a has hit network or service errors for 24 hours in 2 projects'
    )
  })

  it('leaves with its cause, and is no row while the automation is off', () => {
    const a = pause(auto('a', ['/w/api']), { '/w/api': transient(T) })
    expect(needsRows({ automations: [{ ...a, enabled: false }], now: T + 2 * DAY })).toEqual([])
    const lifted = pause(a, { '/w/api': undefined })
    expect(needsRows({ automations: [lifted], now: T + 2 * DAY })).toEqual([])
  })

  it('sorts after the red rows, oldest first among the amber ones', () => {
    const t = pause(auto('t', ['/w/api']), { '/w/api': transient(T - DAY) })
    const f = pause(auto('f', ['/w/web']), { '/w/web': { why: 'failures', since: T } })
    const g = pause(auto('g', ['/w/x', '/w/y']), { '/w/x': { why: 'folder-gone', since: T } })
    expect(ids(needsRows({ automations: [g, t, f], now: T + 2 * DAY }))).toEqual([
      'failures:f',
      'transient:t',
      'folder-gone:/w/x'
    ])
  })

  it('Try again clears every paused project of that automation', () => {
    const a = pause(auto('a', ['/w/api']), { '/w/api': transient(T) })
    const input = { automations: [a], now: T + 2 * DAY }
    expect(planNeedsAct(input, { rowId: 'transient:a', action: 'tryAgain' })).toEqual({
      tryAgain: ['a']
    })
  })

  it('knows when the row will appear, so the shell need not wait for a store change', () => {
    const a = pause(auto('a', ['/w/api']), { '/w/api': transient(T) })
    expect(nextNeedsChangeAt({ automations: [a] }, T + HOUR)).toBe(T + DAY + 1)
    expect(nextNeedsChangeAt({ automations: [a] }, T + 2 * DAY)).toBeUndefined()
    // Nothing paused: no wake, no work.
    expect(nextNeedsChangeAt({ automations: [auto('b', ['/w/x'])] }, T)).toBeUndefined()
  })

  it('keeps the 24 hours the transient notice already uses', () => {
    expect(TRANSIENT_NOTICE_AFTER_MS).toBe(DAY)
  })
})

describe('ac-3: a usage limit shows a row only when its reset is more than 5 hours away', () => {
  it('keeps the reset time on the pause, and reads it back from disk', () => {
    const cls = classifyFailure(
      { status: 'error', result: 'Claude AI usage limit reached|' + String((T + 8 * HOUR) / 1000) },
      T
    )
    expect(cls).toEqual({ kind: 'transient', resetAt: T + 8 * HOUR })
    const step = nextFailureStep({ streak: 0 }, cls, T)
    expect(step.paused).toEqual({
      why: 'transient',
      since: T,
      retryAt: T + 8 * HOUR,
      attempts: 1,
      resetAt: T + 8 * HOUR
    })
    expect(normalizePause(JSON.parse(JSON.stringify(step.paused)))).toEqual(step.paused)
    // A later failure without a reset time (the network) drops it: it is no usage limit any more.
    const next = nextFailureStep(step, { kind: 'transient' }, T + 9 * HOUR)
    expect(next.paused?.resetAt).toBeUndefined()
    expect(next.paused?.since).toBe(T)
  })

  it('is one row, for every automation it holds, while the reset is more than 5 hours away', () => {
    expect(USAGE_LIMIT_ROW_AFTER_MS).toBe(5 * HOUR)
    const reset = T + 8 * HOUR
    const a = pause(auto('a', ['/w/api', '/w/web']), {
      '/w/api': limited(T, reset),
      '/w/web': limited(T + MIN, reset)
    })
    const b = pause(auto('b', ['/w/x']), { '/w/x': limited(T + 2 * MIN, reset) })
    const rows = needsRows({ automations: [a, b], now: T + 2 * HOUR })
    expect(ids(rows)).toEqual(['usage-limit'])
    expect(rows[0]).toMatchObject({
      kind: 'usage-limit',
      tone: 'amber',
      since: T,
      subjects: [
        { automationId: 'a', folders: ['/w/api', '/w/web'] },
        { automationId: 'b', folders: ['/w/x'] }
      ],
      actions: ['open', 'tryAgain'],
      resetAt: reset,
      text: {
        key: 'automations.needs.usageLimitMany',
        params: { n: '2', time: resetLabel(reset, T + 2 * HOUR) }
      }
    })
    expect(rows[0].ask).toBe(
      `Usage limit reached, so 2 automations wait until ${resetLabel(reset, T + 2 * HOUR)}`
    )
  })

  it('says the name when it holds one automation', () => {
    const reset = T + 6 * HOUR
    const a = pause(auto('a', ['/w/api']), { '/w/api': limited(T, reset) })
    const [row] = needsRows({ automations: [a], now: T })
    expect(row.text).toEqual({
      key: 'automations.needs.usageLimit',
      params: { name: 'Automation a', time: resetLabel(reset, T) }
    })
    expect(row.ask).toBe(`Usage limit reached, so Automation a waits until ${resetLabel(reset, T)}`)
  })

  it('is no row while the reset is 5 hours away or less, however long it has waited', () => {
    const reset = T + 5 * HOUR
    const a = pause(auto('a', ['/w/api']), { '/w/api': limited(T, reset) })
    expect(needsRows({ automations: [a], now: T })).toEqual([])
    // A day-old wait for a near reset is the usage limit's rule, not the transient one.
    const old = pause(auto('o', ['/w/api']), { '/w/api': limited(T - 2 * DAY, reset) })
    expect(needsRows({ automations: [old], now: T + HOUR })).toEqual([])
  })

  it('leaves once the reset comes within 5 hours, and the shell is woken for it', () => {
    const reset = T + 8 * HOUR
    const a = pause(auto('a', ['/w/api']), { '/w/api': limited(T, reset) })
    expect(ids(needsRows({ automations: [a], now: T + 3 * HOUR - MIN }))).toEqual(['usage-limit'])
    expect(needsRows({ automations: [a], now: T + 3 * HOUR })).toEqual([])
    expect(nextNeedsChangeAt({ automations: [a] }, T)).toBe(reset - 5 * HOUR)
  })

  it('names the reset as a clock time, with the date when it is not within a day', () => {
    const at = new Date(2026, 11, 9, 17, 5).getTime()
    expect(resetLabel(at, at - 6 * HOUR)).toBe('17:05')
    expect(resetLabel(at, at - 3 * DAY)).toBe('2026-12-09 17:05')
  })
})

describe('the owed rows reach Your move like the other pause rows', () => {
  const ctx = (): AutomationsCardCtx => {
    let n = 0
    return { lane: 'live', folderOff: () => false, mintId: () => `c${++n}`, now: T + 2 * DAY }
  }

  it('files one check card per row, whose action is Try again', () => {
    const t = pause(auto('t', ['/w/api']), { '/w/api': transient(T) })
    const u = pause(auto('u', ['/w/web']), { '/w/web': limited(T + 2 * DAY - HOUR, T + 3 * DAY) })
    const rows = needsRows({ automations: [t, u], now: T + 2 * DAY })
    expect(ids(rows).sort()).toEqual(['transient:t', 'usage-limit'])
    const s = syncAutomationCards(emptyState(), rows, ctx())
    const open = s.cards.filter((c) => c.closedAt === undefined)
    expect(open.map((c) => [c.needs?.rowId, c.kind, c.needs?.action]).sort()).toEqual([
      ['transient:t', 'check', 'tryAgain'],
      ['usage-limit', 'check', 'tryAgain']
    ])
    expect(open.find((c) => c.needs?.rowId === 'usage-limit')?.askKey?.key).toBe(
      'automations.needs.usageLimit'
    )
  })

  it('closes the card when its row leaves', () => {
    const t = pause(auto('t', ['/w/api']), { '/w/api': transient(T) })
    const filed = syncAutomationCards(
      emptyState(),
      needsRows({ automations: [t], now: T + 2 * DAY }),
      ctx()
    )
    const after = syncAutomationCards(filed, [], ctx())
    expect(after.cards.every((c) => c.closedBy === 'source-resolved')).toBe(true)
  })
})
