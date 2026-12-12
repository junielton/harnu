/**
 * The first Copilot listing after start (T545 D8, review of #562): the index has nothing to compare
 * against, so it reads the whole store once, in bounded batches with a pause between them
 * (`runInBatches`). That is boot work, judged the way the contract judges boot (P1,
 * `cold-boot.perf.ts`): no busy run of 50 ms or more on the main thread while it runs. The
 * 250 ms CPU budget is for a job that repeats (`main/adapter-sessions-refresh` holds the 30 s tick to
 * it); this file records the first listing's CPU and fs calls in the report instead of failing on
 * them, so the cost is measured, published and comparable from run to run.
 *
 * Each run lists the store through a path the index has never seen (a fresh symlink to the same
 * folder), so every run is a real first listing over the real files.
 */
import { symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { STALL_THRESHOLD_MS } from '../../src/main/monitor/stall-core'
import { listCopilotSessions } from '../../src/main/providers/copilot/session-store'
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

const ID = 'main/copilot-first-listing'
const RUNS = 3
/** One run reads the whole store: allow it far longer than a tick, it is judged by its busy runs. */
const DEADLINE_MS = 30_000

/** The report entry's case: never registered with the scale suite, only named in the report. */
const reportCase = { id: ID, thread: 'main' } as PerfCase

let fresh = 0

async function firstListings(factor: number): Promise<SizeResult> {
  const spec = factor === 1 ? REFERENCE_SCALE : scaled(REFERENCE_SCALE, factor)
  const f = await buildScaleFixture(spec, { copilot: true })
  try {
    let best: Measurement | null = null
    for (let i = 0; i < RUNS; i++) {
      const root = join(f.copilotHome, `first-${++fresh}`)
      await symlink(f.copilotStateRoot, root)
      const m = await measureOnce(
        async () => {
          await listCopilotSessions(root, { limit: 1_000 })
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

describe('the first Copilot listing after start', () => {
  it('reads the whole store with no busy run of 50 ms or more', async () => {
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
    console.log(
      `[${ID}] ` +
        [small, reference]
          .map(
            (s) =>
              `${s.factor}x: busy ${s.best.busyRunMs.toFixed(1)} ms · cpu ${Math.round(s.best.cpuMs)} ms · wall ${Math.round(s.best.wallMs)} ms · fs ${s.best.fsCalls}`
          )
          .join(' | ')
    )
    expect(found).toEqual([])
  }, 300_000)
})
