/**
 * Where a key falls against main's stalls (spec 2026-12-09 typing path, S-4b, AC-22). The live run
 * has two clocks: the page's marks count from its own `performance.timeOrigin`, main records each
 * stall with `Date.now()`. A key is inside a stall only when both are put on the epoch first.
 */
import { describe, expect, it } from 'vitest'
import {
  busyRunDelta,
  percentile,
  placeKeys
} from '../scripts/dev/echo-latency-stalls.mjs'

describe('placing keys in main stalls', () => {
  // The page started 5 s before main read the clock for its first stall: the two origins differ.
  const timeOrigin = 1_765_000_000_000
  const stalls = [
    { start: timeOrigin + 1_000, end: timeOrigin + 1_500 },
    { start: timeOrigin + 2_000, end: timeOrigin + 2_500 }
  ]

  it('keys are placed in stalls across two time origins', () => {
    // Marks are milliseconds from the page's origin, as `performance.getEntriesByType('mark')` has them.
    const placed = placeKeys({
      timeOrigin,
      marks: [999.9, 1_000, 1_250.4, 1_499.9, 1_500, 2_000.1, 2_600],
      stalls
    })
    // A stall is half open: its first millisecond is in, its last is out.
    expect(placed.map((p) => p.inStall)).toEqual([false, true, true, true, false, true, false])
    // Each key keeps its own epoch time.
    expect(placed[2].at).toBe(timeOrigin + 1_250.4)

    // Read on the page's own clock alone, no key would be in a stall (the stalls are epoch times).
    const raw = placeKeys({ timeOrigin: 0, marks: [1_000, 1_250, 2_000], stalls })
    expect(raw.some((p) => p.inStall)).toBe(false)
    // And a different origin moves every key: the same marks, 600 ms later, miss the first stall.
    const later = placeKeys({ timeOrigin: timeOrigin + 600, marks: [1_000, 1_250], stalls })
    expect(later.map((p) => p.inStall)).toEqual([false, false])
  })

  it('the stall p95 is measured over the keys inside a stall only', () => {
    // 100 keys: the first 60 are inside a stall and slow, the other 40 are not and fast.
    const gaps = [...Array(60).fill(40), ...Array(40).fill(18)]
    const inStall = [...Array(60).fill(true), ...Array(40).fill(false)]
    const quiet = Array(100).fill(19)
    const delta = busyRunDelta({ gaps, inStall, quiet })
    expect(delta.stalled).toBe(60)
    expect(delta.stalledP95).toBe(40)
    expect(delta.quietP95).toBe(19)
    expect(delta.delta).toBe(21)
    expect(delta.enough).toBe(true)
    expect(busyRunDelta({ gaps: [30, 30], inStall: [true, false], quiet: [20, 20] }).enough).toBe(
      false
    )
  })

  it('percentile is nearest rank', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5)
    expect(percentile([7], 95)).toBe(7)
  })
})
