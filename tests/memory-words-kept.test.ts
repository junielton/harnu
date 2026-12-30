/**
 * Memory chapter 6, search spec S-2 — a page is cut into words once. The answers are the ones
 * recorded before the change (`tests/fixtures/memory-search/golden/`), and the kept form of a page
 * answers query after query, holds the text as written and stays small.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { queryMemory } from '../src/main/mcp/memory-store'
import { searchPrompts } from '../src/main/mcp/prompt-index-core'
import { cutPage, keptBytes, pageText, wordSearch } from '../src/main/mcp/memory-words-core'
// @ts-expect-error - a script of plain JavaScript, shared with the recorder
import { answersOf, makeSet } from './fixtures/memory-search/golden/set.mjs'
import { realTmpdir } from './helpers/tmp'

// With `on`, the searches under test read every page through its kept form, cut once, as the page
// cache of S-3 will.
const fromKept = vi.hoisted(() => ({ on: false, reads: 0 }))
vi.mock('../src/main/mcp/memory-words-core', async (load) => {
  const core = await load<typeof import('../src/main/mcp/memory-words-core')>()
  const cuts = new Map<string, ReturnType<typeof core.cutPage>>()
  return {
    ...core,
    wordSearch: (query: string, asking?: ReadonlySet<string>) => {
      const search = core.wordSearch(query, asking)
      return {
        ...search,
        read: (file: { page: string; content: string }) => {
          if (!fromKept.on) return search.read(file)
          fromKept.reads++
          let kept = cuts.get(file.content)
          if (!kept) cuts.set(file.content, (kept = core.cutPage(file.content)))
          search.readKept(file.page, kept)
        }
      }
    }
  }
})

const set = makeSet() as {
  pages: Record<string, string>
  queries: { query: string }[]
}

/** Text that lowercases, folds or encodes in an unusual way. */
const ODD_TEXTS = [
  '',
  '\n',
  'a\r\nB\r\n\r\nc\r',
  '\uFEFF# A Title\nwith A Byte Order Mark',
  'İstanbul İİ ΣΊΣΥΦΟΣ ΟΔΟΣ Σ',
  'Ⱥmbar Kelvin\u212A Å\u212B ẞ ǅ Ǆ',
  '𝒜stral 𐐀DESERET 😀 👩‍💻 ＦＵＬＬ ﬁNAL',
  'lone \ud800 and \udc00 and \uFFFD kept',
  'É\nÉE\u0301 NAÏVE naïve 한글 がぎぐ',
  '𐐁𐐂 a𐐃b',
  'b𐐀 𐐄 𐐨𐐁',
  '𐐀B𐐨',
  'Caf\u00e9.b se/\u304b/\u3099:: A\\\u3099/x-y \u00e9/e.g',
  'x'.repeat(70_000) + '\nPAST 65535 bytes: keepPages src/main/pty.ts'
]

describe('the recorded answers', () => {
  let root: string
  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-words-kept-'))
  })
  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  const compare = async (): Promise<void> => {
    const recorded = (
      await fs.readFile(path.join(__dirname, 'fixtures/memory-search/golden/answers.jsonl'), 'utf8')
    )
      .trimEnd()
      .split('\n')
    const answered: string[] = await answersOf({ queryMemory, searchPrompts }, root)
    expect(recorded).toHaveLength(200)
    expect(answered).toHaveLength(200)
    for (let i = 0; i < recorded.length; i++) {
      expect(answered[i], `query ${i}: ${JSON.stringify(set.queries[i].query)}`).toBe(recorded[i])
    }
  }

  it('answers as the recorded ones', compare, 120_000)

  it('answers as the recorded ones from kept pages', async () => {
    fromKept.on = true
    try {
      await compare()
      expect(fromKept.reads).toBeGreaterThan(1000)
    } finally {
      fromKept.on = false
    }
  }, 120_000)
})

describe('the kept form of a page', () => {
  const texts = [...Object.values(set.pages), ...ODD_TEXTS]

  it('holds the text as written', () => {
    for (const text of texts) expect(pageText(cutPage(text))).toBe(text)
  })

  it('lowercases every code point to as many units, but one', () => {
    const longer: number[] = []
    for (let point = 0; point <= 0x10ffff; point++) {
      const char = String.fromCodePoint(point)
      if (char.toLowerCase().length !== char.length) longer.push(point)
    }
    expect(longer).toEqual([0x130])
  })

  const answer = async (
    query: string,
    read: (search: ReturnType<typeof wordSearch>, page: string, at: number) => void
  ): Promise<unknown> => {
    const search = wordSearch(query)
    texts.forEach((_, at) => read(search, `p${at}`, at))
    const found = await search.found(
      () => ({ title: 'keepPages stock', headings: [1] }),
      async () => {}
    )
    return { found, missing: texts.map((_, at) => search.missingOf(`p${at}`)) }
  }

  it('answers from one cut, query after query, as from the page itself', async () => {
    const kept = texts.map((text) => cutPage(text))
    const queries = [
      ...set.queries.map((q) => q.query),
      'keepPages PAST src/main/pty.ts',
      'İstanbul 𝒜stral',
      '\ud800',
      '\uFFFD kept',
      'Σ',
      // Today's split cuts a capital written as a pair between its halves.
      '𐐀DESERET',
      '𐐨 𐐀',
      '𐐄 a𐐃b',
      '𐐀',
      'se/\u304b/\u3099',
      'a\\\u3099/x',
      'cafe.b'
    ]
    for (const query of queries) {
      expect(await answer(query, (s, page, at) => s.readKept(page, kept[at])), query).toEqual(
        await answer(query, (s, page, at) => s.read({ page, content: texts[at] }))
      )
    }
  }, 60_000)

  it('takes what a page says of itself when the caller has it', async () => {
    const search = wordSearch('stock')
    search.readKept('p', cutPage('# Head\n\nstock\n'), { title: 'stock', headings: [1] })
    const [found] = await search.found(
      () => {
        throw new Error('not asked')
      },
      async () => {}
    )
    expect(found.lines).toEqual([3])
  })

  it('takes little more than the page', () => {
    for (const size of [2_000, 13_000, 100_000]) {
      const all = Object.values(set.pages).join('\n')
      const page = all.slice(0, size)
      expect(keptBytes(cutPage(page)) / Buffer.byteLength(page), `${size}`).toBeLessThan(2.1)
    }
  })
})
