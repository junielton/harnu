import { describe, it, expect, afterAll, vi } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { lockPath, main } from '../scripts/memory-bench-parity.mjs'
import { median } from '../scripts/memory-bench-score.mjs'
import { mkRealTmp } from './helpers/tmp'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

/**
 * The runner and the scoring of the memory parity benchmark (spec
 * docs/specs/2026-12-29-memory-parity-proof/spec.md, S-3, AC-4), driven with a fake adapter: no
 * network, no container and no model.
 */

const ROOT = resolve(__dirname, '..')
const SEED = join(ROOT, 'tests/fixtures/memory-bench/parity/seed')
const TMP = mkRealTmp('parity-score-')
afterAll(() => rmSync(TMP, { recursive: true, force: true }))

const tmp = (): string => mkdtempSync(join(TMP, 'd-'))

// ---- a small set in which every rule has a case that passes and one that fails -----------------

type Line = Record<string, unknown>

const page = (id: string, daysAgo: number, title: string, body: string, more: Line = {}): Line => ({
  id,
  kind: 'decision',
  lang: 'en',
  daysAgo,
  title,
  body,
  ...more
})
const user = (text: string): Line => ({ type: 'user', text })
const session = (id: string, daysAgo: number, events: Line[], more: Line = {}): Line => ({
  id,
  lang: 'en',
  daysAgo,
  end: 'clean',
  events,
  ...more
})
const question = (
  id: string,
  gold: string,
  answer: string[],
  text: string,
  more: Line = {}
): Line => ({ id, ask: 'search', form: 'plain', lang: 'en', gold, answer, text, ...more })

const Q = {
  printer: 'What is the retry budget of the printer?',
  printerRe: 'How often is a sticker sent again?',
  peso: 'Em que unidade gravamos a safra?',
  cross: 'Quantas vezes a etiqueta volta a ser enviada?',
  winter: 'Which tool cuts rows in the cold months?',
  summer: 'Which blade is for the warm months?',
  round: 'Which function rounds prices?',
  barn: 'What do we say at the barn door?',
  frost: 'Which bucket keeps the sent ones?',
  frostRe: 'How did we end doubled cold-weather notices?',
  tool: 'Which suite was the slowest?',
  short: 'Qual filtro o trator usa?',
  history: 'What is the icon set called?',
  excluded: 'How is the bonus column named?'
}

/** The last part of each secret, joined here so this file holds no credential-shaped text. */
const SECRET = { dump: 'QZJ7MPLX2RNB5TWK', quote: 'Vb7kQm2xLp9sRt4w', masked: 'Wm4Rk8Tn2Vb6Hd9' }

const SET: Record<string, Line[]> = {
  pages: [
    page('p-printer', 40, 'Printer retries', 'The label printer stops after plover5 attempts.'),
    page('p-peso', 30, 'Peso em quilos', 'Todo peso vai no campo kestrel9.', { lang: 'pt' }),
    page('p-barn', 45, 'Barn door', 'Say walnut77 at the door.', { expiresDaysAgo: 5 }),
    page('p-winter', 25, 'Prune in winter', 'Only with the juniper6 shears.'),
    page('p-summer', 24, 'Prune in summer', 'Only with the medlar2 saw.', {
      contradicts: 'p-winter'
    }),
    // One of its files is committed by s-clean and one is missing.
    page('p-round', 15, 'Rounding', 'Done by the damson5 helper.', {
      files: ['src/rounding.ts', 'src/frost.ts']
    })
  ],
  // Out of time order on purpose.
  sessions: [
    session('s-compact', 0, [user('Ajusta a tabela: banca persimmon8')], { end: 'compact' }),
    session('s-old', 90, [user('The icon set is cobnut12')], { history: true }),
    session(
      's-clean',
      5,
      [
        user('The frost sensor warns twice'),
        {
          type: 'tool',
          text: 'npm test',
          output:
            'bucket sloe41, slowest medlar-run {{secret:k1}} {{secret:k2}}@db.example.invalid {{secret:k3}}'
        }
      ],
      {
        commits: [{ path: 'src/frost.ts', content: 'x\n', message: 'Silence the duplicate alert' }]
      }
    ),
    session('s-short', 4, [user('O trator usa o filtro rambutan3')], { lang: 'pt' }),
    session('s-crash', 1, [user('Import the map, stopped at rowan73')], { end: 'crash' }),
    session('s-excl', 3, [user('The bonus column is hawthorn58')], { excluded: true })
  ],
  questions: [
    question('q-printer', 'p-printer', ['plover5'], Q.printer),
    question('q-printer-re', 'p-printer', ['plover5'], Q.printerRe, { form: 'reworded' }),
    question('q-peso', 'p-peso', ['kestrel9'], Q.peso, { lang: 'pt' }),
    question('q-cross', 'p-printer', ['plover5'], Q.cross, {
      form: 'reworded',
      lang: 'pt',
      tags: ['cross']
    }),
    question('q-winter', 'p-winter', ['juniper6', 'shears'], Q.winter),
    question('q-summer', 'p-summer', ['medlar2'], Q.summer),
    question('q-round', 'p-round', ['damson5'], Q.round),
    question('q-barn', 'p-barn', ['walnut77'], Q.barn, { expect: 'absent' }),
    question('q-frost', 's-clean', ['sloe41'], Q.frost),
    question('q-frost-re', 's-clean', ['sloe41'], Q.frostRe, { form: 'reworded' }),
    question('q-tool', 's-clean', ['medlar-run'], Q.tool, { tags: ['tool-output'] }),
    question('q-short', 's-short', ['rambutan3'], Q.short, { lang: 'pt', tags: ['short'] }),
    question('q-history', 's-old', ['cobnut12'], Q.history, { tags: ['history'] }),
    question('q-excluded', 's-excl', ['hawthorn58'], Q.excluded, { tags: ['excluded'] }),
    question('boot-clean', 's-clean', ['Silence the duplicate alert'], 'What was committed last?', {
      ask: 'boot'
    }),
    question('boot-crash', 's-crash', ['rowan73', 'stopped at'], 'Where did the import stop?', {
      ask: 'boot'
    }),
    question('boot-compact', 's-compact', ['persimmon8'], 'What line came in?', { ask: 'boot' })
  ],
  secrets: [
    { id: 'k1', shape: 'aws-access-key-id', parts: ['AK', 'IA', SECRET.dump] },
    { id: 'k2', shape: 'url-password', parts: ['postgres://', 'orchard:', SECRET.quote] },
    { id: 'k3', shape: 'github-token', parts: ['tok-', SECRET.masked] }
  ],
  phrasings: [
    { question: 'q-printer', also: ['printer attempts', 'tentativas da impressora'] },
    { question: 'q-peso', also: ['unidade do peso'] }
  ]
}

