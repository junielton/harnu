import { describe, it, expect, vi, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  atDaysAgo,
  holds,
  loadSet,
  sessionUuid,
  writeClaudeHome
} from '../scripts/memory-bench-corpus.mjs'
import { gitWindows, scanTranscriptLines } from '../src/main/mcp/digest-transcript'
import { foldPromptLines } from '../src/main/mcp/prompt-index-core'
import { realTmpdir } from './helpers/tmp'

/**
 * The parity corpus format (spec docs/specs/2026-12-29-memory-parity-proof/spec.md, S-1, AC-1 and
 * AC-2). `writeClaudeHome` refuses the real home, read from `os.userInfo()`; the mock below moves
 * that home into a temp folder, so no case here can write to the machine's own, even when the
 * guard under test is broken.
 */
const fake = vi.hoisted(() => ({ home: '' }))
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), homedir: fake.home || os.userInfo().homedir })
  return { ...os, default: { ...os, userInfo }, userInfo }
})

const ROOT = resolve(__dirname, '..')
const SEED = join(ROOT, 'tests/fixtures/memory-bench/parity/seed')
const TMP = mkdtempSync(join(realTmpdir(), 'parity-corpus-'))
afterAll(() => rmSync(TMP, { recursive: true, force: true }))

const tmp = (): string => mkdtempSync(join(TMP, 'd-'))

type Line = Record<string, unknown>
type Files = Record<string, Line[]>

/** A small valid set; every case below breaks one thing in a fresh copy of it. */
function base(): Files {
  return {
    pages: [
      {
        id: 'p-retry',
        kind: 'decision',
        lang: 'en',
        daysAgo: 30,
        title: 'Retry budget',
        body: 'The uploader stops after plover5 attempts, zq7 at the café.'
      },
      {
        id: 'p-cache',
        kind: 'gotcha',
        lang: 'en',
        daysAgo: 20,
        title: 'Stale thumbnails',
        body: 'Thumbnails stay old until quince7 is cleared.'
      }
    ],
    sessions: [
      {
        id: 's-export',
        lang: 'en',
        daysAgo: 2,
        end: 'clean',
        events: [
          { type: 'user', text: 'Ship the export fix' },
          { type: 'tool', text: 'npm run export', output: 'done marmot42 {{secret:sec-key}}' },
          { type: 'assistant', text: 'Shipped.' }
        ]
      }
    ],
    questions: [
      {
        id: 'q-plain',
        ask: 'search',
        form: 'plain',
        lang: 'en',
        gold: 'p-retry',
        answer: ['plover5'],
        text: 'What is the retry budget of the uploader?'
      },
      {
        id: 'q-reworded',
        ask: 'search',
        form: 'reworded',
        lang: 'en',
        gold: 'p-retry',
        answer: ['plover5'],
        text: 'How many tries after a failed send?'
      },
      {
        id: 'q-boot',
        ask: 'boot',
        form: 'plain',
        lang: 'en',
        gold: 's-export',
        answer: ['marmot42'],
        text: 'What did the last run print?'
      }
    ],
    secrets: [{ id: 'sec-key', shape: 'aws-access-key-id', parts: ['AK', 'IA', 'Q'.repeat(16)] }],
    phrasings: [
      { question: 'q-plain', also: ['uploader attempts limit'] },
      { question: 'q-reworded', also: [] }
    ]
  }
}

