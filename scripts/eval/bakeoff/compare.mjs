/**
 * `compare <baseline> <candidate>`: the acceptance verdict for two rounds of one split, for
 * `harnu-spec` only. "The acceptance rule" and "Freshness" in
 * `docs/specs/2026-11-07-bakeoff-harness/spec.md` are the contract, with its 2026-12-02 amendment:
 * a candidate round that declared a goal when it started is accepted on that goal and no regression.
 * A `control` goal (2026-12-09 amendments) is judged against a contestant of the same round: cost or tokens
 * as a ratio to its mean, a floor on every run's pass rate, and each no-regression measure as the
 * gap to that contestant, so a judge that drifted between the two rounds cancels out.
 *
 * On a holdout comparison nothing printed names a problem: aggregates and counters only. A
 * refusal (exit 2) writes nothing.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { privateRoundDir, repoRoundDir, unitsRoot } from './paths.mjs'
import { missingCostUsage } from './prices.mjs'
import { methodCost } from './usage-rollup.mjs'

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
const COST = 'costUsd'
const ratioKey = (goal) => (goal.metric === 'cost' ? COST : TOKENS.key)
const GOAL_KINDS = new Set(['tokens', 'record', 'control'])
/** Pass rates are doubles: a gain of exactly the tolerance can land a hair to either side of it. */
const EPSILON_POINTS = 1e-9
const MAX_ACCEPTED_USES = 3
/** A relative slack for the ratio: a mean can land a hair above the limit it equals. */
const EPSILON_RATIO = 1e-9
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

const MEASURE_KEYS = [
  'hiddenPassRate',
  ...NO_REGRESSION.slice(1).map((m) => m.key),
  TOKENS.key,
  COST
]

function completeCost(row, repeats) {
  const isCost = (value) => Number.isFinite(value) && value >= 0
  return isCost(row?.mean) &&
    Array.isArray(row.values) &&
    row.values.length === repeats &&
    row.values.every(isCost)
    ? row.mean
    : null
}

/**
 * One problem: its hidden pass rate on top, every compared measure under `measures`, the
 * candidate's own per-run pass rates under `runs`, and the control contestant's means under
 * `control` (null where the round has none).
 */
function problemOf(id, hash, pick, pickControl, repeats) {
  const measures = Object.fromEntries(
    MEASURE_KEYS.map((key) => {
      const found = pick(key)
      const mean = key === COST ? completeCost(found, repeats) : (found?.mean ?? null)
      return [key, { mean, spread: found?.spread ?? null }]
    })
  )
  const control = Object.fromEntries(
    MEASURE_KEYS.map((key) => {
      const found = pickControl(key)
      return [key, { mean: key === COST ? completeCost(found, repeats) : (found?.mean ?? null) }]
    })
  )
  const runs = pick('hiddenPassRate')?.values
  return {
    id,
    hash,
    ...measures.hiddenPassRate,
    measures,
    control,
    runs: Array.isArray(runs) && runs.length > 0 ? runs : null
  }
}

/** Per problem: real id, content hash, and `harnu-spec`'s unrounded means and spreads. */
function devProblems(roundDir, round, controlId) {
  const report = readJsonOrNull(join(roundDir, 'report.json'))
  if (report === null) return coded('REPORT_MISSING', `Round ${round.roundId} has no report.json.`)
  const rowsOf = (key, contestant) =>
    new Map(
      (report.measures[key]?.rows ?? [])
        .filter((row) => row.contestant === contestant)
        .map((row) => [row.problem, row])
    )
  const rows = Object.fromEntries(MEASURE_KEYS.map((key) => [key, rowsOf(key, HARNU_SPEC)]))
  const controlRows = Object.fromEntries(MEASURE_KEYS.map((key) => [key, rowsOf(key, controlId)]))
  return round.problems.map((problem) =>
    problemOf(
      problem.id,
      problem.contentHash,
      (key) => rows[key].get(problem.id),
      (key) => controlRows[key].get(problem.id),
      round.repeats
    )
  )
}

