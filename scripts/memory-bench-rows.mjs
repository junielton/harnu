#!/usr/bin/env node
// Rows and verdict of the memory parity comparison (spec
// docs/specs/2026-12-29-memory-parity-proof/spec.md, "The verdict rule").
//
//   node scripts/memory-bench-rows.mjs --harnu <result> --theirs <result> --verdicts <file>
//
// `--harnu` and `--theirs` are given once per size: accuracy and text sizes are judged on the
// result with 3,600 pages, speed on the ones with 3,600 and 8,100. Speed may also come from a pair
// of its own (`--harnu-speed`, `--theirs-speed`, once per size): see "the speed pair" below. The
// 41 rows come from
// docs/reports/memory-parity/rows.json. A `bench` row is computed from the two result files; a
// `probe` or `read` row is typed in the verdicts file with its evidence. A `decision` is written
// as `docs/specs/<dir>/spec.md#D-n` and counts only when it is the row's `acceptedBy` decision in
// rows.json, resolved with that option, and only on a row whose evidence is complete and allowed.
// Exit 0 only when no row is `worse` and none is `unknown`. A row `not compared` is neither: R13,
// when ai-memory had to read the page a second time.
// The `right.*` floors are the spec's 48 page and 20 session facts: tagged and excluded questions
// never count toward the 48 and 20.
// Owners in rows.json are the chapter's specs: A every-session, B search, C capture,
// D safe-store, E parity proof, F first use.
// The sizes of one side come from one commit. ai-memory's may come from two commits of this
// repository when both measured the same: see `measuredAlike`. The output then names both.

import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseHeader, splitRow, splitSections } from './ci/spec-gate-core.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

