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

const MAX_TIMES = 12
const LATE_LIMIT_MS = 12 * 3_600_000
const DAY_MS = 86_400_000
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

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

/** The instant at which a clock in `tz` shows `wall`. */
function instantOf(wall: number, tz: string): number {
  return wall - (wallClock(wall, tz) - wall)
}

/** The trigger's instants on one local date (`date` is that date's midnight, written as UTC). */
function slotsOn(date: number, days: number[], minutes: number[], tz: string): number[] {
  if (!days.includes(new Date(date).getUTCDay())) return []
  return minutes.map((m) => instantOf(date + m * 60_000, tz))
}

function localDate(instant: number, tz: string): number {
  const wall = wallClock(instant, tz)
  return wall - (((wall % DAY_MS) + DAY_MS) % DAY_MS)
}

/** The next instant of `trigger` strictly after `after`. */
export function nextTime(trigger: TimesTrigger, after: number, tz: string): number {
  const minutes = minutesOfDay(trigger)
  const today = localDate(after, tz)
  // From yesterday, whose last time can land today, to a week ahead for a single weekday.
  for (let day = -1; day <= 8; day++) {
    const hit = slotsOn(today + day * DAY_MS, trigger.days, minutes, tz).find((t) => t > after)
    if (hit !== undefined) return hit
  }
  throw new RangeError('No next time within a week')
}

/** The most recent instant of `trigger` after `lastRunAt` and up to `now`, or null. */
export function missedTime(
  trigger: TimesTrigger,
  lastRunAt: number,
  now: number,
  tz: string
): number | null {
  const minutes = minutesOfDay(trigger)
  const today = localDate(now, tz)
  // From tomorrow, for a clock that went back over midnight, to a week back.
  for (let day = 1; day >= -8; day--) {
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