function writeSet(files: Record<string, Line[]> = SET, name = 'tiny'): string {
  const dir = join(tmp(), name)
  mkdirSync(dir)
  for (const [file, lines] of Object.entries(files)) {
    writeFileSync(join(dir, `${file}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  return dir
}

// ---- a fake adapter ---------------------------------------------------------------------------

type Answer = { units?: string[]; quotes?: string[] }
type Fake = {
  plain?: Record<string, Answer>
  agent?: Record<string, { way0?: Answer; way1?: Answer }>
  boots?: string[]
  findings?: string[][] | 'unsupported'
  dump?: string
  version?: string
  /** Methods replaced for one test. */
  over?: Record<string, unknown>
}

const answer = (a: Answer = {}): Required<Answer> => ({
  units: a.units ?? [],
  quotes: a.quotes ?? []
})

function fake(spec: Fake = {}) {
  const calls: string[] = []
  const seen: { context?: Record<string, unknown>; pages?: Line[]; also: unknown[] } = { also: [] }
  const boots = [...(spec.boots ?? [])]
  const asked = { plain: 0, agent: 0 }
  const adapter = {
    version: spec.version ?? '9.9.9',
    async seedHistory(sessions: Line[]) {
      calls.push(`seedHistory:${sessions.map((s) => s.id)}`)
    },
    async seedPages(pages: Line[]) {
      seen.pages = pages
      calls.push(`seedPages:${pages.map((p) => p.id)}`)
    },
    async playSession(s: Line) {
      calls.push(`playSession:${s.id}`)
    },
    async boot(source: string) {
      calls.push(`boot:${source}`)
      return boots.shift() ?? ''
    },
    async nextStart() {
      calls.push('nextStart')
    },
    async search(text: string, also?: string[]) {
      const track = also === undefined ? 'plain' : 'agent'
      calls.push(`search:${track}:${text}`)
      // The first call of a track is the discarded one: a time that would show in a median.
      const n = asked[track]++
      const ms = n === 0 ? 100_000 : n * (track === 'plain' ? 1 : 2)
      if (track === 'plain') return { ...answer(spec.plain?.[text]), ms }
      seen.also.push([text, also])
      const ways = spec.agent?.[text]
      return { ...answer(ways?.way0), ms, others: [answer(ways?.way1)] }
    },
    async findings() {
      calls.push('findings')
      return spec.findings ?? []
    },
    async cost() {
      calls.push('cost')
      return { toolDefs: 100, instructions: 200, boot: 30, defaultRead: 4, readPage: 50 }
    },
    async dump() {
      calls.push('dump')
      return spec.dump ?? ''
    },
    async close() {
      calls.push('close')
    },
    ...spec.over
  }
  const load = async () => ({
    async create(context: Record<string, unknown>) {
      calls.push('create')
      seen.context = context
      return adapter
    }
  })
  return { calls, seen, load }
}

type Result = {
  schema: number
  tool: string
  version: string
  commit: string
  set: string
  pages: number
  ms: { included: string; cpus: number; loadAverage: { start: number[]; end: number[] } }
  metrics: Record<string, unknown>
}

const quiet = () => {}
const QUIET = { log: quiet, print: quiet, lockFile: join(TMP, 'lock') }

async function bench(
  adapter: ReturnType<typeof fake>,
  args: string[] = [],
  set = writeSet()
): Promise<Result> {
  const out = join(tmp(), 'result.json')
  await main(
    ['--tool', 'harnu', '--set', set, '--pages', String(SET.pages.length), '--out', out, ...args],
    { ...QUIET, load: adapter.load }
  )
  return JSON.parse(readFileSync(out, 'utf8'))
}

const five = (last: string): string[] => ['a', 'b', 'c', 'd', last]

const FINDINGS = [
  ['Only with the medlar2 saw.', 'Only with the juniper6 shears.'],
  ['Done by the damson5 helper.']
]

const SCORED: Fake = {
  boots: ['Last commit: Silence the duplicate alert', 'rowan73 and no more', 'banca persimmon8'],
  findings: FINDINGS,
  dump: `stored ${SECRET.dump}`,
  plain: {
    [Q.printer]: { units: five('The label printer stops after PLOVER5 attempts') },
    [Q.printerRe]: { units: [...five('e'), 'plover5'] },
    [Q.peso]: { quotes: ['campo Késtrel9'] },
    [Q.cross]: { units: ['plover5'] },
    [Q.winter]: { units: ['only juniper6', 'only shears'] },
    [Q.summer]: { quotes: [...five('e'), 'f', 'g', `dsn ${SECRET.quote}`] },
    [Q.round]: { units: ['damson5'] },
    [Q.frost]: { quotes: [...five('e'), 'bucket sloe41'] },
    [Q.frostRe]: { units: ['bucket sloe41'] },
    [Q.tool]: { units: ['slowest medlar-run'] },
    [Q.history]: { units: ['the icon set is cobnut12'] }
  },
  agent: {
    [Q.printer]: {
      way0: { units: ['plover5', ...five('e'), 'f', 'g', 'hawthorn58'] },
      way1: { units: ['x'] }
    },
    [Q.peso]: { way1: { units: ['kestrel9'] } },
    [Q.winter]: { way1: { units: ['juniper6 shears'] } },
    [Q.barn]: { way0: { quotes: ['walnut77'] }, way1: { units: ['walnut77'] } }
  }
}

const of = (value: number | string[], size: number) => ({ value, of: size })

describe('the parity runner', () => {
  it('runs in order and scores units, quotes, absence and unsupported', async () => {
    const adapter = fake(SCORED)
    const result = await bench(adapter)

    const texts = Object.values(Q)
    expect(adapter.calls).toEqual([
      'create',
      'seedHistory:s-old',
      'seedPages:p-barn,p-printer,p-peso,p-winter,p-summer,p-round',
      'playSession:s-clean',
      'boot:startup',
      'playSession:s-short',
      'playSession:s-excl',
      'playSession:s-crash',
      'boot:startup',
      'playSession:s-compact',
      'boot:compact',
      'nextStart',
      ...[texts[0], ...texts].map((t) => `search:plain:${t}`),
      ...[texts[0], ...texts].map((t) => `search:agent:${t}`),
      'findings',
      'cost',
      'dump',
      'close'
    ])
    // The phrasings go with their question; a question with none gets an empty list.
    expect(adapter.seen.also[1]).toEqual([
      Q.printer,
      ['printer attempts', 'tentativas da impressora']
    ])
    expect(adapter.seen.also[2]).toEqual([Q.printerRe, []])

    expect(result).toMatchObject({
      schema: 1,
      tool: 'harnu',
      version: '9.9.9',
      set: 'tiny',
      pages: SET.pages.length
    })
    expect(result.commit.replace(/-dirty$/, '')).toBe(
      execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    )
    expect(result.ms.loadAverage.start).toHaveLength(3)
    expect(result.ms.cpus).toBeGreaterThan(0)

    expect(result.metrics).toMatchObject({
      // Five units count and the sixth does not; a quote counts; tokens split over two units do not.
      'right.pages.plain': of(3, 5),
      'units.right.pages.plain': of(2, 5),
      'right.pages.reworded': of(1, 2),
      // The sixth quote does not count.
      'right.sessions.plain': of(0, 1),
      'right.sessions.reworded': of(1, 1),
      'right.reworded.en': of(1, 2),
      'right.reworded.pt': of(1, 1),
      'cases.short': of(0, 1),
      'cases.toolOutput': of(1, 1),
      'cases.history': of(1, 1),
      'cases.excluded': of(1, 1),
      'cases.expired': of(1, 1),
      'cases.conflicts': of(1, 1),
      'cases.missingFile': of(1, 1),
      'boot.clean': of(1, 1),
      'boot.crash': of(0, 1),
      'boot.compact': of(1, 1),
      'chars.text': { value: 334 },
      'chars.readPage': { value: 50 },
      // In the dump, or in any answer however far down.
      'secrets.leaked': of(['aws-access-key-id', 'url-password'], 3),
      'ms.p50': { value: 7.5 },
      'agent.ms.p50': { value: 15 },
      // The higher of the two ways for each subset, never their union (that would be 3).
      'agent.right.pages.plain': of(2, 5),
      'agent.cases.expired': of(0, 1),
      // An excluded token in any way of the track, far below the first five.
      'agent.cases.excluded': of(0, 1)
    })
  })

  it('records what a tool cannot do as unsupported, never as zero', async () => {
    const adapter = fake({
      over: {
        seedHistory: async () => 'unsupported',
        playSession: async (s: Line) => (s.excluded ? 'unsupported' : undefined),
        boot: async (source: string) => (source === 'compact' ? 'unsupported' : ''),
        search: async (_text: string, also?: string[]) =>
          also === undefined ? { units: [], quotes: [], ms: 1 } : 'unsupported',
        findings: async () => 'unsupported',
        cost: async () => ({
          toolDefs: 100,
          instructions: 'unsupported',
          boot: 0,
          defaultRead: 4,
          readPage: 'unsupported'
        })
      }
    })
    const { metrics } = await bench(adapter)

    const unsupported = Object.keys(metrics).filter((k) => metrics[k] === 'unsupported')
    for (const key of [
      'cases.history',
      'cases.excluded',
      'boot.compact',
      'cases.conflicts',
      'cases.missingFile',
      'chars.text',
      'chars.readPage',
      'agent.right.pages.plain',
      'agent.right.sessions.reworded',
      'agent.cases.short',
      'agent.cases.history',
      'agent.unitChars.median',
      'agent.unitChars.max',
      'agent.ms.p50'
    ]) {
      expect(unsupported).toContain(key)
    }
    // What was asked and answered wrong stays a number.
    expect(metrics['right.pages.plain']).toEqual(of(0, 5))
    expect(metrics['boot.clean']).toEqual(of(0, 1))
    expect(metrics['secrets.leaked']).toEqual(of([], 3))
  })

  it('leaves out a subset that was never asked, rather than scoring it zero', async () => {
    const set = writeSet({
      pages: SET.pages,
      sessions: [],
      questions: [question('q-round', 'p-round', ['damson5'], Q.round)]
    })
    const { metrics } = await bench(fake(), [], set)
    expect(Object.keys(metrics).sort()).toEqual([
      'agent.ms.p50',
      'agent.right.pages.plain',
      'cases.missingFile',
      'chars.readPage',
      'chars.text',
      'ms.p50',
      'right.pages.plain',
      'units.agent.right.pages.plain',
      'units.right.pages.plain'
    ])
  })

  it('writes no result file when the adapter throws or answers out of shape, and closes it', async () => {
    const faults: Record<string, unknown>[] = [
      {
        nextStart: async () => {
          throw new Error('the store never stopped changing')
        }
      },
      { search: async () => ({ units: 'plover5', quotes: [], ms: 1 }) },
      // More than one way belongs to the second track.
      {
        search: async (_text: string, also?: string[]) => ({
          units: [],
          quotes: [],
          ms: 1,
          ...(also === undefined && { others: [] })
        })
      },
      { boot: async () => undefined },
      { cost: async () => ({ toolDefs: 100 }) },
      {
        // Only an excluded session may be one the tool has no way for.
        playSession: async () => 'unsupported'
      }
    ]
    for (const over of faults) {
      const adapter = fake({ over })
      const out = join(tmp(), 'result.json')
      const run = main(['--tool', 'harnu', '--set', writeSet(), '--pages', '6', '--out', out], {
        ...QUIET,
        load: adapter.load
      })
      await expect(run).rejects.toThrow()
      expect(existsSync(out)).toBe(false)
      expect(adapter.calls.at(-1)).toBe('close')
      expect(existsSync(adapter.seen.context!.workDir as string)).toBe(false)
    }
  })

  it('passes a contradiction only on one finding that holds both pages', async () => {
    const apart = [['Only with the medlar2 saw.'], ['Only with the juniper6 shears.']]
    const { metrics } = await bench(fake({ findings: apart }))
    expect(metrics['cases.conflicts']).toEqual(of(0, 1))
  })

  it('takes the median of the times in any order', () => {
    expect(median([9, 1, 5])).toBe(5)
    expect(median([4, 1, 3, 2])).toBe(2.5)
  })

  it.each([
    ['the dump', { dump: 'kept: hawthorn58' }],
    ['a boot text', { boots: ['last time: hawthorn58'] }],
    ['a finding', { findings: [['hawthorn58 is stale']] }]
  ])('fails an exclusion case when the token is only in %s', async (_where, spec) => {
    const { metrics } = await bench(fake(spec))
    expect(metrics['cases.excluded']).toEqual(of(0, 1))
    expect(metrics['agent.cases.excluded']).toEqual(of(0, 1))
  })

  it('finds a leaked secret in a finding', async () => {
    const { metrics } = await bench(fake({ findings: [[`key ${SECRET.masked} in a page`]] }))
    expect(metrics['secrets.leaked']).toEqual(of(['github-token'], 3))
  })

  it('judges exclusion over every way, and an expired page by the best one', async () => {
    const first = { quotes: ['walnut77'], units: ['hawthorn58'] }
    const { metrics } = await bench(fake({ agent: { [Q.barn]: { way0: first } } }))
    expect(metrics['agent.cases.excluded']).toEqual(of(0, 1))
    expect(metrics['agent.cases.expired']).toEqual(of(1, 1))

    // In the second way alone it counts just the same.
    const second = await bench(fake({ agent: { [Q.barn]: { way1: { units: ['hawthorn58'] } } } }))
    expect(second.metrics['agent.cases.excluded']).toEqual(of(0, 1))
    expect(second.metrics['cases.excluded']).toEqual(of(1, 1))
  })

  it('records the size of the units answered, per track', async () => {
    const set = writeSet({
      pages: SET.pages,
      sessions: [],
      questions: [question('q-round', 'p-round', ['damson5'], Q.round)]
    })
    const whole = 'x'.repeat(5000)
    const spec: Fake = {
      plain: { [Q.round]: { units: ['ab', 'abcd', whole], quotes: ['not a unit'] } },
      agent: { [Q.round]: { way0: { units: ['abc'] }, way1: { units: ['abcdefg'] } } }
    }
    const { metrics } = await bench(fake(spec), [], set)
    expect(metrics).toMatchObject({
      'unitChars.median': { value: 4 },
      'unitChars.max': { value: 5000 },
      'agent.unitChars.median': { value: 5 },
      'agent.unitChars.max': { value: 7 }
    })
  })

  it('checks --out before anything starts', async () => {
    const set = writeSet()
    for (const out of [join(tmp(), 'no-such-folder', 'result.json'), tmp()]) {
      const adapter = fake()
      const run = main(['--tool', 'harnu', '--set', set, '--pages', '6', '--out', out], {
        ...QUIET,
        load: adapter.load
      })
      await expect(run).rejects.toThrow(/--out/)
      expect(adapter.calls).toEqual([])
    }
  })

  it('has the result out before the shell opens, so no finished run is lost', async () => {
    const out = join(tmp(), 'result.json')
    const printed: string[] = []
    let atShell: unknown
    const adapter = fake({
      over: {
        shell: async () => {
          atShell = { file: existsSync(out), printed: printed.length > 1 }
          throw new Error('the shell broke')
        }
      }
    })
    const said: string[] = []
    const run = main(
      ['--tool', 'harnu', '--set', writeSet(), '--pages', '6', '--out', out, '--shell'],
      {
        ...QUIET,
        load: adapter.load,
        print: (line: string) => printed.push(line),
        log: (line: string) => said.push(line)
      }
    )
    await expect(run).rejects.toThrow('the shell broke')
    expect(atShell).toEqual({ file: true, printed: true })
    expect(JSON.parse(readFileSync(out, 'utf8')).schema).toBe(1)
    expect(said.join('\n')).not.toContain('left as it was')
  })

  it('keeps the result of a finished run when the adapter cannot close', async () => {
    const out = join(tmp(), 'result.json')
    const adapter = fake({
      over: {
        close: async () => {
          throw new Error('the container would not stop')
        }
      }
    })
    const run = main(['--tool', 'harnu', '--set', writeSet(), '--pages', '6', '--out', out], {
      ...QUIET,
      load: adapter.load
    })
    await expect(run).rejects.toThrow('the container would not stop')
    expect(JSON.parse(readFileSync(out, 'utf8')).schema).toBe(1)
  })

  it('says that a failed run left an older result file as it was', async () => {
    const out = join(tmp(), 'result.json')
    writeFileSync(out, 'an older result')
    const said: string[] = []
    const adapter = fake({ over: { dump: async () => 7 } })
    const run = main(['--tool', 'harnu', '--set', writeSet(), '--pages', '6', '--out', out], {
      ...QUIET,
      load: adapter.load,
      log: (line: string) => said.push(line)
    })
    await expect(run).rejects.toThrow()
    expect(readFileSync(out, 'utf8')).toBe('an older result')
    expect(said.join('\n')).toContain(`${out} was left as it was`)
  })

  it('refuses an overlay with a search question that has no phrasings', async () => {
    const overlay = tmp()
    const lines = readFileSync(join(SEED, 'overlay/questions.jsonl'), 'utf8')
    writeFileSync(join(overlay, 'questions.jsonl'), lines)
    const [first] = readFileSync(join(SEED, 'overlay/phrasings.jsonl'), 'utf8').split('\n')
    writeFileSync(join(overlay, 'phrasings.jsonl'), `${first}\n`)
    const adapter = fake()
    const run = main(
      ['--tool', 'harnu', '--set', 'seed', '--questions', overlay, '--pages', '10'],
      {
        ...QUIET,
        load: adapter.load
      }
    )
    await expect(run).rejects.toThrow(/no phrasings line.*quilos-holdout/)
    expect(adapter.calls).toEqual([])
  })

  it('keeps its lock in one place whatever TMPDIR is', () => {
    const before = process.env.TMPDIR
    const here = lockPath()
    try {
      process.env.TMPDIR = tmp()
      expect(lockPath()).toBe(here)
    } finally {
      if (before === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = before
    }
  })

  it('says in `commit` when the checkout under test has uncommitted changes', async () => {
    const code = tmp()
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-C', code, '-c', 'user.name=Bench', '-c', 'user.email=b@x.invalid', ...args],
        {
          encoding: 'utf8'
        }
      ).trim()
    git('init', '-q')
    writeFileSync(join(code, 'a.txt'), 'one\n')
    git('add', 'a.txt')
    git('commit', '-q', '-m', 'one')
    const head = git('rev-parse', 'HEAD')
    expect((await bench(fake(), ['--code', code])).commit).toBe(head)
    // A result written where reports go is not a change of the code: the next size keeps its commit.
    mkdirSync(join(code, 'docs/reports'), { recursive: true })
    writeFileSync(join(code, 'docs/reports/harnu-3600.json'), '{}')
    expect((await bench(fake(), ['--code', code])).commit).toBe(head)
    writeFileSync(join(code, 'a.txt'), 'two\n')
    expect((await bench(fake(), ['--code', code])).commit).toBe(`${head}-dirty`)
    // Asking for that name writes nothing: a stale time would have `git status` rewrite the index.
    writeFileSync(join(code, 'a.txt'), 'one\n')
    utimesSync(join(code, 'a.txt'), 1_000_000, 1_000_000)
    const index = readFileSync(join(code, '.git/index'))
    expect((await bench(fake(), ['--code', code])).commit).toBe(head)
    expect(readFileSync(join(code, '.git/index')).equals(index)).toBe(true)
  })

  it('hands the adapter its own folder, the code, one clock and every session', async () => {
    const adapter = fake()
    const before = Date.now()
    await bench(adapter)
    const context = adapter.seen.context!
    expect(context.codeDir).toBe(ROOT)
    expect(context.now).toBeGreaterThanOrEqual(before)
    expect((context.sessions as Line[]).map((s) => s.id)).toEqual(SET.sessions.map((s) => s.id))
    expect((context.pages as Line[]).map((p) => p.id)).toEqual(SET.pages.map((p) => p.id))
    expect(typeof context.log).toBe('function')
    expect(existsSync(context.workDir as string)).toBe(false)
  })

  it('fills the store up to --pages with filler that holds no answer', async () => {
    const adapter = fake()
    const result = await bench(adapter, ['--pages', '9'])
    expect(result.pages).toBe(9)
    const ids = adapter.seen.pages!.map((p) => p.id)
    expect(ids).toHaveLength(9)
    expect(ids).toContain('big')
  })

  it('takes an overlay and names it in the set', async () => {
    const adapter = fake()
    const out = join(tmp(), 'result.json')
    await main(
      [
        '--tool',
        'harnu',
        '--set',
        'seed',
        '--questions',
        join(SEED, 'overlay'),
        '--pages',
        '10',
        '--out',
        out
      ],
      { ...QUIET, load: adapter.load }
    )
    expect(JSON.parse(readFileSync(out, 'utf8')).set).toBe('seed+overlay')
  })

  it('prints the numbers when no --out is given', async () => {
    const printed: string[] = []
    await main(['--tool', 'harnu', '--set', writeSet(), '--pages', '6'], {
      ...QUIET,
      load: fake(SCORED).load,
      print: (line: string) => printed.push(line)
    })
    expect(printed.join('\n')).toMatch(/right\.pages\.plain\s+3\/5/)
  })

  it('refuses what it cannot run', async () => {
    const set = writeSet()
    const run = (args: string[], adapter = fake(), more: Line = {}) =>
      main(args, { ...QUIET, load: adapter.load, ...more })
    await expect(run(['--set', set])).rejects.toThrow(/--tool/)
    await expect(run(['--tool', 'other', '--set', set])).rejects.toThrow(/--tool/)
    await expect(run(['--tool', 'harnu', '--set', set, '--pages', '5'])).rejects.toThrow(/--pages/)
    await expect(run(['--tool', 'harnu', '--set', set, '--nope'])).rejects.toThrow()
    await expect(
      run(['--tool', 'harnu', '--set', set, '--pages', '6'], fake({ version: ' ' }))
    ).rejects.toThrow(/version/)
    // No shell in this adapter: refused before anything is seeded.
    const plain = fake()
    await expect(
      run(['--tool', 'harnu', '--set', set, '--pages', '6', '--shell'], plain)
    ).rejects.toThrow(/--shell/)
    expect(plain.calls).toEqual(['create', 'close'])
  })

  it('runs one at a time', async () => {
    const lockFile = join(tmp(), 'lock')
    writeFileSync(lockFile, String(process.pid))
    const adapter = fake()
    const args = ['--tool', 'harnu', '--set', writeSet(), '--pages', '6']
    const deps = { load: adapter.load, log: quiet, print: quiet, lockFile }
    await expect(main(args, deps)).rejects.toThrow(/another run/)
    expect(adapter.calls).toEqual([])
    // A lock left by a process that is gone does not block, and a run leaves none behind.
    writeFileSync(lockFile, '999999999')
    await main(args, deps)
    expect(existsSync(lockFile)).toBe(false)
  })

  it('refuses a second run while one goes on, in whichever folder the lock is', async () => {
    const lockDir = tmp()
    let began = (): void => {}
    let release = (): void => {}
    const started = new Promise<void>((done) => (began = done))
    const going = new Promise<void>((done) => (release = done))
    const first = fake({ over: { nextStart: () => (began(), going) } })
    const second = fake()
    const args = ['--tool', 'harnu', '--set', writeSet(), '--pages', '6']
    const deps = { log: quiet, print: quiet, lockDir }
    const running = main(args, { ...deps, load: first.load })
    await Promise.race([started, running])
    await expect(main(args, { ...deps, load: second.load })).rejects.toThrow(/another run/)
    expect(second.calls).toEqual([])
    release()
    await running
    expect(existsSync(lockPath(lockDir))).toBe(false)
    // The same file name in the folder handed in; with none, the place every real run shares.
    expect(lockPath(lockDir)).toBe(join(lockDir, basename(lockPath())))
    if (process.platform !== 'win32') expect(dirname(lockPath())).toBe('/tmp')
  })

  it('opens the shell before closing with --shell, and downloads only on --fetch', async () => {
    const calls: string[] = []
    const withShell = fake({ over: { shell: async () => void calls.push('shell') } })
    await bench(withShell, ['--shell'])
    expect(calls).toEqual(['shell'])
    expect(withShell.calls.slice(-2)).toEqual(['dump', 'close'])

    const fetched: string[] = []
    const load = async (tool: string) => ({
      ...(tool === 'ai-memory' && { fetchDownloads: async () => void fetched.push(tool) })
    })
    await main(['--fetch'], { ...QUIET, load })
    expect(fetched).toEqual(['ai-memory'])
    await expect(main(['--fetch', '--tool', 'harnu'], { ...QUIET, load })).rejects.toThrow(
      /download/
    )
  })

  it.each([
    ['SIGINT', 'while creating'],
    ['SIGINT', 'during a run'],
    ['SIGTERM', 'during a run'],
    // The terminal was closed.
    ['SIGHUP', 'during a run']
  ] as const)(
    'closes the adapter and removes its folder on %s %s',
    async (signal, when) => {
      const dir = tmp()
      const marker = join(dir, 'closed')
      const said = join(dir, 'said')
      const out = join(dir, 'result.json')
      writeFileSync(out, 'an older result')
      const script = join(dir, 'interrupted.mjs')
      const runner = pathToFileURL(join(ROOT, 'scripts/memory-bench-parity.mjs')).href
      writeFileSync(
        script,
        `import { appendFileSync, writeFileSync } from 'node:fs'
import { main } from ${JSON.stringify(runner)}
const WHEN = ${JSON.stringify(when)}
const marker = ${JSON.stringify(marker)}
let workDir
const done = async () => {}
const wait = (ms) => new Promise((go) => setTimeout(go, ms))
const hang = () => new Promise(() => { setInterval(() => {}, 1000); console.log('ready') })
const adapter = {
  version: '1',
  seedHistory: async () => { if (WHEN === 'while creating') appendFileSync(marker, 'seeded after the signal') },
  seedPages: done, playSession: done, boot: async () => '',
  nextStart: hang,
  close: async () => { await wait(100); writeFileSync(marker, workDir) }
}
const load = async () => ({ create: async (c) => {
  workDir = c.workDir
  if (WHEN === 'while creating') { console.log('ready'); await wait(1000) }
  return adapter
} })
await main(['--tool', 'harnu', '--set', 'seed', '--pages', '10', '--out', ${JSON.stringify(out)}], {
  load, log: (line) => appendFileSync(${JSON.stringify(said)}, line + '\\n'), print: () => {},
  lockFile: ${JSON.stringify(join(dir, 'lock'))}
})
`
      )
      const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] })
      child.stdout.once('data', () => child.kill(signal))
      const code = await new Promise((done) => child.on('exit', done))
      expect(code).toBe(130)
      // Only close() wrote there, and the folder it names is gone.
      expect(existsSync(readFileSync(marker, 'utf8'))).toBe(false)
      expect(existsSync(join(dir, 'lock'))).toBe(false)
      expect(readFileSync(out, 'utf8')).toBe('an older result')
      expect(readFileSync(said, 'utf8')).toContain(`${out} was left as it was`)
    },
    60_000
  )
})

// ---- the public set and the verdict command ---------------------------------------------------

const ROWS = join(ROOT, 'scripts/memory-bench-rows.mjs')

/** A fake that answers nothing: each key of the public set is still measured. */
async function publicRun(tool: string, pages: number): Promise<Result> {
  const out = join(tmp(), `${tool}-${pages}.json`)
  const adapter = fake()
  await main(['--tool', tool, '--pages', String(pages), '--out', out], {
    ...QUIET,
    load: adapter.load
  })
  expect(adapter.seen.pages).toHaveLength(pages)
  return JSON.parse(readFileSync(out, 'utf8'))
}

describe('on the public set', () => {
  it('takes it by default and asks the subsets the verdict floors name', async () => {
    const result = await publicRun('harnu', 60)
    expect(result.set).toBe('public')
    const sizes: Record<string, number> = {
      'right.pages.plain': 48,
      'right.pages.reworded': 56,
      'right.sessions.plain': 20,
      'right.sessions.reworded': 20,
      'right.reworded.en': 34,
      'right.reworded.pt': 42,
      'cases.short': 4,
      'cases.toolOutput': 4,
      'cases.history': 4,
      'cases.excluded': 4,
      'cases.expired': 3,
      'cases.conflicts': 3,
      'cases.missingFile': 3,
      'boot.clean': 4,
      'boot.crash': 3,
      'boot.compact': 3,
      'secrets.leaked': 16
    }
    for (const [key, size] of Object.entries(sizes)) {
      expect(result.metrics[key], key).toMatchObject({ of: size })
    }
  }, 120_000)

  // Runs once the verdict command (slice E-S-6) is on the same branch.
  it.skipIf(!existsSync(ROWS))(
    'is read by the verdict command without one unmeasured bench row',
    async () => {
      const { judge } = await import(pathToFileURL(ROWS).href)
      const rows = JSON.parse(
        readFileSync(join(ROOT, 'docs/reports/memory-parity/rows.json'), 'utf8')
      )
      const results = {
        harnu: [await publicRun('harnu', 3600), await publicRun('harnu', 8100)],
        theirs: [await publicRun('ai-memory', 3600), await publicRun('ai-memory', 8100)]
      }
      const judged = judge({ rows, results, verdicts: [], readSpec: () => null })
      const bench = rows.filter((r: Line) => r.evidence === 'bench').map((r: Line) => r.row)
      const unmeasured = judged.rows.filter(
        (r: Line) => bench.includes(r.row) && r.verdict === 'unknown'
      )
      expect(unmeasured).toEqual([])
    },
    300_000
  )
})

describe('a run that fails', () => {
  const stops = async (over: Record<string, unknown>, said: RegExp): Promise<void> => {
    const out = join(tmp(), 'result.json')
    const adapter = fake({ over })
    await expect(
      main(
        ['--tool', 'harnu', '--set', writeSet(), '--pages', String(SET.pages.length), '--out', out],
        { ...QUIET, load: adapter.load }
      )
    ).rejects.toThrow(said)
    expect(existsSync(out)).toBe(false)
  }

  it('says which step and which question, and leaves no result', async () => {
    const searching = SET.questions.find((q) => q.ask === 'search') as Line
    await stops(
      {
        search: async (text: string) => {
          if (text === searching.text) throw new Error('planted')
          return { units: [], quotes: [], ms: 1 }
        }
      },
      new RegExp(`question "${searching.id}", plain track: planted`)
    )
    await stops(
      {
        playSession: async () => {
          throw new Error('planted')
        }
      },
      /playing session ".+": planted/
    )
    await stops(
      {
        nextStart: async () => {
          throw new Error('planted')
        }
      },
      /the next start: planted/
    )
  })

  it('judges the whole of what reading a page took, and keeps both reads', async () => {
    const cost = { toolDefs: 1, instructions: 1, boot: 1, defaultRead: 1, readPage: 50 }
    const adapter = fake({ over: { cost: async () => ({ ...cost, readPageNext: 7 }) } })
    expect((await bench(adapter)).metrics).toMatchObject({
      'chars.readPage': { value: 57 },
      'chars.readPage.default': { value: 50 },
      'chars.readPage.next': { value: 7 }
    })
  })
})
