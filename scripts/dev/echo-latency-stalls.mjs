/**
 * Where a key falls against main's stalls, and what the busy run is judged on (spec 2026-12-09
 * typing path, S-4b, AC-22). Pure, so a test can pin it.
 *
 * The live run has two clocks. The page's marks are milliseconds from its own `performance.timeOrigin`;
 * main records each stall with `Date.now()`. Both are put on the epoch before they are compared, and
 * a latency stays a difference on the page's clock.
 */

/** Nearest-rank percentile of an ascending list. */
export const percentile = (sorted, p) =>
  sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]

/**
 * Each mark (ms from the page's origin) with its epoch time, and whether a stall held it. A stall is
 * half open: the key sent in its first millisecond is inside, the one sent in its last is out.
 */
export function placeKeys({ timeOrigin, marks, stalls }) {
  return marks.map((mark) => {
    const at = timeOrigin + mark
    return { at, inStall: stalls.some((s) => at >= s.start && at < s.end) }
  })
}

/** Keys that must be sent inside a stall for the busy run to say anything. */
export const MIN_STALLED_KEYS = 60

/** The most the busy run's p95 may exceed the quiet run's (ms). */
export const MAX_DELTA_MS = 20

/**
 * `gaps` and `inStall` are the busy run's, one entry per key; `quiet` is every gap of the quiet run.
 * The delta compares the p95 of the keys sent inside a stall with the p95 of the quiet run.
 */
export function busyRunDelta({ gaps, inStall, quiet }) {
  const stalledGaps = gaps.filter((_, i) => inStall[i]).sort((a, b) => a - b)
  const quietSorted = [...quiet].sort((a, b) => a - b)
  const stalledP95 = stalledGaps.length ? percentile(stalledGaps, 95) : NaN
  const quietP95 = percentile(quietSorted, 95)
  return {
    stalled: stalledGaps.length,
    stalledP95,
    quietP95,
    delta: stalledP95 - quietP95,
    enough: stalledGaps.length >= MIN_STALLED_KEYS
  }
}
