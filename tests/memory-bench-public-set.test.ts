import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { holds, loadSet } from '../scripts/memory-bench-corpus.mjs'
import { makeFiller } from '../scripts/memory-bench-filler.mjs'
import { findSecret } from '../src/main/mcp/secret-patterns'

/**
 * The public set of the memory parity benchmark and its filler (spec
 * docs/specs/2026-12-29-memory-parity-proof/spec.md, S-2, AC-3). The loader already checks the
 * format, the answer tokens and the reworded questions; this checks the counts, that each tag is
 * true of its gold, and the filler.
 */
const PUBLIC = fileURLToPath(new URL('./fixtures/memory-bench/parity/public', import.meta.url))
const FILLER_PAGES = 8100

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
      expect(also.get(q.id)?.length, `phrasings of ${q.id}`).toBe(5)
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
})
