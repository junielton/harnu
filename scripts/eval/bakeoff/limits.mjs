/**
 * Every bound the bake-off loop applies: the Limits table of
 * `docs/specs/2026-11-07-bakeoff-harness/spec.md`. No other module holds one of
 * these numbers.
 *
 * `HARNU_BAKEOFF_TIMEOUT_SCALE` (test-only, a positive float, default 1) multiplies
 * the time limits and no count. It is read at each access, so a test can set it
 * after this module is loaded.
 *
 * `HARNU_BAKEOFF_<NAME>_MS` (test-only, whole milliseconds) replaces one time limit, whatever the
 * scale: `CONTESTANT`, `OPERATOR`, `JUDGE`, `BUILDER`, `RUN`, `COMMAND` or `VALIDATION`. A test
 * that waits for one deadline shortens that one and leaves the others at their real length.
 */
const MINUTE = 60_000

function scale() {
  const parsed = Number.parseFloat(process.env.HARNU_BAKEOFF_TIMEOUT_SCALE ?? '')
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

/** The limit's own override, else scaled; never 0: a 0 timeout would mean no time at all. */
function timeMs(name, minutes) {
  const override = Number.parseInt(process.env[`HARNU_BAKEOFF_${name}_MS`] ?? '', 10)
  return override > 0 ? override : Math.max(1, Math.round(minutes * MINUTE * scale()))
}

export const limits = {
  operatorExchanges: 12,
  strayReplies: 3,
  retries: { noResult: 1, invalidJudgeReply: 1 },
  maxTurns: { contestant: 200, operator: 2, judge: 2, builder: 300 },
  invocationMs: {
    get contestant() {
      return timeMs('CONTESTANT', 45)
    },
    get operator() {
      return timeMs('OPERATOR', 5)
    },
    get judge() {
      return timeMs('JUDGE', 15)
    },
    get builder() {
      return timeMs('BUILDER', 90)
    }
  },
  get runMs() {
    return timeMs('RUN', 150)
  },
  get commandMs() {
    return timeMs('COMMAND', 15)
  },
  get validationMs() {
    return timeMs('VALIDATION', 5)
  }
}
