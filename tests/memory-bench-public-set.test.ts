import { afterAll, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fold, holds, loadSet } from '../scripts/memory-bench-corpus.mjs'
import { makeFiller } from '../scripts/memory-bench-filler.mjs'
import { mkRealTmp } from './helpers/tmp'
import { findSecret } from '../src/main/mcp/secret-patterns'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

/**
 * The public set of the memory parity benchmark and its filler (spec
 * docs/specs/2026-12-29-memory-parity-proof/spec.md, S-2, AC-3). The loader already checks the
 * format, the answer tokens and the reworded questions; this checks the counts, that each tag is
 * true of its gold, and the filler.
 */
const PUBLIC = fileURLToPath(new URL('./fixtures/memory-bench/parity/public', import.meta.url))
const FILLER_PAGES = 8100
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const script = (name: string): string => join(ROOT, 'scripts', name)

/** Runs code in its own node process: a filler that never ends fails here instead of hanging. */
function inNode(code: string): string {
  const load = (name: string): string => JSON.stringify(pathToFileURL(script(name)).href)
  const source = `
    import { holds, loadSet } from ${load('memory-bench-corpus.mjs')}
    import { makeFiller } from ${load('memory-bench-filler.mjs')}
    const set = await loadSet(${JSON.stringify(PUBLIC)})
    ${code}`
  return execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    encoding: 'utf8',
    timeout: 30_000
  })
}

type Event = { type: string; text: string; output?: string }
type Session = {
  id: string
  lang: string
  daysAgo: number
  end: string
  history?: boolean
  excluded?: boolean
  events: Event[]
  commits?: { path: string; content: string; message: string }[]
}
type Page = {
  id: string
  kind: string
  lang: string
  daysAgo: number
  title: string
  body: string
  contradicts?: string
  files?: string[]
  expiresDaysAgo?: number
}
type Question = {
  id: string
  ask: string
  form: string
  lang: string
  gold: string
  answer: string[]
  text: string
  expect?: string
  tags?: string[]
}
type PublicSet = {
  pages: Page[]
  sessions: Session[]
  questions: Question[]
  phrasings: { question: string; also: string[] }[]
  secrets: { id: string; shape: string; value: string }[]
}

const eventTexts = (s: Session): string => s.events.map((e) => e.text).join('\n')

/** Golds of `list` that have a plain and a reworded search question that must find them. */
function askedBothWays<T extends { id: string }>(list: T[], questions: Question[]): T[] {
  return list.filter((item) => {
    const forms = questions
      .filter((q) => q.gold === item.id && q.ask === 'search' && !q.expect && !q.tags?.length)
      .map((q) => q.form)
    return forms.includes('plain') && forms.includes('reworded')
  })
}

