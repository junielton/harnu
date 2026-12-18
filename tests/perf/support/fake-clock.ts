/**
 * A hand-driven clock for the PTY output path (spec 2026-12-09 typing path, S-1): the flusher takes
 * `now` / `setTimer` / `clearTimer` as deps, so a case runs seconds of terminal traffic with no real
 * waiting and the same result on every machine.
 */

export interface FakeClock {
  now(): number
  setTimer(fn: () => void, ms: number): number
  clearTimer(handle: unknown): void
  /** Run every timer due up to `now() + ms`, in time order, then move the clock there. */
  advance(ms: number): void
  /** How many timers are waiting. */
  pending(): number
}

export function createFakeClock(): FakeClock {
  let time = 0
  let nextId = 0
  const timers = new Map<number, { at: number; fn: () => void }>()

  /** The due timer to run next: earliest first, and the one armed first among equals. */
  function nextDue(limit: number): { id: number; at: number; fn: () => void } | undefined {
    let found: { id: number; at: number; fn: () => void } | undefined
    for (const [id, t] of timers) {
      if (t.at <= limit && (!found || t.at < found.at)) found = { id, ...t }
    }
    return found
  }

  return {
    now: () => time,
    setTimer(fn, ms) {
      nextId++
      timers.set(nextId, { at: time + ms, fn })
      return nextId
    },
    clearTimer(handle) {
      timers.delete(handle as number)
    },
    advance(ms) {
      const limit = time + ms
      for (let due = nextDue(limit); due; due = nextDue(limit)) {
        timers.delete(due.id)
        time = due.at
        due.fn()
      }
      time = limit
    },
    pending: () => timers.size
  }
}