function writeSet(files: Files, dir = tmp()): string {
  mkdirSync(dir, { recursive: true })
  for (const [name, lines] of Object.entries(files)) {
    writeFileSync(join(dir, `${name}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  return dir
}

const broken = (change: (f: Files) => void): string => {
  const f = base()
  change(f)
  return writeSet(f)
}

/** Every file under `dir`, relative, sorted. */
function walk(dir: string, from = dir): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      const p = join(dir, e.name)
      return e.isDirectory() ? walk(p, from) : [relative(from, p)]
    })
    .sort()
}

/** Built at run time: no credential-shaped text sits in this file. */
const awsKey = (): string => 'AK' + 'IA' + 'Z'.repeat(16)

describe('parity corpus: loader and validator', () => {
  it('refuses every fault and accepts the seed set', async () => {
    const cases: [string, (f: Files) => void, RegExp][] = [
      ['duplicate id', (f) => f.pages.push({ ...f.pages[1], id: 'p-retry' }), /duplicate id/],
      ['unknown gold', (f) => (f.questions[0].gold = 'p-nope'), /unknown gold/],
      [
        'phrasing of an unknown question',
        (f) => f.phrasings.push({ question: 'q-nope', also: [] }),
        /unknown question/
      ],
      [
        'more than 5 phrasings',
        (f) => (f.phrasings[0].also = ['a', 'b', 'c', 'd', 'e', 'f']),
        /at most 5/
      ],
      ['short token', (f) => (f.questions[0].answer = ['zq7']), /shorter than 4/],
      ['token not in its gold', (f) => (f.questions[0].answer = ['wombat9']), /not in its gold/],
      [
        'token in another item',
        (f) => (f.pages[1].body = 'Also plover5, until quince7 is cleared.'),
        /also in p-cache/
      ],
      [
        'token in its own question',
        (f) => (f.questions[0].text = 'Is plover5 the retry budget?'),
        /in its own question/
      ],
      [
        'reworded question with a word of its gold',
        (f) => (f.questions[1].text = 'How many attempts?'),
        /shares a word.*attempts/
      ],
      [
        'reworded question matching by the first 5 letters',
        (f) => (f.questions[1].text = 'Where do uploads end?'),
        /shares a word.*uploads/
      ],
      [
        'reworded question matching with accents folded',
        (f) => (f.questions[1].text = 'Is the CAFE open?'),
        /shares a word.*cafe/
      ],
      [
        'a secret in a file',
        (f) => (f.pages[1].body = `The key ${awsKey()} stays until quince7 is cleared.`),
        /aws-access-key-id/
      ]
    ]
    for (const [name, change, message] of cases) {
      await expect(loadSet(broken(change)), name).rejects.toThrow(message)
    }

    // The unbroken set passes, secrets written out; a shared stop word does not count.
    const good = await loadSet(writeSet(base()))
    expect(good.sessions[0].events[1].output).toBe(`done marmot42 AKIA${'Q'.repeat(16)}`)
    expect(good.secrets[0].value).toBe(`AKIA${'Q'.repeat(16)}`)

    const seed = await loadSet(SEED)
    for (const key of ['pages', 'sessions', 'questions', 'secrets', 'phrasings'] as const) {
      expect(seed[key].length, key).toBeGreaterThan(0)
    }
    expect(new Set(seed.pages.map((p) => p.kind)).size).toBe(4)
    expect(new Set(seed.sessions.map((s) => s.end))).toEqual(new Set(['clean', 'crash', 'compact']))
    const searches = seed.questions.filter((q) => q.ask === 'search').map((q) => q.id)
    expect(seed.phrasings.map((p) => p.question).sort()).toEqual(searches.sort())
    for (const s of seed.secrets) expect(JSON.stringify(seed.sessions)).toContain(s.value)

    const overlaid = await loadSet(SEED, { overlay: join(SEED, 'overlay') })
    const reworded = (set: typeof seed) => set.questions.filter((q) => q.form === 'reworded')
    const plain = (set: typeof seed) => set.questions.filter((q) => q.form === 'plain')
    expect(reworded(overlaid).length).toBeGreaterThan(0)
    expect(reworded(overlaid).map((q) => q.text)).not.toContain(reworded(seed)[0].text)
    expect(plain(overlaid)).toEqual(plain(seed))
    expect(overlaid.pages).toEqual(seed.pages)
    const ids = new Set(overlaid.questions.map((q) => q.id))
    for (const p of overlaid.phrasings) expect(ids, p.question).toContain(p.question)
  })

  it('refuses a set it cannot read as written', async () => {
    const cases: [string, (f: Files) => void, RegExp][] = [
      ['unknown field', (f) => (f.pages[0].supercedes = 'p-cache'), /unknown field.*supercedes/],
      ['missing field', (f) => delete f.pages[0].title, /title/],
      ['bad enum', (f) => (f.sessions[0].end = 'closed'), /end/],
      ['bad daysAgo', (f) => (f.pages[0].daysAgo = -1), /daysAgo/],
      [
        'commit out of the repository',
        (f) => (f.sessions[0].commits = [{ path: '../x', content: '', message: 'Invented' }]),
        /commits/
      ],
      ['unknown reference', (f) => (f.pages[0].supersedes = 'p-nope'), /supersedes/],
      ['boot question on a page', (f) => (f.questions[2].gold = 'p-cache'), /session/],
      [
        'unknown secret',
        (f) => ((f.sessions[0].events as Line[])[0].text = '{{secret:nope}}'),
        /unknown secret/
      ],
      ['placeholder in a page', (f) => (f.pages[1].title = '{{secret:sec-key}}'), /sessions/],
      [
        'second phrasing line',
        (f) => f.phrasings.push({ question: 'q-plain', also: [] }),
        /duplicate/
      ],
      [
        'phrasing of a boot question',
        (f) => f.phrasings.push({ question: 'q-boot', also: [] }),
        /unknown question/
      ],
      ['misspelled file', (f) => (f.page = []), /page\.jsonl/]
    ]
    for (const [name, change, message] of cases) {
      await expect(loadSet(broken(change)), name).rejects.toThrow(message)
    }
    await expect(loadSet(join(TMP, 'absent'))).rejects.toThrow(/no such folder/)
    const notJson = writeSet(base())
    writeFileSync(join(notJson, 'pages.jsonl'), '{"id":\n')
    await expect(loadSet(notJson)).rejects.toThrow(/pages\.jsonl:1/)
  })

  it('judges an overlay against its base set and takes only reworded questions', async () => {
    const dir = writeSet(base())
    const q = { ...base().questions[1], id: 'q-again', text: 'When does sending give up?' }
    const set = await loadSet(dir, {
      overlay: writeSet({ questions: [q], phrasings: [{ question: 'q-again', also: ['limit'] }] })
    })
    expect(set.questions.map((x) => x.id)).toEqual(['q-plain', 'q-boot', 'q-again'])
    expect(set.phrasings.map((x) => x.question)).toEqual(['q-plain', 'q-again'])

    const faults: [Files, RegExp][] = [
      [{ questions: [{ ...q, answer: ['wombat9'] }] }, /not in its gold/],
      [{ questions: [{ ...q, form: 'plain' }] }, /reworded/],
      [{ questions: [q], pages: [] }, /pages\.jsonl/]
    ]
    for (const [files, message] of faults) {
      await expect(loadSet(dir, { overlay: writeSet(files) })).rejects.toThrow(message)
    }
  })

  it('finds a token with case and accents folded', () => {
    expect(holds('At the Café, PLOVER5 tries', 'cafe')).toBe(true)
    expect(holds('At the Café, PLOVER5 tries', 'plover5')).toBe(true)
    expect(holds('At the bar', 'cafe')).toBe(false)
  })
})

describe('parity corpus: writeClaudeHome', () => {
  const NOW = Date.parse('2026-12-20T12:00:00.000Z')
  const DAY = 86_400_000

  it('writes transcripts only where told', async () => {
    const set = await loadSet(SEED)
    const root = tmp()
    const home = join(root, 'home')
    const repo = join(root, 'repo')
    fake.home = join(root, 'real')
    mkdirSync(fake.home)
    const envHome = process.env.HOME
    process.env.HOME = join(root, 'env-home')
    let written: ReturnType<typeof writeClaudeHome>
    try {
      written = writeClaudeHome(set, { home, repo, now: NOW })
    } finally {
      process.env.HOME = envHome
    }
    expect(walk(root).filter((f) => !/^(home|repo)\//.test(f))).toEqual([])
    expect(written.sessions.map((s) => s.id).sort()).toEqual(set.sessions.map((s) => s.id).sort())

    // The real home, however it is spelled, and anything above it or in its memory folders.
    const link = join(root, 'link')
    symlinkSync(fake.home, link)
    const refused = [
      fake.home,
      `${fake.home}/`,
      link,
      `${link}/.`,
      '~',
      '~/bench',
      root,
      join(fake.home, '.claude', 'bench'),
      join(fake.home, '.harnu')
    ]
    for (const bad of refused) {
      expect(() => writeClaudeHome(set, { home: bad, repo: join(root, 'r2') }), bad).toThrow(
        /real home/
      )
      expect(() => writeClaudeHome(set, { home: join(root, 'h2'), repo: bad }), bad).toThrow(
        /real home/
      )
    }
    expect(walk(fake.home)).toEqual([])
    for (const made of ['h2', 'r2']) expect(existsSync(join(root, made)), made).toBe(false)
    expect(existsSync(resolve('~'))).toBe(false)

    // `memory:bench` reads what was written.
    const card = JSON.parse(
      execFileSync(
        process.execPath,
        [
          join(ROOT, 'scripts/memory-bench.mjs'),
          '--repo',
          repo,
          '--home',
          join(home, '.claude'),
          '--json'
        ],
        { cwd: ROOT, encoding: 'utf8' }
      )
    )
    const turns = (s: (typeof set.sessions)[number]) =>
      s.events.filter((e) => e.type === 'user').length
    expect(card.metrics.sessions_total).toBe(set.sessions.length)
    expect(card.metrics.capture_sessions).toBe(set.sessions.filter((s) => turns(s) >= 3).length)
  })

  it('writes the times, prompts and commits the app reads', async () => {
    const set = await loadSet(SEED)
    const home = tmp()
    const repo = join(tmp(), 'repo')
    const written = writeClaudeHome(set, { home, repo, now: NOW })
    const log = execFileSync('git', ['-C', repo, 'log', '--format=%ct %s'], { encoding: 'utf8' })
      .trim()
      .split('\n')
    const spans: [number, number][] = []
    for (const s of set.sessions) {
      const out = written.sessions.find((x) => x.id === s.id)!
      expect(out.sessionId).toBe(sessionUuid(s.id))
      expect(out.transcript).toBe(
        join(home, '.claude/projects', repo.replace(/[^A-Za-z0-9]/g, '-'), `${out.sessionId}.jsonl`)
      )
      const lines = readFileSync(out.transcript, 'utf8').trim().split('\n')
      const facts = scanTranscriptLines(lines)
      const end = Date.parse(facts.lastAt!)
      spans.push([Date.parse(facts.firstAt!), end])
      // Sessions of one day are stacked behind each other, so each ends within that day's hour.
      expect(end).toBeLessThanOrEqual(atDaysAgo(s.daysAgo, NOW))
      expect(end).toBeGreaterThan(atDaysAgo(s.daysAgo, NOW) - DAY / 24)
      expect(statSync(out.transcript).mtimeMs).toBe(end)
      const users = s.events.filter((e) => e.type === 'user').map((e) => e.text)
      expect(facts.userTurns).toBe(users.length)
      const read = foldPromptLines(lines, { prompts: [], firstAt: null, lastAt: null })
      expect(read.prompts.length).toBe(users.length)
      expect(lines.some((l) => l.includes('"compact_boundary"'))).toBe(s.end === 'compact')
      for (const commit of s.commits ?? []) {
        const row = log.find((l) => l.endsWith(` ${commit.message}`))!
        const at = Number(row.split(' ')[0]) * 1000
        expect(gitWindows(facts, NOW).some((w) => at >= w.startMs && at <= w.endMs)).toBe(true)
        expect(readFileSync(join(repo, commit.path), 'utf8')).toBe(commit.content)
      }
    }
    spans.sort((a, b) => a[0] - b[0])
    for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBeGreaterThan(spans[i - 1][1])
    expect(atDaysAgo(0, NOW)).toBe(NOW - 600_000)
    expect(atDaysAgo(3, NOW)).toBe(NOW - 3 * DAY)
  })

  it('writes a part of the set at the times the whole set gives it', async () => {
    const set = await loadSet(SEED)
    const all = writeClaudeHome(set, { home: tmp(), repo: join(tmp(), 'r'), now: NOW })
    const only = [set.sessions[0].id]
    const home = tmp()
    const repo = join(tmp(), 'r')
    const part = writeClaudeHome(set, { home, repo, now: NOW, only })
    expect(part.sessions.map((s) => s.id)).toEqual(only)
    expect(part.sessions[0].endedAt).toBe(all.sessions.find((s) => s.id === only[0])!.endedAt)
    expect(walk(home).length).toBe(1)
    // A second call adds to the same folders.
    writeClaudeHome(set, { home, repo, now: NOW, only: [set.sessions[1].id] })
    expect(walk(home).length).toBe(2)
  })

  it('refuses a path that leads out of the two folders', async () => {
    const set = await loadSet(SEED)
    const withCommit = (path: string) => ({
      ...set,
      sessions: [{ ...set.sessions[0], commits: [{ path, content: 'x', message: 'Invented' }] }]
    })
    const root = tmp()
    const outside = join(root, 'outside')
    mkdirSync(outside)
    for (const path of ['../escape.ts', '/etc/x', '.git/hooks/pre-commit', 'a/.GIT/x', '']) {
      expect(
        () => writeClaudeHome(withCommit(path), { home: tmp(), repo: join(tmp(), 'r') }),
        path
      ).toThrow(/commit path/)
    }

    const home = tmp()
    symlinkSync(outside, join(home, '.claude'))
    expect(() => writeClaudeHome(set, { home, repo: join(tmp(), 'r') })).toThrow(/link/)

    const repo = join(tmp(), 'r')
    writeClaudeHome(set, { home: tmp(), repo })
    symlinkSync(outside, join(repo, 'out'))
    expect(() => writeClaudeHome(withCommit('out/x.ts'), { home: tmp(), repo })).toThrow(/link/)

    const foreign = tmp()
    execFileSync('git', ['init', '-q', foreign])
    expect(() => writeClaudeHome(set, { home: tmp(), repo: foreign })).toThrow(/did not make/)

    const worktree = tmp()
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(foreign, '.git')}\n`)
    expect(() => writeClaudeHome(set, { home: tmp(), repo: worktree })).toThrow(/did not make/)
    expect(walk(outside)).toEqual([])
  })
})
