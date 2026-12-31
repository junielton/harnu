/**
 * Memory chapter 6, search spec S-4 — a word of a page search also finds its other forms, and the
 * exact word wins over a form. Past prompts stay exact. Invented pages in a tmp dir.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => '', getAppPath: (): string => '' },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('node-pty', () => ({ spawn: (): unknown => ({}) }))

import { queryMemory, type MemoryQueryAnswer } from '../src/main/mcp/memory-store'
import { configurePageCache, releasePageCache } from '../src/main/mcp/memory-page-cache'
import { searchPrompts, type IndexedSession } from '../src/main/mcp/prompt-index-core'
import { queryWords } from '../src/main/mcp/memory-words-core'
import { formKeys, formStarts } from '../src/main/mcp/word-forms-core'
import { useFakeHome } from './helpers/fake-home'
import { realTmpdir } from './helpers/tmp'

useFakeHome()

const dirs: string[] = []

afterEach(async () => {
  releasePageCache()
  configurePageCache()
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true })
})

async function memory(pages: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-query-forms-'))
  dirs.push(dir)
  for (const [page, content] of Object.entries(pages)) {
    const file = path.join(dir, `${page}.md`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
  return dir
}

const note = (title: string, ...lines: string[]): string => `# ${title}\n\n${lines.join('\n\n')}\n`
const id = (name: string): string => `pages/concept-${name}`
const names = (answer: MemoryQueryAnswer): string[] => answer.pages.map((page) => page.page)
const row = (answer: MemoryQueryAnswer, page: string): MemoryQueryAnswer['pages'][number] =>
  answer.pages.find((each) => each.page === page)!

async function ask(
  pages: Record<string, string>,
  query: string,
  opts: { also?: string[]; limit?: number } = {}
): Promise<MemoryQueryAnswer> {
  return queryMemory(await memory(pages), query, { graph: false, ...opts })
}

describe('a word of a page search also finds its other forms', () => {
  it.each([
    ['scale', 'The scales stay by the door.'],
    ['scales', 'One scale stays by the door.'],
    ['migrar', 'O time migrou o cadastro.'],
    ['migrou', 'Vamos migrar o cadastro.'],
    ['write', 'The clerk wrote the slip.'],
    ['copies', 'One copy stays by the door.'],
    ['licao', 'Duas lições no quadro.'],
    ['ficou', 'Eu fiquei na porta.']
  ])('finds with %s: %s', async (word, line) => {
    const answer = await ask({ [id('one')]: note('Note', line) }, word)
    expect(names(answer)).toEqual([id('one')])
    expect(row(answer, id('one')).missing).toBeUndefined()
    expect(answer.matches.map((match) => match.text)).toContain(line)
  })

  it('finds a form in a title', async () => {
    const answer = await ask(
      {
        [id('a')]: note('Untouched', 'Vamos migrar o cadastro.'),
        [id('b')]: note('Migrou', 'Vamos migrar o cadastro.')
      },
      'migrar'
    )
    expect(names(answer)).toEqual([id('b'), id('a')])
  })

  it('finds forms on a page over the limit of the page cache', async () => {
    configurePageCache({ maxBytes: 1, oneBytes: 1 })
    const answer = await ask({ [id('one')]: note('Note', 'O time migrou o cadastro.') }, 'migrar')
    expect(names(answer)).toEqual([id('one')])
  })
})

describe('the exact word wins over a form', () => {
  it.each([
    ['a', 'z'],
    ['z', 'a']
  ])('puts it first, the pages alike in everything else (%s holds it)', async (exact, form) => {
    const answer = await ask(
      {
        [id(exact)]: note('Note', 'O time vai migrar.'),
        [id(form)]: note('Note', 'O time vai migrou.')
      },
      'migrar'
    )
    expect(names(answer)).toEqual([id(exact), id(form)])
  })

  it.each([
    ['first', 'second'],
    ['second', 'first']
  ])(
    'puts the exact word first among pages that lack another (%s holds it)',
    async (exact, form) => {
      const answer = await ask(
        {
          [id(exact)]: note('Note', 'One scale by the door.'),
          [id(form)]: note('Note', 'One scales by the door.')
        },
        'scale zebra'
      )
      expect(names(answer)).toEqual([id(exact), id(form)])
    }
  )

  it('puts a page that lacks nothing exactly before one that does only with a form', async () => {
    const answer = await ask(
      {
        [id('exact')]: note('Note', `One scale by the harbor. ${'Other talk. '.repeat(30)}`),
        [id('form')]: note('Scales', 'Scales, scales and scales by the harbor.')
      },
      'scale harbor'
    )
    expect(names(answer)).toEqual([id('exact'), id('form')])
  })

  it('never lifts a page into a better group: forms alone leave it among the incomplete', async () => {
    const answer = await ask(
      {
        [id('form')]: note('Note', 'Scales by the harbor.'),
        [id('apart')]: note(
          'Note',
          '## One',
          'A scale, a scale, a scale.',
          '## Two',
          'A harbor, a harbor, a harbor.'
        )
      },
      'scale harbor'
    )
    expect(names(answer)).toEqual([id('apart'), id('form')])
    expect(row(answer, id('form')).missing).toBeUndefined()
  })

  it('quotes the line with the exact word before a line with a form', async () => {
    const answer = await ask(
      { [id('one')]: note('Note', 'The scales are new.', 'The scale is old.') },
      'scale'
    )
    expect(answer.matches.map((match) => match.text)).toEqual([
      'The scale is old.',
      'The scales are new.'
    ])
  })

  it('keeps the only page with every word exactly, when another holds them by forms', async () => {
    const spread = (a: string, b: string): string =>
      note('Note', `## One`, `A ${a} here.`, `## Two`, `A ${b} there.`)
    const answer = await ask(
      {
        [id('exact')]: spread('harbor', 'lantern'),
        [id('form')]: note(
          'Harbors and lanterns',
          '## One',
          'Harbors, harbors.',
          '## Two',
          'Lanterns, lanterns.'
        ),
        [id('copper')]: note('Copper', 'The copper meadow.'),
        [id('violet')]: note('Violet', 'The violet anchor.')
      },
      'harbor lantern',
      { also: ['copper meadow', 'violet anchor'], limit: 2 }
    )
    expect(names(answer)).toContain(id('exact'))
  })
})

describe('what takes no form', () => {
  it.each([
    ['an identifier', 'sync.scales'],
    ['a path', 'src/scales'],
    ['a camelCase word', 'oldScales'],
    ['a word in capitals', 'SCALES'],
    ['a word with a digit', 'scales3'],
    // Beside another word: alone it stands inside `buses` as written.
    ['a word of three letters', 'bus sync']
  ])('%s: %s', async (_kind, query) => {
    const answer = await ask(
      { [id('one')]: note('Note', 'The sync of one scale, old src, buses and scale3s.') },
      query
    )
    for (const page of answer.pages) expect(page.missing?.length).toBeGreaterThan(0)
  })

  it('keeps a false friend apart: porta finds no port, ports find no porta', async () => {
    const pages = {
      [id('port')]: note('Note', 'The port is free.'),
      [id('porta')]: note('Note', 'A porta está aberta.')
    }
    expect(names(await ask(pages, 'porta'))).toEqual([id('porta')])
    expect(names(await ask(pages, 'portas'))).toEqual([id('porta')])
    expect(names(await ask(pages, 'ports'))).toEqual([id('port')])
  })

  it('leaves past prompts to the exact word', async () => {
    const session = { prompts: [{ at: '2026-12-01T10:00:00Z', text: 'o time migrou' }] }
    const found = await searchPrompts([session as IndexedSession], 'migrar', async () => {})
    expect(found).toEqual([])
    const exact = await searchPrompts([session as IndexedSession], 'migrou', async () => {})
    expect(exact).toHaveLength(1)
  })
})

describe('the words of the query', () => {
  it('names as missing only a word found in no form', async () => {
    const answer = await ask({ [id('one')]: note('Note', 'Scales by the harbor.') }, 'scale zebras')
    expect(row(answer, id('one')).missing).toEqual(['zebras'])
  })

  it('counts the forms of one word once in the two-word rule', async () => {
    const answer = await ask(
      {
        [id('two')]: note('Note', 'The harbor lantern.'),
        [id('one')]: note('Note', 'One scale, two scales.')
      },
      'scale scales harbor lantern meadow'
    )
    expect(names(answer)).toEqual([id('two')])
  })
})

describe('the words as typed come before their forms, also in weight', () => {
  /** A line of words no query here asks for. */
  const filler = (i: number): string => `zuvo kipo xeju wafi q${i % 7}`
  const long = (lines: number, held: string[]): string => {
    const body = Array.from({ length: lines }, (_, i) => filler(i))
    held.forEach((word, i) => body.splice(Math.floor(((i + 0.5) / held.length) * lines), 0, word))
    return note('Record', body.join('\n'))
  }

  it('keeps the page with one typed word when only forms reach two', async () => {
    const answer = await ask(
      {
        [id('answer')]: note('Deploy rollback', 'Rollback is done from the release page.'),
        [id('other')]: note('Office', 'Fridays we meet; the steps were painted.')
      },
      'which step does a rollback need on friday'
    )
    expect(names(answer)).toContain(id('answer'))
    expect(names(answer)).toContain(id('other'))
  })

  it('keeps a long page with every word above small ones that have them by forms', async () => {
    const small = ['parcel', 'refund', 'webhook'].map((word) => [
      id(`small-${word}`),
      note('Short', `courier ${word}s invoices ledgers ${filler(0)}`)
    ])
    const others = Array.from({ length: 12 }, (_, i) => [id(`other-${i}`), long(40, [])])
    const answer = await ask(
      {
        [id('long')]: long(4000, ['courier', 'parcel', 'refund', 'webhook', 'invoice', 'ledger']),
        ...Object.fromEntries([...small, ...others])
      },
      'courier parcel refund webhook invoice ledger'
    )
    expect(names(answer)[0]).toBe(id('long'))
  })

  it('lets no page that lacks a word hold down a page that owes one to a form', async () => {
    const others = Array.from({ length: 12 }, (_, i) => [id(`other-${i}`), long(40, [])])
    const answer = await ask(
      {
        [id('owes')]: note('Short', `courier parcel refund webhooks ${filler(0)}`),
        [id('long')]: long(4000, ['courier', 'parcel', 'refund', 'webhook']),
        [id('two')]: note('Short', `courier parcel ${filler(1)}`),
        ...Object.fromEntries(others)
      },
      'courier parcel refund webhook invoice'
    )
    expect(names(answer).indexOf(id('owes'))).toBeLessThan(names(answer).indexOf(id('two')))
  })

  const SIX = ['courier', 'parcel', 'refund', 'webhook', 'invoice', 'ledger']
  const SIX_QUERY = SIX.join(' ')
  const background = (): Record<string, string> =>
    Object.fromEntries(Array.from({ length: 12 }, (_, i) => [id(`other-${i}`), long(40, [])]))
  /** A page with every word as typed, each under a heading of its own: no passage holds them all. */
  const apart = (): string =>
    note('Sections', ...SIX.flatMap((word) => [`## ${word.length}`, `${word} ${filler(0)}`]))

  it('leaves a page that passed a long one by its typed words above it', async () => {
    const pages = {
      [id('small')]: note(
        'Short',
        'courier courier parcel parcel refund refund webhook webhook invoice invoice',
        'ledgers'
      ),
      [id('long')]: long(4000, SIX),
      ...background()
    }
    expect(names(await ask(pages, SIX_QUERY))[0]).toBe(id('small'))
  })

  it('keeps it between the pages with every word, where its typed words put it', async () => {
    const answer = await ask(
      {
        [id('middle')]: note('Short', 'courier parcel refund webhook', 'invoices ledgers'),
        [id('strong')]: apart().replace('courier', 'courier courier courier courier courier'),
        [id('long')]: long(4000, SIX),
        ...background()
      },
      SIX_QUERY
    )
    const at = (page: string): number => names(answer).indexOf(id(page))
    expect(at('middle')).toBeLessThan(at('long'))
    expect(at('strong')).toBeLessThan(at('middle'))
  })

  it('stops a page its forms would lift just under the long one', async () => {
    const forms = 'parcels refunds webhooks invoices ledgers '.repeat(3)
    const answer = await ask(
      {
        [id('forms')]: note('Short', `courier ${forms}`),
        [id('two')]: note('Short', `courier parcel ${filler(1)}`),
        [id('long')]: long(400, SIX),
        ...background()
      },
      SIX_QUERY
    )
    expect(names(answer).indexOf(id('forms'))).toBeGreaterThan(names(answer).indexOf(id('long')))
  })

  const VOCABULARY = ['harbor', 'lantern', 'meadow', 'violet', 'anchor', 'courier', 'parcel']

  /** Pages of several kinds and lengths, some linked, a third of the words written in the plural. */
  function made(seed: number): Record<string, string> {
    let state = seed >>> 0
    const pick = (n: number): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return Math.floor((state / 4294967296) * n)
    }
    const kinds = ['concept', 'decision', 'gotcha', 'rule']
    const count = 8 + pick(9)
    const names = Array.from({ length: count }, (_, i) => `pages/${kinds[pick(4)]}-p${i}`)
    // A long record with every word, each far from the others: no passage of it holds them all.
    const record = Array.from(
      { length: 700 + pick(900) },
      (_, at) => (at % 90 === 0 && VOCABULARY[at / 90]) || filler(at)
    )
    const pages = Object.fromEntries(
      names.map((page, i) => {
        const word = (): string => VOCABULARY[pick(VOCABULARY.length)] + (pick(3) ? '' : 's')
        const lines = Array.from({ length: pick(3) ? 2 + pick(4) : 30 + pick(60) }, (_, at) =>
          at < 1 + pick(4) ? `${word()} ${filler(at)} ${word()}` : filler(at)
        )
        if (!pick(4)) lines.push(`See [[${names[pick(count)]}]].`)
        const front = [
          `id: e-${String(i + 1).padStart(8, '0')}`,
          `kind: ${page.slice(6, page.indexOf('-'))}`,
          'title: Notes',
          'valid_from: 2026-01-01',
          'author: agent'
        ]
        return [page, `---\n${front.join('\n')}\n---\n\n${note('Notes', ...lines)}`]
      })
    )
    return { ...pages, 'pages/concept-record': note('Record', ...record) }
  }

  /** The page as it would be with no other form of a word on it, and nothing else changed. */
  const bare = (content: string): string =>
    content.replace(new RegExp(`\\b(${VOCABULARY.join('|')})s\\b`, 'g'), (form) =>
      'z'.repeat(form.length)
    )

  it('lets a form neither lift a page over one with every word typed nor put it lower', async () => {
    const lifted: string[] = []
    const lowered: string[] = []
    let owing = 0
    for (let round = 0; round < 60; round++) {
      const pages = made(100 + round)
      const dir = await memory(pages)
      const without = new Map<string, string>()
      for (let q = 0; q < 12; q++) {
        const words = VOCABULARY.filter((_, i) => (round * 7 + q * 5 + i * 3) % 7 < 2 + (q % 3))
        const query = words.join(' ')
        const typed = (page: string): number =>
          words.filter((word) => new RegExp(`\\b${word}\\b`).test(pages[page])).length
        const owes = (page: string): boolean =>
          !pages[page].includes(query) &&
          words.some(
            (word) =>
              !new RegExp(`\\b${word}\\b`).test(pages[page]) &&
              new RegExp(`\\b${word}s\\b`).test(pages[page])
          )
        // Without links: which pages a link reaches turns on the order of the others, and that
        // nudge would differ between the two memories.
        const hits = async (of: string): Promise<MemoryQueryAnswer['pages']> =>
          (await queryMemory(of, query, { limit: 20, graph: false })).pages
        const listed = await hits(dir)
        for (const [at, each] of listed.entries()) {
          if (!owes(each.page)) continue
          // What the page scores on its typed words alone: its own forms weigh in nothing else.
          if (!without.has(each.page)) {
            without.set(each.page, await memory({ ...pages, [each.page]: bare(pages[each.page]) }))
          }
          const alone = (await hits(without.get(each.page)!)).find((p) => p.page === each.page)
          if (!alone) continue
          owing++
          const where = `${round} "${query}": ${each.page}`
          if (each.score < alone.score - 1e-3) lowered.push(`${where} ${alone.score}>${each.score}`)
          const passed = listed
            .slice(at + 1)
            .filter(
              (other) => typed(other.page) === words.length && other.score > alone.score + 1e-3
            )
          if (passed.length) lifted.push(`${where} above ${passed.map((p) => p.page).join(' ')}`)
        }
      }
    }
    expect(owing).toBeGreaterThan(1000)
    expect(lifted.slice(0, 5)).toEqual([])
    expect(lowered.slice(0, 5)).toEqual([])
  }, 300_000)
})

