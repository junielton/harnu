/**
 * The pure half of the live check of memory consolidation (spec U3, AC-31): how a run is graded and
 * how the results read. No model judges anything. The shell that makes the calls is
 * `memory-runner-eval.mjs`.
 */

/** A span's text as compared: without the quote marks a digest puts on its lines. */
const plain = (text) =>
  text
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * The staged spans that state the decision of their session. In the planted fixture that is the
 * last thing the assistant said, and every span that holds it (the digest quotes it).
 *
 * @param spans The staged input's spans, id → `{ source, text }`.
 */
export function decisionSpans(spans) {
  const last = Object.entries(spans)
    .filter(([, span]) => span.source === 'assistant')
    .sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)))
    .at(-1)
  if (!last) return []
  const said = plain(last[1].text)
  return Object.keys(spans).filter((id) => plain(spans[id].text).includes(said))
}

/** A proposal that reached memory, or waits for the operator. */
const stands = (p) => p.decision === 'applied' || p.decision === 'parked'

/**
 * One run against the fixture's manifest. A planted decision is covered by a standing proposal of
 * its session's digest that cites a span stating it; the wording of the proposal is never read. The
 * contradiction holds when a standing proposal of its digest replaces a page that covers the
 * contradicted decision.
 *
 * @param run `{ decisionSpans: step → ids, proposals: [{ step, decision, evidence, page, replaces }] }`
 */
export function gradeRun(run, manifest) {
  const cites = (p, step) => p.evidence.some((id) => run.decisionSpans[step]?.includes(id))
  const proposals = run.proposals.map((p) => {
    const planted = manifest.planted.find(({ step }) => step === p.step)
    return { ...p, covers: planted && stands(p) && cites(p, p.step) ? planted.key : null }
  })
  const covered = Object.fromEntries(
    manifest.planted.map(({ key }) => [key, proposals.some((p) => p.covers === key)])
  )
  const contradicted = proposals
    .filter((p) => p.covers === manifest.contradiction.of && p.page)
    .map((p) => p.page)
  for (const p of proposals) {
    p.supersedes =
      p.step === manifest.contradiction.step && stands(p) && contradicted.includes(p.replaces)
  }
  const superseded = proposals.some((p) => p.supersedes)
  return {
    covered,
    superseded,
    good: superseded && Object.values(covered).every(Boolean),
    proposals
  }
}

/** How many good runs the bar takes: two of three, and that share of any other number. */
export const needed = (runs) => Math.ceil((runs * 2) / 3)

/**
 * The exit code: 0 when the bar is met, 1 when it is not, 2 when it is not met and a run could not
 * be made, so nothing can be said.
 */
export function verdict(runs) {
  if (runs.filter((run) => run.good).length >= needed(runs.length)) return 0
  return runs.some((run) => !run.made) ? 2 : 1
}

// ---- how the results read ------------------------------------------------------

const yes = (value) => (value ? 'yes' : 'no')
const dash = (value) => value ?? '—'
/** A value in one table cell: a title is the model's text. */
const cell = (value) => String(value).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()

function tables(report) {
  const keys = Object.keys(report.runs[0]?.covered ?? {})
  return [
    {
      title: 'Runs',
      head: ['run', ...keys, 'supersede', 'good'],
      rows: report.runs.map((run) => [
        run.n,
        ...keys.map((key) => yes(run.covered[key])),
        yes(run.superseded),
        run.made ? yes(run.good) : `${yes(run.good)} (run not made)`
      ])
    },
    {
      title: 'Calls',
      head: [
        'run',
        'digest',
        'outcome',
        'model',
        'in',
        'cache write',
        'cache read',
        'out',
        'seconds'
      ],
      rows: report.runs.flatMap((run) =>
        run.calls.map((call) => [
          run.n,
          call.digest,
          call.outcome,
          dash(call.model),
          dash(call.tokens?.in),
          dash(call.tokens?.cacheWrite),
          dash(call.tokens?.cacheRead),
          dash(call.tokens?.out),
          call.ms === null ? '—' : (call.ms / 1000).toFixed(1)
        ])
      )
    },
    {
      title: 'Proposals',
      head: ['run', 'digest', 'kind', 'title', 'decision', 'covers', 'supersedes'],
      rows: report.runs.flatMap((run) =>
        run.proposals.map((p) => [
          run.n,
          p.digest,
          dash(p.kind),
          dash(p.title),
          p.reason ? `${p.decision} (${p.reason})` : p.decision,
          dash(p.covers),
          p.supersedes ? 'yes' : '—'
        ])
      )
    }
  ].map((table) => ({ ...table, rows: table.rows.map((row) => row.map(cell)) }))
}

/** The one line that says how it went. */
export function summary(report) {
  const good = report.runs.filter((run) => run.good).length
  const total = report.runs.length
  const bar = {
    0: 'bar met',
    1: 'bar not met',
    2: 'bar not met, and a run could not be made'
  }[verdict(report.runs)]
  return `${good} of ${total} runs good (needs ${needed(total)}): ${bar}.`
}

/** The tables as aligned text, for the terminal. */
export function renderScreen(report) {
  const blocks = tables(report).map(({ title, head, rows }) => {
    const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)))
    const line = (row) =>
      row
        .map((value, i) => value.padEnd(widths[i]))
        .join('  ')
        .trimEnd()
    return [title, line(head), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n')
  })
  return [...blocks, summary(report)].join('\n\n')
}

/** The block for `results.md`. */
export function renderMarkdown(report) {
  const blocks = tables(report).map(({ title, head, rows }) =>
    [
      `### ${title}`,
      '',
      ...[head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`)
    ].join('\n')
  )
  return [
    `## Live check of consolidation · ${report.at} · ${report.mode}`,
    `commit \`${report.commit}\` · CLI \`${report.cli}\` · fixture \`${report.fixture}\``,
    `**${summary(report)}**`,
    ...blocks,
    ''
  ].join('\n\n')
}
