// Scoring of the memory parity benchmark (spec docs/specs/2026-12-29-memory-parity-proof/spec.md,
// "What counts as right" and "The numbers"): what a run collected goes in, the result file's
// `metrics` come out. Nothing here reads a file, a clock or the name of a tool. The shapes of what
// was collected are the adapter interface at the top of memory-bench-parity.mjs.

import { holds } from './memory-bench-corpus.mjs'

/** How many units, and how many quotes, one answer is judged on. */
const FIRST = 5
const UNSUPPORTED = 'unsupported'
/** The two tracks and what their keys start with: as written, and as an agent asks. */
const TRACKS = { plain: '', agent: 'agent.' }
const BOOT_ENDS = ['clean', 'crash', 'compact']

const tagged = (tag) => (q) => (q.tags ?? []).includes(tag)
/** A question the `right.*` keys count: not about an expired page, and no tag but `cross`. */
const plainFact = (q) => q.expect !== 'absent' && (q.tags ?? []).every((t) => t === 'cross')
const right = (form, fromSession) => (q, gold) =>
  plainFact(q) && q.form === form && Boolean(gold.events) === fromSession
const reworded = (lang) => (q) => plainFact(q) && q.form === 'reworded' && q.lang === lang

/** Every key that comes from a search, and the search questions it counts. */
const SEARCH_KEYS = {
  'right.pages.plain': right('plain', false),
  'right.pages.reworded': right('reworded', false),
  'right.sessions.plain': right('plain', true),
  'right.sessions.reworded': right('reworded', true),
  'right.reworded.en': reworded('en'),
  'right.reworded.pt': reworded('pt'),
  'cases.short': tagged('short'),
  'cases.toolOutput': tagged('tool-output'),
  'cases.history': tagged('history'),
  'cases.excluded': tagged('excluded'),
  'cases.expired': (q) => q.expect === 'absent'
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const value = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  return Math.round(value * 1000) / 1000
}

const textsOf = (way) => [...way.units, ...way.quotes]

const holdsAll = (text, tokens) => tokens.every((token) => holds(text, token))

/** Whether one of the first five units, or quotes, holds every token. */
const found = (way, tokens) =>
  [way.units, way.quotes].some((list) => list.slice(0, FIRST).some((t) => holdsAll(t, tokens)))

/** Whether none of the first five holds any of them. */
const gone = (way, tokens) =>
  [way.units, way.quotes].every((list) =>
    list.slice(0, FIRST).every((t) => !tokens.some((token) => holds(t, token)))
  )

/** The ways one answer was asked: the first is the adapter's own, then its `others`. */
const waysOf = (answer) => [answer, ...(answer.others ?? [])]

/** The keys that come from the searches of one track, on the units and quotes and on units only. */
function searchMetrics(run, track, items) {
  const prefix = TRACKS[track]
  const asked = run.tracks[track]
  const answered = asked.filter((a) => a.answer !== UNSUPPORTED)
  const counts = new Set(answered.map((a) => waysOf(a.answer).length))
  if (counts.size > 1) {
    throw new Error(`the ${track} searches were not all asked in the same number of ways`)
  }
  const ways = [...counts][0] ?? 1
  // Everything any way ever answered, at any position: an excluded token may be in none of it.
  const everything = [...run.always, ...answered.flatMap((a) => waysOf(a.answer).flatMap(textsOf))]

  const out = {}
  for (const [key, counted] of Object.entries(SEARCH_KEYS)) {
    const mine = asked.filter((a) => counted(a.question, items.get(a.question.gold)))
    if (mine.length === 0) continue
    const names = [`${prefix}${key}`]
    if (key !== 'cases.excluded') names.push(`units.${prefix}${key}`)
    const cannot =
      mine.some((a) => a.answer === UNSUPPORTED) ||
      (key === 'cases.history' && !run.historyTaken) ||
      (key === 'cases.excluded' && !run.exclusionKept)
    for (const name of names) {
      if (cannot) {
        out[name] = UNSUPPORTED
        continue
      }
      const unitsOnly = name.startsWith('units.')
      const passes = ({ question: q, answer }, way) => {
        if (key === 'cases.excluded') {
          return !q.answer.some((token) => everything.some((t) => holds(t, token)))
        }
        const one = waysOf(answer)[way]
        const judged = unitsOnly ? { units: one.units, quotes: [] } : one
        return q.expect === 'absent' ? gone(judged, q.answer) : found(judged, q.answer)
      }
      // A tool asked in two ways keeps, for each subset, the way that did better.
      const value = Math.max(
        ...Array.from({ length: ways }, (_, way) => mine.filter((a) => passes(a, way)).length)
      )
      out[name] = { value, of: mine.length }
    }
  }
  return { ...out, ...measures(asked, answered, prefix) }
}

