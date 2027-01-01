/**
 * Memory chapter 6, safe-store spec S-11 (AC-22) — cold pages rank last: a digest of more than 90
 * days ago and an expired typed page stand after every other page of their match group, and are
 * never left out. Among pages that lack a word, their age is a part of the bounded factor instead. Invented pages in a tmp dir, on a clock of the test's own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { queryMemory, type MemoryQueryAnswer } from '../src/main/mcp/memory-store'
import {
  configurePageCache,
  pageCacheContents,
  releasePageCache
} from '../src/main/mcp/memory-page-cache'
import { useFakeHome } from './helpers/fake-home'
import { realTmpdir } from './helpers/tmp'

useFakeHome()

/** Noon of a day on this computer's calendar: years ahead, so no file of a test is newer. */
const noon = (day: number): Date => new Date(2031, 5, day, 12)
/** 2031-06-15: 90 days before it is 2031-03-17. */
const TODAY = noon(15)
const AGED_91 = '2031-03-16'
const AGED_90 = '2031-03-17'
const RECENT = '2031-06-01'
const ENDED = '2031-06-14'
const ENDS_TODAY = '2031-06-15'

const dirs: string[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(TODAY)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  releasePageCache()
  configurePageCache()
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

async function memory(pages: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-rank-cold-'))
  dirs.push(dir)
  for (const [page, content] of Object.entries(pages)) {
    const file = path.join(dir, `${page}.md`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
  return dir
}

/** A page of one title and these lines, each a paragraph. */
const note = (title: string, ...lines: string[]): string => `# ${title}\n\n${lines.join('\n\n')}\n`
const stamp = (at: string): string => `> provenance: author=harnu · at=${at}`
/** A digest page: its lines and the stamp that dates it. */
const digest = (at: string, ...lines: string[]): string => note('Notes', ...lines, stamp(at))
const session = (date: string, who: string): string => `sessions/${date}-${who.repeat(8)}`

interface Typed {
  expires?: string
  supersedes?: string
  supersededBy?: string
  title?: string
}
const entryId = (n: number): string => `e-${String(n).padStart(8, '0')}`
const concept = (name: string): string => `pages/concept-${name}`
/** A typed page. */
function typed(n: number, typedAs: Typed, ...lines: string[]): string {
  const front = [
    `id: ${entryId(n)}`,
    'kind: concept',
    `title: ${typedAs.title ?? 'Notes'}`,
    'valid_from: 2031-01-01',
    ...(typedAs.expires ? [`expires: ${typedAs.expires}`] : []),
    'author: agent',
    ...(typedAs.supersedes ? [`supersedes: ${typedAs.supersedes}`] : []),
    ...(typedAs.supersededBy ? [`superseded_by: ${typedAs.supersededBy}`] : [])
  ]
  return `---\n${front.join('\n')}\n---\n\n${note(typedAs.title ?? 'Notes', ...lines)}`
}

const names = (answer: MemoryQueryAnswer): string[] => answer.pages.map((page) => page.page)
const listed = async (
  dir: string,
  query: string,
  opts: Parameters<typeof queryMemory>[2] = {}
): Promise<string[]> => names(await queryMemory(dir, query, { graph: false, ...opts }))

const WORDS = 'harbor lantern'

describe('S-11 — cold pages rank last (AC-22)', () => {
  it('cold ranks last and is never hidden', async () => {
    const old = session(AGED_91, 'a')
    const fresh = session(AGED_90, 'b')
    const expired = concept('a-expired')
    const holds = concept('b-holds')
    const dir = await memory({
      [old]: digest(AGED_91, WORDS),
      [fresh]: digest(AGED_90, WORDS),
      [expired]: typed(1, { expires: ENDED }, 'quartz meadow'),
      [holds]: typed(2, {}, 'quartz meadow')
    })

    // 91 days old is cold, 90 days old is not.
    expect(await listed(dir, WORDS)).toEqual([fresh, old])
    expect(await listed(dir, 'quartz meadow')).toEqual([holds, expired])

    // Alone, each is still the answer.
    const alone = await memory({
      [old]: digest(AGED_91, WORDS),
      [expired]: typed(1, { expires: ENDED }, 'quartz meadow')
    })
    expect(await listed(alone, WORDS)).toEqual([old])
    expect(await listed(alone, 'quartz meadow')).toEqual([expired])
  })

  it('dates a digest by what its page says, then by its name', async () => {
    const saysRecent = session('2030-01-01', 'a')
    const saysOld = session('2031-06-10', 'b')
    const namedOld = session('2030-01-02', 'c')
    const namedNew = session('2031-06-02', 'd')
    const undated = 'sessions/handbook'
    const dir = await memory({
      [saysRecent]: digest(RECENT, WORDS),
      [saysOld]: digest('2030-02-02', WORDS),
      [namedOld]: note('Notes', WORDS),
      [namedNew]: note('Notes', WORDS),
      [undated]: note('Notes', WORDS)
    })
    // The pages differ in length, so only which half each is in is asked.
    const got = await listed(dir, WORDS)
    expect(got.slice(0, 3).sort()).toEqual([saysRecent, namedNew, undated])
    expect(got.slice(3).sort()).toEqual([namedOld, saysOld])
  })

  it('takes the last stamp of a page, on any line ending, and no line that only quotes one', async () => {
    const appended = session('2030-01-01', 'a')
    const quoting = session('2031-06-01', 'b')
    const windows = session('2030-01-03', 'c')
    const unstamped = session('2030-01-04', 'd')
    const dir = await memory({
      // A later entry of the session: the page was written to again.
      [appended]: digest('2030-01-01', WORDS) + `\n${stamp(RECENT)}\n`,
      // The stamp's words inside a line are not a stamp.
      [quoting]: digest(RECENT, WORDS, `> said > provenance: at=2030-01-01`),
      [windows]: digest(RECENT, WORDS).replace(/\n/g, '\r\n'),
      [unstamped]: note('Notes', WORDS, `> said > provenance: at=${RECENT}`)
    })
    const got = await listed(dir, WORDS)
    expect(got.slice(0, 3).sort()).toEqual([appended, windows, quoting].sort())
    expect(got[3]).toBe(unstamped)
  })

  it('sinks a digest moved to archive/ and no weekly rollup', async () => {
    const archived = 'archive/2030-01-01-aaaaaaaa'
    const archivedNew = 'archive/2031-06-01-bbbbbbbb'
    const rollup = 'sessions/rollup-2030-W02'
    const old = session('2030-01-02', 'c')
    const fresh = session(RECENT, 'd')
    const dir = await memory({
      [archived]: digest('2030-01-01', WORDS),
      [archivedNew]: digest(RECENT, WORDS),
      [rollup]: digest('2030-01-13', WORDS),
      [old]: digest('2030-01-02', WORDS),
      [fresh]: digest(RECENT, WORDS)
    })
    expect(await listed(dir, WORDS)).toEqual([fresh, rollup, archivedNew, old, archived])
  })

  it('leaves a typed page live on the last day it holds, by the local day', async () => {
    const ends = concept('a-ends')
    const holds = concept('b-holds')
    const dir = await memory({
      [ends]: typed(1, { expires: ENDS_TODAY }, WORDS),
      [holds]: typed(2, { expires: '2032-01-01' }, WORDS)
    })
    // Zones of the test's own, ahead of UTC and behind it: by the UTC day one of the four fails
    // on any machine.
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      vi.stubEnv('TZ', zone)
      expect(new Date(2031, 0, 1).getUTCHours(), zone).not.toBe(0)
      vi.setSystemTime(new Date(2031, 5, 15, 0, 30))
      expect(await listed(dir, WORDS), zone).toEqual([ends, holds])
      vi.setSystemTime(new Date(2031, 5, 15, 23, 59, 59))
      expect(await listed(dir, WORDS), zone).toEqual([ends, holds])
      vi.setSystemTime(new Date(2031, 5, 16, 0, 0, 1))
      expect(await listed(dir, WORDS), zone).toEqual([holds, ends])
      vi.setSystemTime(new Date(2031, 5, 16, 23, 30))
      expect(await listed(dir, WORDS), zone).toEqual([holds, ends])
    }
  })

  it('a kept page grows cold at midnight without being read again', async () => {
    const older = session(AGED_90, 'a')
    const newer = session(RECENT, 'b')
    const dir = await memory({
      [older]: digest(AGED_90, WORDS),
      [newer]: digest(RECENT, WORDS)
    })
    expect(await listed(dir, WORDS)).toEqual([older, newer])
    const reads = vi.spyOn(fs, 'readFile')
    vi.setSystemTime(noon(16))
    expect(await listed(dir, WORDS)).toEqual([newer, older])
    expect(reads.mock.calls.filter(([file]) => String(file).endsWith('.md'))).toEqual([])
  })

  it('dates a page the cache has no room for as it dates a kept one', async () => {
    const old = session(AGED_91, 'a')
    const fresh = session(RECENT, 'b')
    const dir = await memory({
      [old]: digest(AGED_91, WORDS),
      [fresh]: digest(RECENT, WORDS)
    })
    configurePageCache({ maxBytes: 0 })
    expect(await listed(dir, WORDS)).toEqual([fresh, old])
    expect(pageCacheContents().flatMap((root) => root.pages)).toEqual([])
  })
})

describe('S-11 — only the order changes', () => {
  it('keeps a better match that is cold above a weaker fresh one', async () => {
    const asWritten = session('2030-01-01', 'a')
    const apart = session('2030-01-02', 'b')
    const spread = concept('spread')
    const partial = concept('partial')
    const dir = await memory({
      [asWritten]: digest('2030-01-01', WORDS),
      [apart]: digest('2030-01-02', 'lantern by the harbor'),
      [spread]: typed(1, {}, 'the lantern hangs in the harbor'),
      [partial]: typed(2, {}, 'the harbor is quiet')
    })
    expect(await listed(dir, WORDS)).toEqual([asWritten, spread, apart, partial])
  })

  it('cuts by limit after the cold pages sank, and says it cut', async () => {
    const old = [session('2030-01-01', 'a'), session('2030-01-02', 'b')]
    const fresh = session(RECENT, 'c')
    const dir = await memory({
      [old[0]]: digest('2030-01-01', WORDS),
      [old[1]]: digest('2030-01-02', WORDS),
      [fresh]: digest(RECENT, WORDS)
    })
    const one = await queryMemory(dir, WORDS, { limit: 1, graph: false })
    expect(names(one)).toEqual([fresh])
    expect(one.truncated).toBe(true)
    expect(one.matches.map((match) => match.page)).toEqual([fresh])
    const all = await queryMemory(dir, WORDS, { graph: false })
    expect(names(all)).toEqual([fresh, ...old])
    expect(all.truncated).toBe(false)
  })

  it('gives a cold page first when the query is its title or its path', async () => {
    const old = session('2030-01-01', 'a')
    const expired = concept('harbor-rules')
    const dir = await memory({
      [old]: note('Harbor rules', `kept at ${old}`, stamp('2030-01-01')),
      [expired]: typed(1, { expires: ENDED, title: 'Quartz law' }, `kept at ${expired}`),
      [concept('about')]: typed(2, {}, 'see the harbor rules', 'and the quartz law', old, expired)
    })
    expect((await listed(dir, 'Harbor rules'))[0]).toBe(old)
    expect((await listed(dir, old))[0]).toBe(old)
    expect((await listed(dir, 'quartz law'))[0]).toBe(expired)
    expect((await listed(dir, `${expired}.md`))[0]).toBe(expired)
  })

  it('puts an ended decision before a cold page, and a replaced one after its cold successor', async () => {
    const holds = concept('a-holds')
    const replaced = concept('b-replaced')
    const successor = concept('c-successor')
    const old = session('2030-01-01', 'a')
    const dir = await memory({
      [holds]: typed(1, {}, WORDS),
      // Replaced by an entry that does not match, so it follows nobody.
      [replaced]: typed(2, { supersededBy: entryId(9) }, WORDS),
      [concept('unmatched')]: typed(9, { supersedes: entryId(2) }, 'quartz'),
      [old]: digest('2030-01-01', WORDS)
    })
    expect(await listed(dir, WORDS)).toEqual([holds, replaced, old])

    const chain = await memory({
      [holds]: typed(1, {}, WORDS),
      [replaced]: typed(2, { supersededBy: entryId(3) }, WORDS),
      [successor]: typed(3, { supersedes: entryId(2), expires: ENDED }, WORDS)
    })
    expect(await listed(chain, WORDS)).toEqual([holds, successor, replaced])
  })

  it('lifts no replaced page whose successor would bring another group past a cold match', async () => {
    // Every word and none of them as written, so the successor may stand before what it replaced.
    const apart = 'lantern by the harbor'
    const coldFull = session('2030-01-01', 'a')
    const replaced = concept('b-replaced')
    const successor = concept('c-successor')
    const dir = await memory({
      [coldFull]: digest('2030-01-01', apart),
      [replaced]: typed(1, { supersededBy: entryId(2) }, apart),
      [successor]: typed(2, { supersedes: entryId(1) }, 'only the harbor')
    })
    expect(await listed(dir, WORDS)).toEqual([coldFull, successor, replaced])
    expect(await listed(dir, WORDS, { limit: 2 })).toEqual([coldFull, successor])
  })

  it('sinks a cold page a link added, and no match below a page without the words', async () => {
    const seed = concept('seed')
    const linkedOld = session('2030-01-01', 'a')
    const linkedFresh = session(RECENT, 'b')
    const dir = await memory({
      [seed]: typed(1, {}, WORDS, `See [[${linkedOld}]] and [[${linkedFresh}]].`),
      [linkedOld]: digest('2030-01-01', 'quartz'),
      [linkedFresh]: digest(RECENT, 'quartz')
    })
    const answer = await queryMemory(dir, WORDS)
    expect(answer.graph).toBe('on')
    expect(names(answer)).toEqual([seed, linkedFresh, linkedOld])

    const match = session('2030-01-02', 'c')
    const linked = 'archive/rollup-2031-W01'
    const other = await memory({
      [seed]: typed(1, {}, WORDS, `See [[${linked}]].`),
      [match]: digest('2030-01-02', WORDS),
      [linked]: digest(RECENT, 'quartz')
    })
    expect(names(await queryMemory(other, WORDS))).toEqual([seed, match, linked])
  })
})

describe('S-11 — with `also`', () => {
  const also = ['quartz meadow']

  it('puts the newer full matches first, and leaves out none', async () => {
    // All of one kind, and the cold ones first by name: only their age puts them last.
    const old = [session('2030-01-01', 'a'), session('2030-01-02', 'b')]
    const fresh = [session(RECENT, 'c'), session(RECENT, 'd')]
    const phrasedOld = session('2030-01-03', 'e')
    const phrasedFresh = session(RECENT, 'f')
    const dir = await memory({
      [old[0]]: digest('2030-01-01', WORDS),
      [old[1]]: digest('2030-01-02', WORDS),
      [fresh[0]]: digest(RECENT, WORDS),
      [fresh[1]]: digest(RECENT, WORDS),
      [phrasedOld]: digest('2030-01-03', 'quartz meadow'),
      [phrasedFresh]: digest(RECENT, 'quartz meadow')
    })

    const got = await listed(dir, WORDS, { also })
    expect(got.filter((page) => [...fresh, ...old].includes(page))).toEqual([...fresh, ...old])
    // A page the query does not find keeps the place the chapter gives it.
    expect([...got].sort()).toEqual([...old, ...fresh, phrasedOld, phrasedFresh].sort())
  })

  it('keeps a cold full match above every page that matches less', async () => {
    const old = session('2030-01-01', 'a')
    const partial = concept('partial')
    const phrased = concept('phrased')
    const dir = await memory({
      [old]: digest('2030-01-01', WORDS),
      [partial]: typed(1, {}, 'the harbor is quiet'),
      [phrased]: typed(2, {}, 'quartz meadow')
    })
    expect((await listed(dir, WORDS, { also }))[0]).toBe(old)
  })

  it('puts a replaced decision after its cold successor', async () => {
    const replaced = concept('a-replaced')
    const successor = concept('b-successor')
    const other = concept('c-other')
    const dir = await memory({
      [replaced]: typed(1, { supersededBy: entryId(2) }, WORDS),
      [successor]: typed(2, { supersedes: entryId(1), expires: ENDED }, WORDS),
      [other]: typed(3, {}, WORDS)
    })
    expect(await listed(dir, WORDS, { also })).toEqual([other, successor, replaced])
  })
})

describe('S-11 — a cold match never moves below a page of another group', () => {
  const apart = 'lantern by the harbor'
  const coldFull = session('2030-01-01', 'a')
  const link = session(RECENT, 'b')
  const freshFull = session(RECENT, 'c')
  const filler = 'quartz meadow and many other words that make this page long'

  it('brings the fresh match up past a page a link added', async () => {
    const dir = await memory({
      [coldFull]: digest('2030-01-01', apart, apart, apart, `See [[${link}]].`),
      [link]: digest(RECENT, 'quartz only'),
      [freshFull]: digest(RECENT, apart, filler, filler)
    })
    const all = await queryMemory(dir, WORDS)
    expect(names(all)).toEqual([freshFull, coldFull, link])
    // The cold one is cut only for a page of its own group.
    expect(names(await queryMemory(dir, WORDS, { limit: 2 }))).toEqual([freshFull, coldFull])
  })

  it('keeps a cold page with the words above a fresh one that only has other forms of them', async () => {
    const coldExact = session('2030-01-02', 'e')
    const freshForms = session(RECENT, 'f')
    const dir = await memory({
      [coldExact]: digest('2030-01-02', 'A lantern by the harbor was lit.'),
      [freshForms]: digest(RECENT, 'Harbors and lanterns, harbors and lanterns.')
    })
    expect(await listed(dir, WORDS)).toEqual([coldExact, freshForms])
    expect(await listed(dir, WORDS, { also: ['lit'] })).toEqual([coldExact, freshForms])
  })

  it('moves a cold linked page down, and no match with it', async () => {
    const seed = concept('a-seed')
    const linkedOld = concept('b-linked-old')
    const linkedNew = 'archive/rollup-2031-W01'
    const match = session('2030-01-02', 'd')
    const dir = await memory({
      [seed]: typed(1, {}, apart, apart, apart, `See [[${linkedOld}]] and [[${linkedNew}]].`),
      [linkedOld]: typed(2, { expires: ENDED }, 'quartz only'),
      [linkedNew]: digest(RECENT, 'quartz only'),
      [match]: digest('2030-01-02', apart, filler)
    })
    expect(names(await queryMemory(dir, WORDS))).toEqual([seed, match, linkedNew, linkedOld])
  })
})

describe('S-11 — among the pages that lack a word, cold is one part of the bounded factor', () => {
  const query = 'harbor lantern quartz'
  const sections = (...words: string[]): string[] =>
    words.map((word, at) => `## Part ${at}\n\nthe ${word} stands here`)

  it('keeps a cold page above a clearly weaker fresh one', async () => {
    const full = session('2030-01-01', 'a')
    const one = [concept('one'), concept('two')]
    const dir = await memory({
      // All the words, each in a section of its own.
      [full]: digest('2030-01-01', ...sections('harbor', 'lantern', 'quartz')),
      [one[0]]: typed(1, {}, 'the harbor stands here'),
      [one[1]]: typed(2, {}, 'the harbor stands here')
    })
    expect((await listed(dir, query))[0]).toBe(full)
    expect(await listed(dir, query, { limit: 1 })).toEqual([full])
    expect((await listed(dir, query, { also: ['violet'] }))[0]).toBe(full)
  })

  it('gives a cold page none of the factor: a link does not put it before a fresh one', async () => {
    // One kind and one text, neither ended: only the age and the link differ.
    const old = session('2030-01-01', 'a')
    const fresh = session(RECENT, 'b')
    const dir = await memory({
      [old]: digest('2030-01-01', 'the harbor stands here', 'and the lantern'),
      [fresh]: digest(RECENT, 'the harbor stands here', 'and the lantern'),
      [concept('about')]: typed(3, {}, 'violet', `[[${old}]]`)
    })
    const got = names(await queryMemory(dir, query))
    expect(got.filter((page) => page !== concept('about'))).toEqual([fresh, old])
  })

  it('puts a cold page after a fresh one of close weight, whatever its kind and links', async () => {
    const expired = concept('a-expired')
    const fresh = 'archive/2031-06-01-bbbbbbbb'
    const lines = ['the harbor stands here', 'and the lantern']
    const dir = await memory({
      // A current kind of the first tier, and linked; only its age is against it.
      [expired]: typed(1, { expires: ENDED }, ...lines),
      [fresh]: typed(2, { expires: '2032-01-01' }, ...lines),
      [concept('about')]: typed(3, {}, 'violet', `[[${expired}]]`)
    })
    const answer = await queryMemory(dir, query)
    const got = names(answer).filter((page) => page !== concept('about'))
    expect(got).toEqual([fresh, expired])
    const [first, second] = got.map((page) => answer.pages.find((row) => row.page === page)!)
    expect(first.score).toBeGreaterThan(second.score)
  })
})

describe('S-11 — coldness costs the merge no page', () => {
  it('keeps the one page with every word where a fresh one would stand, when it is cold', async () => {
    const whole = session('2030-01-01', 'a')
    const partial = session(RECENT, 'b')
    const other = session(RECENT, 'c')
    const sections = (...lines: string[]): string =>
      lines.map((line, at) => `## Part ${at}\n\n${line}`).join('\n\n')
    const dir = await memory({
      // Every word, each in a section of its own.
      [whole]: digest(
        '2030-01-01',
        sections('the harbor', 'the lantern', 'the quartz'),
        'filler word number 0 here',
        'filler word number 1 here'
      ),
      [partial]: digest(RECENT, sections('the harbor lantern')),
      [concept('quartz-only')]: typed(1, {}, sections('the quartz')),
      [other]: digest(RECENT, 'violet anchor')
    })
    const query = 'harbor lantern quartz'
    // On its own the factor puts it after the fresh page of close weight.
    expect((await listed(dir, query))[0]).toBe(partial)
    expect(await listed(dir, query, { also: ['violet anchor'], limit: 2 })).toContain(whole)
  })
  it('lists a replaced decision with its replacement in the place left to a phrasing', async () => {
    // Nothing is cold: the merge owes the replacement its place, whatever brought the other up.
    const full = [session(RECENT, 'a'), session(RECENT, 'b')]
    const replaced = 'pages/decision-old'
    const successor = 'pages/decision-new'
    const dir = await memory({
      [full[0]]: digest(RECENT, WORDS),
      [full[1]]: digest(RECENT, WORDS),
      [replaced]: typed(1, { supersededBy: entryId(2) }, 'violet anchor'),
      [successor]: typed(
        2,
        { supersedes: entryId(1) },
        'violet only, and a long line of other words so that this page holds the phrasing less well'
      )
    })
    const got = await listed(dir, WORDS, { also: ['violet anchor'], limit: 2 })
    expect(got).toEqual([full[0], successor])
  })

  /** Digests of these lines, one paragraph each; a name that ends in `*` is old. */
  const digests = (pages: Record<string, string[]>): Record<string, string> =>
    Object.fromEntries(
      Object.entries(pages).map(([key, lines]) => [
        `sessions/2031-01-01-${key.replace('*', '')}`,
        digest(key.endsWith('*') ? '2030-01-01' : RECENT, ...lines)
      ])
    )
  const short = (got: string[]): string[] => got.map((page) => page.slice(-3))
  const phrasings = { also: ['violet anchor', 'quartz meadow'] }

  it('keeps every old full match of the chapter at a limit of 3', async () => {
    const dir = await memory(
      digests({
        p01: [WORDS],
        p02: ['violet anchor'],
        'p03*': [WORDS, 'violet anchor'],
        'p04*': [WORDS]
      })
    )
    const got = await listed(dir, WORDS, { ...phrasings, limit: 3 })
    expect(short(got)).toEqual(['p01', 'p04', 'p03'])
  })

  it('keeps an old full match at the default limit, and puts it after the newer ones', async () => {
    const dir = await memory(
      digests({
        p00: [WORDS],
        'p01*': ['quartz'],
        'p02*': ['violet anchor'],
        p04: ['quartz meadow'],
        p05: [WORDS],
        'p06*': ['violet anchor'],
        p07: ['violet anchor'],
        'p08*': [WORDS],
        p09: ['quartz'],
        p10: [WORDS],
        p11: [WORDS, 'quartz meadow']
      })
    )
    const got = short(await listed(dir, WORDS, phrasings))
    expect(got).toContain('p08')
    const full = got.filter((page) => ['p00', 'p05', 'p08', 'p10', 'p11'].includes(page))
    expect(full.at(-1)).toBe('p08')
  })

  it('moves a replaced pair as one, by the age of the successor', async () => {
    const other = concept('a-other')
    const replaced = concept('b-replaced')
    const successor = concept('c-successor')
    const dir = await memory({
      [other]: typed(1, {}, WORDS),
      [replaced]: typed(2, { supersededBy: entryId(3) }, WORDS),
      [successor]: typed(3, { supersedes: entryId(2), expires: ENDED }, WORDS)
    })
    expect(await listed(dir, WORDS, { also: ['violet'] })).toEqual([other, successor, replaced])
  })

  it('takes a cold successor and what it replaced behind a newer ended page', async () => {
    const successor = concept('a-successor')
    const replaced = concept('b-replaced')
    const ended = concept('z-ended')
    const dir = await memory({
      [successor]: typed(1, { supersedes: entryId(2), expires: ENDED }, WORDS),
      [replaced]: typed(2, { supersededBy: entryId(1) }, WORDS),
      [ended]: typed(3, { supersededBy: entryId(4) }, WORDS),
      [concept('y-elsewhere')]: typed(4, { supersedes: entryId(3) }, 'quartz')
    })
    expect(await listed(dir, WORDS, { also: ['violet'] })).toEqual([ended, successor, replaced])
  })

  it('orders the named pages apart from those that only hold the query', async () => {
    const named = concept('a-named')
    const holds = concept('b-holds')
    const dir = await memory({
      [named]: typed(1, { title: WORDS, expires: ENDED }, 'nothing else'),
      [holds]: typed(2, {}, WORDS)
    })
    expect(await listed(dir, WORDS, { also: ['violet'] })).toEqual([named, holds])
  })

  it('puts the newer of two pages of one title first', async () => {
    const old = concept('a-old')
    const fresh = concept('b-new')
    const dir = await memory({
      [old]: typed(1, { title: WORDS, expires: ENDED }, 'nothing else'),
      [fresh]: typed(2, { title: WORDS }, 'nothing else')
    })
    expect(await listed(dir, WORDS, { also: ['violet'] })).toEqual([fresh, old])
  })
})

// ---- Generated memories ---------------------------------------------------------

function random(seed: number): (n: number) => number {
  let state = seed >>> 0
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 4294967296) * n)
  }
}

