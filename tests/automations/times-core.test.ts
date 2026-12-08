/**
 * Automations P3 S-1 — days and times, and missed runs (spec "Times").
 *
 * Every instant is written in UTC and every zone is passed in, so the suite does not
 * depend on the zone of the machine that runs it. 2026-12-07 is a Monday.
 */

import { describe, expect, it } from 'vitest'
import {
  missedTime,
  nextTime,
  shouldCatchUp,
  type IfMissed,
  type TimesTrigger
} from '../../src/main/automations/times-core'

const at = (iso: string): number => Date.parse(iso)
const iso = (instant: number): string => new Date(instant).toISOString()

const WEEKDAYS = [1, 2, 3, 4, 5]
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]

const times = (days: number[], ...slots: string[]): TimesTrigger => ({
  kind: 'times',
  days,
  at: slots
})

const weekday0830 = times(WEEKDAYS, '08:30')
// UTC-3 all year round, so local 08:30 is 11:30Z.
const SAO_PAULO = 'America/Sao_Paulo'

describe('next time', () => {
  const next = (after: string): string => iso(nextTime(weekday0830, at(after), SAO_PAULO))

  it('gives the next weekday 08:30 from any instant of the week', () => {
    // Monday before, at and after the slot.
    expect(next('2026-12-07T09:00:00Z')).toBe('2026-12-07T11:30:00.000Z')
    expect(next('2026-12-07T11:29:59.999Z')).toBe('2026-12-07T11:30:00.000Z')
    expect(next('2026-12-07T11:30:00Z')).toBe('2026-12-08T11:30:00.000Z')
    expect(next('2026-12-09T18:00:00Z')).toBe('2026-12-10T11:30:00.000Z')
    // Friday after the slot, Saturday and Sunday all wait for Monday.
    expect(next('2026-12-11T11:30:00Z')).toBe('2026-12-14T11:30:00.000Z')
    expect(next('2026-12-12T00:00:00Z')).toBe('2026-12-14T11:30:00.000Z')
    expect(next('2026-12-13T23:59:00Z')).toBe('2026-12-14T11:30:00.000Z')
  })

  it('reads the day and the time in the zone, not in UTC', () => {
    // Sunday 23:00Z is already Monday 08:00 in Tokyo, UTC+9.
    expect(iso(nextTime(weekday0830, at('2026-12-06T23:00:00Z'), 'Asia/Tokyo'))).toBe(
      '2026-12-06T23:30:00.000Z'
    )
  })

  it('waits a whole week for a single day whose time has passed', () => {
    const monday = times([1], '08:30')
    expect(iso(nextTime(monday, at('2026-12-07T11:30:00Z'), SAO_PAULO))).toBe(
      '2026-12-14T11:30:00.000Z'
    )
  })

  it('handles up to 12 times a day in any order', () => {
    const slots = [22, 0, 14, 6, 20, 2, 18, 4, 16, 8, 12, 10]
    const trigger = times(EVERY_DAY, ...slots.map((h) => `${String(h).padStart(2, '0')}:00`))
    let instant = at('2026-12-06T23:00:00Z')
    const seen: string[] = []
    for (let i = 0; i < 13; i++) {
      instant = nextTime(trigger, instant, 'UTC')
      seen.push(iso(instant).slice(8, 16))
    }
    expect(seen).toEqual([
      '07T00:00',
      '07T02:00',
      '07T04:00',
      '07T06:00',
      '07T08:00',
      '07T10:00',
      '07T12:00',
      '07T14:00',
      '07T16:00',
      '07T18:00',
      '07T20:00',
      '07T22:00',
      '08T00:00'
    ])
  })

  it('refuses 13 times', () => {
    const thirteen = Array.from({ length: 13 }, (_, i) => `${String(i).padStart(2, '0')}:00`)
    expect(() => nextTime(times(EVERY_DAY, ...thirteen), 0, 'UTC')).toThrow(/1 to 12 times/)
  })

  it('refuses an empty list of times', () => {
    expect(() => nextTime(times(EVERY_DAY), 0, 'UTC')).toThrow(/1 to 12 times/)
  })

  it('refuses an empty day list and a day that does not exist', () => {
    expect(() => nextTime(times([], '08:30'), 0, 'UTC')).toThrow(/at least one day/)
    expect(() => nextTime(times([7], '08:30'), 0, 'UTC')).toThrow(/0 to 6/)
    expect(() => nextTime(times([1.5], '08:30'), 0, 'UTC')).toThrow(/0 to 6/)
  })

  it.each(['8:30', '08:3', '24:00', '08:60', '0830', ' 08:30', '08:30 ', 'noon', ''])(
    'refuses the malformed time %j',
    (bad) => {
      expect(() => nextTime(times(EVERY_DAY, '09:00', bad), 0, 'UTC')).toThrow(/HH:MM/)
    }
  )
})

