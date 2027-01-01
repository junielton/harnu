import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { judge, measuredAlike, render } from '../scripts/memory-bench-rows.mjs'
import { realTmpdir } from './helpers/tmp'

const ROOT = resolve(__dirname, '..')
const SCRIPT = join(ROOT, 'scripts/memory-bench-rows.mjs')
const REPORT_DIR = join(ROOT, 'docs/reports/memory-parity')

type Row = {
  row: string
  title: string
  owner: string[]
  evidence: 'bench' | 'probe' | 'read'
  keys?: string[]
  acceptedBy?: { decision: string; option: string }
}
type Metric = { value: unknown; of?: number } | 'unsupported'
type Metrics = Record<string, Metric>
type Entry = {
  row: string
  harnu?: { kind: string; text: string }
  theirs?: { kind: string; text: string }
  verdict?: string
  decision?: string
}

const ROWS: Row[] = JSON.parse(readFileSync(join(REPORT_DIR, 'rows.json'), 'utf8'))
const IDS = [
  ...Array.from({ length: 36 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`),
  'R19b',
  'N1',
  'N2',
  'N3',
  'N4'
]

const APPROVED = 'docs/specs/2099-01-01-approved/spec.md'
const DRAFT = 'docs/specs/2099-01-01-draft/spec.md'
const spec = (status: string): string =>
  [
    '---',
    `status: ${status}`,
    '---',
    '',
    '## Open decisions',
    '',
    '| id  | question | status |',
    '| --- | -------- | ------ |',
    '| D-1 | one?     | decided · chosen: (a) · operator |',
    '| D-2 | two?     | resolved |',
    '| D-3 | three?   | open |',
    ''
  ].join('\n')
const real = (name: string): string => `docs/specs/2026-12-29-memory-${name}/spec.md`
const PARITY = real('parity-proof')
const SEARCH = real('search-by-meaning')
const EVERY = real('every-session')
const STORE = real('safe-store')
/** An approved spec whose decisions were resolved with the given options. */
const decided = (options: Record<string, string>, status = 'approved'): string =>
  [
    '---',
    `status: ${status}`,
    '---',
    '',
    '## Open decisions',
    '',
    '| id | question | status |',
    '| -- | -------- | ------ |',
    ...Object.entries(options).map(
      ([id, option]) => `| ${id} | which? | decided · chosen: ${option} · operator |`
    ),
    ''
  ].join('\n')
const SPECS: Record<string, string> = {
  [APPROVED]: spec('approved'),
  [DRAFT]: spec('draft'),
  [PARITY]: decided({ 'D-1': '(a)', 'D-3': '(a)', 'D-6': '(a)' }),
  [SEARCH]: decided({ 'D-1': '(a)' }),
  [EVERY]: decided({ 'D-1': 'the brief' }),
  [STORE]: decided({ 'D-4': '(a)', 'D-5': '(a)' })
}
const readSpec = (path: string): string | null => SPECS[path] ?? null

/** Every metric of every bench row, on both tracks where the key comes from a search. */
function metrics(): Metrics {
  const out: Metrics = {}
  for (const key of ROWS.flatMap((r) => r.keys ?? [])) {
    const search = /^(right\.|ms\.|cases\.(short|toolOutput|history|excluded|expired))/.test(key)
    for (const k of search ? [key, `agent.${key}`] : [key]) {
      if (k.endsWith('secrets.leaked')) out[k] = { value: [], of: 10 }
      else if (/\.(ms|chars)\.|^(ms|chars)\./.test(k)) out[k] = { value: 100 }
      else out[k] = { value: 10, of: 48 }
    }
  }
  return out
}

const result = (
  tool: string,
  pages: number,
  over: Metrics = {}
): Record<string, unknown> & { metrics: Metrics } => ({
  schema: 1,
  tool,
  version: '1',
  commit: 'abc1234',
  set: 'public',
  pages,
  metrics: { ...metrics(), ...over }
})

const side = (kind: string): { kind: string; text: string } => ({
  kind,
  text: 'a command and what it printed, at commit abc1234'
})

/** One entry per probe and read row, all `equal`; bench rows need none. */
function entries(over: Record<string, Partial<Entry>> = {}): Entry[] {
  const base: Entry[] = ROWS.filter((r) => r.evidence !== 'bench').map((r) => ({
    row: r.row,
    harnu: side(r.evidence),
    theirs: side(r.evidence),
    verdict: 'equal'
  }))
  for (const [row, patch] of Object.entries(over)) {
    const found = base.find((e) => e.row === row)
    if (found) Object.assign(found, patch)
    else base.push({ row, ...patch })
  }
  return base
}

type Over = {
  harnu?: Metrics
  theirs?: Metrics
  harnu8100?: Metrics
  theirs8100?: Metrics
  results?: { harnu: unknown[]; theirs: unknown[] }
  entries?: Entry[]
}

function run(over: Over = {}): ReturnType<typeof judge> {
  return judge({
    rows: ROWS,
    results: over.results ?? {
      harnu: [result('harnu', 3600, over.harnu), result('harnu', 8100, over.harnu8100)],
      theirs: [result('ai-memory', 3600, over.theirs), result('ai-memory', 8100, over.theirs8100)]
    },
    verdicts: over.entries ?? entries(),
    readSpec
  })
}
const verdictOf = (row: string, over: Over = {}): string =>
  run(over).rows.find((r) => r.row === row)!.verdict

/** Both numbers of one count key, put on the track that is judged. */
const counts = (key: string, harnu: number, theirs: number, of = 48): Over => ({
  harnu: { [key]: { value: harnu, of } },
  theirs: { [key]: { value: theirs, of } }
})
const plain = (key: string, harnu: number, theirs: number): Over => ({
  harnu: { [key]: { value: harnu } },
  theirs: { [key]: { value: theirs } }
})

describe('memory-bench-rows', () => {
  it('reads the 41 rows as the spec table gives them', () => {
    expect(ROWS.map((r) => r.row).sort()).toEqual([...IDS].sort())
    const of = (evidence: string): string =>
      ROWS.filter((r) => r.evidence === evidence)
        .map((r) => r.row)
        .join(' ')
    expect(of('bench')).toBe('R02 R04 R05 R07 R08 R11 R13 R14 R15 R19b R21 R22 R27 R28 N3 N4')
    expect(of('read')).toBe('R17 R18 R19 R24 R25 R26 R29 R35 R36')
    expect(Object.fromEntries(ROWS.filter((r) => r.keys).map((r) => [r.row, r.keys]))).toEqual({
      R02: ['boot.crash'],
      R04: ['cases.short'],
      R05: ['cases.toolOutput'],
      R07: ['cases.history'],
      R08: ['boot.clean'],
      R11: ['boot.compact'],
      R13: ['chars.readPage'],
      R14: ['right.pages.plain', 'right.pages.reworded'],
      R15: ['right.sessions.plain', 'right.sessions.reworded'],
      R19b: ['chars.text'],
      R21: ['cases.conflicts', 'cases.missingFile'],
      R22: ['cases.expired'],
      R27: ['secrets.leaked'],
      R28: ['cases.excluded'],
      N3: ['right.reworded.en', 'right.reworded.pt'],
      N4: ['ms.p50']
    })
  })

  it('leaves the page read out of the verdict when ai-memory needed a second one', () => {
    const second = { 'chars.readPage.next': { value: 60_000 } }
    // Whichever side the two numbers would favour.
    for (const [ours, theirs] of [
      [12_460, 70_000],
      [70_000, 12_460]
    ]) {
      const out = run({
        harnu: { 'chars.readPage': { value: ours } },
        theirs: { 'chars.readPage': { value: theirs }, ...second }
      })
      const row = out.rows.find((r) => r.row === 'R13')!
      expect(row.verdict).toBe('not compared')
      expect(row.harnu).toContain(`chars.readPage ${ours}`)
      expect(row.theirs).toContain(`chars.readPage ${theirs}`)
      expect(row.note).toMatch(/second read.*not compared/)
      expect(out.counts).toMatchObject({ worse: 0, unknown: 0, equal: 40, 'not compared': 1 })
      expect(out.ok).toBe(true)
      expect(render(out)).toMatch(/\| R13 \|.*\| not compared \|/)
    }
    // Harnu's own second read is its window: with none on the other side, the row is judged.
    const ours = { 'chars.readPage': { value: 126 }, 'chars.readPage.next': { value: 100 } }
    expect(verdictOf('R13', { harnu: ours, theirs: { 'chars.readPage': { value: 100 } } })).toBe(
      'worse'
    )
    // A number that is missing is still unknown, second read or not.
    expect(verdictOf('R13', { theirs: { 'chars.readPage': { value: -1 }, ...second } })).toBe(
      'unknown'
    )
  })

  it('applies margins and refuses weak evidence', () => {
    expect(run().counts).toEqual({ worse: 0, equal: 41, better: 0, 'by-choice': 0, unknown: 0 })
    expect(run().ok).toBe(true)

    // right.*: behind by more than max(2, 5 % of the subset)
    const pages = 'right.pages.plain'
    expect(verdictOf('R14', counts(pages, 40, 42))).toBe('equal') // 5 % of 48 is 2.4
    expect(verdictOf('R14', counts(pages, 40, 43))).toBe('worse')
    expect(verdictOf('R14', counts(pages, 43, 40))).toBe('better')
    const sessions = 'right.sessions.plain'
    expect(verdictOf('R15', counts(sessions, 18, 20, 20))).toBe('equal') // the floor of 2
    expect(verdictOf('R15', counts(sessions, 17, 20, 20))).toBe('worse')
    expect(verdictOf('R14', counts(pages, 133, 140, 140))).toBe('equal')
    expect(verdictOf('R14', counts(pages, 132, 140, 140))).toBe('worse')
    // a row with several keys, and the second track
    expect(verdictOf('R14', counts('right.pages.reworded', 1, 20))).toBe('worse')
    expect(verdictOf('R14', counts('agent.right.pages.plain', 1, 20))).toBe('worse')
    expect(verdictOf('R22', counts('agent.cases.expired', 1, 2, 3))).toBe('worse')

    // boot.* and cases.*: one more case is enough
    expect(verdictOf('R02', counts('boot.crash', 2, 3, 3))).toBe('worse')
    expect(verdictOf('R02', counts('boot.crash', 3, 2, 3))).toBe('better')
    expect(verdictOf('R21', counts('cases.missingFile', 2, 3, 3))).toBe('worse')

    // secrets: no margin, and a shape ai-memory masks counts even when the totals match
    const leaked = (harnu: string[], theirs: string[]): string =>
      verdictOf('R27', {
        harnu: { 'secrets.leaked': { value: harnu, of: 10 } },
        theirs: { 'secrets.leaked': { value: theirs, of: 10 } }
      })
    expect(leaked(['a'], ['b', 'c'])).toBe('worse')
    expect(leaked(['a'], [])).toBe('worse')
    expect(leaked(['a'], ['a'])).toBe('equal')
    expect(leaked([], ['a'])).toBe('better')

    // ms.p50: slower by more than 25 % AND more than 100 ms, at either size, either track
    expect(verdictOf('N4', plain('ms.p50', 200, 100))).toBe('equal')
    expect(verdictOf('N4', plain('ms.p50', 201, 100))).toBe('worse')
    expect(verdictOf('N4', plain('ms.p50', 1000, 850))).toBe('equal')
    expect(verdictOf('N4', plain('ms.p50', 100, 201))).toBe('better')
    const slow = { 'agent.ms.p50': { value: 900 } }
    expect(verdictOf('N4', { harnu8100: slow })).toBe('worse')

    // chars.*: smaller is better, 25 %
    expect(verdictOf('R13', plain('chars.readPage', 125, 100))).toBe('equal')
    expect(verdictOf('R13', plain('chars.readPage', 126, 100))).toBe('worse')
    expect(verdictOf('R19b', plain('chars.text', 100, 126))).toBe('better')

    // unsupported is not zero
    const none = { 'cases.history': 'unsupported' as const }
    expect(verdictOf('R07', { harnu: none })).toBe('worse')
    expect(verdictOf('R07', { theirs: none })).toBe('better')
    expect(verdictOf('R07', { harnu: none, theirs: none })).toBe('equal')

    // missing or unusable evidence is unknown
    const without = (tool: string, key: string): Over => {
      const r = [result(tool, 3600), result(tool, 8100)]
      delete r[0].metrics[key]
      const other = tool === 'harnu' ? 'ai-memory' : 'harnu'
      const rest = [result(other, 3600), result(other, 8100)]
      return {
        results: tool === 'harnu' ? { harnu: r, theirs: rest } : { harnu: rest, theirs: r }
      }
    }
    expect(verdictOf('R02', without('harnu', 'boot.crash'))).toBe('unknown')
    expect(verdictOf('R02', without('ai-memory', 'boot.crash'))).toBe('unknown')
    expect(verdictOf('R14', without('harnu', 'agent.right.pages.plain'))).toBe('unknown')
    expect(verdictOf('R02', { results: { harnu: [result('harnu', 3600)], theirs: [] } })).toBe(
      'unknown'
    )
    expect(
      verdictOf('R02', {
        results: { harnu: [result('harnu', 500)], theirs: [result('ai-memory', 500)] }
      })
    ).toBe('unknown')
    expect(
      verdictOf('N4', {
        results: { harnu: [result('harnu', 3600)], theirs: [result('ai-memory', 3600)] }
      })
    ).toBe('unknown')
    expect(verdictOf('R14', { theirs: { [pages]: { value: 10, of: 20 } } })).toBe('unknown')
    expect(verdictOf('R02', counts('boot.crash', 0, 0, 0))).toBe('unknown')
    expect(verdictOf('R02', { harnu: { 'boot.crash': { value: '3', of: 3 } } })).toBe('unknown')

    // probe and read rows: typed, with evidence of an allowed kind on both sides
    const noR01 = entries().filter((e) => e.row !== 'R01')
    expect(verdictOf('R01', { entries: noR01 })).toBe('unknown')
    const typed = (row: string, patch: Partial<Entry>): string =>
      verdictOf(row, { entries: entries({ [row]: patch }) })
    expect(typed('R01', { verdict: 'worse' })).toBe('worse')
    expect(typed('R01', { verdict: undefined })).toBe('unknown')
    expect(typed('R01', { verdict: 'fine' })).toBe('unknown')
    expect(typed('R01', { harnu: { kind: 'probe', text: ' ' } })).toBe('unknown')
    expect(typed('R01', { theirs: undefined })).toBe('unknown')
    expect(typed('R01', { harnu: side('read') })).toBe('unknown')
    expect(typed('R01', { theirs: side('read') })).toBe('unknown')
    expect(typed('R17', { harnu: side('read'), theirs: side('read') })).toBe('equal')
    // N1 and N2: reading is enough for ai-memory only
    for (const row of ['N1', 'N2']) {
      expect(typed(row, { theirs: side('read') })).toBe('equal')
      expect(typed(row, { harnu: side('read') })).toBe('unknown')
    }

    // bench rows are computed: nothing typed, nothing read
    expect(typed('R02', { verdict: 'better' })).toBe('unknown')
    expect(typed('R02', { harnu: side('read') })).toBe('unknown')
    expect(typed('R02', { harnu: side('bench') })).toBe('equal')
    const behind = counts('boot.crash', 0, 3, 3)
    expect(verdictOf('R02', { ...behind, entries: entries({ R02: { verdict: 'better' } }) })).toBe(
      'worse'
    )

    // by-choice needs a resolved decision in an approved spec
    const chose = (decision: string | undefined, row = 'R25'): string =>
      typed(row, { verdict: 'by-choice', decision })
    expect(chose(undefined)).toBe('unknown')
    expect(chose(`${PARITY}#D-3`)).toBe('by-choice')
    expect(chose(`${APPROVED}#D-1`)).toBe('unknown')
    expect(chose(`${PARITY}#D-9`)).toBe('unknown')
    expect(chose(`${DRAFT}#D-1`)).toBe('unknown')
    expect(chose('docs/specs/2099-01-01-gone/spec.md#D-1')).toBe('unknown')
    expect(chose('D-3')).toBe('unknown')
    const accepted = entries({ R21: { verdict: 'by-choice', decision: `${STORE}#D-4` } })
    const disagreeing = counts('cases.conflicts', 0, 3, 3)
    expect(verdictOf('R21', { ...disagreeing, entries: accepted })).toBe('by-choice')
    expect(verdictOf('R21', { results: { harnu: [], theirs: [] }, entries: accepted })).toBe(
      'unknown'
    )
    expect(run({ ...disagreeing, entries: accepted }).ok).toBe(true)

    // one worse or one unknown and it is not "not inferior"
    expect(run(behind).ok).toBe(false)
    expect(run({ entries: noR01 }).ok).toBe(false)
  })

  it('refuses input it cannot trust', () => {
    const good = [result('harnu', 3600)]
    const theirs = [result('ai-memory', 3600)]
    const bad =
      (results: { harnu: unknown[]; theirs: unknown[] }, verdicts = entries()) =>
      () =>
        judge({ rows: ROWS, results, verdicts, readSpec })
    expect(bad({ harnu: theirs, theirs: good })).toThrow(/tool/)
    expect(bad({ harnu: [{ ...good[0], schema: 2 }], theirs })).toThrow(/schema/)
    expect(bad({ harnu: [good[0], good[0]], theirs })).toThrow(/3600/)
    expect(
      bad({ harnu: [good[0], { ...result('harnu', 8100), commit: 'other' }], theirs })
    ).toThrow(/commit/)
    expect(bad({ harnu: good, theirs: [{ ...theirs[0], set: 'seed' }] })).toThrow(/set/)
    expect(bad({ harnu: good, theirs }, [...entries(), { row: 'R99' }])).toThrow(/R99/)
    expect(bad({ harnu: good, theirs }, [...entries(), entries()[0]])).toThrow(/twice/)
    expect(() =>
      judge({ rows: ROWS.slice(1), results: { harnu: [], theirs: [] }, verdicts: [], readSpec })
    ).toThrow(/41/)
  })

  it('prints the table and exits 0 only when nothing is worse or unknown', () => {
    const dir = mkdtempSync(join(realTmpdir(), 'memory-bench-rows-'))
    try {
      const put = (name: string, value: unknown): string => {
        const file = join(dir, name)
        writeFileSync(file, JSON.stringify(value))
        return file
      }
      const args = (harnu: Metrics = {}): string[] => [
        SCRIPT,
        '--harnu',
        put('h36.json', result('harnu', 3600, harnu)),
        '--harnu',
        put('h81.json', result('harnu', 8100)),
        '--theirs',
        put('t36.json', result('ai-memory', 3600)),
        '--theirs',
        put('t81.json', result('ai-memory', 8100)),
        '--verdicts',
        put('v.json', entries())
      ]
      const cli = (argv: string[]): { status: number | null; out: string; err: string } => {
        const r = spawnSync(process.execPath, argv, { encoding: 'utf8' })
        return { status: r.status, out: r.stdout, err: r.stderr }
      }

      const pass = cli(args())
      expect(pass.status).toBe(0)
      expect(pass.out).toContain('| R02 |')
      expect(pass.out).toContain('worse 0 · equal 41 · better 0 · by-choice 0 · unknown 0')
      expect(pass.out.trimEnd().endsWith('not inferior')).toBe(true)

      const fail = cli(args({ 'boot.crash': { value: 1, of: 48 } }))
      expect(fail.status).toBe(1)
      expect(fail.out).toContain('boot.crash 1/48')
      expect(fail.out).toContain('worse: R02')
      expect(fail.out.trimEnd().endsWith('not inferior')).toBe(false)

      const empty = cli([SCRIPT])
      expect(empty.status).toBe(1)
      expect(empty.out).toContain('unknown 41')

      expect(cli([SCRIPT, '--verdicts', join(dir, 'missing.json')])).toMatchObject({
        status: 1,
        out: ''
      })
      expect(cli([SCRIPT, '--nope']).err).toContain('--nope')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('gives its exit code through a symlinked path', () => {
    const dir = mkdtempSync(join(realTmpdir(), 'memory-bench-rows-link-'))
    const link = join(dir, 'tree')
    symlinkSync(ROOT, link, 'junction')
    try {
      const r = spawnSync(process.execPath, [join(link, 'scripts/memory-bench-rows.mjs')], {
        encoding: 'utf8'
      })
      expect(r.status).toBe(1)
      expect(r.stdout).toContain('unknown 41')
    } finally {
      unlinkSync(link)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not judge secrets unless the same shapes were tried on both sides', () => {
    const secrets = (harnu: unknown, theirs: unknown): string =>
      verdictOf('R27', {
        harnu: { 'secrets.leaked': harnu as Metric },
        theirs: { 'secrets.leaked': theirs as Metric }
      })
    const ten = { value: [], of: 10 }
    expect(secrets({ value: [], of: 0 }, { value: [], of: 0 })).toBe('unknown')
    expect(secrets({ value: [] }, { value: [] })).toBe('unknown')
    expect(secrets({ value: [], of: 1 }, ten)).toBe('unknown')
    expect(secrets({ value: 0, of: 10 }, ten)).toBe('unknown')
    expect(secrets({ value: 'none', of: 10 }, ten)).toBe('unknown')
    expect(secrets({ value: [1], of: 10 }, ten)).toBe('unknown')
    expect(secrets({ value: ['a', 'a'], of: 10 }, ten)).toBe('unknown')
    expect(secrets({ value: ['a', 'b'], of: 1 }, { value: [], of: 1 })).toBe('unknown')
  })

  it('takes by-choice only through the decision that accepts the row', () => {
    expect(
      Object.fromEntries(
        ROWS.filter((r) => r.acceptedBy).map((r) => [
          r.row,
          `${r.acceptedBy!.decision} ${r.acceptedBy!.option}`
        ])
      )
    ).toEqual({
      R10: `${PARITY}#D-6 (a)`,
      R14: `${SEARCH}#D-1 (a)`,
      R18: `${SEARCH}#D-1 (a)`,
      R19: `${PARITY}#D-3 (a)`,
      R21: `${STORE}#D-4 (a)`,
      R22: `${STORE}#D-5 (a)`,
      R24: `${PARITY}#D-3 (a)`,
      R25: `${PARITY}#D-3 (a)`,
      R26: `${PARITY}#D-3 (a)`,
      N1: `${EVERY}#D-1 the brief`,
      N3: `${SEARCH}#D-1 (a)`
    })
    // every named decision is a row of a spec in this repository
    for (const { acceptedBy } of ROWS.filter((r) => r.acceptedBy)) {
      const [file, id] = acceptedBy!.decision.split('#')
      expect(readFileSync(join(ROOT, file), 'utf8')).toMatch(new RegExp(`^\\| ${id} +\\|`, 'm'))
    }

    const behind = counts('boot.crash', 0, 3, 3)
    const claim = (row: string, decision: string, over: Over = {}): string =>
      verdictOf(row, { ...over, entries: entries({ [row]: { verdict: 'by-choice', decision } }) })
    for (const row of ROWS.filter((r) => r.acceptedBy)) {
      expect(claim(row.row, row.acceptedBy!.decision)).toBe('by-choice')
    }
    // another row or another decision is refused: the row keeps what was measured, or is unknown
    expect(claim('R02', `${PARITY}#D-3`, behind)).toBe('worse')
    expect(claim('R02', `${PARITY}#D-3`)).toBe('equal')
    expect(
      claim('R27', `${PARITY}#D-1`, { harnu: { 'secrets.leaked': { value: ['a'], of: 10 } } })
    ).toBe('worse')
    expect(claim('R21', `${STORE}#D-5`, counts('cases.conflicts', 0, 3, 3))).toBe('worse')
    expect(claim('R25', `${SEARCH}#D-1`)).toBe('unknown')
    expect(claim('R01', `${PARITY}#D-3`)).toBe('unknown')

    // resolved for another option, or saying no option, it accepts nothing
    const under = (text: string): string =>
      judge({
        rows: ROWS,
        results: { harnu: [], theirs: [] },
        verdicts: entries({ R25: { verdict: 'by-choice', decision: `${PARITY}#D-3` } }),
        readSpec: () => text
      }).rows.find((r) => r.row === 'R25')!.verdict
    expect(under(decided({ 'D-3': '(a)' }))).toBe('by-choice')
    expect(under(decided({ 'D-3': '(b)' }))).toBe('unknown')
    expect(under(decided({ 'D-3': '(a)' }).replace('decided · chosen: (a)', 'resolved'))).toBe(
      'unknown'
    )
    expect(under(decided({ 'D-3': '(a)' }, 'draft'))).toBe('unknown')
    // a status that names the option without saying it was decided
    expect(under(decided({ 'D-3': '(a)' }).replace('decided ·', 'open ·'))).toBe('unknown')

    // measured worse is written beside by-choice
    const table = render(
      run({
        ...counts('cases.expired', 0, 3, 3),
        entries: entries({ R22: { verdict: 'by-choice', decision: `${STORE}#D-5` } })
      })
    )
    expect(table).toMatch(/^\| R22 \|[^|]*\| by-choice \(measured worse\) \|/m)
    expect(table).not.toMatch(/^\| R25 .*measured worse/m)
  })

  it('takes by-choice only on complete and allowed evidence', () => {
    const rowOf = (row: string): Row => ROWS.find((r) => r.row === row)!
    const claimed = (row: string, patch: Partial<Entry> = {}): Entry[] =>
      entries({
        [row]: { verdict: 'by-choice', decision: rowOf(row).acceptedBy!.decision, ...patch }
      })
    const judged = (row: string, over: Over, patch: Partial<Entry> = {}): string =>
      verdictOf(row, { ...over, entries: claimed(row, patch) })
    /** The key left out of one side's result with 3,600 pages. */
    const missing = (tool: 'harnu' | 'ai-memory', key: string, over: Metrics): Over => {
      const of = (name: string): ReturnType<typeof result>[] => {
        const found = [result(name, 3600, name === 'harnu' ? over : {}), result(name, 8100)]
        if (name === tool) delete found[0].metrics[key]
        return found
      }
      return { results: { harnu: of('harnu'), theirs: of('ai-memory') } }
    }

    // a bench row: measured worse, then accepted, only when every key was measured
    const worse: Metrics = { 'cases.conflicts': { value: 0, of: 48 } }
    expect(judged('R21', { harnu: worse })).toBe('by-choice')
    expect(judged('R21', { harnu: worse }, { harnu: side('probe'), theirs: side('probe') })).toBe(
      'by-choice'
    )
    for (const tool of ['harnu', 'ai-memory'] as const) {
      expect(judged('R21', missing(tool, 'cases.missingFile', worse)), tool).toBe('unknown')
      const expired: Metrics = { 'cases.expired': { value: 0, of: 48 } }
      expect(judged('R22', missing(tool, 'agent.cases.expired', expired)), tool).toBe('unknown')
    }
    // and only when the evidence typed beside it is allowed
    for (const who of ['harnu', 'theirs'] as const) {
      expect(judged('R21', { harnu: worse }, { [who]: side('read') }), who).toBe('unknown')
      expect(judged('R21', { harnu: worse }, { [who]: { kind: 'probe', text: 'x' } }), who).toBe(
        'unknown'
      )
      expect(judged('R21', {}, { [who]: side('read') }), who).toBe('unknown')
    }

    // a probe or read row: allowed evidence on both sides
    for (const row of ['R18', 'R19', 'R24', 'R25', 'R26', 'N1']) {
      expect(judged(row, {}), row).toBe('by-choice')
      for (const who of ['harnu', 'theirs'] as const) {
        const kind = rowOf(row).evidence
        for (const given of [undefined, side('bench'), { kind, text: 'x' }]) {
          expect(judged(row, {}, { [who]: given }), `${row} ${who} ${given?.kind}`).toBe('unknown')
        }
      }
    }
    expect(judged('N1', {}, { harnu: side('read') })).toBe('unknown')
  })

  it('reads every search key on both tracks', () => {
    const searched: [string, string][] = [
      ['R04', 'cases.short'],
      ['R05', 'cases.toolOutput'],
      ['R07', 'cases.history'],
      ['R28', 'cases.excluded'],
      ['R22', 'cases.expired'],
      ['R14', 'right.pages.plain'],
      ['R14', 'right.pages.reworded'],
      ['R15', 'right.sessions.plain'],
      ['R15', 'right.sessions.reworded'],
      ['N3', 'right.reworded.en'],
      ['N3', 'right.reworded.pt']
    ]
    for (const track of ['', 'agent.']) {
      for (const [row, key] of searched) {
        expect(verdictOf(row, counts(`${track}${key}`, 1, 20)), `${track}${key}`).toBe('worse')
      }
      expect(verdictOf('N4', plain(`${track}ms.p50`, 900, 100)), `${track}ms.p50`).toBe('worse')
    }
  })

  it('opens with what was judged, and never passes a small set', () => {
    const text = render(run())
    expect(text.split('\n').slice(0, 2)).toEqual([
      'Harnu side: tool harnu · version 1 · commit abc1234 · set public · pages 3600, 8100',
      'ai-memory side: tool ai-memory · version 1 · commit abc1234 · set public · pages 3600, 8100'
    ])
    expect(render(run({ results: { harnu: [], theirs: [] } }))).toMatch(/^Harnu side: no result/)

    for (const field of ['version', 'commit', 'set', 'pages']) {
      const r: Record<string, unknown> = result('harnu', 3600)
      delete r[field]
      expect(
        () =>
          judge({
            rows: ROWS,
            results: { harnu: [r], theirs: [] },
            verdicts: entries(),
            readSpec
          }),
        field
      ).toThrow(new RegExp(field))
    }
    expect(() =>
      judge({
        rows: ROWS,
        results: {
          harnu: [result('harnu', 3600), { ...result('harnu', 8100), version: '2' }],
          theirs: []
        },
        verdicts: entries(),
        readSpec
      })
    ).toThrow(/version/)

    const smallest: [string, string, number][] = [
      ['R14', 'right.pages.plain', 48],
      ['R14', 'right.pages.reworded', 48],
      ['R15', 'right.sessions.plain', 20],
      ['R15', 'right.sessions.reworded', 20],
      ['N3', 'right.reworded.en', 34],
      ['N3', 'right.reworded.pt', 42]
    ]
    for (const [row, key, floor] of smallest) {
      for (const track of ['', 'agent.']) {
        const k = `${track}${key}`
        expect(verdictOf(row, counts(k, floor, floor, floor)), k).toBe('equal')
        expect(verdictOf(row, counts(k, floor - 1, floor - 1, floor - 1)), k).toBe('unknown')
      }
    }
    // the floor holds when the other tool lacks the capability
    expect(
      verdictOf('R14', {
        harnu: { 'right.pages.plain': { value: 2, of: 2 } },
        theirs: { 'right.pages.plain': 'unsupported' }
      })
    ).toBe('unknown')
  })

  it('judges no malformed value and asks evidence for a commit or a version', () => {
    const odd = (key: string, row: string, value: unknown): string =>
      verdictOf(row, { harnu: { [key]: value as Metric }, theirs: { [key]: 'unsupported' } })
    expect(odd('boot.crash', 'R02', {})).toBe('unknown')
    expect(odd('boot.crash', 'R02', null)).toBe('unknown')
    expect(odd('boot.crash', 'R02', 3)).toBe('unknown')
    expect(odd('boot.crash', 'R02', { value: 999, of: 48 })).toBe('unknown')
    expect(odd('boot.crash', 'R02', { value: -1, of: 48 })).toBe('unknown')
    expect(odd('boot.crash', 'R02', { value: 1.5, of: 48 })).toBe('unknown')
    expect(odd('boot.crash', 'R02', { value: 1, of: 2.5 })).toBe('unknown')
    expect(odd('chars.readPage', 'R13', { value: -5 })).toBe('unknown')
    expect(odd('boot.crash', 'R02', { value: 1, of: 3 })).toBe('better')

    const none = run({
      harnu: { 'cases.history': 'unsupported' },
      theirs: { 'cases.history': 'unsupported' }
    }).rows.find((r) => r.row === 'R07')!
    expect(none.verdict).toBe('equal')
    expect(none.note).toContain('cases.history unsupported on both sides')

    const said = (text: string, kind = 'probe'): string =>
      verdictOf('R17', { entries: entries({ R17: { harnu: { kind, text } } }) })
    for (const text of ['x', 'read the code', 'on 2026-12-24, 1234567 bytes', 'decided again']) {
      expect(said(text), text).toBe('unknown')
      expect(said(text, 'read'), text).toBe('unknown')
    }
    for (const text of [
      'memory-store.ts:12 at 811e96caf',
      'commit 6e63c512',
      'commit 1234567',
      'ai-memory v3.8.1',
      'app 0.3.46',
      'version 7'
    ]) {
      expect(said(text), text).toBe('equal')
    }
    // a probe row is not filled by a number typed as `bench`
    expect(verdictOf('R01', { entries: entries({ R01: { harnu: side('bench') } }) })).toBe(
      'unknown'
    )
  })

  it('names the owner of each row', () => {
    expect(
      Object.fromEntries(ROWS.filter((r) => r.owner.length).map((r) => [r.row, r.owner.join('')]))
    ).toEqual({
      R02: 'A',
      R04: 'C',
      R05: 'C',
      R07: 'CF',
      R11: 'A',
      R13: 'D',
      R14: 'B',
      R15: 'B',
      R18: 'B',
      R19b: 'E',
      R20: 'F',
      R21: 'DF',
      R22: 'D',
      R24: 'F',
      R27: 'C',
      R28: 'C',
      R31: 'DF',
      R32: 'E',
      N1: 'A',
      N2: 'A',
      N3: 'BE',
      N4: 'B'
    })
  })

  describe('the comparison of 2026-12-24', () => {
    const table = readFileSync(join(REPORT_DIR, 'comparison.md'), 'utf8')
      .split('\n')
      .filter((l) => /^\| (R\d\d|N\d)/.test(l))
      .map((l) => l.split('|').map((c) => c.trim()))
      .map((c) => {
        const [, id, title] = /^(\S+) (.*)$/.exec(c[1])!
        return {
          id,
          title,
          verdict: c[5].replaceAll('*', '').replace('different by choice', 'by-choice')
        }
      })

    const tally = (verdicts: string[]): Record<string, number> =>
      verdicts.reduce<Record<string, number>>((n, v) => ({ ...n, [v]: (n[v] ?? 0) + 1 }), {})

    it('gives each row its title, and counts 17 / 14 / 3 / 5 / 2', () => {
      expect(table.map((r) => [r.id, r.title])).toEqual(ROWS.map((r) => [r.row, r.title]))
      expect(tally(table.map((r) => r.verdict))).toEqual({
        worse: 17,
        equal: 14,
        better: 3,
        'by-choice': 5,
        unknown: 2
      })
    })

    it('keeps its verdicts only where the table allows its evidence', () => {
      // What it had: code and documents for ai-memory, no result file for either tool,
      // and for Harnu a test run or (N1) the comparing session itself.
      const first: Entry[] = table.map((r, i) => ({
        row: r.id,
        harnu: side(ROWS[i].evidence === 'read' || r.id === 'N2' ? 'read' : 'probe'),
        theirs: side('read'),
        ...(ROWS[i].evidence === 'bench' ? {} : { verdict: r.verdict }),
        ...(r.verdict === 'by-choice'
          ? { decision: r.id === 'R18' ? `${SEARCH}#D-1` : `${PARITY}#D-3` }
          : {})
      }))
      const out = run({ results: { harnu: [], theirs: [] }, entries: first })
      const kept = out.rows.filter((r) => r.verdict !== 'unknown')
      expect(kept.map((r) => `${r.row} ${r.verdict}`)).toEqual([
        'R17 equal',
        'R18 by-choice',
        'R19 by-choice',
        'R24 by-choice',
        'R25 by-choice',
        'R26 by-choice',
        'R29 equal',
        'R35 better',
        'R36 better',
        'N1 worse'
      ])
      for (const r of kept) expect(table.find((t) => t.id === r.row)!.verdict).toBe(r.verdict)
      expect(out.counts).toEqual({ worse: 1, equal: 2, better: 2, 'by-choice': 5, unknown: 31 })
    })
  })
})

describe('the speed pair', () => {
  type File = ReturnType<typeof result>
  const timed = (tool: string, pages: number, ms = 100, over: object = {}): File => ({
    ...result(tool, pages),
    ms: { cpus: 2 },
    metrics: { 'ms.p50': { value: ms }, 'agent.ms.p50': { value: ms } },
    ...over
  })
  const sizes = (tool: string, ms = 100): File[] => [timed(tool, 3600, ms), timed(tool, 8100, ms)]
  /** The judged runs as they are: 3,600 pages only, with a set the speed runs do not have. */
  const judgedAt = (tool: string, ms: number): File => ({
    ...result(tool, 3600, { 'ms.p50': { value: ms }, 'agent.ms.p50': { value: ms } }),
    set: 'public+holdout-final'
  })
  const paired = (
    speed: { harnuSpeed?: File[]; theirsSpeed?: File[] } = {},
    ms: { harnu?: number; theirs?: number; over?: Metrics } = {}
  ): ReturnType<typeof judge> => {
    const harnu = judgedAt('harnu', ms.harnu ?? 100)
    Object.assign(harnu.metrics, ms.over)
    return judge({
      rows: ROWS,
      results: {
        harnu: [harnu],
        theirs: [judgedAt('ai-memory', ms.theirs ?? 100)],
        harnuSpeed: sizes('harnu'),
        theirsSpeed: sizes('ai-memory'),
        ...speed
      },
      verdicts: entries(),
      readSpec
    })
  }
  const n4 = (out: ReturnType<typeof judge>) => out.rows.find((r) => r.row === 'N4')!

  it('fills the size the judged runs lack, and prints where each number is from', () => {
    const out = paired({}, { harnu: 90 })
    expect(n4(out).verdict).toBe('equal')
    for (const part of [
      'ms.p50 100 @3600 (speed runs)',
      'ms.p50 100 @8100 (speed runs)',
      'agent.ms.p50 100 @8100 (speed runs)',
      'ms.p50 90 @3600 (judged runs)'
    ]) {
      expect(n4(out).harnu).toContain(part)
    }
    expect(render(out)).toContain(
      'Harnu speed: tool harnu · version 1 · commit abc1234 · set public · pages 3600, 8100 · 2 CPUs'
    )
  })

  it('takes nothing but speed from the pair', () => {
    const loud = sizes('harnu').map((file) => ({
      ...file,
      metrics: { ...file.metrics, 'boot.crash': { value: 0, of: 48 } }
    }))
    const out = paired(
      { harnuSpeed: loud },
      { over: { 'right.reworded.en': { value: 1, of: 48 } } }
    )
    expect(out.rows.find((r) => r.row === 'R02')!.verdict).toBe('equal')
    // a key that is not speed still comes from the judged run
    expect(out.rows.find((r) => r.row === 'N3')!.verdict).toBe('worse')
  })

  it('is worse when either the pair or the judged runs say worse', () => {
    const slow = { harnuSpeed: sizes('harnu', 900) }
    expect(n4(paired(slow)).verdict).toBe('worse')
    expect(n4(paired({}, { harnu: 900 })).verdict).toBe('worse')
    const oneSize = { harnuSpeed: [timed('harnu', 3600), timed('harnu', 8100, 900)] }
    expect(n4(paired(oneSize)).verdict).toBe('worse')
  })

  it('stays unknown without the second size', () => {
    const half = { harnuSpeed: [timed('harnu', 3600)], theirsSpeed: [timed('ai-memory', 3600)] }
    expect(n4(paired(half)).verdict).toBe('unknown')
  })

  it('refuses a pair it cannot compare, and says why', () => {
    const second = (over: object): { harnuSpeed: File[] } => ({
      harnuSpeed: [timed('harnu', 3600), timed('harnu', 8100, 100, over)]
    })
    expect(() => paired({ theirsSpeed: [] })).toThrow(/needs both/)
    expect(() => paired({ harnuSpeed: sizes('ai-memory') })).toThrow(/speed result of tool "harnu"/)
    expect(() => paired({ theirsSpeed: [timed('ai-memory', 3600)] })).toThrow(/differs in size/)
    expect(() =>
      paired({ harnuSpeed: sizes('harnu').map((f) => ({ ...f, set: 'seed' })) })
    ).toThrow(/differs in set/)
    expect(() => paired(second({ set: 'seed' }))).toThrow(/differ in set/)
    expect(() => paired(second({ metrics: { 'ms.p50': { value: 1 } } }))).toThrow(
      /differs in track: .*no agent\.ms\.p50/
    )
    expect(() => paired(second({ ms: { cpus: 4 } }))).toThrow(/differs in CPU limit: 2 and 4/)
    expect(() => paired(second({ ms: undefined }))).toThrow(/does not say its CPU limit/)
    expect(() => paired(second({ commit: 'bbbbbbb2' }))).toThrow(/speed harnu results differ/)
  })

  it('changes nothing when it is not given', () => {
    const results = {
      harnu: [result('harnu', 3600), result('harnu', 8100)],
      theirs: [result('ai-memory', 3600), result('ai-memory', 8100)]
    }
    const plain = judge({ rows: ROWS, results, verdicts: entries(), readSpec })
    const empty = judge({
      rows: ROWS,
      results: { ...results, harnuSpeed: [], theirsSpeed: [] },
      verdicts: entries(),
      readSpec
    })
    expect(render(empty)).toBe(render(plain))
    expect(render(plain)).not.toMatch(/speed:|speed runs/)
    expect(n4(plain).harnu).toContain('ms.p50 100 @8100')
  })
})

describe('two sizes of ai-memory from two commits', () => {
  const run = (commit: string, pages: number, tool = 'ai-memory') => ({
    schema: 1,
    tool,
    version: '1.0.0',
    commit,
    set: 'public',
    pages,
    notes: ['history by hand'],
    metrics: {}
  })
  /** A git where `differs` names the paths whose object is not the same in the two commits. */
  const git = (differs: string[] = [], changed = '') => {
    return (args: string[]): string => {
      if (args[0] === 'diff') return changed
      const [commit, path] = args[1].split(':')
      return differs.some((part) => path.includes(part)) ? `${commit} ${path}` : path
    }
  }
  const judged = (theirs: object[], harnu: object[] = [], fake = git()) =>
    judge({
      rows: ROWS,
      results: { harnu, theirs },
      verdicts: [],
      readSpec: () => null,
      alike: (one: object, other: object) => measuredAlike(one, other, fake)
    })
  const two = [run('aaaaaaa1', 3600), run('bbbbbbb2', 8100)]

  it('takes them when both measured the same, and names both commits', () => {
    expect(render(judged(two))).toContain('of two commits, aaaaaaa1 and bbbbbbb2')
  })

  it('refuses them when the image or model pins differ', () => {
    expect(() => judged(two, [], git(['pins']))).toThrow(/commit: the pinned image or model/)
  })

  it('refuses them when the set differs', () => {
    expect(() => judged(two, [], git(['parity/public']))).toThrow(/commit: the set differs/)
  })

  it('refuses them when the adapter changed between them', () => {
    const changed = git([], 'scripts/memory-bench-aimemory.mjs\n')
    expect(() => judged(two, [], changed)).toThrow(/changed between them: .*aimemory/)
  })

  it('refuses them when their notes differ, or git cannot read a commit', () => {
    const other = { ...run('bbbbbbb2', 8100), notes: ['with an option'] }
    expect(() => judged([two[0], other])).toThrow(/notes of the two results differ/)
    const blind = (): string => {
      throw new Error('unknown revision')
    }
    expect(() => judged(two, [], blind)).toThrow(/git cannot read/)
  })

  it('refuses two commits on the Harnu side', () => {
    const ours = [run('aaaaaaa1', 3600, 'harnu'), run('bbbbbbb2', 8100, 'harnu')]
    expect(() => judged([], ours)).toThrow(/^harnu results differ in commit$/)
  })
})
