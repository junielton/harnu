/**
 * Automations P3 S-1 — the days-and-times trigger (spec "Times").
 *
 * Pure: no Electron, no fs, no clock of its own. The time zone is always an argument, and
 * every instant is epoch-ms.
 */

/** PRD §8.1: `days` are 0 (Sunday) to 6, `at` holds 1 to 12 local times as `HH:MM`. */
export interface TimesTrigger {
  kind: 'times'
  days: number[]
  at: string[]
}

export type IfMissed = 'run-once' | 'skip'

export const MAX_TIMES = 12
const LATE_LIMIT_MS = 12 * 3_600_000
const MINUTE_MS = 60_000
const DAY_MS = 86_400_000
export const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** The times of a valid trigger as minutes after local midnight, in order. Throws otherwise. */
function minutesOfDay(trigger: TimesTrigger): number[] {
  const { days, at } = trigger
  if (days.length === 0) throw new RangeError('A times trigger needs at least one day')
  if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    throw new RangeError('A day is a number from 0 to 6')
  }
  if (at.length === 0 || at.length > MAX_TIMES) {
    throw new RangeError(`A times trigger takes 1 to ${MAX_TIMES} times`)
  }
  return at
    .map((time) => {
      const match = HHMM.exec(time)
      if (!match) throw new RangeError(`A time is written HH:MM, not ${JSON.stringify(time)}`)
      return Number(match[1]) * 60 + Number(match[2])
    })
    .sort((a, b) => a - b)
}

const formats = new Map<string, Intl.DateTimeFormat>()

/** What a clock in `tz` shows at `instant`, written as if that reading were UTC. */
function wallClock(instant: number, tz: string): number {
  let format = formats.get(tz)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric'
    })
    formats.set(tz, format)
  }
  const part: Record<string, number> = {}
  for (const { type, value } of format.formatToParts(instant)) part[type] = Number(value)
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second)
}

/**
 * The instant at which a clock in `tz` shows `wall`. A reading shown twice (the clock goes
 * back) is its first occurrence; a reading never shown (the clock goes forward) is the first
 * minute shown after it.
 */
function instantOf(wall: number, tz: string): number {
  // The offsets a day either side are the two a clock change near `wall` switches between.
  const candidates = [wall - DAY_MS, wall + DAY_MS].map((t) => wall - (wallClock(t, tz) - t))
  const shown = candidates.filter((t) => wallClock(t, tz) === wall)
  if (shown.length > 0) return Math.min(...shown)
  // A gap: the change lies between the two candidates. Search for its minute.
  let before = Math.min(...candidates)
  let after = Math.max(...candidates)
  while (after - before > MINUTE_MS) {
    const middle = before + Math.floor((after - before) / (2 * MINUTE_MS)) * MINUTE_MS
    if (wallClock(middle, tz) > wall) after = middle
    else before = middle
  }
  return after
}

/** The trigger's instants on one local date (`date` is that date's midnight, written as UTC). */
function slotsOn(date: number, days: number[], minutes: number[], tz: string): number[] {
  if (!days.includes(new Date(date).getUTCDay())) return []
  return minutes.map((m) => instantOf(date + m * MINUTE_MS, tz))
}

function localDate(instant: number, tz: string): number {
  const wall = wallClock(instant, tz)
  return wall - (((wall % DAY_MS) + DAY_MS) % DAY_MS)
}

/** The weekday (0 is Sunday) a clock in `tz` shows at `instant`. */
export function localDay(instant: number, tz: string): number {
  return new Date(localDate(instant, tz)).getUTCDay()
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

/** A list of days a trigger may hold: 1 to 7 distinct whole numbers from 0 (Sunday) to 6. */
export function isDayList(days: unknown): days is number[] {
  return (
    Array.isArray(days) &&
    days.length > 0 &&
    days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
    new Set(days).size === days.length
  )
}

/**
 * An interval's days as stored: sorted and once each, and `undefined` for every day (absent, or all
 * seven), so an every-day interval stores nothing new. The input is assumed valid.
 */
export function intervalDays(days: readonly number[] | undefined): number[] | undefined {
  if (days === undefined) return undefined
  const sorted = [...new Set(days)].sort((a, b) => a - b)
  return sorted.length === ALL_DAYS.length ? undefined : sorted
}

/** A valid interval trigger as stored: its days through {@link intervalDays}, no key when none. */
export function storedInterval<
  T extends { kind: 'interval'; everyMinutes: number; days?: number[] }
>(t: T): T {
  const { days: raw, ...rest } = t
  const days = intervalDays(raw)
  return (days ? { ...rest, days } : rest) as T
}

/**
 * Whether an interval with `days` may run at `instant`: a run belongs to the local day it starts.
 * No days (or a hand-edited value that is not a list) is every day.
 */
export function onIntervalDay(days: unknown, instant: number, tz: string): boolean {
  return !Array.isArray(days) || days.includes(localDay(instant, tz))
}

/**
 * The first instant at or after `after` on one of `days`: `after` itself on a chosen day, otherwise
 * the local midnight that starts the next chosen day. `undefined` when no day is chosen.
 */
export function nextIntervalDayStart(
  days: readonly number[],
  after: number,
  tz: string
): number | undefined {
  if (days.includes(localDay(after, tz))) return after
  const today = localDate(after, tz)
  for (let day = 1; day <= 7; day++) {
    const date = today + day * DAY_MS
    if (days.includes(new Date(date).getUTCDay())) return instantOf(date, tz)
  }
  return undefined
}

/** The next instant of `trigger` strictly after `after`. */
export function nextTime(trigger: TimesTrigger, after: number, tz: string): number {
  const minutes = minutesOfDay(trigger)
  const today = localDate(after, tz)
  // Up to a week ahead, for a single weekday whose time has passed today.
  for (let day = 0; day <= 8; day++) {
    const hit = slotsOn(today + day * DAY_MS, trigger.days, minutes, tz).find((t) => t > after)
    if (hit !== undefined) return hit
  }
  throw new RangeError('No next time within a week')
}

/**
 * The most recent instant of `trigger` after `lastRunAt` and up to `now`, or null. Because it
 * only ever answers with a time after `lastRunAt`, a clock that jumps back repeats nothing.
 */
export function missedTime(
  trigger: TimesTrigger,
  lastRunAt: number,
  now: number,
  tz: string
): number | null {
  const minutes = minutesOfDay(trigger)
  const today = localDate(now, tz)
  // Up to a week back, for a single weekday whose time has not come today.
  for (let day = 0; day >= -8; day--) {
    const past = slotsOn(today + day * DAY_MS, trigger.days, minutes, tz).filter((t) => t <= now)
    const latest = past.at(-1)
    if (latest !== undefined) return latest > lastRunAt ? latest : null
  }
  return null
}

/**
 * Whether a missed time still runs. `next` is the instant of the trigger that follows `missed`.
 */
export function shouldCatchUp(
  missed: number | null,
  next: number,
  now: number,
  ifMissed: IfMissed
): boolean {
  if (missed === null || ifMissed !== 'run-once') return false
  return now - missed < LATE_LIMIT_MS || next > now
}