function holdoutProblems(roots, round, controlId) {
  const state = readJsonOrNull(join(privateRoundDir(roots, round.roundId), 'problems.json'))
  if (state === null) {
    return coded('ROUND_NOT_FOUND', `Round ${round.roundId} has no state in this holdout clone.`)
  }
  return state.problems.map((problem) => {
    const measures = problem.contestants[HARNU_SPEC]?.measures
    const control = controlId === null ? undefined : problem.contestants[controlId]?.measures
    return problemOf(
      problem.id,
      problem.contentHash,
      (key) => measures?.[key],
      (key) => control?.[key],
      round.repeats
    )
  })
}

function problemsOf(roundDir, round, roots, controlId) {
  const problems =
    round.split === 'holdout'
      ? holdoutProblems(roots, round, controlId)
      : devProblems(roundDir, round, controlId)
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

/** A problem's value of a measure: its own, or its gap to the control when `against` is set. */
function valueOf(problem, key, against) {
  const own = problem.measures[key].mean
  if (own === null || !against) return own
  const control = problem.control[key].mean
  return control === null ? null : own - control
}

/**
 * One measure over every shared problem. A problem without it in either round makes it worse: a
 * mean over fewer problems than the others could hide a regression. `change` is signed so that a
 * positive value is better; the measure is worse when it falls below minus its tolerance. With
 * `against` (a control goal) the value of a problem is the candidate's gap to that contestant in
 * the same round, so a judge that drifted between the rounds moves both and cancels.
 */
function measureOf(pairs, { key, higher, floor }, against = null) {
  const gapped = against !== null
  const missing = pairs.filter(
    ({ base, cand }) => valueOf(base, key, gapped) === null || valueOf(cand, key, gapped) === null
  ).length
  const named = gapped ? { against } : {}
  if (missing > 0) return { key, ...named, missing, n: pairs.length, ok: false }
  const scored = pairs
  const side = (pick) => ({
    mean: mean(scored.map((pair) => valueOf(pick(pair), key, gapped))),
    spread: mean(scored.map((pair) => pick(pair).measures[key].spread))
  })
  const baseline = side((pair) => pair.base)
  const candidate = side((pair) => pair.cand)
  const diff = candidate.mean - baseline.mean
  const change = higher ? diff : -diff
  const tolerance = Math.max(baseline.spread, candidate.spread, floor)
  return {
    key,
    ...named,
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
 * The candidate's mean at most `ratio` times the
 * control's, both in the candidate round. No control mean above 0 cannot be a ratio, so it misses.
 */
function ratioOf(pairs, goal) {
  const key = ratioKey(goal)
  const missing = pairs.filter(
    ({ cand }) => cand.measures[key].mean === null || cand.control[key].mean === null
  ).length
  const base = { key, kind: 'ratio', control: goal.control, limit: goal.ratio, n: pairs.length }
  if (missing > 0) return { ...base, missing, ok: false }
  const candidate = mean(pairs.map(({ cand }) => cand.measures[key].mean))
  const control = mean(pairs.map(({ cand }) => cand.control[key].mean))
  const ratio = control > 0 ? candidate / control : null
  const ok = ratio !== null && candidate <= goal.ratio * control * (1 + EPSILON_RATIO)
  return { ...base, missing: 0, candidate, controlMean: control, ratio, ok }
}

/** Recover missing cost means for the candidate round's shared problems without rewriting reports. */
function fillCostMeans(pairs, root, repeats, controlId) {
  for (const { cand } of pairs) {
    for (const [id, measure] of [
      [HARNU_SPEC, cand.measures[COST]],
      [controlId, cand.control[COST]]
    ]) {
      if (measure.mean !== null) continue
      const costs = []
      for (let repeat = 1; repeat <= repeats; repeat++) {
        const cost = methodCost(join(root, cand.id, id, `r${repeat}`))
        if (isCoded(cost)) return cost
        if (!Number.isFinite(cost.usd)) return missingCostUsage()
        costs.push(cost.usd)
      }
      measure.mean = mean(costs)
    }
  }
  return null
}

/** The broken-build floor: no single candidate run below `minPassRate`, on every shared problem. */
function lowestRunOf(pairs, goal) {
  const missing = pairs.filter(({ cand }) => cand.runs === null).length
  const base = { key: 'hiddenPassRate', kind: 'floor', floor: goal.minPassRate, n: pairs.length }
  if (missing > 0) return { ...base, missing, ok: false }
  const lowest = Math.min(...pairs.flatMap(({ cand }) => cand.runs))
  return { ...base, missing: 0, lowest, ok: lowest >= goal.minPassRate - EPSILON_POINTS }
}

/**
 * The declared-goal rule: no regression, then the goal. On the holdout a `tokens` goal joins the
 * no-regression list, and nothing is met: the dev comparison already met it.
 */
function goalVerdict(pairs, goal, isHoldout) {
  if (goal.kind === 'control') return controlVerdict(pairs, goal, isHoldout)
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

/**
 * The control goal: every no-regression measure as the gap to the control, compared with the same
 * gap in the baseline round. On dev the goal is the ratio and the broken-build floor; on the
 * holdout both join the measures, and nothing is met: the dev comparison already met the goal, and
 * the floor is a quality floor, so it must hold on the holdout too.
 */
function controlVerdict(pairs, goal, isHoldout) {
  const measures = NO_REGRESSION.map((m) => measureOf(pairs, m, goal.control))
  const ratio = ratioOf(pairs, goal)
  const lowestRun = lowestRunOf(pairs, goal)
  if (isHoldout) {
    measures.push(ratio, lowestRun)
    const accepted = measures.every((m) => m.ok)
    return { verdict: accepted ? 'accepted' : 'rejected', measures, goal: { ...goal, met: null } }
  }
  const met = ratio.ok && lowestRun.ok
  const accepted = measures.every((m) => m.ok) && met
  return {
    verdict: accepted ? 'accepted' : 'rejected',
    measures,
    goal: { ...goal, met, [goal.metric ?? 'tokens']: ratio, lowestRun }
  }
}

/** The shape a stored control goal must have; other kinds carry nothing this reads. */
function validControlGoal(goal) {
  if (goal.kind !== 'control') return true
  return (
    typeof goal.control === 'string' &&
    goal.control !== HARNU_SPEC &&
    (goal.metric === undefined || goal.metric === 'cost') &&
    Number.isFinite(goal.ratio) &&
    goal.ratio > 0 &&
    Number.isFinite(goal.minPassRate)
  )
}

/** The control must be in both rounds, at one pin: otherwise its gap says nothing about the judge. */
function controlRefusal(base, cand, control) {
  if (!base.pins[control] || !cand.pins[control]) {
    return coded('CONTROL_MISSING', `The control ${control} is not pinned in both rounds.`)
  }
  if (base.pins[control] !== cand.pins[control]) {
    return coded('CONTROL_CHANGED', `The control ${control} runs another pin in the two rounds.`)
  }
  return null
}

const hasControlScores = (problems) =>
  problems.some((p) => MEASURE_KEYS.some((key) => p.control[key].mean !== null))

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
  if (goal !== null && (!GOAL_KINDS.has(goal.kind) || !validControlGoal(goal))) {
    return coded('BAD_GOAL', `Round ${candidateRoundId} declares an unknown goal.`)
  }
  const controlId = goal?.kind === 'control' ? goal.control : null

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

  if (controlId !== null) {
    const refused = controlRefusal(base, cand, controlId)
    if (refused !== null) return refused
  }
  const differs = firstDifference(base, cand)
  if (differs !== null) return coded('ROUNDS_DIFFER', `The rounds differ on ${differs}.`)

  const isHoldout = base.split === 'holdout'
  if (isHoldout && roots.holdout === null) {
    return coded('HOLDOUT_UNSET', 'A holdout comparison needs HARNU_BAKEOFF_HOLDOUT.')
  }

  const baseProblems = problemsOf(baseDir, base, roots, controlId)
  if (isCoded(baseProblems)) return baseProblems
  const candProblems = problemsOf(candDir, cand, roots, controlId)
  if (isCoded(candProblems)) return candProblems
  if (controlId !== null && !hasControlScores([...baseProblems, ...candProblems])) {
    return coded('CONTROL_MISSING', `The rounds hold no scores for the control ${controlId}.`)
  }
  const pairs = sharedPairs(baseProblems, candProblems, goal === null)
  if (pairs.length === 0) {
    return coded('NO_SHARED_PROBLEMS', 'The rounds share no problem with the same content.')
  }
  if (goal?.kind === 'control' && goal.metric === 'cost') {
    const root = unitsRoot(roots, cand.split, candidateRoundId)
    const refused = fillCostMeans(pairs, root, cand.repeats, controlId)
    if (refused !== null) return refused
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
  if (m.kind === 'floor') {
    if (m.missing > 0) return `${m.key}: lowest run ${missingOn(m)}, worse\n`
    const state = m.ok ? 'ok' : 'worse'
    return `${m.key}: lowest run ${fixed2(m.lowest)} floor ${fixed2(m.floor)} ${state}\n`
  }
  if (m.missing > 0) return `${m.key}: ${missingOn(m)}, worse\n`
  const verdict = m.ok ? 'ok' : 'worse'
  if (m.kind === 'ratio') {
    return `${m.key}: ratio to ${m.control} ${ratioText(m)} limit ${fixed2(m.limit)} ${verdict}\n`
  }
  const gap = m.against === undefined ? '' : `gap to ${m.against} `
  const values = `${gap}baseline ${fixed2(m.baseline)} candidate ${fixed2(m.candidate)}`
  return `${m.key}: ${values} tolerance ${fixed2(m.tolerance)} ${verdict}\n`
}

const ratioText = (m) => (m.ratio === null ? 'n/a' : fixed2(m.ratio))

function controlGoalLines(goal) {
  const head = `goal control ${goal.control}:`
  const key = ratioKey(goal)
  const ratioMeasure = goal[goal.metric ?? 'tokens']
  if (ratioMeasure === undefined) {
    return [`${head} on the holdout, the ${key} ratio and the lowest run above must hold\n`]
  }
  const { lowestRun } = goal
  const state = (ok) => (ok ? 'met' : 'missed')
  const ratio =
    ratioMeasure.missing > 0
      ? `${head} ${key} ${missingOn(ratioMeasure)}, missed\n`
      : `${head} ${key} ratio ${ratioText(ratioMeasure)} limit ${fixed2(goal.ratio)} ${state(ratioMeasure.ok)}\n`
  const lowest =
    lowestRun.missing > 0
      ? `${head} lowest run ${missingOn(lowestRun)}, missed\n`
      : `${head} lowest run hiddenPassRate ${fixed2(lowestRun.lowest)} floor ${fixed2(goal.minPassRate)} ${state(lowestRun.ok)}\n`
  return [ratio, lowest]
}

function goalLines(goal) {
  if (goal.kind === 'control') return controlGoalLines(goal)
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

/** What a control goal saw: the ratio and the lowest run, as plain numbers. */
function observedOf(result) {
  const { goal } = result
  const ratio = goal[goal.metric ?? 'tokens'] ?? result.measures.find((m) => m.kind === 'ratio')
  const lowestRun = goal.lowestRun ?? result.measures.find((m) => m.kind === 'floor')
  const seen = {
    control: goal.control,
    [goal.metric === 'cost' ? 'costRatio' : 'tokensRatio']: ratio.missing > 0 ? null : ratio.ratio,
    lowestRunPassRate: lowestRun.missing > 0 ? null : lowestRun.lowest
  }
  return goal.met === null ? seen : { ...seen, met: goal.met }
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
    ...(result.declaredGoal === null ? {} : { goal: result.declaredGoal }),
    ...(result.goal?.kind === 'control' ? { observed: observedOf(result) } : {})
  })
  printResult(result, ctx)
  if (result.split === 'holdout' && result.verdict === 'accepted') {
    recordHoldoutUse(`${baseline}:${candidate}`, result.shared, ctx)
  }
  return result.verdict === 'accepted' ? 0 : 1
}