// `harborside` holds `harbor` and is no other form of it: a page search finds the forms of a word,
// which the model of the order and the answers recorded below know nothing of.
const VOCABULARY = ['harbor', 'lantern', 'quartz', 'meadow', 'violet', 'anchor', 'harborside']

interface Made {
  content: string
  cold: boolean
  ended: boolean
}

/**
 * A memory of digests, rollups and typed pages, some of them linked. With `aged`, some are cold on
 * {@link TODAY}; without it, none is.
 */
function generate(seed: number, aged: boolean): Record<string, Made> {
  const pick = random(seed)
  const made: Record<string, Made> = {}
  const count = 6 + pick(13)
  const line = (): string =>
    Array.from({ length: 1 + pick(5) }, () => VOCABULARY[pick(VOCABULARY.length)]).join(' ')
  for (let i = 0; i < count; i++) {
    const body = [line(), line()]
    if (pick(4) === 0) body.push(`See [[${concept(`p${pick(count)}`)}]].`)
    const old = aged && pick(2) === 0
    const day = old ? `2030-0${1 + pick(9)}-1${pick(9)}` : `2031-0${4 + pick(3)}-0${1 + pick(9)}`
    const shape = pick(5)
    if (shape < 3) {
      const folder = shape === 2 ? 'archive' : 'sessions'
      made[`${folder}/${day}-${String(i).padStart(8, '0')}`] = {
        content: digest(day, ...body),
        cold: old,
        ended: false
      }
    } else if (shape === 3) {
      made[`sessions/rollup-${day.slice(0, 4)}-W${10 + i}`] = {
        content: digest(day, ...body),
        cold: false,
        ended: false
      }
    } else {
      const expires = pick(2) === 0 ? (old ? ENDED : ENDS_TODAY) : undefined
      made[concept(`p${i}`)] = {
        content: typed(100 + i, { expires }, ...body),
        cold: expires === ENDED,
        ended: expires === ENDED
      }
    }
  }
  return made
}

