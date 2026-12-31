/**
 * The first Antigravity listing after start (T545 E10, review of #653): nothing is remembered yet, so
 * it asks for the time of every bound conversation's folder, in batches (`runInBatches`). Boot work,
 * judged like Copilot's (`copilot-first-listing.perf.ts`): no busy run of 50 ms or more while it runs.
 * The 250 ms CPU budget is for a job that repeats (`main/antigravity-sessions-refresh`); here CPU and
 * fs calls are recorded in the report, not failed on.
 */
import { describe, expect, it } from 'vitest'
import { STALL_THRESHOLD_MS } from '../../src/main/monitor/stall-core'
import { listAntigravitySessions } from '../../src/main/providers/antigravity/session-store'
import {
  assembleCaseResult,
  measureOnce,
  REFERENCE_FACTOR,
  SMALL_FACTOR,
  type Measurement,
  type PerfCase,
  type SizeResult
} from './support/harness'
import { reportLine } from './support/run-cases'
import { buildScaleFixture, REFERENCE_SCALE, scaled } from './support/scale-fixture'

const ID = 'main/antigravity-first-listing'
const RUNS = 3
const DEADLINE_MS = 30_000

/** The report entry's case: never registered with the scale suite, only named in the report. */
const reportCase = { id: ID, thread: 'main' } as PerfCase

async function firstListings(factor: number): Promise<SizeResult> {
  const spec = factor === 1 ? REFERENCE_SCALE : scaled(REFERENCE_SCALE, factor)
  const f = await buildScaleFixture(spec, { antigravity: true })
  try {
    let best: Measurement | null = null
    for (let i = 0; i < RUNS; i++) {
      const m = await measureOnce(
        async () => {
          // No index handed in: a first listing every time.
          const { sessions } = await listAntigravitySessions(
            f.antigravityBrainRoot,
            f.antigravityOwned,
            { limit: 1_000 }
          )
          if (sessions.length === 0) throw new Error('the listing is empty')
        },
        DEADLINE_MS,
        { value: false }
      )
      if (!best || m.busyRunMs < best.busyRunMs) best = m
    }
    return { factor, spec, best: best as Measurement, reads: 0 }
  } finally {
    await f.cleanup()
  }
}

describe('the first Antigravity listing after start', () => {
  it('asks about every conversation with no busy run of 50 ms or more', async () => {
    const small = await firstListings(SMALL_FACTOR)
    const reference = await firstListings(REFERENCE_FACTOR)
    const result = assembleCaseResult(ID, small, reference)
    const found: string[] = []
    for (const s of [small, reference]) {
      if (!s.best.completed) found.push(`did not finish at ${s.factor}x scale`)
      if (s.best.busyRunMs >= STALL_THRESHOLD_MS)
        found.push(`a task of ${Math.round(s.best.busyRunMs)} ms at ${s.factor}x scale`)
    }
    reportLine(reportCase, result, found)
    expect(found).toEqual([])
  }, 120_000)
})