describe('where the forms of a word start', () => {
  it('gives none for a word that is exact only', () => {
    for (const word of ['bus', 'SCALES', 'oldScales', 'scales3', 'sync.scales', 'news']) {
      expect(formStarts(word), word).toEqual([])
    }
  })

  it('starts every form of a word with one of them, on every word of the sets', () => {
    const read = (file: string): string => readFileSync(path.join(__dirname, file), 'utf8')
    const text = [
      read('memory-word-forms.test.ts'),
      read('fixtures/memory-search/merge-set/pages.jsonl'),
      read('fixtures/memory-search/rank-set/pages.jsonl')
    ].join(' ')
    const words = new Set(text.match(/\p{L}{2,}/gu)!.map((word) => word.toLowerCase()))
    const folded = [...words].flatMap((word) => queryWords(word).keys)
    const byKey = new Map<string, Set<string>>()
    for (const word of folded) {
      for (const key of formKeys(word)) {
        byKey.set(key, (byKey.get(key) ?? new Set<string>()).add(word))
      }
    }
    const lost: string[] = []
    for (const word of new Set(folded)) {
      const starts = formStarts(word)
      if (!starts.length) continue
      for (const key of formKeys(word)) {
        for (const form of byKey.get(key)!) {
          if (form !== word && !starts.some((start) => form.startsWith(start))) {
            lost.push(`${word} ${form}`)
          }
        }
      }
    }
    expect(folded.length).toBeGreaterThan(1500)
    expect(lost.join(', ')).toBe('')
  })
})
