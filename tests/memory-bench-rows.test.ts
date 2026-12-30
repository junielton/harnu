import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { judge } from '../scripts/memory-bench-rows.mjs'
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
const SPECS: Record<string, string> = { [APPROVED]: spec('approved'), [DRAFT]: spec('draft') }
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
  text: 'a command and what it printed'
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

  it('applies margins and refuses weak evidence', () => {
    expect(run().counts).toEqual({ worse: 0, equal: 41, better: 0, 'by-choice': 0, unknown: 0 })
    expect(run().ok).toBe(true)

    // right.*: behind by more than max(2, 5 % of the subset)
    const pages = 'right.pages.plain'
    expect(verdictOf('R14', counts(pages, 40, 42))).toBe('equal') // 5 % of 48 is 2.4
    expect(verdictOf('R14', counts(pages, 40, 43))).toBe('worse')
    expect(verdictOf('R14', counts(pages, 43, 40))).toBe('better')
    expect(verdictOf('R14', counts(pages, 18, 20, 20))).toBe('equal') // the floor of 2
    expect(verdictOf('R14', counts(pages, 17, 20, 20))).toBe('worse')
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
    expect(chose(`${APPROVED}#D-1`)).toBe('by-choice')
    expect(chose(`${APPROVED}#D-2`)).toBe('by-choice')
    expect(chose(`${APPROVED}#D-3`)).toBe('unknown')
    expect(chose(`${APPROVED}#D-9`)).toBe('unknown')
    expect(chose(`${DRAFT}#D-1`)).toBe('unknown')
    expect(chose('docs/specs/2099-01-01-gone/spec.md#D-1')).toBe('unknown')
    expect(chose('D-1')).toBe('unknown')
    const accepted = entries({ R02: { verdict: 'by-choice', decision: `${APPROVED}#D-1` } })
    expect(verdictOf('R02', { ...behind, entries: accepted })).toBe('by-choice')
    expect(verdictOf('R02', { results: { harnu: [], theirs: [] }, entries: accepted })).toBe(
      'unknown'
    )
    expect(run({ ...behind, entries: accepted }).ok).toBe(true)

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
        ...(r.verdict === 'by-choice' ? { decision: `${APPROVED}#D-1` } : {})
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