export const ROW_IDS = [
  ...Array.from({ length: 36 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`),
  'R19b',
  'N1',
  'N2',
  'N3',
  'N4'
]
const JUDGED_PAGES = 3600
const SPEED_PAGES = [3600, 8100]
const VERDICTS = ['better', 'equal', 'worse', 'by-choice', 'unknown']
const EVIDENCE = { bench: ['bench', 'probe'], probe: ['probe'], read: ['probe', 'read'] }
// ai-memory on these rows needs a signed-in client, so reading its code is allowed.
const THEIRS_MAY_READ = ['N1', 'N2']
// Keys that come from a search exist once per track: as written, and `agent.` in front.
const SEARCH_KEY = /^(?:right\.|ms\.|cases\.(?:short|toolOutput|history|excluded|expired)$)/
// The fewest questions the spec's public set or holdout has for each `right.*` subset. The
// reworded ones count pages and sessions, and the cross questions in Portuguese.
const SMALLEST_SUBSET = {
  'right.pages.plain': 48,
  'right.pages.reworded': 48,
  'right.sessions.plain': 20,
  'right.sessions.reworded': 20,
  'right.reworded.en': 34,
  'right.reworded.pt': 42
}
// A commit or a version, as the evidence of a probe or a reading has to name.
const COMMIT_OR_VERSION =
  /\b(?:(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}|v?\d+\.\d+\.\d+|commit\s+[0-9a-f]{7,40}|version\s+v?\d[\w.]*)\b/i

// ---------------------------------------------------------------- results

const BENCH = 'tests/fixtures/memory-bench'
/** The scripts that decide what ai-memory is asked and how its answers are counted. */
const ASKS_AND_COUNTS = ['aimemory', 'parity', 'core', 'corpus', 'filler', 'score'].map(
  (name) => `scripts/memory-bench-${name}.mjs`
)

/**
 * Why two ai-memory results from different commits of this repository did not measure the same,
 * or null when they did: the same pinned image and model files, the same set, the same notes (the
 * adapter writes its options and how the history came in there) and no change at all to the
 * scripts that ask and count. `git(args)` gives a git command's output and throws when it fails.
 */
export function measuredAlike(one, other, git) {
  const [a, b] = [one.commit, other.commit]
  const differs = (file) =>
    git(['rev-parse', `${a}:${file}`]) !== git(['rev-parse', `${b}:${file}`])
  try {
    if (differs(`${BENCH}/ai-memory-pins.json`)) return 'the pinned image or model files differ'
    const sets = one.set.split('+').map((name) => `${BENCH}/parity/${name}`)
    if (sets.some(differs)) return 'the set differs'
    if (JSON.stringify(one.notes) !== JSON.stringify(other.notes)) {
      return 'the options or notes of the two results differ'
    }
    const changed = git(['diff', '--name-only', a, b, '--', ...ASKS_AND_COUNTS]).trim()
    return changed ? `changed between them: ${changed.split('\n').join(', ')}` : null
  } catch {
    return 'git cannot read what one of the two commits measured'
  }
}

/** `alike` accepts a second commit (ai-memory only); what it accepted is added to `accepted`. */
function indexResults(files, tool, alike, accepted, kind = '') {
  const byPages = new Map()
  for (const r of files) {
    if (r?.schema !== 1) throw new Error(`a ${kind}${tool} result has a schema other than 1`)
    if (r.tool !== tool)
      throw new Error(`expected ${kind && 'a speed result of '}tool "${tool}", got "${r.tool}"`)
    if (!r.metrics) throw new Error(`a ${kind}${tool} result has no metrics`)
    for (const field of ['version', 'commit', 'set']) {
      if (typeof r[field] !== 'string' || !r[field]) {
        throw new Error(`a ${kind}${tool} result has no ${field}`)
      }
    }
    if (!Number.isInteger(r.pages) || r.pages < 1)
      throw new Error(`a ${kind}${tool} result has no pages`)
    if (byPages.has(r.pages)) throw new Error(`two ${kind}${tool} results with ${r.pages} pages`)
    for (const field of ['set', 'version']) {
      if (r[field] !== files[0][field]) throw new Error(`${kind}${tool} results differ in ${field}`)
    }
    if (r.commit !== files[0].commit) {
      const why = alike ? alike(files[0], r) : ''
      if (why !== null)
        throw new Error(`${kind}${tool} results differ in commit${why && `: ${why}`}`)
      accepted.push(
        `${kind}${tool} results of two commits, ${files[0].commit} and ${r.commit}: the same image, ` +
          'model files, set and notes, and no change to what is asked or counted'
      )
    }
    byPages.set(r.pages, r.metrics)
  }
  return byPages
}

const isAmount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const isWhole = (v) => Number.isInteger(v) && v >= 0

/** `unsupported`, or a value that is possible for this key. Anything else is not judged. */
function usable(name, m) {
  if (m === 'unsupported') return true
  const v = m?.value
  if (name === 'ms.p50' || name.startsWith('chars.')) return isAmount(v)
  // The rest are about a subset that was asked: `of` cases, or `of` shapes tried.
  if (!isWhole(m?.of) || m.of < (SMALLEST_SUBSET[name] ?? 1)) return false
  if (name !== 'secrets.leaked') return isWhole(v) && v <= m.of
  if (!Array.isArray(v) || !v.every((shape) => typeof shape === 'string')) return false
  return v.length <= m.of && new Set(v).size === v.length
}

/** One key at one size, judged by its own rule. `shown` is what each side measured. */
function judgeKey(key, ours, theirs) {
  const name = key.replace(/^agent\./, '')
  const show = (m) => {
    if (m === undefined) return 'missing'
    if (m === 'unsupported') return m
    const value = Array.isArray(m?.value) ? `[${m.value.join(', ')}]` : JSON.stringify(m?.value)
    return m?.of === undefined ? `${value}` : `${value}/${m.of}`
  }
  const out = (verdict, note) => ({
    verdict,
    note,
    harnu: `${key} ${show(ours)}`,
    theirs: `${key} ${show(theirs)}`
  })

  if (!usable(name, ours) || !usable(name, theirs)) return out('unknown')
  if (ours === 'unsupported' || theirs === 'unsupported') {
    if (ours === theirs) return out('equal', `${key} unsupported on both sides`)
    return out(ours === 'unsupported' ? 'worse' : 'better')
  }
  const h = ours.value
  const a = theirs.value
  // `worse(x, y)`: x is behind y by more than this key's margin. `better` is the other way round.
  let worse
  if (name === 'ms.p50') worse = (x, y) => x > 1.25 * y && x - y > 100
  else if (name.startsWith('chars.')) worse = (x, y) => x > 1.25 * y
  else {
    // Both tools must have been asked the same subset.
    if (ours.of !== theirs.of) return out('unknown')
    if (name === 'secrets.leaked') {
      // A shape only one side leaves readable. This also covers "more shapes in total".
      worse = (x, y) => x.some((shape) => !y.includes(shape))
    } else {
      const margin = name.startsWith('right.') ? Math.max(2, ours.of / 20) : 0
      worse = (x, y) => x < y - margin
    }
  }
  return out(worse(h, a) ? 'worse' : worse(a, h) ? 'better' : 'equal')
}

/**
 * ai-memory reads a page again only when its default answer had no body, and then asks for up to
 * 64,000 characters, far more than Harnu's next window: that number is not compared with Harnu's,
 * whichever of the two is the smaller.
 */
function unlikeReads(key, part, theirs) {
  if (key !== 'chars.readPage' || part.verdict === 'unknown') return part
  if (theirs?.['chars.readPage.next'] === undefined) return part
  return {
    ...part,
    verdict: 'not compared',
    note:
      'ai-memory needed a second read of up to 64,000 characters, which is not the size of ' +
      "Harnu's window, so the two numbers are not compared"
  }
}

// ---------------------------------------------------------------- the speed pair

// The judged runs ask questions that may not be asked again, so a size measured later cannot be
// taken with their set. Its speed, and nothing else, then comes from a pair of its own: both tools,
// the same sizes, one set, both tracks, the same CPUs.
const SPEED_KEYS = ['ms.p50', 'agent.ms.p50']

/** `null` without a speed pair. Only `ms.` keys are kept: nothing else is read from these files. */
function indexSpeed(harnu, theirs, alike, accepted) {
  if (!harnu.length && !theirs.length) return null
  if (!harnu.length || !theirs.length) {
    throw new Error('a speed pair needs both --harnu-speed and --theirs-speed')
  }
  const files = [...harnu, ...theirs]
  const bySide = {
    harnu: indexResults(harnu, 'harnu', undefined, accepted, 'speed '),
    theirs: indexResults(theirs, 'ai-memory', alike, accepted, 'speed ')
  }
  const sizes = (side) => [...bySide[side].keys()].sort((a, b) => a - b).join(', ')
  if (sizes('harnu') !== sizes('theirs')) {
    throw new Error(
      `the speed pair differs in size: harnu has ${sizes('harnu')} pages, ai-memory ${sizes('theirs')}`
    )
  }
  for (const r of files) {
    const where = `the ${r.tool} speed result of ${r.pages} pages`
    if (r.set !== files[0].set) {
      throw new Error(`the speed pair differs in set: ${files[0].set} and ${r.set}`)
    }
    const absent = SPEED_KEYS.filter((key) => r.metrics[key] === undefined)
    if (absent.length) {
      throw new Error(`the speed pair differs in track: ${where} has no ${absent.join(', ')}`)
    }
    if (!Number.isInteger(r.ms?.cpus)) throw new Error(`${where} does not say its CPU limit`)
    if (r.ms.cpus !== files[0].ms.cpus) {
      throw new Error(
        `the speed pair differs in CPU limit: ${files[0].ms.cpus} and ${r.ms.cpus} CPUs`
      )
    }
  }
  for (const byPages of Object.values(bySide)) {
    for (const [pages, metrics] of byPages) {
      const ms = Object.entries(metrics).filter(([key]) => SPEED_KEYS.includes(key))
      byPages.set(pages, Object.fromEntries(ms))
    }
  }
  return bySide
}

// ---------------------------------------------------------------- bench rows

/** One key, on every track, at each of `sizes`. `from` names the runs when two kinds are printed. */
function judgeSizes(key, sizes, { harnu, theirs }, from) {
  const tracks = SEARCH_KEY.test(key) ? [key, `agent.${key}`] : [key]
  return sizes.flatMap((pages) =>
    tracks.map((track) => {
      const judged = judgeKey(track, harnu.get(pages)?.[track], theirs.get(pages)?.[track])
      const part = unlikeReads(key, judged, theirs.get(pages))
      if (key !== 'ms.p50') return part
      const at = from ? `@${pages} (${from})` : `@${pages}`
      return { ...part, harnu: `${part.harnu} ${at}`, theirs: `${part.theirs} ${at}` }
    })
  )
}

/**
 * A bench row: every key, on every track and size it is measured at. With a speed pair, speed is
 * the pair's; the judged runs are printed beside it and can only make it `worse`.
 */
function judgeBench(row, results, speed) {
  const parts = []
  const beside = []
  for (const key of row.keys) {
    if (key !== 'ms.p50') parts.push(...judgeSizes(key, [JUDGED_PAGES], results))
    else if (!speed) parts.push(...judgeSizes(key, SPEED_PAGES, results))
    else {
      parts.push(...judgeSizes(key, SPEED_PAGES, speed, 'speed runs'))
      const timed = SPEED_PAGES.filter((n) => results.harnu.has(n) && results.theirs.has(n))
      beside.push(...judgeSizes(key, timed, results, 'judged runs'))
    }
  }
  const has = (v) => parts.some((p) => p.verdict === v)
  const overruled = beside.some((p) => p.verdict === 'worse')
  const all = [...parts, ...beside]
  return {
    verdict: overruled
      ? 'worse'
      : (['worse', 'unknown', 'better', 'not compared'].find(has) ?? 'equal'),
    harnu: all.map((p) => p.harnu).join('; '),
    theirs: all.map((p) => p.theirs).join('; '),
    complete: !has('unknown'),
    notes: all.flatMap((p) => p.note ?? [])
  }
}

// ---------------------------------------------------------------- decisions

/** The status cell of a decision an approved spec marks as resolved, else `null`. */
function resolvedStatus(ref, readSpec) {
  const m = /^(docs\/specs\/[^/#]+\/spec\.md)#(D-\d+)$/.exec(ref)
  const content = m && readSpec(m[1])
  if (!content) return null
  const { header, bodyStart } = parseHeader(content)
  if (header?.status !== 'approved') return null
  const { sections } = splitSections(content.split('\n'), bodyStart)
  let columns = null
  for (const { line } of sections.get('open decisions') ?? []) {
    if (!line.trim().startsWith('|')) continue
    const cells = splitRow(line)
    if (!columns) columns = cells.map((c) => c.toLowerCase())
    else if (cells[columns.indexOf('id')] === m[2]) {
      const status = cells[columns.indexOf('status')] ?? ''
      return /^(?:resolved|decided)\b/i.test(status) ? status : null
    }
  }
  return null
}

/** Why this decision does not accept this row, or the status that does. */
function acceptance(row, decision, readSpec) {
  const accepts = row.acceptedBy
  if (!accepts) return { refusal: 'no decision accepts this row' }
  if (decision !== accepts.decision) {
    return { refusal: `this row is accepted only by ${accepts.decision}` }
  }
  const status = resolvedStatus(decision, readSpec)
  if (!status) return { refusal: `${decision} is not resolved in an approved spec` }
  const chosen = /\bchosen:\s*([^·]+)/i.exec(status)?.[1].trim()
  if (chosen !== accepts.option) {
    return { refusal: `${decision} accepts this row only with option ${accepts.option}` }
  }
  return { status }
}

// ---------------------------------------------------------------- rows

function judgeRow(row, entry, results, speed, readSpec) {
  const computed = row.evidence === 'bench' ? judgeBench(row, results, speed) : null
  const refused = []
  for (const who of ['harnu', 'theirs']) {
    const given = entry?.[who]
    if (!given) {
      if (!computed) refused.push(`no ${who} evidence`)
      continue
    }
    const allowed = [...EVIDENCE[row.evidence]]
    if (who === 'theirs' && THEIRS_MAY_READ.includes(row.row)) allowed.push('read')
    if (!allowed.includes(given.kind)) {
      refused.push(`\`${given.kind}\` is not evidence for ${who} on this row`)
    } else if (given.kind !== 'bench' && !COMMIT_OR_VERSION.test(given.text ?? '')) {
      refused.push(`${who} evidence names no commit or version`)
    }
  }

  const typed = entry?.verdict
  let verdict = computed?.verdict ?? (VERDICTS.includes(typed) ? typed : 'unknown')
  const notes = [...(computed?.notes ?? [])]
  let measured
  if (computed && typed && typed !== 'by-choice') {
    refused.push('a bench verdict is computed, never typed')
  }
  // A refusal never hides a number that already says worse.
  if (refused.length && !(computed && verdict === 'worse')) verdict = 'unknown'

  // A decision only takes a row that was judged: refused, it leaves the verdict as it is. An
  // accepted one takes it only on complete and allowed evidence, so the table prints what was
  // measured.
  if (typed === 'by-choice') {
    const { status, refusal } = acceptance(row, entry.decision, readSpec)
    // On a probe or read row the typed verdict is the claim itself, so nothing is left without it.
    if (refusal) {
      notes.push(`by-choice refused: ${refusal}`)
      if (!computed) verdict = 'unknown'
    } else if (refused.length || computed?.complete === false) {
      if (computed?.complete === false) notes.push('by-choice refused: a key was not measured')
      verdict = 'unknown'
    } else {
      notes.push(`${entry.decision}: ${status}`)
      if (computed) measured = verdict
      verdict = 'by-choice'
    }
  }

  return {
    row: row.row,
    title: row.title,
    verdict,
    measured,
    harnu: computed?.harnu ?? evidenceText(entry?.harnu),
    theirs: computed?.theirs ?? evidenceText(entry?.theirs),
    note: [...notes, ...refused].join('; ')
  }
}

