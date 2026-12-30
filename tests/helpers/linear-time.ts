/**
 * Judges work on a text by how its time grows, not by how long it takes: a wall-clock limit
 * measures the machine. Four times the text costs about four times when the work is linear and
 * about sixteen times when it is quadratic.
 */
import { expect } from 'vitest'

const STEP = 4
/** Between linear (4) and quadratic (16). */
const LIMIT = 9
/**
 * Under this a timing is noise, and a ratio of it means nothing (`tests/perf/support/harness.ts`).
 * A small run under it counts as this long, so the large one then has `LIMIT * FLOOR_MS`.
 */
const FLOOR_MS = 8
/**
 * The small sizes. The first fails fast, the second sees a square that starts late. The large text
 * stops at 1 MiB: far past it, a match over one long run can fill the call stack.
 */
const SIZES = [16 << 10, 256 << 10]
const ROUNDS = 7
/** No more rounds after this long, so that quadratic work fails and does not hang. */
const BUDGET_MS = 10_000

/** What {@link expectLinear} reads besides the text. */
interface Reach {
  /** The small texts, each set against one four times as long. */
  sizes?: readonly number[]
  /** Only to catch a hang: the large text takes less than this on any machine. */
  ceilingMs?: number
}

/**
 * For work that has to hold on 5 MiB: the small sizes first, so that quadratic work fails before
 * it gets there, then 5 MiB against a quarter of it. Linear work measured 3.6 to 4.3 on the last.
 */
export const UP_TO_5_MB: Reach = { sizes: [...SIZES, (5 << 20) / STEP], ceilingMs: 10_000 }

function time(run: (text: string) => unknown, text: string): number {
  const started = performance.now()
  run(text)
  return performance.now() - started
}

/** Fails when `run` on the text `make` builds grows faster than the text. */
export function expectLinear(
  run: (text: string) => unknown,
  make: (size: number) => string,
  label: string,
  { sizes = SIZES, ceilingMs = Infinity }: Reach = {}
): void {
  for (const size of sizes) {
    const small = make(size)
    const large = make(STEP * size)
    let fast = Infinity
    let slow = Infinity
    const ratio = (): number => slow / Math.max(fast, FLOOR_MS)
    const started = performance.now()
    // The best of several runs, the two texts in turn, so that a slow moment hits both.
    for (let round = 1; round <= ROUNDS; round++) {
      fast = Math.min(fast, time(run, small))
      slow = Math.min(slow, time(run, large))
      if ((round >= 3 && ratio() < LIMIT) || performance.now() - started > BUDGET_MS) break
    }
    const measured = `${fast.toFixed(1)} ms, then ${slow.toFixed(1)} ms`
    expect(ratio(), `${label} at ${size}: ${measured}`).toBeLessThan(LIMIT)
    expect(slow, `${label} at ${size}: ${measured}`).toBeLessThan(ceilingMs)
  }
}