const contentsOf = (made: Record<string, Made>): Record<string, string> =>
  Object.fromEntries(Object.entries(made).map(([page, { content }]) => [page, content]))

/** The standing of the query's words on a page, read off the page and the answer: lower is better. */
function standing(query: string, content: string, missing: string[] | undefined): number {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(content)) return -2
  if (content.toLowerCase().includes(query.toLowerCase())) return -1
  return missing ? 1 : 0
}

const queryOf = (pick: (n: number) => number): string =>
  Array.from({ length: 1 + pick(3) }, () => VOCABULARY[pick(VOCABULARY.length)]).join(' ')

/** A memory with every kind, links, expired and replaced pages; `expired: false` has none. */
function mixed(
  seed: number,
  { expired = true, replaced = true }: { expired?: boolean; replaced?: boolean } = {}
): { made: Record<string, Made>; successors: [string, string][] } {
  const pick = random(seed)
  const kinds = ['concept', 'decision', 'gotcha', 'rule']
  const count = 8 + pick(11)
  const shapes = Array.from({ length: count }, () => pick(8))
  const name = (i: number): string => {
    const day = `2031-06-0${1 + (i % 9)}`
    const id = String(i).padStart(8, '0')
    if (shapes[i] === 0) return `sessions/${day}-${id}`
    if (shapes[i] === 1) return `archive/${day}-${id}`
    if (shapes[i] === 2) return `sessions/rollup-2031-W${10 + i}`
    return `pages/${kinds[shapes[i] % kinds.length]}-p${i}`
  }
  const line = (): string =>
    Array.from({ length: 1 + pick(5) }, () => VOCABULARY[pick(VOCABULARY.length)]).join(' ')
  const made: Record<string, Made> = {}
  const successors: [string, string][] = []
  /** Pairs of typed pages, the first replaced by the second. */
  const after = new Map<number, number>()
  const typedOnes = shapes.map((shape, i) => (shape > 2 ? i : -1)).filter((i) => i >= 0)
  for (let at = 0; replaced && at + 1 < typedOnes.length; at += 2) {
    if (pick(2) === 0) after.set(typedOnes[at], typedOnes[at + 1])
  }
  const before = new Map([...after].map(([old, next]) => [next, old]))
  for (let i = 0; i < count; i++) {
    const body = [line(), line()]
    if (pick(3) === 0) body.push(`See [[${name(pick(count))}]] and [[${name(pick(count))}]].`)
    const old = pick(2) === 0
    if (shapes[i] <= 2) {
      const day = old ? `2030-0${1 + pick(9)}-1${pick(9)}` : `2031-0${4 + pick(3)}-0${1 + pick(9)}`
      made[name(i)] = { content: digest(day, ...body), cold: old && shapes[i] < 2, ended: false }
    } else {
      const expires = expired && old && pick(2) === 0 ? ENDED : undefined
      const next = after.get(i)
      const last = before.get(i)
      made[name(i)] = {
        content: typed(
          100 + i,
          {
            expires,
            supersededBy: next === undefined ? undefined : entryId(100 + next),
            supersedes: last === undefined ? undefined : entryId(100 + last)
          },
          ...body
        ).replace('kind: concept', `kind: ${kinds[shapes[i] % kinds.length]}`),
        cold: expires !== undefined,
        ended: expires !== undefined || next !== undefined
      }
      if (next !== undefined) successors.push([name(i), name(next)])
    }
  }
  return { made, successors }
}

