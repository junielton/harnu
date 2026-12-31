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

describe('the two-word rule with forms', () => {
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
