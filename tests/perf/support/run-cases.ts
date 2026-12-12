/**
 * Registers one vitest `it` per perf case with the suite's reporting contract (T697): a case listed in
 * `KNOWN_OFFENDERS` reports instead of failing and fails the moment it stops violating; `PERF_STRICT=1`
 * ignores the list. Shared by the runners that cannot live in `scale.perf.ts` (they need a `window`, a
 * Pinia store or a jsdom environment of their own).
 */

import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { describeResult, measureCase, violations, type CaseResult, type PerfCase } from './harness'
import { KNOWN_OFFENDERS, isStrict } from './known-offenders'

/**
 * T545 D8: with `PERF_REPORT=<file>`, each measured case is appended to that file as one JSON line
 * (`scripts/perf/reference-fleet.mjs` folds them). Unset, nothing is written and nothing changes.
 */
export function reportLine(c: PerfCase, result: CaseResult, found: string[]): void {
  const file = process.env.PERF_REPORT
  if (!file) return
  const line = { ...result, thread: c.thread, violations: found }
  appendFileSync(file, JSON.stringify(line) + '\n')
}

export function registerCases(title: string, cases: PerfCase[]): void {
  describe(title, () => {
    for (const c of cases) {
      it(`${c.id}: ${c.describes}`, { timeout: 120_000 }, async () => {
        const result = await measureCase(c)
        const found = violations(result, c.readsBudget)
        reportLine(c, result, found)
        const owner = KNOWN_OFFENDERS[c.id]
        const detail = `${describeResult(result)}\n  ${found.join('\n  ') || 'within budget'}`
        if (owner && !isStrict()) {
          if (found.length === 0) {
            throw new Error(
              `${c.id} is within budget now: delete it from KNOWN_OFFENDERS (${owner} fixed it).\n${detail}`
            )
          }
          console.warn(`[perf] known offender (${owner}), not failing:\n${detail}`)
          return
        }
        console.info(`[perf] ${detail}`)
        expect(found, detail).toEqual([])
      })
    }
  })
}