type Row = MemoryQueryAnswer['pages'][number]

/** A page's match group for the query, read off its row: undefined among those that lack a word. */
function matchGroup(query: string, made: Record<string, Made>, row: Row): number | undefined {
  if (row.via !== 'hit') return undefined
  const found = standing(query, made[row.page].content, row.missing)
  return found === 1 ? undefined : found
}

/** The order S-11 asks for, written as plain moves over a plain sort. */
function plainSort(
  query: string,
  made: Record<string, Made>,
  successors: [string, string][],
  rows: Row[]
): string[] {
  const byName = new Map(rows.map((row) => [row.page, row]))
  const block = (row: Row): number => {
    if (row.via === 'link') {
      return row.from!.some((seed) => byName.get(seed)!.missing) ? 2 : 0
    }
    const group = matchGroup(query, made, row)
    return group === undefined ? 1 : group + (made[row.page].ended ? 0.5 : 0)
  }
  // Among pages that lack a word, two rows with one score may have been told apart by the digits
  // the row leaves out: they keep the order they came in.
  const tie = (a: Row, b: Row): number => (block(a) === 1 ? 0 : a.page < b.page ? -1 : 1)
  const list = [...rows].sort((a, b) => block(a) - block(b) || b.score - a.score || tie(a, b))
  const move = (row: Row, to: number): void => {
    list.splice(list.indexOf(row), 1)
    list.splice(to, 0, row)
  }
  const cold = (row: Row): boolean => made[row.page].cold
  // A successor stands before the page it replaced when it holds the query at least as much.
  const claim = (row: Row): number => Math.min(matchGroup(query, made, row) ?? 0, 0)
  const replacement = (old: Row): Row | undefined => {
    const next = byName.get(successors.find(([page]) => page === old.page)?.[1] ?? '')
    return next && next.via === 'hit' && old.via === 'hit' && claim(next) <= claim(old)
      ? next
      : undefined
  }
  const drags = (row: Row): boolean => {
    for (let next = replacement(row); next; next = replacement(next)) {
      if (Math.floor(block(next)) > Math.floor(block(row))) return true
    }
    return false
  }
  // A fresh match comes up to stand before the first cold one of its group.
  for (const row of [...list]) {
    const group = matchGroup(query, made, row)
    if (group === undefined || cold(row) || drags(row)) continue
    const first = list.findIndex((other) => cold(other) && matchGroup(query, made, other) === group)
    if (first >= 0 && first < list.indexOf(row)) move(row, first)
  }
  // A cold page a link added goes down behind the fresh ones added as it was.
  const linked = (row: Row, as: number): boolean => row.via === 'link' && block(row) === as
  for (const as of [0, 2]) {
    for (const row of list.filter((each) => linked(each, as) && cold(each)).reverse()) {
      const last = list.filter((each) => linked(each, as) && !cold(each)).pop()
      if (last && list.indexOf(last) > list.indexOf(row)) move(row, list.indexOf(last))
    }
  }
  // A successor comes up to stand before the page it replaced.
  for (const [old] of successors) {
    const a = byName.get(old)
    const b = a && replacement(a)
    if (!a || !b) continue
    if (list.indexOf(b) > list.indexOf(a)) move(b, list.indexOf(a))
  }
  return list.map((row) => row.page)
}

