/**
 * `compare <baseline> <candidate>`: the acceptance verdict for two rounds of one split, for
 * `harnu-spec` only. "The acceptance rule" and "Freshness" in
 * `docs/specs/2026-11-07-bakeoff-harness/spec.md` are the contract, with its 2026-12-02 amendment:
 * a candidate round that declared a goal when it started is accepted on that goal and no regression.
 *
 * On a holdout comparison nothing printed names a problem: aggregates and counters only. A
 * refusal (exit 2) writes nothing.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { privateRoundDir, repoRoundDir } from './paths.mjs'

const HARNU_SPEC = 'harnu-spec'
const FLOOR_POINTS = 2
/**
 * The two judge counts are means over problems, repeats and judges (6 × 2 × 3 on dev), so one judge
 * counting one item differently moves them by about 0.03, not 1. A floor of 1 would let a skill
 * with 2.6 times the baseline's contradictions (mean 0.61, spread 0.44) pass; 0.5 stays just above
 * the measured spread.
 */
const FLOOR_ITEMS = 0.5
/** What a declared goal must not make worse. `higher`: the measure is better when it rises. */
const NO_REGRESSION = [
  { key: 'hiddenPassRate', higher: true, floor: FLOOR_POINTS },
  { key: 'coverage', higher: true, floor: FLOOR_POINTS },
  { key: 'contradictions', higher: false, floor: FLOOR_ITEMS },
  { key: 'decisionsLeft', higher: false, floor: FLOOR_ITEMS }
]
/** The goal named `tokens`; it has no floor of its own, only the two rounds' spreads. */
const TOKENS = { key: 'tokensTotal', higher: false, floor: 0 }
const GOAL_KINDS = new Set(['tokens', 'record'])
/** Pass rates are doubles: a gain of exactly the tolerance can land a hair to either side of it. */
const EPSILON_POINTS = 1e-9
const MAX_ACCEPTED_USES = 3
const COMPARED_MODELS = ['contestant', 'operator', 'judge']

const coded = (code, message) => ({ code, message })
const isCoded = (value) => typeof value === 'object' && value !== null && 'code' in value
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length
const fixed2 = (value) => value.toFixed(2)