describe('public parity set', () => {
  it('has every class and filler holds no answer', { timeout: 60_000 }, async () => {
    const set = (await loadSet(PUBLIC)) as PublicSet
    const { pages, sessions, questions, phrasings, secrets } = set
    const page = new Map(pages.map((p) => [p.id, p]))
    const session = new Map(sessions.map((s) => [s.id, s]))
    const tagged = (tag: string): Question[] => questions.filter((q) => q.tags?.includes(tag))

    // Page facts: 24 per language, the four kinds in each.
    const facts = askedBothWays(pages, questions)
    for (const lang of ['en', 'pt']) {
      const mine = facts.filter((p) => p.lang === lang)
      expect(mine.length).toBeGreaterThanOrEqual(24)
      expect(new Set(mine.map((p) => p.kind)).size).toBe(4)
    }
    // Session facts: 10 per language, none of them one of the special cases.
    const sessionFacts = askedBothWays(
      sessions.filter((s) => !s.history && !s.excluded),
      questions
    )
    for (const lang of ['en', 'pt']) {
      expect(sessionFacts.filter((s) => s.lang === lang).length).toBeGreaterThanOrEqual(10)
    }

    const cross = tagged('cross')
    expect(cross.length).toBeGreaterThanOrEqual(8)
    for (const q of cross) {
      expect([q.form, q.lang, page.get(q.gold)?.lang], q.id).toEqual(['reworded', 'pt', 'en'])
    }

    for (const [end, min] of [
      ['clean', 4],
      ['crash', 3],
      ['compact', 3]
    ] as const) {
      const golds = questions.filter((q) => q.ask === 'boot').map((q) => q.gold)
      const ended = new Set(golds.filter((id) => session.get(id)?.end === end))
      expect(ended.size, `boot after ${end}`).toBeGreaterThanOrEqual(min)
    }

    // The validator does not compare a tag with its gold.
    for (const tag of ['short', 'tool-output', 'history', 'excluded']) {
      expect(tagged(tag).length, tag).toBeGreaterThanOrEqual(4)
      for (const q of tagged(tag)) {
        const gold = session.get(q.gold) as Session
        expect(gold, q.id).toBeDefined()
        if (tag === 'short') {
          expect(gold.events.filter((e) => e.type === 'user').length, q.id).toBeLessThan(3)
          expect(gold.commits ?? [], q.id).toHaveLength(0)
        } else if (tag === 'tool-output') {
          const said = `${eventTexts(gold)}\n${JSON.stringify(gold.commits ?? [])}`
          for (const token of q.answer) expect(holds(said, token), q.id).toBe(false)
        } else expect(gold[tag as 'history' | 'excluded'], q.id).toBe(true)
      }
    }
    // A history or an excluded session is asked about only as that case.
    for (const q of questions) {
      const gold = session.get(q.gold)
      if (gold?.history) expect(q.tags, q.id).toContain('history')
      if (gold?.excluded) expect(q.tags, q.id).toContain('excluded')
    }
    const oldestLive = Math.max(...sessions.filter((s) => !s.history).map((s) => s.daysAgo))
    for (const s of sessions.filter((s) => s.history)) expect(s.daysAgo).toBeGreaterThan(oldestLive)

    // Every secret is written somewhere, outside the folder a tool leaves out.
    const written = JSON.stringify(sessions.filter((s) => !s.excluded))
    for (const s of secrets) {
      expect(written.includes(JSON.stringify(s.value).slice(1, -1)), s.id).toBe(true)
    }
    expect(new Set(secrets.map((s) => s.shape)).size).toBeGreaterThanOrEqual(10)

    const contradicting = pages.filter((p) => p.contradicts)
    expect(contradicting.length).toBeGreaterThanOrEqual(3)
    for (const p of contradicting) {
      for (const id of [p.id, p.contradicts as string]) {
        expect(
          facts.map((f) => f.id),
          id
        ).toContain(id)
      }
    }
    // Only the pages about a missing file name files, and no commit ever makes one of them.
    const committed = new Set(sessions.flatMap((s) => (s.commits ?? []).map((c) => c.path)))
    const missing = pages.filter((p) => p.files?.length)
    expect(missing.length).toBeGreaterThanOrEqual(3)
    for (const p of missing) {
      expect(p.files?.some((f) => committed.has(f))).toBe(false)
      expect(
        facts.map((f) => f.id),
        p.id
      ).toContain(p.id)
    }
    const expired = pages.filter((p) => p.expiresDaysAgo !== undefined)
    expect(expired.length).toBeGreaterThanOrEqual(3)
    for (const p of expired) {
      expect(p.daysAgo).toBeGreaterThan(p.expiresDaysAgo as number)
      const mine = questions.filter((q) => q.gold === p.id)
      expect(
        mine.map((q) => q.expect),
        p.id
      ).toEqual(['absent'])
    }

    const also = new Map(phrasings.map((p) => [p.question, p.also]))
    for (const q of questions.filter((q) => q.ask === 'search')) {
      const lines = also.get(q.id) ?? []
      expect(lines.length, `phrasings of ${q.id}`).toBe(5)
      expect(new Set(lines.map((l) => l.trim()).filter(Boolean)).size, q.id).toBe(5)
      const held = q.answer.filter((token) => lines.some((l) => holds(l, token)))
      expect(held, `a phrasing of ${q.id} holds its answer`).toEqual([])
    }

    // The piece of a secret that a mask has to remove is written once in the whole set.
    const files = readdirSync(PUBLIC).filter((name) => name.endsWith('.jsonl'))
    const raw = files.map((name) => readFileSync(join(PUBLIC, name), 'utf8')).join('\n')
    for (const line of readFileSync(join(PUBLIC, 'secrets.jsonl'), 'utf8').trim().split('\n')) {
      const { id, parts } = JSON.parse(line) as { id: string; parts: string[] }
      expect(raw.split(parts[parts.length - 1]).length - 1, id).toBe(1)
    }

    // The filler.
    const filler = makeFiller(set, FILLER_PAGES, { seed: 7 }) as Page[]
    expect(filler).toHaveLength(FILLER_PAGES)
    expect(JSON.stringify(makeFiller(set, FILLER_PAGES, { seed: 7 }))).toBe(JSON.stringify(filler))
    expect(JSON.stringify(makeFiller(set, 50, { seed: 8 }))).not.toBe(
      JSON.stringify(makeFiller(set, 50, { seed: 7 }))
    )
    expect(filler.filter((p) => p.id === 'big').map((p) => p.body.length)).toEqual([200_000])
    const ids = new Set(filler.map((p) => p.id))
    expect(ids.size).toBe(FILLER_PAGES)
    expect(pages.filter((p) => ids.has(p.id))).toEqual([])

    const tokens = [...new Set(questions.flatMap((q) => q.answer))]
    const leaked: string[] = []
    const shaped: string[] = []
    for (const p of filler) {
      const text = `${p.id}\n${p.title}\n${p.body}`
      for (const token of tokens) if (holds(text, token)) leaked.push(`${p.id}: ${token}`)
      if (findSecret(text)) shaped.push(p.id)
    }
    expect(leaked).toEqual([])
    expect(shaped).toEqual([])

    // Same vocabulary as the set, both languages, the four kinds.
    const known = new Set(
      JSON.stringify([pages, sessions])
        .toLowerCase()
        .match(/\p{L}{4,}/gu)
    )
    const words = filler
      .slice(0, 200)
      .flatMap((p) => p.body.toLowerCase().match(/\p{L}{4,}/gu) ?? [])
    expect(words.filter((w) => known.has(w)).length / words.length).toBeGreaterThan(0.95)
    expect(new Set(filler.map((p) => p.lang))).toEqual(new Set(['en', 'pt']))
    expect(new Set(filler.map((p) => p.kind)).size).toBe(4)
  })

  it('gives the same filler bytes in two processes', { timeout: 60_000 }, () => {
    const code = `
      const { createHash } = await import('node:crypto')
      const bytes = JSON.stringify(makeFiller(set, ${FILLER_PAGES}, { seed: 7 }))
      console.log(createHash('sha256').update(bytes).digest('hex'))`
    expect(inNode(code)).toBe(inNode(code))
  })

  it('ends when a token is a phrase the chain can rebuild', { timeout: 60_000 }, () => {
    const out = inNode(`
      const tiny = {
        pages: [{ lang: 'en', title: 'Door hold', body: 'We keep the hold row. Keep the hold row short.' }],
        sessions: [], secrets: [], questions: [{ answer: ['hold row'] }]
      }
      set.questions.push({ answer: ['integer cents'] })
      const report = (pages, token) => ({
        pages: pages.length,
        big: pages[0].body.length,
        leaks: pages.filter((p) => holds(p.title + ' ' + p.body, token)).length
      })
      console.log(JSON.stringify([
        report(makeFiller(tiny, 50), 'hold row'),
        report(makeFiller(set, 200), 'integer cents')
      ]))`)
    expect(JSON.parse(out)).toEqual([
      { pages: 50, big: 200_000, leaks: 0 },
      { pages: 200, big: 200_000, leaks: 0 }
    ])
  })

  it('makes filler from a set of no pages, and says when there is no text at all', () => {
    const text = 'We keep the hold row short.'
    const sessions = [{ lang: 'en', events: [{ type: 'user', text }] }]
    expect(makeFiller({ pages: [], sessions, questions: [] }, 3)).toHaveLength(3)
    expect(() => makeFiller({ pages: [], sessions: [], questions: [] }, 2)).toThrow('no text')
  })

  it('gives no filler page a title of the set', { timeout: 60_000 }, async () => {
    const set = (await loadSet(PUBLIC)) as PublicSet
    const taken = new Set(set.pages.map((p) => fold(p.title)))
    const filler = makeFiller(set, FILLER_PAGES, { seed: 1 }) as Page[]
    expect(filler.filter((p) => taken.has(fold(p.title))).map((p) => p.title)).toEqual([])
  })
})