const evidenceText = (given) => (given ? `${given.kind}: ${given.text ?? ''}` : 'none')

/**
 * @param {{ rows: object[], results: { harnu: object[], theirs: object[] }, verdicts: object[],
 *   readSpec: (path: string) => string | null }} input  parsed JSON, nothing read from disk here
 */
export function judge({ rows, results, verdicts, readSpec, alike }) {
  const ids = rows.map((r) => r.row)
  if (ids.length !== ROW_IDS.length || ROW_IDS.some((id) => !ids.includes(id))) {
    throw new Error('rows.json must hold the 41 rows R01 to R36, R19b and N1 to N4')
  }
  const byRow = new Map()
  for (const entry of verdicts) {
    if (!ids.includes(entry.row)) throw new Error(`verdicts name an unknown row: ${entry.row}`)
    if (byRow.has(entry.row)) throw new Error(`verdicts name row ${entry.row} twice`)
    byRow.set(entry.row, entry)
  }
  const accepted = []
  const indexed = {
    harnu: indexResults(results.harnu, 'harnu'),
    theirs: indexResults(results.theirs, 'ai-memory', alike, accepted)
  }
  const { harnuSpeed = [], theirsSpeed = [] } = results
  const speed = indexSpeed(harnuSpeed, theirsSpeed, alike, accepted)
  const timed = speed
    ? [harnuSpeed, theirsSpeed].map(([first], i) => ({
        tool: first.tool,
        version: first.version,
        commit: first.commit,
        set: first.set,
        cpus: first.ms.cpus,
        sizes: [...Object.values(speed)[i].keys()].sort((a, b) => a - b)
      }))
    : []
  const [ourSet, theirSet] = [results.harnu[0]?.set, results.theirs[0]?.set]
  if (results.harnu.length && results.theirs.length && ourSet !== theirSet) {
    throw new Error(`the two tools ran on a different set: ${ourSet} and ${theirSet}`)
  }

  const judged = Object.entries(indexed).map(([side, byPages]) => {
    const first = results[side][0]
    const sizes = [...byPages.keys()].sort((a, b) => a - b)
    return (
      first && {
        tool: first.tool,
        version: first.version,
        commit: first.commit,
        set: first.set,
        sizes
      }
    )
  })
  const out = rows.map((row) => judgeRow(row, byRow.get(row.row), indexed, speed, readSpec))
  const counts = { worse: 0, equal: 0, better: 0, 'by-choice': 0, unknown: 0 }
  // `not compared` is counted only when a row has it: it is neither for Harnu nor against it.
  for (const r of out) counts[r.verdict] = (counts[r.verdict] ?? 0) + 1
  const ok = counts.worse === 0 && counts.unknown === 0
  return { judged, timed, accepted, rows: out, counts, ok }
}