describe('missed', () => {
  // Local 08:30 in Sao Paulo on consecutive days: Thursday, Friday, then Monday and Tuesday.
  const thursday = at('2026-12-03T11:30:00Z')
  const friday = at('2026-12-04T11:30:00Z')
  const monday = at('2026-12-07T11:30:00Z')
  const tuesday = at('2026-12-08T11:30:00Z')
  const HOUR = 3_600_000
  const MINUTE = 60_000

  /** What a wake does: take the most recent missed time and ask. Returns the time it runs. */
  const wake = (lastRunAt: number, now: number, ifMissed: IfMissed = 'run-once'): number | null => {
    const missed = missedTime(weekday0830, lastRunAt, now, SAO_PAULO)
    if (missed === null) return null
    const next = nextTime(weekday0830, missed, SAO_PAULO)
    return shouldCatchUp(missed, next, now, ifMissed) ? missed : null
  }

  it('runs once at 10:00 after sleeping through 08:30', () => {
    const ten = monday + 90 * MINUTE
    expect(wake(friday, ten)).toBe(monday)
    // That run consumed the time, so neither the same instant nor a later beat runs it again.
    expect(wake(monday, ten)).toBeNull()
    expect(wake(monday, ten + 30_000)).toBeNull()
  })

  it('runs once, not twice, after sleeping until the next day at 08:31', () => {
    const now = tuesday + MINUTE
    expect(wake(friday, now)).toBe(tuesday)
    expect(wake(tuesday, now)).toBeNull()
    // Monday's time is given up: its next time has come and it is more than 12 hours late.
    expect(shouldCatchUp(monday, tuesday, now, 'run-once')).toBe(false)
  })

  it('does not run a time 13 hours late whose next time has passed', () => {
    const twiceADay = times(WEEKDAYS, '08:30', '20:00')
    const evening = nextTime(twiceADay, monday, SAO_PAULO)
    expect(shouldCatchUp(monday, evening, monday + 13 * HOUR, 'run-once')).toBe(false)
  })

  it('draws the line at 12 hours once the next time has come', () => {
    const next = monday + 11 * HOUR
    expect(shouldCatchUp(monday, next, monday + 12 * HOUR - 1, 'run-once')).toBe(true)
    expect(shouldCatchUp(monday, next, monday + 12 * HOUR, 'run-once')).toBe(false)
    // A next time that is exactly now has come.
    const now = monday + 13 * HOUR
    expect(shouldCatchUp(monday, now, now, 'run-once')).toBe(false)
  })

  it('runs a time more than 12 hours late whose next time has not come', () => {
    // Asleep from Friday morning to Saturday night: the next time is Monday.
    expect(wake(thursday, at('2026-12-06T02:00:00Z'))).toBe(friday)
  })

  it('never runs a missed time with Skip it', () => {
    expect(wake(friday, monday + 90 * MINUTE, 'skip')).toBeNull()
    expect(wake(friday, tuesday + MINUTE, 'skip')).toBeNull()
    expect(wake(thursday, at('2026-12-06T02:00:00Z'), 'skip')).toBeNull()
    expect(shouldCatchUp(monday, tuesday, monday + 1, 'skip')).toBe(false)
  })

  it('finds only the most recent time after the last run and up to now', () => {
    const missed = (lastRunAt: number, now: number): number | null =>
      missedTime(weekday0830, lastRunAt, now, SAO_PAULO)
    expect(missed(at('2026-11-02T11:30:00Z'), tuesday + HOUR)).toBe(tuesday)
    expect(missed(monday, tuesday)).toBe(tuesday)
    expect(missed(monday, tuesday - 1)).toBeNull()
    expect(shouldCatchUp(null, tuesday, tuesday - 1, 'run-once')).toBe(false)
  })

  it('looks back a whole week for a single day', () => {
    const mondays = times([1], '08:30')
    const lastMonday = at('2026-11-30T11:30:00Z')
    expect(missedTime(mondays, 0, monday - 1, SAO_PAULO)).toBe(lastMonday)
  })
})