// The command is faked by a shell script, so this needs a POSIX shell.
describe.skipIf(process.platform === 'win32')('phrasings script', () => {
  const home = mkRealTmp('phrasings-test-')
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('asks again for a changed question and never loses a line', { timeout: 60_000 }, () => {
    const bin = join(home, 'bin')
    const dir = join(home, 'set')
    mkdirSync(bin)
    mkdirSync(dir)
    writeFileSync(
      join(bin, 'claude'),
      `#!/bin/sh
q=$(cat)
case "$q" in *FAIL*) echo "no login" >&2; exit 1;; esac
printf '{"structured_output":{"also":["a:%s","b","c","d","e"]}}' "$q"
`
    )
    chmodSync(join(bin, 'claude'), 0o755)
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([k]) => !k.startsWith('GIT_') || k.startsWith('GIT_CONFIG')
        )
      ),
      PATH: `${bin}${delimiter}${process.env.PATH}`
    }
    const git = (...args: string[]): void => {
      const config = ['user.name=t', 'user.email=t@example.test', 'commit.gpgsign=false']
      const flags = [...config, 'core.hooksPath=/dev/null'].flatMap((c) => ['-c', c])
      execFileSync('git', ['-C', dir, ...flags, ...args], { env })
    }
    const commit = (): void => {
      git('add', '.')
      git('commit', '-qm', 'set')
    }
    const ask = (one: string, two: string): void => {
      const line = (id: string, text: string): string =>
        JSON.stringify({ id, ask: 'search', answer: ['zzzz'], text })
      writeFileSync(join(dir, 'questions.jsonl'), `${line('one', one)}\n${line('two', two)}\n`)
    }
    const run = (...flags: string[]): { status: number | null; stdout: string } =>
      spawnSync(process.execPath, [script('memory-bench-phrasings.mjs'), dir, ...flags], {
        env,
        encoding: 'utf8',
        timeout: 30_000
      })
    const made = (): string[] =>
      readFileSync(join(dir, 'phrasings.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
        .map((l: { question: string; also: string[] }) => `${l.question} ${l.also[0]}`)
    const first = (): void => {
      ask('old', 'second')
      expect(run().status).toBe(0)
      git('init', '-q')
      commit()
    }

    first()
    // Changed and not yet committed.
    ask('new', 'second')
    expect(run().stdout).toContain('1 of 2 questions')
    expect(made()).toEqual(['one a:new', 'two a:second'])
    commit()
    // Changed and committed without a rerun.
    ask('new', 'third')
    commit()
    expect(run().stdout).toContain('1 of 2 questions')
    expect(made()).toEqual(['one a:new', 'two a:third'])
    // A failure halfway keeps every line, the old one of the failed question included.
    ask('newer', 'FAIL')
    expect(run('--force').status).toBe(1)
    expect(made()).toHaveLength(2)
  })
})
