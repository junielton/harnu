/**
 * Memory chapter 6, search spec S-2 — a page is cut into words once. The answers are the ones
 * recorded before the change (`tests/fixtures/memory-search/golden/`), and the kept form of a page
 * answers query after query, holds the text as written and stays small.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { elideLine } from '../src/main/mcp/memory-core'
import { queryMemory } from '../src/main/mcp/memory-store'
import { searchPrompts } from '../src/main/mcp/prompt-index-core'
import { MEMORY_QUERY_PAGE_MATCHES } from '../src/main/mcp/memory-rank-core'
import {
  cutPage,
  keptBytes,
  pageText,
  wordSearch,
  type Looked
} from '../src/main/mcp/memory-words-core'
// @ts-expect-error - a script of plain JavaScript, shared with the recorder
import { answersOf, makeSet, pagesOf } from './fixtures/memory-search/golden/set.mjs'
import { realTmpdir } from './helpers/tmp'

// Counts the lines quoted for an answer.
vi.mock('../src/main/mcp/memory-core', async (load) => {
  const core = await load<typeof import('../src/main/mcp/memory-core')>()
  return { ...core, elideLine: vi.fn(core.elideLine) }
})

// With `on`, the searches under test read every page through its kept form, cut once, as the page
// cache of S-3 will.
const fromKept = vi.hoisted(() => ({ on: false, reads: 0 }))
vi.mock('../src/main/mcp/memory-words-core', async (load) => {
  const core = await load<typeof import('../src/main/mcp/memory-words-core')>()
  const cuts = new Map<string, ReturnType<typeof core.cutPage>>()
  return {
    ...core,
    wordSearch: (...args: Parameters<typeof core.wordSearch>) => {
      const search = core.wordSearch(...args)
      return {
        ...search,
        read: (file: { page: string; content: string }) => {
          if (!fromKept.on) return search.read(file)
          fromKept.reads++
          let kept = cuts.get(file.content)
          if (!kept) cuts.set(file.content, (kept = core.cutPage(file.content)))
          search.readKept(file.page, kept)
        },
        // S-3: the page cache hands `queryMemory` the kept pages itself.
        readKept: (...args: Parameters<typeof search.readKept>) => {
          if (fromKept.on) fromKept.reads++
          search.readKept(...args)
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

  it('finds the pages the old search found, and those recorded for other forms', async () => {
    const linesOf = async (name: string): Promise<{ query: string; pages: string[] }[]> =>
      (await fs.readFile(path.join(__dirname, 'fixtures/memory-search/golden', name), 'utf8'))
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
    const old = await linesOf('pages.jsonl')
    const added = await linesOf('pages-by-form.jsonl')
    const now: string[] = await pagesOf({ queryMemory }, path.join(root, 'sets'))
    expect(old).toHaveLength(200)
    expect(added).toHaveLength(200)
    for (let i = 0; i < old.length; i++) {
      const pages = [...old[i].pages, ...added[i].pages].sort()
      expect(now[i]).toBe(JSON.stringify({ query: old[i].query, pages }))
    }
  }, 180_000)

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
    // The buffer alone: `keptBytes` also counts the objects, see `counts what a kept page holds`.
    for (const size of [2_000, 13_000, 100_000]) {
      const all = Object.values(set.pages).join('\n')
      const page = all.slice(0, size)
      expect(cutPage(page).data.length / Buffer.byteLength(page), `${size}`).toBeLessThan(2.1)
    }
  })
})

describe('the quoted lines', () => {
  const page = (i: number): string => `# Page ${i}\n\n${'stock of the warehouse\n'.repeat(9)}`

  it('are built when a page is read for them, and once', async () => {
    const search = wordSearch('warehouse stock')
    for (let i = 0; i < 50; i++) search.readKept(`p${i}`, cutPage(page(i)))
    vi.mocked(elideLine).mockClear()
    const found = await search.found(
      () => ({ title: '', headings: [1] }),
      async () => {}
    )
    expect(found).toHaveLength(50)
    expect(elideLine).not.toHaveBeenCalled()
    const matches = found[3].matches
    // Lines 3 to 11 hold the words, and a page quotes the first of them.
    expect(matches.map((m) => [m.page, m.line])).toEqual(
      Array.from({ length: MEMORY_QUERY_PAGE_MATCHES }, (_, i) => ['p3', 3 + i])
    )
    expect(found[3].matches).toBe(matches)
    expect(elideLine).toHaveBeenCalledTimes(MEMORY_QUERY_PAGE_MATCHES)
  })

  it('are built for the shown pages of a query only', async () => {
    const root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-words-shown-'))
    try {
      await fs.mkdir(path.join(root, 'sessions'))
      for (let i = 0; i < 40; i++) {
        await fs.writeFile(path.join(root, 'sessions', `2099-01-01-${i}.md`), page(i))
      }
      vi.mocked(elideLine).mockClear()
      // A phrase that stands on no line, so the substring matcher of `read` quotes nothing.
      const answer = await queryMemory(root, 'warehouse stock', { limit: 5, persist: false })
      expect(answer.pages).toHaveLength(5)
      expect(answer.truncated).toBe(true)
      expect(vi.mocked(elideLine).mock.calls.length).toBeLessThanOrEqual(
        5 * MEMORY_QUERY_PAGE_MATCHES
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

/** Bytes held on the heap and beside it, after collecting. */
setFlagsFromString('--expose_gc')
const collect = runInNewContext('gc') as () => void
const holding = async (): Promise<number> => {
  for (let i = 0; i < 4; i++) {
    collect()
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}

/** A string held as one piece, as a file read gives it. */
const flat = (text: string): string => Buffer.from(text).toString()

/** A page of about `size` bytes in one script, capitals and all. */
const scriptPage = (script: 'ru' | 'RU' | 'el', size: number, seed: number): string => {
  const words = (
    script === 'el'
      ? 'Αποθήκη Αθήνα Εκτυπωτής περιμένει Παραγγελία Ουρά Σφάλμα'
      : 'Склад Москва Принтер Заказ Сервер Очередь Ошибка Отчёт'
  ).split(' ')
  let out = `# Page ${seed}\n\n`
  for (let i = seed; Buffer.byteLength(out) < size; i++) {
    out += words[(i * 7) % words.length] + (i % 9 === 8 ? '.\n' : ' ')
  }
  return script === 'RU' ? out.toUpperCase() : out
}

describe('what a search holds', () => {
  it('keeps no second copy of a page it hit', async () => {
    // Long lines, so the pages outweigh what is noted of their lines.
    const files = Array.from({ length: 100 }, (_, i) => ({
      page: `p${i}`,
      content: flat(
        `# Page ${i}\n\n${('Warehouse Stock ' + 'filler '.repeat(150) + '\n').repeat(90)}`
      )
    }))
    const bytes = files.reduce((sum, file) => sum + file.content.length, 0)
    const before = await holding()
    const search = wordSearch('warehouse stock')
    for (const file of files) search.read(file)
    const found = await search.found(
      () => ({ title: 'Stock', headings: [1] }),
      async () => {}
    )
    const held = (await holding()) - before
    expect(found).toHaveLength(100)
    expect(held / bytes).toBeLessThan(0.1)
  }, 60_000)
})

describe('a kept page in another script', () => {
  const made: [string, number, number][] = [
    ['ru', 13_000, 400],
    ['RU', 13_000, 400],
    ['el', 13_000, 400],
    ['RU', 1_000, 3000]
  ]

  it('gives its capitals back', () => {
    const texts = [
      ...made.map(([script, size], i) => scriptPage(script as 'ru', Math.min(size, 3000), i)),
      'Ω ohm \u2126, Å \u212B, ǅ ǆ Ǆ, ẞß, ȺⱥɐⱯ, İi̇, ΟΔΟΣ. ΟΔΟΣ Σ 𝐀𝐁 𐐀𐐨',
      'ẞİ\u212A'.repeat(30_000)
    ]
    for (const text of texts) expect(pageText(cutPage(text))).toBe(text)
  })

  it('keeps no list that grows with the text', () => {
    for (const text of [scriptPage('RU', 13_000, 1), 'ẞİ'.repeat(5000)]) {
      expect(Object.values(cutPage(text)).filter(Array.isArray)).toEqual([])
    }
  })

  it('counts what a kept page holds', async () => {
    // Kept until the end, so nothing of one case is freed while the next is measured.
    const alive: unknown[] = []
    for (const [script, size, count] of made) {
      const texts = Array.from({ length: count }, (_, i) =>
        flat(scriptPage(script as 'ru', size, i))
      )
      cutPage(texts[0])
      const before = await holding()
      const kept = texts.map((text) => cutPage(text))
      const held = (await holding()) - before
      const counted = kept.reduce((sum, k) => sum + keptBytes(k), 0)
      alive.push(texts, kept)
      expect(counted / held, `${script} ${size}`).toBeGreaterThan(0.9)
      expect(counted / held, `${script} ${size}`).toBeLessThan(1.1)
    }
  }, 60_000)

  it('takes little more than the page, all capitals too', () => {
    for (const script of ['ru', 'RU', 'el'] as const) {
      const page = scriptPage(script, 13_000, 3)
      expect(keptBytes(cutPage(page)) / Buffer.byteLength(page), script).toBeLessThan(2.1)
    }
  })
})

describe('what the planted faults of the check found untested', () => {
  const weights = async (query: string, titles: string[]): Promise<number[]> => {
    const search = wordSearch(query)
    titles.forEach((_, i) => search.read({ page: `p${i}`, content: 'the keepPages rule\n' }))
    const found = await search.found(
      (page) => ({ title: titles[Number(page.slice(1))], headings: [] }),
      async () => {}
    )
    return found.map((hit) => hit.weight)
  }

  it('weighs a title that writes the parts of a camel word apart', async () => {
    const [apart, without] = await weights('keepPages', ['how to keep pages', 'how to do other'])
    expect(apart).toBeGreaterThan(without)
  })

  it('looks for half a pair or U+FFFD in the text, not by its bytes', async () => {
    const answer = async (query: string, content: string, kept: boolean): Promise<unknown> => {
      const search = wordSearch(query)
      if (kept) search.readKept('p', cutPage(content))
      else search.read({ page: 'p', content })
      return search.found(
        () => ({ title: '', headings: [] }),
        async () => {}
      )
    }
    const cases = [
      ['stock \ud800', 'stock \uFFFD here'],
      ['stock \uFFFD', 'stock \ud800 here'],
      ['stock \udc00', 'stock \ud800 here']
    ]
    for (const [query, content] of cases) {
      expect(await answer(query, content, true)).toEqual(await answer(query, content, false))
    }
  })
})

describe('queries far longer than typed', () => {
  let work: string
  beforeAll(async () => {
    work = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-words-long-'))
    await build({
      entryPoints: [path.join(__dirname, '../src/main/mcp/memory-words-core.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: path.join(work, 'words.mjs'),
      logLevel: 'error'
    })
  })
  afterAll(async () => {
    await fs.rm(work, { recursive: true, force: true })
  })

  // A process of its own, so the limit is the search's and running out of it fails the test.
  it.each(['read', 'kept'])(
    'are answered as today in little memory: %s',
    async (mode) => {
      const golden = path.join(__dirname, 'fixtures/memory-search/golden')
      const out = execFileSync(
        process.execPath,
        [
          '--max-old-space-size=128',
          path.join(golden, 'long.mjs'),
          path.join(work, 'words.mjs'),
          mode
        ],
        { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] }
      )
      const recorded = await fs.readFile(path.join(golden, 'long.jsonl'), 'utf8')
      expect(out.split('\n')).toEqual(recorded.split('\n'))
    },
    90_000
  )
})

describe('what one page was asked is looked up once', () => {
  it('shares the lookups among the searches that read the page, and changes no answer', async () => {
    const kept = cutPage(
      '# Title\n\nalpha beta src/main/pty.ts here.\n\nbeta beta gamma, keepPages there.\n'
    )
    const queries = ['alpha beta', 'beta gamma keepPages', 'src/main/pty.ts alpha']
    const answerOf = async (query: string, seen?: Looked): Promise<unknown> => {
      const search = wordSearch(query)
      search.readKept('p', kept, undefined, seen)
      return search.found(
        () => ({ title: 'Title', headings: [1] }),
        async () => {}
      )
    }
    const seen: Looked = new Map()
    for (const query of queries) {
      expect(await answerOf(query, seen), query).toEqual(await answerOf(query))
    }
    const words = [...seen.keys()]
    expect(words).toEqual(expect.arrayContaining(['alpha', 'beta', 'gamma']))
    expect(words.filter((word) => word === 'beta')).toHaveLength(1)
  })
})

describe('the word entries of a kept page', () => {
  // The last two stand in one order by code units and in the other by bytes.
  const words = [
    'zeta',
    'ab',
    'abc',
    'a',
    'é',
    'mm',
    'b12',
    'm',
    'ab_c',
    'ω',
    '\u{20000}',
    '\uFA0E'
  ]
  const prose = `${words.join(' ')}\n\n${'filler and more of it, again. '.repeat(3)}mm\n`

  it('are in the order of their bytes, to be searched by halves', () => {
    for (const content of [prose, prose.repeat(60)]) {
      const kept = cutPage(content)
      const names: Buffer[] = []
      // After the signature, when the page is long enough for one, stand the entries alone.
      for (let at = kept.data.indexOf(0xff, kept.joinedEnd); at >= 0;) {
        const close = kept.data.indexOf(0xfe, at)
        if (close < 0) break
        names.push(kept.data.subarray(at + 1, close + 1))
        at = kept.data.indexOf(0xff, close)
      }
      expect(names.length).toBeGreaterThan(words.length)
      expect(names).toEqual([...names].sort(Buffer.compare))
    }
  })

  it('give every word of the page, and no other, as the plain search does', async () => {
    const asked = [...words, 'abcd', 'b1', 'zetaa', 'zzz', '0', 'fill', 'filler', 'again']
    for (const content of [prose, prose.repeat(60)]) {
      for (const word of asked) {
        const answers = []
        for (const kept of [true, false]) {
          const search = wordSearch(word)
          if (kept) search.readKept('p', cutPage(content))
          else search.read({ page: 'p', content })
          answers.push(
            await search.found(
              () => ({ title: '', headings: [] }),
              async () => {}
            )
          )
        }
        expect(answers[0], `${word} ${content.length}`).toEqual(answers[1])
      }
    }
  })
})
