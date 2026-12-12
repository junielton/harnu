// Pure folding and comparison for the reference-fleet measurement (T545 D8, plan
// docs/plans/2026-12-11-T545-D8-measure-windows-flag.md, D-1 and D-2).
//
// The perf suite (T697) writes one JSON line per case and run when PERF_REPORT is set
// (tests/perf/support/run-cases.ts). `scripts/perf/reference-fleet.mjs` runs the suite several
// times at a pinned commit; this module folds those runs into one row per case and compares two
// folds. No I/O here, so the rules are unit tested (tests/perf-report-fold.test.ts).

/** The noise floor of the perf harness (tests/perf/support/harness.ts, NOISE_FLOOR_MS). */
export const NOISE_FLOOR_MS = 8
/** D-2: a Claude case may cost at most this much more than the baseline, above the floor. */
export const CLAUDE_COST_TOLERANCE = 1.25

/** The median of a non-empty list of numbers. */
export function median(values) {
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

const TIMED = ['busyRunMs', 'cpuMs', 'costMs', 'wallMs']

function foldSize(sizes, id, which) {
  const fs = new Set(sizes.map((s) => s.best.fsCalls))
  const reads = new Set(sizes.map((s) => s.reads))
  if (fs.size > 1 || reads.size > 1) {
    throw new Error(
      `COUNTERS_UNSTABLE: ${id} at ${which} size counted ${[...fs].join('/')} fs calls and ` +
        `${[...reads].join('/')} reads across runs; exact counters must not move between runs`
    )
  }
  const out = { factor: sizes[0].factor, fsCalls: sizes[0].best.fsCalls, reads: sizes[0].reads }
  for (const k of TIMED) out[k] = median(sizes.map((s) => s.best[k]))
  out.completed = sizes.every((s) => s.best.completed !== false)
  return out
}

/**
 * One row per case id over every run: the median of each timing per size, the exact counters
 * (which must be the same in every run), and the union of the violations any run reported.
 * `runs` is a list of runs, each a list of report lines.
 */
export function foldRuns(runs) {
  const byId = new Map()
  for (const run of runs) {
    for (const l of run) {
      const list = byId.get(l.id) ?? []
      list.push(l)
      byId.set(l.id, list)
    }
  }
  const out = []
  for (const [id, lines] of byId) {
    out.push({
      id,
      thread: lines[0].thread,
      runs: lines.length,
      small: foldSize(
        lines.map((l) => l.small),
        id,
        'small'
      ),
      reference: foldSize(
        lines.map((l) => l.reference),
        id,
        'reference'
      ),
      violations: [...new Set(lines.flatMap((l) => l.violations ?? []))]
    })
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

function countersEqual(a, b) {
  return (
    a.small.fsCalls === b.small.fsCalls &&
    a.reference.fsCalls === b.reference.fsCalls &&
    a.small.reads === b.small.reads &&
    a.reference.reads === b.reference.reads
  )
}

/**
 * D-2, for every case of the baseline: `match` when the exact counters are equal at both sizes and
 * the median reference cost is within max(1.25 x baseline, baseline + 8 ms); `counter-differs`
 * when a counter moved (whatever the time says); `slower` when only the cost is over; `missing`
 * when the newer fold has no such case. A case only the newer fold has is new work, not a Claude
 * regression, and is left out.
 */
export function compareClaude(base, next) {
  const nextById = new Map(next.map((c) => [c.id, c]))
  return base.map((b) => {
    const n = nextById.get(b.id)
    if (!n) return { id: b.id, verdict: 'missing', detail: 'no such case in the newer run' }
    const limit = Math.max(
      b.reference.costMs * CLAUDE_COST_TOLERANCE,
      b.reference.costMs + NOISE_FLOOR_MS
    )
    const detail =
      `cost ${b.reference.costMs.toFixed(1)} -> ${n.reference.costMs.toFixed(1)} ms ` +
      `(limit ${limit.toFixed(1)}), fs ${b.reference.fsCalls} -> ${n.reference.fsCalls}, ` +
      `reads ${b.reference.reads} -> ${n.reference.reads}`
    if (!countersEqual(b, n)) return { id: b.id, verdict: 'counter-differs', detail }
    if (n.reference.costMs > limit) return { id: b.id, verdict: 'slower', detail }
    return { id: b.id, verdict: 'match', detail }
  })
}