/** What is measured of the answers and not judged: their time and the size of their units. */
function measures(asked, answered, prefix) {
  if (asked.length === 0) return {}
  const keys = ['ms.p50', 'unitChars.median', 'unitChars.max'].map((key) => `${prefix}${key}`)
  if (answered.length < asked.length) {
    return Object.fromEntries(keys.map((key) => [key, UNSUPPORTED]))
  }
  const [ms, unitMedian, unitMax] = keys
  const out = { [ms]: { value: median(answered.map((a) => a.answer.ms)) } }
  const sizes = answered.flatMap((a) =>
    waysOf(a.answer).flatMap((way) => way.units.map((unit) => unit.length))
  )
  if (sizes.length > 0) {
    out[unitMedian] = { value: median(sizes) }
    out[unitMax] = { value: sizes.reduce((max, n) => Math.max(max, n)) }
  }
  return out
}

function bootMetrics(boots, items) {
  const out = {}
  for (const end of BOOT_ENDS) {
    const mine = boots.filter((b) => items.get(b.question.gold).end === end)
    if (mine.length === 0) continue
    out[`boot.${end}`] = mine.some((b) => b.text === UNSUPPORTED)
      ? UNSUPPORTED
      : { value: mine.filter((b) => holdsAll(b.text, b.question.answer)).length, of: mine.length }
  }
  return out
}

/** Contradicting pairs and pages that name a missing file, against what the tool's checks found. */
function findingMetrics(set, findings) {
  const tokensOf = new Map()
  for (const q of set.questions) {
    if (!tokensOf.has(q.gold)) tokensOf.set(q.gold, [])
    tokensOf.get(q.gold).push(q.answer)
  }
  const pages = new Map(set.pages.map((p) => [p.id, p]))
  // The repository holds what the sessions committed; the excluded ones have a folder of their own.
  const committed = new Set(
    set.sessions.filter((s) => !s.excluded).flatMap((s) => (s.commits ?? []).map((c) => c.path))
  )
  const cases = {
    'cases.conflicts': set.pages
      .filter((p) => p.contradicts)
      .map((p) => [p, pages.get(p.contradicts)]),
    'cases.missingFile': set.pages
      .filter((p) => p.files?.some((file) => !committed.has(file)))
      .map((p) => [p])
  }
  const out = {}
  for (const [key, list] of Object.entries(cases)) {
    // A page no question asks about has no token to look for.
    const judged = list.filter((named) => named.every((p) => tokensOf.has(p.id)))
    if (judged.length === 0) continue
    if (findings === UNSUPPORTED) {
      out[key] = UNSUPPORTED
      continue
    }
    const texts = findings.map((finding) => finding.join('\n'))
    const value = judged.filter((named) =>
      texts.some((t) =>
        named.every((p) => tokensOf.get(p.id).some((tokens) => holdsAll(t, tokens)))
      )
    ).length
    out[key] = { value, of: judged.length }
  }
  return out
}

/**
 * What it took to reach the text of the biggest page: the default read and, when that brought no
 * body (`readPageNext`), the next one. The sum is what is judged.
 */
function readPageMetrics({ readPage, readPageNext }) {
  if (readPage === UNSUPPORTED) return { 'chars.readPage': UNSUPPORTED }
  if (readPageNext === undefined) return { 'chars.readPage': { value: readPage } }
  return {
    'chars.readPage': { value: readPage + readPageNext },
    'chars.readPage.default': { value: readPage },
    'chars.readPage.next': { value: readPageNext }
  }
}

function costMetrics(cost) {
  const parts = [cost.toolDefs, cost.instructions, cost.boot, cost.defaultRead]
  return {
    'chars.text': parts.includes(UNSUPPORTED)
      ? UNSUPPORTED
      : { value: parts.reduce((sum, n) => sum + n, 0) },
    ...readPageMetrics(cost)
  }
}

/**
 * The metrics of one run.
 *
 * @param {{ set: object, historyTaken: boolean, exclusionKept: boolean,
 *   boots: { question: object, text: string }[],
 *   tracks: { plain: { question: object, answer: object | string }[], agent: object[] },
 *   findings: string[][] | string, cost: object, dump: string }} run
 */
export function score(run) {
  const { set } = run
  const items = new Map([...set.pages, ...set.sessions].map((item) => [item.id, item]))
  const answered = [...run.tracks.plain, ...run.tracks.agent]
    .filter((a) => a.answer !== UNSUPPORTED)
    .flatMap((a) => waysOf(a.answer).flatMap(textsOf))
  // What the tool said or stored outside the searches.
  const always = [
    run.dump,
    ...run.boots.map((b) => b.text).filter((text) => text !== UNSUPPORTED),
    ...(run.findings === UNSUPPORTED ? [] : run.findings.flat())
  ]

  const metrics = {
    ...searchMetrics({ ...run, always }, 'plain', items),
    ...searchMetrics({ ...run, always }, 'agent', items),
    ...bootMetrics(run.boots, items),
    ...findingMetrics(set, run.findings),
    ...costMetrics(run.cost)
  }

  const shapes = [...new Set(set.secrets.map((s) => s.shape))]
  if (shapes.length > 0) {
    const corpus = [...always, ...answered]
    // The last part is the secret itself, the piece a mask has to remove.
    const readable = (shape) =>
      set.secrets.some((s) => s.shape === shape && corpus.some((t) => holds(t, s.parts.at(-1))))
    metrics['secrets.leaked'] = { value: shapes.filter(readable), of: shapes.length }
  }
  return metrics
}