export function render({ judged, timed = [], accepted = [], rows, counts, ok }) {
  const cell = (text) => text.replace(/\s+/g, ' ').replaceAll('|', '\\|')
  const line = (cells) => `| ${cells.map(cell).join(' | ')} |`
  const listed = (verdict) =>
    rows
      .filter((r) => r.verdict === verdict)
      .map((r) => r.row)
      .join(', ') || 'none'
  const header = judged.map((side, i) => {
    const name = i === 0 ? 'Harnu' : 'ai-memory'
    if (!side) return `${name} side: no result`
    const { tool, version, commit, set, sizes } = side
    return `${name} side: tool ${tool} · version ${version} · commit ${commit} · set ${set} · pages ${sizes.join(', ')}`
  })
  const shown = (r) => (r.measured === 'worse' ? `${r.verdict} (measured worse)` : r.verdict)
  const speed = timed.map(
    ({ tool, version, commit, set, cpus, sizes }) =>
      `${tool === 'harnu' ? 'Harnu' : tool} speed: tool ${tool} · version ${version} · commit ${commit} · set ${set} · pages ${sizes.join(', ')} · ${cpus} CPUs`
  )
  return [
    ...header,
    ...speed,
    ...accepted,
    '',
    line(['row', 'title', 'verdict', 'Harnu', 'ai-memory', 'note']),
    line(Array(6).fill('---')),
    ...rows.map((r) => line([r.row, r.title, shown(r), r.harnu, r.theirs, r.note])),
    '',
    Object.entries(counts)
      .map(([verdict, n]) => `${verdict} ${n}`)
      .join(' · '),
    ok ? 'not inferior' : `worse: ${listed('worse')}\nunknown: ${listed('unknown')}`
  ].join('\n')
}

