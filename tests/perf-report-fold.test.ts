import { describe, expect, it } from 'vitest'
import { compareClaude, foldRuns, median } from '../scripts/perf/fold-core.mjs'

type Size = {
  factor: number
  reads: number
  best: { busyRunMs: number; cpuMs: number; costMs: number; wallMs: number; fsCalls: number }
}

const size = (factor: number, costMs: number, fsCalls = 400, reads = 0): Size => ({
  factor,
  reads,
  best: { busyRunMs: costMs / 2, cpuMs: costMs, costMs, wallMs: costMs, fsCalls }
})

const line = (id: string, costMs: number, fsCalls = 400, reads = 0) => ({
  id,
  small: size(0.25, costMs / 4, fsCalls / 4, reads / 4),
  reference: size(1, costMs, fsCalls, reads),
  violations: [] as string[]
})

describe('median', () => {
  it('takes the middle of an odd count and the mean of the two middles of an even one', () => {
    expect(median([5, 1, 3])).toBe(3)
    expect(median([4, 1, 3, 2])).toBe(2.5)
  })
})

describe('foldRuns', () => {
  it('folds each case to the median of its runs, per size', () => {
    const folded = foldRuns([[line('a', 10)], [line('a', 30)], [line('a', 20)]])
    expect(folded).toHaveLength(1)
    expect(folded[0].id).toBe('a')
    expect(folded[0].reference.costMs).toBe(20)
    expect(folded[0].small.costMs).toBe(5)
    expect(folded[0].reference.fsCalls).toBe(400)
    expect(folded[0].runs).toBe(3)
  })

  it('throws COUNTERS_UNSTABLE when the exact counters differ between runs', () => {
    expect(() => foldRuns([[line('a', 10, 400)], [line('a', 10, 401)]])).toThrow(
      /COUNTERS_UNSTABLE/
    )
  })

  it('keeps every violation any run reported', () => {
    const bad = { ...line('a', 10), violations: ['a task of 60 ms at 1x scale'] }
    const folded = foldRuns([[line('a', 10)], [bad]])
    expect(folded[0].violations).toEqual(['a task of 60 ms at 1x scale'])
  })
})

describe('compareClaude', () => {
  const fold = (...lines: ReturnType<typeof line>[]) => foldRuns([lines])

  it('matches equal counters and a cost within 1.25x', () => {
    const [r] = compareClaude(fold(line('a', 40)), fold(line('a', 49)))
    expect(r.verdict).toBe('match')
  })

  it('matches a small cost within the 8 ms noise floor even past 1.25x', () => {
    const [r] = compareClaude(fold(line('a', 2)), fold(line('a', 9)))
    expect(r.verdict).toBe('match')
  })

  it('reports counter-differs for one more filesystem call, whatever the time', () => {
    const [r] = compareClaude(fold(line('a', 40, 400)), fold(line('a', 40, 404)))
    expect(r.verdict).toBe('counter-differs')
  })

  it('reports counter-differs for a different count of fleet-field reads', () => {
    const [r] = compareClaude(fold(line('a', 40, 400, 800)), fold(line('a', 40, 400, 804)))
    expect(r.verdict).toBe('counter-differs')
  })

  it('reports slower for 1.3x above the floor', () => {
    const [r] = compareClaude(fold(line('a', 40)), fold(line('a', 52)))
    expect(r.verdict).toBe('slower')
  })

  it('reports missing for a case present at one side only', () => {
    const out = compareClaude(fold(line('a', 40), line('b', 1)), fold(line('a', 40)))
    expect(out.find((r) => r.id === 'b')?.verdict).toBe('missing')
  })

  it('ignores cases that exist only in the newer run (they are new, not Claude regressions)', () => {
    const out = compareClaude(fold(line('a', 40)), fold(line('a', 40), line('main/copilot-x', 3)))
    expect(out.map((r) => r.id)).toEqual(['a'])
  })
})
