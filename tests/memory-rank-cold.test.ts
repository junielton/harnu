/**
 * Memory chapter 6, safe-store spec S-11 (AC-22) — cold pages rank last: a digest of more than 90
 * days ago and an expired typed page stand after every other page of their match group, and are
 * never left out. Invented pages in a tmp dir, on a clock of the test's own.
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
    vi.setSystemTime(new Date(2031, 5, 15, 23, 59, 59))
    expect(await listed(dir, WORDS)).toEqual([ends, holds])
    vi.setSystemTime(new Date(2031, 5, 16, 0, 0, 1))
    expect(await listed(dir, WORDS)).toEqual([holds, ends])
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

  it('keeps cold pages last in their group, and fills the leads with fresh ones first', async () => {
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
    expect(got.indexOf(phrasedFresh)).toBeLessThan(got.indexOf(phrasedOld))
    expect([...got].sort()).toEqual([...old, ...fresh, phrasedOld, phrasedFresh].sort())
    // The limit comes after: the fresh ones fill it.
    expect(await listed(dir, WORDS, { also, limit: 2 })).toEqual(fresh)
  })

  it('puts the only page of a phrasing after a fresh one of another, when it is cold', async () => {
    // First of its phrasing's list: its rank alone would put it before the second page of the other.
    const old = session('2030-01-01', 'a')
    const fresh = [session(RECENT, 'b'), session(RECENT, 'c')]
    const dir = await memory({
      [old]: digest('2030-01-01', 'violet anchor'),
      [fresh[0]]: digest(RECENT, 'quartz meadow'),
      [fresh[1]]: digest(RECENT, 'quartz meadow')
    })
    const phrasings = { also: ['quartz meadow', 'violet anchor'] }
    expect(await listed(dir, WORDS, phrasings)).toEqual([...fresh, old])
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

// ---- Generated memories ---------------------------------------------------------

function random(seed: number): (n: number) => number {
  let state = seed >>> 0
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 4294967296) * n)
  }
}

const VOCABULARY = ['harbor', 'lantern', 'quartz', 'meadow', 'violet', 'anchor', 'harbors']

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

describe('S-11 — generated memories', () => {
  it('orders as a plain sort by group, cold, ended and score does', async () => {
    let checked = 0
    let moved = 0
    for (let round = 0; round < 20; round++) {
      const made = generate(1000 + round, true)
      const dir = await memory(contentsOf(made))
      const pick = random(5000 + round)
      for (let q = 0; q < 15; q++) {
        const query = queryOf(pick)
        const answer = await queryMemory(dir, query, { limit: 20, graph: false })
        const key = (row: MemoryQueryAnswer['pages'][number]): number[] => [
          standing(query, made[row.page].content, row.missing),
          Number(made[row.page].cold),
          Number(made[row.page].ended),
          -row.score
        ]
        const sorted = [...answer.pages].sort((a, b) => {
          const [x, y] = [key(a), key(b)]
          for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]
          return a.page < b.page ? -1 : 1
        })
        expect(names(answer), `round ${round}, ${query}`).toEqual(sorted.map((row) => row.page))
        // A limit is the start of that same order.
        const limit = 1 + pick(6)
        expect(await listed(dir, query, { limit }), `${query} at ${limit}`).toEqual(
          names(answer).slice(0, limit)
        )
        if (answer.pages.some((row) => made[row.page].cold)) moved++
        checked++
      }
    }
    expect(checked).toBe(300)
    expect(moved).toBeGreaterThan(150)
  }, 60_000)

  it('leaves out no page and, with `also`, puts no cold page before a fresh one of its group', async () => {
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
        const seen = new Map<number | string, boolean>()
        const words = new Set(query.split(' ')).size
        for (const row of answer.pages) {
          const of =
            new Set(row.missing).size === words
              ? 'none'
              : standing(query, made[row.page].content, row.missing)
          if (made[row.page].cold) {
            seen.set(of, true)
            cold++
          } else expect(seen.get(of), `round ${round}, ${query}: ${row.page}`).toBeUndefined()
        }
      }
    }
    expect(cold).toBeGreaterThan(200)
  }, 60_000)

  /**
   * Recorded with the code before this change (29d8bcc56), over memories where nothing is cold:
   * with no cold page the answer is byte for byte the same.
   */
  const BEFORE = 'a885d6eb3464ead2510daf72fa1df8e7d88852b4615e24b7e94c63083786af4b'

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