describe('S-11 — generated memories', () => {
  it('orders as a plain sort does, with links, kinds, ended and replaced pages', async () => {
    const seen = { cold: 0, link: 0, replaced: 0 }
    for (let round = 0; round < 40; round++) {
      const { made, successors } = mixed(1000 + round)
      const dir = await memory(contentsOf(made))
      const pick = random(5000 + round)
      for (let q = 0; q < 15; q++) {
        const query = queryOf(pick)
        const answer = await queryMemory(dir, query, { limit: 20 })
        expect(answer.graph).toBe('on')
        expect(names(answer), `round ${round}, ${query}`).toEqual(
          plainSort(query, made, successors, answer.pages)
        )
        seen.cold += answer.pages.filter((row) => made[row.page].cold).length
        seen.link += answer.pages.filter((row) => row.via === 'link').length
        seen.replaced += successors.length
      }
    }
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(100)
  }, 120_000)

  it('without `also`, no cold match moves below a page of another group', async () => {
    let asked = 0
    let lacking = 0
    for (let round = 0; round < 40; round++) {
      // Old digests only: before 2030 the same memory is the same with nothing cold.
      const { made } = mixed(4000 + round, { expired: false, replaced: false })
      const dir = await memory(contentsOf(made))
      const pick = random(8000 + round)
      for (let q = 0; q < 15; q++) {
        const query = queryOf(pick)
        const answer = await queryMemory(dir, query, { limit: 20 })
        vi.setSystemTime(new Date(2029, 0, 1))
        const before = await queryMemory(dir, query, { limit: 20 })
        vi.setSystemTime(TODAY)
        expect(names(answer).sort()).toEqual(names(before).sort())
        const now = names(answer)
        before.pages.forEach((row, at) => {
          // Cold is a part of the factor: it takes a lacking page down by no more than the bound.
          if (row.via === 'hit' && row.missing) {
            const score = answer.pages.find((each) => each.page === row.page)!.score
            if (!made[row.page].cold) expect(score, row.page).toBe(row.score)
            else {
              expect(row.score / score, row.page).toBeLessThan(1.2501)
              lacking++
            }
          }
          const group = matchGroup(query, made, row)
          if (group === undefined || !made[row.page].cold) return
          asked++
          const passed = before.pages
            .slice(at + 1)
            .filter((other) => made[other.page].cold || matchGroup(query, made, other) !== group)
            .filter((other) => now.indexOf(other.page) < now.indexOf(row.page))
          expect(
            passed.map((other) => other.page),
            `${round}: ${query} ${row.page}`
          ).toEqual([])
        })
      }
    }
    expect(asked).toBeGreaterThan(100)
    expect(lacking).toBeGreaterThan(100)
  }, 120_000)

  it('leaves out no page, with `also` too', async () => {
    let cold = 0
    for (let round = 0; round < 20; round++) {
      const made = generate(2000 + round, true)
      const dir = await memory(contentsOf(made))
      const pick = random(6000 + round)
      for (let q = 0; q < 10; q++) {
        const query = queryOf(pick)
        const also = [queryOf(pick), queryOf(pick)]
        const answer = await queryMemory(dir, query, { limit: 20, graph: false, also })
        // Before 2030 nothing is cold.
        vi.setSystemTime(new Date(2029, 0, 1))
        const before = await listed(dir, query, { limit: 20, also })
        vi.setSystemTime(TODAY)
        expect(names(answer).sort(), query).toEqual(before.sort())
        cold += answer.pages.filter((row) => made[row.page].cold).length
      }
    }
    expect(cold).toBeGreaterThan(100)
  }, 60_000)

  /** The pages the chapter (26c0ced3c) answers with `also`, as sets: age takes none out. */
  const CHAPTER = '34f4200a57437824d1a2028801675799eb181085087ac6f0bbada061cab69865'

  it('with `also`, answers the pages the chapter answers, at every limit', async () => {
    const all = createHash('sha256')
    let cold = 0
    for (let round = 0; round < 25; round++) {
      const { made } = mixed(9000 + round)
      const dir = await memory(contentsOf(made))
      const pick = random(9500 + round)
      for (let q = 0; q < 6; q++) {
        const query = queryOf(pick)
        const also = [queryOf(pick), queryOf(pick)]
        for (const limit of [1, 2, 3, 4, 5, 10]) {
          const got = names(await queryMemory(dir, query, { limit, also, indexBudgetMs: 60_000 }))
          cold += got.filter((page) => made[page].cold).length
          all.update(JSON.stringify([...got].sort()))
        }
      }
    }
    expect(cold).toBeGreaterThan(500)
    expect(all.digest('hex')).toBe(CHAPTER)
  }, 120_000)

  /**
   * Recorded with the code before this change (bfd53c6af), over memories where nothing is cold:
   * with no cold page the answer is byte for byte the same.
   */
  const BEFORE = '418caea09e188b3b625ba7f2223592eac5979de1b3b82bf3efca524f3cc55a75'

  it('answers byte for byte as before where no page is cold', async () => {
    const all = createHash('sha256')
    let answered = 0
    for (let round = 0; round < 15; round++) {
      const dir = await memory(contentsOf(generate(3000 + round, false)))
      const pick = random(7000 + round)
      for (let q = 0; q < 20; q++) {
        const answer = await queryMemory(dir, queryOf(pick), {
          limit: 1 + pick(20),
          also: q % 2 ? [queryOf(pick), queryOf(pick)] : [],
          indexBudgetMs: 60_000
        })
        expect(answer.graph).toBe('on')
        all.update(JSON.stringify(answer))
        answered += answer.pages.length
      }
    }
    expect(answered).toBeGreaterThan(1500)
    expect(all.digest('hex')).toBe(BEFORE)
  }, 120_000)
})