// ---------------------------------------------------------------- CLI

function main(argv) {
  const files = { harnu: [], theirs: [], 'harnu-speed': [], 'theirs-speed': [], verdicts: [] }
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '')
    if (!Object.hasOwn(files, name) || argv[i + 1] === undefined) {
      throw new Error(
        `bad argument: ${argv[i]}\nusage: memory-bench-rows --harnu <result> --theirs <result> --verdicts <file> [--harnu-speed <result> --theirs-speed <result>]`
      )
    }
    files[name].push(argv[i + 1])
  }
  const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
  const outcome = judge({
    rows: json(resolve(ROOT, 'docs/reports/memory-parity/rows.json')),
    results: {
      harnu: files.harnu.map(json),
      theirs: files.theirs.map(json),
      harnuSpeed: files['harnu-speed'].map(json),
      theirsSpeed: files['theirs-speed'].map(json)
    },
    verdicts: files.verdicts.flatMap(json),
    alike: (one, other) =>
      measuredAlike(one, other, (args) =>
        execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: 'pipe' })
      ),
    readSpec: (path) => {
      try {
        return readFileSync(resolve(ROOT, path), 'utf8')
      } catch {
        return null
      }
    }
  })
  console.log(render(outcome))
  process.exitCode = outcome.ok ? 0 : 1
}

/** Node names this module by its real path, so the path it was started with is resolved too. */
function startedHere() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (startedHere()) {
  try {
    main(process.argv.slice(2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}