function readJsonOrNull(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  const aside = `${path}.tmp-${randomUUID()}`
  writeFileSync(aside, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(aside, path)
}

/** The first field the rule compares on which the rounds differ, or null. */
function firstDifference(base, cand) {
  for (const model of COMPARED_MODELS) {
    if (base.models[model] !== cand.models[model]) return `models.${model}`
  }
  if (base.judges !== cand.judges) return 'judges'
  if (base.repeats !== cand.repeats) return 'repeats'
  const contestants = [...new Set([...Object.keys(base.pins), ...Object.keys(cand.pins)])].sort()
  for (const id of contestants) {
    if (id !== HARNU_SPEC && base.pins[id] !== cand.pins[id]) return `pins.${id}`
  }
  return null
}

const MEASURE_KEYS = ['hiddenPassRate', ...NO_REGRESSION.slice(1).map((m) => m.key), TOKENS.key]

/** One problem: its hidden pass rate on top, every compared measure under `measures`. */
function problemOf(id, hash, pick) {
  const measures = Object.fromEntries(
    MEASURE_KEYS.map((key) => {
      const found = pick(key)
      return [key, { mean: found?.mean ?? null, spread: found?.spread ?? null }]
    })
  )
  return { id, hash, ...measures.hiddenPassRate, measures }
}

/** Per problem: real id, content hash, and `harnu-spec`'s unrounded means and spreads. */
function devProblems(roundDir, round) {
  const report = readJsonOrNull(join(roundDir, 'report.json'))
  if (report === null) return coded('REPORT_MISSING', `Round ${round.roundId} has no report.json.`)
  const rowsOf = (key) =>
    new Map(
      (report.measures[key]?.rows ?? [])
        .filter((row) => row.contestant === HARNU_SPEC)
        .map((row) => [row.problem, row])
    )
  const rows = Object.fromEntries(MEASURE_KEYS.map((key) => [key, rowsOf(key)]))
  return round.problems.map((problem) =>
    problemOf(problem.id, problem.contentHash, (key) => rows[key].get(problem.id))
  )
}

function holdoutProblems(roots, round) {
  const state = readJsonOrNull(join(privateRoundDir(roots, round.roundId), 'problems.json'))
  if (state === null) {
    return coded('ROUND_NOT_FOUND', `Round ${round.roundId} has no state in this holdout clone.`)
  }
  return state.problems.map((problem) => {
    const measures = problem.contestants[HARNU_SPEC]?.measures
    return problemOf(problem.id, problem.contentHash, (key) => measures?.[key])
  })
}

function problemsOf(roundDir, round, roots) {
  const problems =
    round.split === 'holdout' ? holdoutProblems(roots, round) : devProblems(roundDir, round)
  if (isCoded(problems)) return problems
  return problems.every((p) => p.mean === null)
    ? coded('REPORT_MISSING', `Round ${round.roundId} has no scores; run report first.`)
    : problems
}

/**
 * The problems of both rounds with the same real id and the same hash. Without a goal, also a
 * score in each; with one, every such problem counts, so a missing score cannot narrow the set.
 */
function sharedPairs(baseProblems, candProblems, scoredOnly) {
  const candidates = new Map(candProblems.map((p) => [p.id, p]))
  const pairs = []
  for (const base of baseProblems) {
    const cand = candidates.get(base.id)
    const scored = base.mean !== null && cand?.mean !== null
    if (cand && cand.hash === base.hash && (scored || !scoredOnly)) pairs.push({ base, cand })
  }
  return pairs
}

/**
 * One measure over every shared problem. A problem without it in either round makes it worse: a
 * mean over fewer problems than the others could hide a regression. `change` is signed so that a
 * positive value is better; the measure is worse when it falls below minus its tolerance.
 */
function measureOf(pairs, { key, higher, floor }) {
  const missing = pairs.filter(
    ({ base, cand }) => base.measures[key].mean === null || cand.measures[key].mean === null
  ).length
  if (missing > 0) return { key, missing, n: pairs.length, ok: false }
  const scored = pairs
  const side = (pick) => ({
    mean: mean(scored.map((pair) => pick(pair).measures[key].mean)),
    spread: mean(scored.map((pair) => pick(pair).measures[key].spread))
  })
  const baseline = side((pair) => pair.base)
  const candidate = side((pair) => pair.cand)
  const diff = mean(
    scored.map(({ base, cand }) => cand.measures[key].mean - base.measures[key].mean)
  )
  const change = higher ? diff : -diff
  const tolerance = Math.max(baseline.spread, candidate.spread, floor)
  return {
    key,
    missing: 0,
    n: pairs.length,
    baseline: baseline.mean,
    candidate: candidate.mean,
    tolerance,
    change,
    ok: change >= -tolerance - EPSILON_POINTS
  }
}

/**
 * The declared-goal rule: no regression, then the goal. On the holdout a `tokens` goal joins the
 * no-regression list, and nothing is met: the dev comparison already met it.
 */
function goalVerdict(pairs, goal, isHoldout) {
  const holdsTokens = isHoldout && goal.kind === 'tokens'
  const measures = [...NO_REGRESSION, ...(holdsTokens ? [TOKENS] : [])].map((m) =>
    measureOf(pairs, m)
  )
  let goalResult = { ...goal, met: null }
  if (goal.kind === 'tokens' && !isHoldout) {
    const tokens = measureOf(pairs, TOKENS)
    const met = tokens.missing === 0 && tokens.change > tokens.tolerance + EPSILON_POINTS
    goalResult = { ...goal, met, measure: tokens }
  }
  const accepted = measures.every((m) => m.ok) && goalResult.met !== false
  return { verdict: accepted ? 'accepted' : 'rejected', measures, goal: goalResult }
}

const incomplete = (fields) => ({
  ...fields,
  verdict: 'incomplete',
  gain: null,
  spread: null,
  shared: []
})

/**
 * @param {string} baselineRoundId
 * @param {string} candidateRoundId
 * @param {{ roots: object }} ctx
 * @returns {{ verdict: string, gain: number | null, spread: number | null, shared: string[],
 *   split: string, baselineSkillSha: string, candidateSkillSha: string, baseline: object | null,
 *   candidate: object | null } | { code: string, message: string }} `shared` holds content hashes,
 *   never a problem id
 */
export function compareRounds(baselineRoundId, candidateRoundId, ctx) {
  const { roots } = ctx
  const baseDir = repoRoundDir(roots, baselineRoundId)
  const candDir = repoRoundDir(roots, candidateRoundId)
  const base = readJsonOrNull(join(baseDir, 'round.json'))
  const cand = readJsonOrNull(join(candDir, 'round.json'))
  if (base === null) return coded('ROUND_NOT_FOUND', `No round ${baselineRoundId}.`)
  if (cand === null) return coded('ROUND_NOT_FOUND', `No round ${candidateRoundId}.`)

  if (base.split !== cand.split) return coded('ROUNDS_DIFFER', 'The rounds differ on split.')
  const goal = cand.goal ?? null
  if (goal !== null && !GOAL_KINDS.has(goal.kind)) {
    return coded('BAD_GOAL', `Round ${candidateRoundId} declares an unknown goal.`)
  }

  const fields = {
    split: base.split,
    baselineSkillSha: base.pins[HARNU_SPEC],
    candidateSkillSha: cand.pins[HARNU_SPEC],
    declaredGoal: goal,
    baseline: null,
    candidate: null
  }
  if (base.dryRun || cand.dryRun || base.status !== 'done' || cand.status !== 'done') {
    return incomplete(fields)
  }

  const differs = firstDifference(base, cand)
  if (differs !== null) return coded('ROUNDS_DIFFER', `The rounds differ on ${differs}.`)

  const isHoldout = base.split === 'holdout'
  if (isHoldout && roots.holdout === null) {
    return coded('HOLDOUT_UNSET', 'A holdout comparison needs HARNU_BAKEOFF_HOLDOUT.')
  }

  const baseProblems = problemsOf(baseDir, base, roots)
  if (isCoded(baseProblems)) return baseProblems
  const candProblems = problemsOf(candDir, cand, roots)
  if (isCoded(candProblems)) return candProblems
  const pairs = sharedPairs(baseProblems, candProblems, goal === null)
  if (pairs.length === 0) {
    return coded('NO_SHARED_PROBLEMS', 'The rounds share no problem with the same content.')
  }
  const shared = pairs.map((pair) => pair.base.hash).sort()
  if (goal !== null) {
    return { ...fields, gain: null, spread: null, shared, ...goalVerdict(pairs, goal, isHoldout) }
  }

  const summaryOf = (pick) => ({
    mean: mean(pairs.map((pair) => pick(pair).mean)),
    spread: mean(pairs.map((pair) => pick(pair).spread)),
    n: pairs.length
  })
  const baseline = summaryOf((pair) => pair.base)
  const candidate = summaryOf((pair) => pair.cand)
  const gain = mean(pairs.map(({ base: b, cand: c }) => c.mean - b.mean))
  const spread = Math.max(baseline.spread, candidate.spread, FLOOR_POINTS)
  const accepted = isHoldout ? gain >= -spread - EPSILON_POINTS : gain > spread + EPSILON_POINTS
  return {
    ...fields,
    baseline,
    candidate,
    verdict: accepted ? 'accepted' : 'rejected',
    gain,
    spread,
    shared
  }
}

/** Counts an accepted holdout pair once and warns when a problem has been used too often. */
function recordHoldoutUse(pair, shared, ctx) {
  const file = join(ctx.roots.holdout, '.rounds', 'usage.json')
  const usage = readJsonOrNull(file) ?? { counts: {}, pairs: [] }
  if (!usage.pairs.includes(pair)) {
    for (const hash of shared) usage.counts[hash] = (usage.counts[hash] ?? 0) + 1
    usage.pairs.push(pair)
    writeJsonAtomic(file, usage)
  }
  const overused = shared.filter((hash) => usage.counts[hash] > MAX_ACCEPTED_USES).length
  if (overused > 0) {
    const noun = overused === 1 ? 'problem' : 'problems'
    ctx.stdout.write(
      `warning: ${overused} holdout ${noun} used in more than ${MAX_ACCEPTED_USES} accepted comparisons; author a fresh one.\n`
    )
  }
}

/** Aggregates only, so a holdout comparison prints nothing that names a problem. */
const missingOn = (m) => `missing on ${m.missing} of ${m.n} problems`

function measureLine(m) {
  if (m.missing > 0) return `${m.key}: ${missingOn(m)}, worse\n`
  const values = `baseline ${fixed2(m.baseline)} candidate ${fixed2(m.candidate)}`
  return `${m.key}: ${values} tolerance ${fixed2(m.tolerance)} ${m.ok ? 'ok' : 'worse'}\n`
}

function goalLines(goal) {
  if (goal.kind === 'record') {
    return [
      `goal record: ${goal.evidence}\n`,
      'The recorded evidence must be settled by a blind verifier before the change is accepted.\n'
    ]
  }
  const tokens = goal.measure
  if (tokens === undefined)
    return ['goal tokens: on the holdout, tokensTotal above must not rise\n']
  if (tokens.missing > 0) return [`goal tokens: ${missingOn(tokens)}, missed\n`]
  const values = `baseline ${fixed2(tokens.baseline)} candidate ${fixed2(tokens.candidate)}`
  const met = goal.met ? 'met' : 'missed'
  return [`goal tokens: ${values} tolerance ${fixed2(tokens.tolerance)} ${met}\n`]
}

function printResult(result, ctx) {
  const { stdout } = ctx
  stdout.write(`split: ${result.split}\n`)
  if (result.verdict !== 'incomplete' && result.goal !== undefined) {
    for (const m of result.measures) stdout.write(measureLine(m))
    for (const line of goalLines(result.goal)) stdout.write(line)
  } else if (result.verdict !== 'incomplete') {
    const line = (name, side) =>
      `${HARNU_SPEC} ${name}: mean ${fixed2(side.mean)} spread ${fixed2(side.spread)} n ${side.n}\n`
    stdout.write(line('baseline', result.baseline))
    stdout.write(line('candidate', result.candidate))
    const noun = result.split === 'holdout' ? 'delta' : 'gain'
    stdout.write(`${noun} ${fixed2(result.gain)}, tolerance ${fixed2(result.spread)}\n`)
  }
  stdout.write(`verdict: ${result.verdict}\n`)
}

/**
 * @param {{ positional: string[] }} args
 * @param {object} ctx
 * @returns {number | { code: string, message: string }}
 */
export function compareCommand(args, ctx) {
  const [baseline, candidate] = args.positional
  if (!baseline || !candidate) return coded('USAGE', 'compare needs two round ids.')
  if (args.goal !== undefined) {
    return coded(
      'GOAL_FIXED',
      'compare reads the goal the candidate round declared; it takes no --goal.'
    )
  }

  const result = compareRounds(baseline, candidate, ctx)
  if (isCoded(result)) return result

  writeJsonAtomic(join(repoRoundDir(ctx.roots, candidate), 'compare.json'), {
    split: result.split,
    verdict: result.verdict,
    baseline,
    candidate,
    baselineSkillSha: result.baselineSkillSha,
    candidateSkillSha: result.candidateSkillSha,
    ...(result.declaredGoal === null ? {} : { goal: result.declaredGoal })
  })
  printResult(result, ctx)
  if (result.split === 'holdout' && result.verdict === 'accepted') {
    recordHoldoutUse(`${baseline}:${candidate}`, result.shared, ctx)
  }
  return result.verdict === 'accepted' ? 0 : 1
}
