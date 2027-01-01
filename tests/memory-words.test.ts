/**
 * U4 S-5 — `memory_query` finds by words: the words of a plain question, not the question as one
 * string. Driven through `queryMemory` on invented pages under a tmp dir.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { substringMatcher } from '../src/main/mcp/memory-rank-core'
import { queryMemory, type MemoryQueryAnswer } from '../src/main/mcp/memory-store'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { QUERY_WORDS_MAX, queryWords, SIGNS_AS_THEY_ARE } from '../src/main/mcp/memory-words-core'
import { realTmpdir } from './helpers/tmp'

let root: string
let dir: string
let made = 0

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-words-'))
  dir = path.join(root, 'memory')
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

async function write(files: Record<string, string>, to: string = dir): Promise<string> {
  for (const [page, content] of Object.entries(files)) {
    const file = path.join(to, `${page}.md`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
  return to
}

/** A memory of its own, for a test that needs several. */
const another = (files: Record<string, string>): Promise<string> =>
  write(files, path.join(root, `memory-${++made}`))

const ids = (rows: readonly { page: string }[]): string[] => rows.map((r) => r.page)
const listed = async (
  memory: string,
  query: string,
  opts: { limit?: number } = {}
): Promise<string[]> => ids((await queryMemory(memory, query, opts)).pages)
const missingOf = (answer: MemoryQueryAnswer): Record<string, string[] | undefined> =>
  Object.fromEntries(
    answer.pages.map((p) => [p.page, (p as { missing?: string[] }).missing] as const)
  )

describe('AC-W3 — what a word is', () => {
  const answerPage = 'pages/decision-electron-vite'
  const files = {
    [answerPage]:
      '# Build tool\n\nWe picked electron-vite because one config builds the three processes.\n',
    'sessions/2026-01-01-aaaa1111': '# A digest\n\nWe talked about the footer.\n'
  }

  it('a question in plain words finds the page that answers it', async () => {
    await write(files)
    expect((await listed(dir, 'why did we pick electron-vite'))[0]).toBe(answerPage)
    expect((await listed(dir, 'Which config builds the processes?'))[0]).toBe(answerPage)
  })

  it('folds case and accents', async () => {
    await write({
      'pages/rule-pagination': '# Regra\n\nA paginação é feita no servidor.\n',
      'pages/rule-other': '# Other\n\nNothing here.\n'
    })
    for (const query of ['PAGINACAO SERVIDOR', 'paginação no Servidor', 'sérvidor paginacao']) {
      expect(await listed(dir, query), query).toEqual(['pages/rule-pagination'])
    }
  })

  it('reads both Unicode forms as the same', async () => {
    const composed = 'Decisão sobre a sessão'
    const decomposed = composed.normalize('NFD')
    expect(decomposed).not.toBe(composed)
    const first = await another({ 'pages/rule-a': `# A\n\n${composed}.\n` })
    const second = await another({ 'pages/rule-a': `# A\n\n${decomposed}.\n` })
    for (const memory of [first, second]) {
      for (const query of ['sessão decisão', 'sessão decisão'.normalize('NFD'), 'sessao']) {
        expect(await listed(memory, query), query).toEqual(['pages/rule-a'])
      }
    }
  })

  const identifiers =
    '# Names\n\nThe memory_query verb, electron-vite, src/main/pty.ts, BUG-363 and keepPages.\n'

  it('answers an identifier whole and in parts', async () => {
    await write({ 'pages/rule-names': identifiers, 'pages/rule-other': '# Other\n\nNo name.\n' })
    for (const query of [
      'memory_query',
      'what about memory_query?',
      'electron-vite',
      'src/main/pty.ts',
      'the file pty.ts',
      'BUG-363',
      'bug 363',
      'keepPages',
      'keeppages',
      'keep pages',
      'query verb',
      'vite build of electron',
      'where is pty',
      '363'
    ]) {
      expect((await listed(dir, query))[0], query).toBe('pages/rule-names')
    }
  })

  it('takes a part for the word: the identifier page lacks nothing', async () => {
    await write({ 'pages/rule-names': identifiers })
    for (const query of ['query memory', 'pages keep', 'electron vite', 'main pty ts']) {
      const answer = await queryMemory(dir, query)
      expect(ids(answer.pages), query).toEqual(['pages/rule-names'])
      expect(missingOf(answer)['pages/rule-names'], query).toBeUndefined()
    }
  })

  it('does not take a longer word for a word', async () => {
    await write({
      'pages/rule-a': '# A\n\nThe maintainer keeps the poller.\n',
      'pages/rule-b': '# B\n\nThe main poller.\n'
    })
    const answer = await queryMemory(dir, 'main poller keeps')
    expect(missingOf(answer)).toEqual({
      'pages/rule-a': ['main'],
      'pages/rule-b': ['keeps']
    })
  })

  it('counts a query of only common words', async () => {
    await write({
      'pages/rule-a': '# A\n\nThat is what it is.\n',
      'pages/rule-b': '# B\n\nNothing.\n'
    })
    expect(await listed(dir, 'what is that')).toEqual(['pages/rule-a'])
  })

  it('leaves the common words of English and Portuguese out of the count', async () => {
    await write({
      'pages/rule-a': '# A\n\nPoller cadence.\n',
      'pages/rule-b': '# B\n\nWhy is the one of it, por que o e a da.\n'
    })
    for (const query of [
      'why is the poller cadence',
      'por que o poller e a cadence da',
      "what's the poller's cadence"
    ]) {
      const answer = await queryMemory(dir, query)
      expect(ids(answer.pages), query).toEqual(['pages/rule-a'])
      expect(missingOf(answer)['pages/rule-a'], query).toBeUndefined()
    }
  })

  it('answers a Portuguese question from a Portuguese page', async () => {
    await write({
      'pages/decision-compilar':
        '# Ferramenta\n\nEscolhemos o electron-vite para compilar o aplicativo.\n',
      'pages/rule-rodape': '# Rodapé\n\nO rodapé mostra a versão do aplicativo.\n'
    })
    const answer = await queryMemory(dir, 'Por que escolhemos o electron-vite para compilar?')
    expect(ids(answer.pages)[0]).toBe('pages/decision-compilar')
    expect(missingOf(answer)['pages/decision-compilar']).toBeUndefined()
  })
})

describe('AC-W4 — all the words before some of them', () => {
  it('lists every page with all the words first, and names what the others lack', async () => {
    await write({
      'archive/2026-01-01-aaaa1111': '# Old\n\nThe poller cadence was changed.\n',
      'pages/decision-poller': '# Poller\n\nThe poller stays.\n',
      'pages/rule-cadence': '# Cadence\n\ncadence, cadence, cadence.\n',
      'pages/rule-neither': '# Neither\n\nNothing.\n'
    })
    const answer = await queryMemory(dir, 'poller cadence')
    expect(ids(answer.pages)[0]).toBe('archive/2026-01-01-aaaa1111')
    expect(ids(answer.pages).slice(1).sort()).toEqual([
      'pages/decision-poller',
      'pages/rule-cadence'
    ])
    expect(missingOf(answer)).toEqual({
      'archive/2026-01-01-aaaa1111': undefined,
      'pages/decision-poller': ['cadence'],
      'pages/rule-cadence': ['poller']
    })
    expect('missing' in answer.pages[0]).toBe(false)
  })

  it('names the words as the query wrote them, lowercased', async () => {
    await write({ 'pages/rule-a': '# A\n\nA paginacao.\n' })
    const answer = await queryMemory(dir, 'Paginação Rodapé')
    expect(missingOf(answer)).toEqual({ 'pages/rule-a': ['rodapé'] })
  })

  it('lists no page with only some of the words once the pages with all fill the limit', async () => {
    await write({
      'sessions/a': '# a\n\npoller cadence\n',
      'sessions/b': '# b\n\npoller cadence\n',
      'pages/decision-poller': '# Poller\n\npoller poller poller\n'
    })
    const answer = await queryMemory(dir, 'poller cadence', { limit: 2 })
    expect(ids(answer.pages)).toEqual(['sessions/a', 'sessions/b'])
    expect(answer.truncated).toBe(true)
  })

  it('leads its kind with the page where the query stands as written', async () => {
    await write({
      // Far heavier by its words, and the words never side by side.
      'sessions/a': '# a\n\n' + 'poller\ncadence\n'.repeat(8),
      'sessions/b': `# b\n\n${'many other things happened that day. '.repeat(20)}\nthe poller cadence\n`
    })
    expect(await listed(dir, 'poller cadence')).toEqual(['sessions/b', 'sessions/a'])
  })

  it('weighs a rare word above a common one, and the title above the body', async () => {
    const filler: Record<string, string> = {}
    for (let i = 0; i < 12; i++) filler[`sessions/f${i}`] = '# f\n\nthe poller again\n'
    await write({
      ...filler,
      'sessions/z-rare': '# z\n\nthe quorum held\n'
    })
    expect((await listed(dir, 'poller quorum'))[0]).toBe('sessions/z-rare')

    const two = await another({
      'sessions/a': '# Notes of a day\n\nWe saw the quorum and went on with the work.\n',
      'sessions/b': '# The quorum\n\nWe saw it there and went on with the day of work.\n'
    })
    expect((await listed(two, 'quorum'))[0]).toBe('sessions/b')
  })

  it('a page holding most of a long question stands above pages sharing one rare word', async () => {
    const noise: Record<string, string> = {}
    for (let i = 0; i < 12; i++) {
      noise[`pages/rule-n${i}`] = `# Rule ${i}\n\nThe zeppelin ${'is elsewhere '.repeat(3)}.\n`
    }
    const filler: Record<string, string> = {}
    for (let i = 0; i < 40; i++) filler[`sessions/f${i}`] = '# f\n\nfooter canvas poller worker\n'
    await write({
      ...noise,
      ...filler,
      'roadmap/T1-answer':
        '# The answer\n\nThe footer of the canvas shows the poller and its worker cadence.\n'
    })
    const pages = await listed(dir, 'footer canvas poller worker cadence shows zeppelin hangar')
    expect(pages[0]).toBe('roadmap/T1-answer')
  })

  it('puts the lines holding most of the words first, then file order', async () => {
    await write({
      'pages/rule-a':
        '# A\n\ncadence here\n\nnothing\n\npoller here\n\nthe poller has a cadence\n\ncadence, poller\n'
    })
    const answer = await queryMemory(dir, 'poller cadence')
    expect(answer.matches.map((m) => m.line)).toEqual([9, 11, 3, 7])
    expect(answer.pages[0].hits).toBe(4)
  })

  const linked = {
    'pages/rule-both': '# Both\n\npoller cadence, see [[T1-near]].\n',
    'pages/rule-some': '# Some\n\npoller, see [[T2-far]].\n',
    'pages/rule-zother': '# Other\n\ncadence\n',
    'roadmap/T1-near': '# Near\n',
    'roadmap/T2-far': '# Far\n'
  }

  it('never lets the neighbour of a partial page in ahead of a page with words', async () => {
    await write(linked)
    const answer = await queryMemory(dir, 'poller cadence')
    const pages = ids(answer.pages)
    expect(pages[0]).toBe('pages/rule-both')
    // The neighbour of the full hit competes with it; the other comes after every page with a word.
    expect(pages.at(-1)).toBe('roadmap/T2-far')
    expect(pages.indexOf('roadmap/T1-near')).toBeLessThan(pages.indexOf('pages/rule-some'))
    expect(missingOf(answer)['roadmap/T1-near']).toEqual(['poller', 'cadence'])
  })
})

describe('AC-W2 — nothing the old search found is lost', () => {
  const vocabulary = [
    'electron-vite',
    'memory_query',
    'src/main/pty.ts',
    'keepPages',
    'BUG-363',
    'sessão',
    'paginação',
    'the',
    'why',
    'a',
    'e',
    '->',
    '§',
    '`',
    '[[link]]',
    'x',
    'İstanbul',
    'straße',
    '你好',
    '𝒜lpha',
    'poll',
    'poller',
    'every',
    'minute'
  ]

  function random(seed: number): (n: number) => number {
    let state = seed >>> 0
    return (n) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return Math.floor((state / 4294967296) * n)
    }
  }

  it('every page the old rule finds is a hit, leads every other, and the limit never drops one of a few', async () => {
    const pick = random(7)
    const word = (): string => vocabulary[pick(vocabulary.length)]
    const folders = ['sessions/', 'pages/rule-', 'roadmap/T1-', 'learning/']
    let checked = 0
    for (let round = 0; round < 12; round++) {
      const files: Record<string, string> = {}
      for (let i = 0; i < 6 + pick(14); i++) {
        const lines = Array.from({ length: 1 + pick(6) }, () =>
          Array.from({ length: 1 + pick(7) }, word).join(pick(4) === 0 ? '' : ' ')
        )
        files[`${folders[pick(folders.length)]}p${i}`] = `# p${i}\n\n${lines.join('\n')}\n`
      }
      const memory = await another(files)
      const text = Object.values(files).join('\n').split('\n').filter(Boolean)
      for (let q = 0; q < 20; q++) {
        const line = text[pick(text.length)]
        const from = pick(line.length)
        // A piece of a line, cut anywhere, or a few words of the vocabulary.
        const query =
          q % 2
            ? line.slice(from, from + 1 + pick(14))
            : Array.from({ length: 1 + pick(4) }, word).join(' ')
        if (!query.trim()) continue
        const match = substringMatcher(query)
        const old = Object.entries(files)
          .filter(([page, content]) => match({ page, content }))
          .map(([page]) => page)
        const limit = 1 + pick(20)
        const answer = await queryMemory(memory, query, { limit, graph: false })
        const got = ids(answer.pages)
        for (const page of old) {
          if (got.includes(page)) continue
          expect(got, `${JSON.stringify(query)} lost ${page}`).toHaveLength(limit)
          expect(answer.truncated).toBe(true)
        }
        if (old.length <= limit) {
          for (const page of old) expect(got, `${JSON.stringify(query)} dropped`).toContain(page)
        }
        let others = false
        for (const p of answer.pages) {
          if (!old.includes(p.page)) others = true
          else {
            expect(others, `${JSON.stringify(query)}: ${p.page} below`).toBe(false)
            expect('missing' in p, JSON.stringify(query)).toBe(false)
          }
        }
        checked++
      }
    }
    expect(checked).toBeGreaterThan(150)
  }, 60_000)

  it('keeps half a word, one letter and a sign', async () => {
    await write({
      'pages/rule-a': '# A\n\nelectron-vite → builds\n',
      'pages/rule-b': '# B\n\nq\n'
    })
    expect(await listed(dir, 'electr')).toEqual(['pages/rule-a'])
    expect(await listed(dir, 'tron-vi')).toEqual(['pages/rule-a'])
    expect(await listed(dir, '→')).toEqual(['pages/rule-a'])
    expect(await listed(dir, 'q')).toEqual(['pages/rule-b'])
  })
})

describe('U4 S-5 — stable and bounded', () => {
  it('gives the same bytes for the same pages and query', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 30; i++)
      files[`sessions/s${i}`] = `# s\n\npoller ${'cadence '.repeat(i % 4)}\n`
    await write(files)
    const first = JSON.stringify(await queryMemory(dir, 'poller cadence'))
    expect(JSON.stringify(await queryMemory(dir, 'poller cadence'))).toBe(first)
    const copy = await another(files)
    expect(JSON.stringify(await queryMemory(copy, 'poller cadence'))).toBe(first)
  })

  it('counts at most 32 words of a very long query and still finds it as written', async () => {
    const long = Array.from({ length: 1_500 }, (_, i) => `w${i}`).join(' ')
    expect(long.length).toBeGreaterThan(7_000)
    await write({
      'pages/rule-a': `# A\n\n${long}\n`,
      'pages/rule-b': '# B\n\nw0 and w1 only\n'
    })
    const answer = await queryMemory(dir, long)
    expect(ids(answer.pages)).toEqual(['pages/rule-a', 'pages/rule-b'])
    expect(missingOf(answer)['pages/rule-a']).toBeUndefined()
    expect(missingOf(answer)['pages/rule-b']).toHaveLength(30)
  })
})

describe('U4 S-5 ship — a page the graph leaves out is still searched', () => {
  it('finds a dot name and a symbolic link by their words', async () => {
    await write({ 'roadmap/.T1-draft': '# Draft\n\nThe cadence of the poller.\n' })
    const elsewhere = path.join(root, 'note.md')
    await fs.writeFile(elsewhere, '# Note\n\nThe poller has a cadence.\n')
    await fs.symlink(elsewhere, path.join(dir, 'roadmap', 'T2-linked.md'))
    const answer = await queryMemory(dir, 'poller cadence')
    expect(answer.graph).toBe('on')
    expect(ids(answer.pages).sort()).toEqual(['roadmap/.T1-draft', 'roadmap/T2-linked'])
    expect(answer.pages.map((p) => p.missing)).toEqual([undefined, undefined])
  })
})

describe('U4 S-5 ship — no part of a query grows the work without end', () => {
  it('weighs at most 32 of the identifiers it writes whole', () => {
    const query = Array.from({ length: 500 }, (_, i) => `id${i}-x`).join(' ')
    const { keys, wholes } = queryWords(query)
    expect(keys).toHaveLength(QUERY_WORDS_MAX)
    expect(wholes).toHaveLength(QUERY_WORDS_MAX)
  })
})

describe('U4 S-5 — a long question and the noise around it', () => {
  const question = 'why are orphan volumes never removed by docker cleanup'
  const noise: Record<string, string> = {}
  for (let i = 0; i < 12; i++) noise[`pages/rule-n${i}`] = `# Rule ${i}\n\nThe docker stack.\n`

  it('leaves out a page holding one word of four or more', async () => {
    await write({
      ...noise,
      'pages/decision-volumes': '# Volumes\n\nOrphan volumes are never removed by cleanup.\n',
      'sessions/two': '# s\n\nThe docker cleanup ran.\n'
    })
    const answer = await queryMemory(dir, question)
    expect(ids(answer.pages)).toEqual(['pages/decision-volumes', 'sessions/two'])
    expect(answer.truncated).toBe(false)
  })

  it('still lists it for a question of three words', async () => {
    await write({
      'pages/rule-a': '# A\n\ndocker\n',
      'pages/rule-b': '# B\n\norphan volumes\n'
    })
    expect((await listed(dir, 'orphan docker volumes')).sort()).toEqual([
      'pages/rule-a',
      'pages/rule-b'
    ])
  })

  it('counts only the words the memory has: a word nobody wrote asks for no second one', async () => {
    await write({ 'pages/rule-a': '# A\n\nquorum\n' })
    expect(await listed(dir, 'quorum zeppelin hangar mooring')).toEqual(['pages/rule-a'])
  })

  it('asks for two words though some of the question are in no page', async () => {
    await write({
      'pages/rule-one': '# One\n\nfooter\n',
      'pages/rule-two': '# Two\n\nfooter blank\n'
    })
    expect(await listed(dir, 'how does the footer avoid going silently blank')).toEqual([
      'pages/rule-two'
    ])
  })

  it('gives one line to a page with only some words while a page holds them all', async () => {
    await write({
      'pages/rule-all': '# All\n\npoller cadence\npoller cadence\npoller cadence\n',
      'sessions/some': '# some\n\npoller\npoller\npoller\n'
    })
    const answer = await queryMemory(dir, 'poller cadence')
    expect(answer.matches.filter((m) => m.page === 'pages/rule-all')).toHaveLength(3)
    expect(answer.matches.filter((m) => m.page === 'sessions/some')).toHaveLength(1)
    expect(answer.truncated).toBe(true)
  })

  it('gives the pages with some words the room when no page holds them all', async () => {
    await write({ 'sessions/some': '# some\n\npoller\npoller\npoller\n' })
    const answer = await queryMemory(dir, 'poller cadence')
    expect(answer.matches).toHaveLength(3)
    expect(answer.truncated).toBe(false)
  })
})

describe('U4 S-5 — a long page among pages with some words', () => {
  it('stands above pages that hold fewer of them, however long it is', async () => {
    const filler = 'unrelated filler about other things\n'.repeat(2000)
    const pages: Record<string, string> = {
      decisions: `# Decisions\n\n${filler}\nalpha bravo charlie delta\n`
    }
    for (let i = 0; i < 25; i++) {
      pages[`pages/rule-s${i}`] = `# s${i}\n\n${i % 2 ? 'alpha bravo' : 'charlie delta'}\n`
    }
    await write(pages)
    const answer = await queryMemory(dir, 'alpha bravo charlie delta')
    expect(answer.pages[0].page).toBe('decisions')
    expect(answer.pages[0].missing).toBeUndefined()
    // With `echo`, which is on no page, the long page still stands first: it is a very long one, and
    // its passage with the four words is weighed as a page of its own.
    const partial = await queryMemory(dir, 'alpha bravo charlie delta echo')
    expect(partial.pages[0].page).toBe('decisions')
    expect(partial.pages[0].missing).toEqual(['echo'])
  })
})

describe('U4 S-5 delta 1 — words are counted by passage for the order', () => {
  const apart = (gap: number, ...lines: string[]): string =>
    lines.join(`\n${'filler\n'.repeat(gap - 1)}`) + '\n'
  const card = '# Card\n\nalpha bravo\ncharlie\n'

  it('puts a card with the words in one passage before a long page holding them far apart', async () => {
    await write({
      decisions: `# Decisions\n\n${apart(300, 'alpha', 'bravo', 'charlie')}`,
      'roadmap/T1-card': card
    })
    const answer = await queryMemory(dir, 'alpha bravo charlie')
    expect(ids(answer.pages)).toEqual(['roadmap/T1-card', 'decisions'])
    // `missing` still says what is nowhere on the page.
    expect(answer.pages.map((p) => p.missing)).toEqual([undefined, undefined])
  })

  it('takes a passage of 8 lines at most', async () => {
    await write({
      'pages/rule-eight': `# Eight\n\n${apart(7, 'alpha', 'bravo charlie')}`,
      'pages/rule-nine': `# Nine\n\n${apart(8, 'alpha alpha alpha', 'bravo bravo charlie')}`
    })
    expect(await listed(dir, 'alpha bravo charlie')).toEqual([
      'pages/rule-eight',
      'pages/rule-nine'
    ])
  })

  it('never takes a passage across a heading', async () => {
    await write({
      decisions: '# Decisions\n\n## One\n\nalpha\n## Two\n\nbravo charlie\n',
      'roadmap/T1-card': card
    })
    expect(await listed(dir, 'alpha bravo charlie')).toEqual(['roadmap/T1-card', 'decisions'])
  })

  it('counts a page with the query as written as lacking none', async () => {
    await write({
      decisions: `# Decisions\n\nalpha bravo\n${'filler\n'.repeat(20)}charlie\n`,
      'roadmap/T1-card': card
    })
    expect(await listed(dir, 'alpha bravo')).toEqual(['decisions', 'roadmap/T1-card'])
  })

  it('counts a phrase of half words as lacking none', async () => {
    await write({
      'pages/rule-phrase': '# Phrase\n\nelectron vite\n',
      'pages/rule-words': '# Words\n\ntron\nvit\n'
    })
    expect(await listed(dir, 'tron vit')).toEqual(['pages/rule-phrase', 'pages/rule-words'])
  })

  it('keeps the lines of a long page holding every word, though never in one passage', async () => {
    await write({
      decisions: `# Decisions\n\n${apart(20, 'alpha', 'bravo', 'charlie')}`,
      'roadmap/T1-card': card
    })
    const answer = await queryMemory(dir, 'alpha bravo charlie')
    expect(ids(answer.pages)).toEqual(['roadmap/T1-card', 'decisions'])
    expect(answer.matches.filter((m) => m.page === 'decisions')).toHaveLength(3)
    expect(answer.truncated).toBe(false)
  })

  it('brings no neighbour of such a page in ahead of a page with words', async () => {
    await write({
      decisions: `# Decisions\n\n[[rule-linked]] alpha\n${'filler\n'.repeat(20)}bravo charlie\n`,
      'pages/rule-linked': '# Linked\n',
      'roadmap/T1-card': card
    })
    expect(await listed(dir, 'alpha bravo charlie')).toEqual([
      'roadmap/T1-card',
      'decisions',
      'pages/rule-linked'
    ])
  })
})

describe('U4 S-5 delta 1 — at most 8 lines a page', () => {
  it('keeps those holding the most words, then file order, and still counts every line', async () => {
    const lines = ['alpha', ...Array<string>(9).fill('alpha'), 'alpha bravo', 'alpha']
    await write({ 'pages/rule-many': `# Many\n\n${lines.join('\n')}\n` })
    const answer = await queryMemory(dir, 'alpha bravo')
    expect(answer.matches.map((m) => m.line)).toEqual([13, 3, 4, 5, 6, 7, 8, 9])
    expect(answer.pages[0].hits).toBe(12)
    expect(answer.truncated).toBe(true)
  })

  it('still returns 50 lines at most over all the pages', async () => {
    const pages: Record<string, string> = {}
    for (let i = 0; i < 9; i++) pages[`pages/rule-n${i}`] = `# n\n\n${'alpha\n'.repeat(12)}`
    await write(pages)
    const answer = await queryMemory(dir, 'alpha')
    expect(answer.matches).toHaveLength(50)
    expect(answer.truncated).toBe(true)
  })

  it('says nothing was cut when a page has 8', async () => {
    await write({ 'pages/rule-eight': `# Eight\n\n${'alpha\n'.repeat(8)}` })
    const answer = await queryMemory(dir, 'alpha')
    expect(answer.matches).toHaveLength(8)
    expect(answer.truncated).toBe(false)
  })
})

describe('U4 S-5 delta 1 — the signs folding passes over', () => {
  it('holds only signs that no Unicode form changes and that are no mark', () => {
    for (const sign of SIGNS_AS_THEY_ARE) {
      expect(sign.normalize('NFKD')).toBe(sign)
      expect(sign).not.toMatch(/\p{M}/u)
    }
  })
})

describe('U4 S-5 delta 3 — a word written with capitals inside is one word', () => {
  const brands = {
    // Its title is no form of a word of the query: `Sign` would be one of `signing`.
    'pages/rule-gh': '# Release\n\nthe macos build of github actions\n',
    'pages/rule-pg': '# Store\n\nwe run postgresql under javascript tests\n'
  }

  it('finds a page that writes it in lower case, however the query capitalises it', async () => {
    await write(brands)
    for (const query of ['macos signing on github', 'macOS signing on GitHub']) {
      const answer = await queryMemory(dir, query)
      expect(missingOf(answer), query).toEqual({ 'pages/rule-gh': ['signing'] })
    }
    const answer = await queryMemory(dir, 'PostgreSQL JavaScript runner choice')
    expect(missingOf(answer)).toEqual({ 'pages/rule-pg': ['runner', 'choice'] })
  })

  it('holds it when a line has its parts in a row, and names it whole when not', async () => {
    await write({
      'pages/rule-one': '# One\n\nGit Hub actions\n',
      'pages/rule-two': '# Two\n\nGit actions\n\n\nHub\n'
    })
    const answer = await queryMemory(dir, 'GitHub actions')
    expect(ids(answer.pages)).toEqual(['pages/rule-one', 'pages/rule-two'])
    expect(missingOf(answer)).toEqual({
      'pages/rule-one': undefined,
      'pages/rule-two': ['github']
    })
  })

  it('counts it as one word for the two-word rule', async () => {
    await write({
      'pages/rule-parts': '# Parts\n\nGit Hub\n',
      'pages/rule-two': '# Two\n\nrelease notes\n'
    })
    expect(await listed(dir, 'GitHub release notes draft')).toEqual(['pages/rule-two'])
  })

  it('still finds a page that writes keepPages by a part or the whole', async () => {
    await write({ 'pages/rule-keep': '# K\n\nset keepPages here\n', 'pages/rule-no': '# N\n' })
    for (const query of ['keep', 'pages', 'keeppages', 'KeepPages limit']) {
      expect(await listed(dir, query), query).toEqual(['pages/rule-keep'])
    }
  })

  it('takes a run inside an identifier as one word too', async () => {
    await write({ 'pages/rule-path': '# P\n\nthe file is src, keeppages, ts\n' })
    const answer = await queryMemory(dir, 'src/keepPages.ts')
    expect(missingOf(answer)).toEqual({ 'pages/rule-path': undefined })
  })
})

describe('U4 S-5 delta 3 — only letters, digits and their marks make a word', () => {
  it('ends a word at an emoji, with or without its variation mark', async () => {
    await write({
      'pages/rule-e': '# Notes\n\n🚀launch is on friday, ⚠️risk too, the plan follows.\n'
    })
    const answer = await queryMemory(dir, 'plan for launch risk')
    expect(missingOf(answer)).toEqual({ 'pages/rule-e': undefined })
  })

  it('keeps an astral letter inside its word', async () => {
    await write({ 'pages/rule-g': '# G\n\nthe 𐌰lpha runs friday\n' })
    const answer = await queryMemory(dir, 'friday lpha')
    expect(missingOf(answer)).toEqual({ 'pages/rule-g': ['lpha'] })
  })

  it('reads İ in a query as an i, shifting nothing', async () => {
    await write({ 'pages/rule-t': '# T\n\nDeploy to istanbul region.\n' })
    const answer = await queryMemory(dir, 'İstanbul region deploy')
    expect(missingOf(answer)).toEqual({ 'pages/rule-t': undefined })
    // Capitals are found after the İ too: the dot it lower-cases to moves no letter.
    const camel = await queryMemory(dir, 'İstanbulRegion deploy')
    expect(missingOf(camel)).toEqual({ 'pages/rule-t': undefined })
  })

  it('drops Latin, Greek and Cyrillic accents only: a voiced kana and a vowel sign stay', async () => {
    await write({ 'pages/rule-k': '# K\n\nかき です\nका खा\n' })
    const accents = await another({ 'pages/rule-a': '# A\n\nмои καφε\n' })
    for (const query of ['мой', 'καφέ']) {
      expect(await listed(accents, query), query).toEqual(['pages/rule-a'])
    }
    expect(await listed(dir, 'がぎ')).toEqual([])
    expect(await listed(dir, 'की खी')).toEqual([])
    expect(await listed(dir, 'かき')).toEqual(['pages/rule-k'])
    expect(await listed(dir, 'का')).toEqual(['pages/rule-k'])
  })

  it('reads both Unicode forms of a voiced kana as the same', async () => {
    const word = 'がぎ'
    await write({ 'pages/rule-k': `# K\n\n${word.normalize('NFD')} です\n` })
    expect(await listed(dir, `${word} です`)).toEqual(['pages/rule-k'])
    const answer = await queryMemory(dir, `です ${word}`)
    expect(missingOf(answer)).toEqual({ 'pages/rule-k': undefined })
  })
})

describe('U4 S-5 delta 3 — no empty answer while pages hold words', () => {
  it('lists the pages with one word when no page has two of a long question', async () => {
    await write({
      'pages/rule-a': '# A\n\nThe harpsichord lives here.\n',
      'pages/rule-b': '# B\n\nA drift was seen.\n'
    })
    const answer = await queryMemory(dir, 'harpsichord tuning drift schedule')
    expect(ids(answer.pages).sort()).toEqual(['pages/rule-a', 'pages/rule-b'])
  })
})

describe('U4 S-5 delta 3 — the exact line first', () => {
  it('gives the line with the query as written before lines holding its words', async () => {
    const entries = Array.from(
      { length: 20 },
      (_, i) => `## Entry ${i}\nthe pty of src has a ts main\n`
    )
    await write({
      decisions: `# Decisions\n\n${entries.join('')}## Entry 20\nThe leak is in src/main/pty.ts today.\n`
    })
    const answer = await queryMemory(dir, 'src/main/pty.ts')
    expect(answer.matches[0].text).toBe('The leak is in src/main/pty.ts today.')
    expect(answer.matches).toHaveLength(8)
    expect(answer.truncated).toBe(true)
  })
})

describe('U4 S-5 delta 3 — the query as written leads every kind', () => {
  /** Twelve pages of a heavier kind with the words, and one card with the query as written. */
  const crowd = (words: string, card: string): Record<string, string> => ({
    'roadmap/T900-card': `# The card\n\n${card}\n`,
    ...Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        `pages/decision-n${i}`,
        `# Note ${i}\n\n${words} (${i}).\n`
      ])
    )
  })

  it.each([
    // The four shapes a random run of the verifier dropped.
    ['  sessão  ', 'the sessão ended', 'a sessao ended'],
    ['# sessão', 'see # sessão here', 'one sessao here'],
    ['de"', 'the "modo de" switch', 'modo de usar'],
    ['  panel de  ', 'the panel de control', 'de um panel'],
    // Identifiers and a message, typed exactly.
    ['memory_query', 'memory_query answers nothing.', 'the query over memory was slow'],
    ['src/main/pty.ts', 'The leak is in src/main/pty.ts.', 'main keeps src, pty and ts apart'],
    ['BUG-363', 'BUG-363 happens on quit.', 'this bug broke 363 tests'],
    ['port is already allocated', 'port is already allocated', 'allocated a port already']
  ])('lists the one page holding %j first', async (query, exact, words) => {
    await write(crowd(words, exact))
    for (const graph of [false, true]) {
      const answer = await queryMemory(dir, query, { graph })
      expect(answer.pages[0].page).toBe('roadmap/T900-card')
    }
  })
})

describe('U4 S-5 delta 3 — `missing` of a linked page', () => {
  it('names only the words that are nowhere on it', async () => {
    await write({
      'pages/decision-seed':
        '# Quorum election\n\nThe quorum election picks a lagoon. See [[pages/rule-near]].\n',
      'pages/rule-near': '# Near\n\nOnly the lagoon is named here.\n'
    })
    const answer = await queryMemory(dir, 'quorum election lagoon harpsichord')
    expect(answer.pages.map((p) => [p.page, p.via])).toEqual([
      ['pages/decision-seed', 'hit'],
      ['pages/rule-near', 'link']
    ])
    expect(missingOf(answer)['pages/rule-near']).toEqual(['quorum', 'election', 'harpsichord'])
  })
})

describe('U4 S-5 delta 3 — what the verb says of itself', () => {
  it('names the three rules a caller reads an answer by', () => {
    const { description } = MCP_TOOLS.find((tool) => tool.name === 'memory_query')!
    expect(description).toContain('stands as written')
    expect(description).toContain('under one heading')
    expect(description).toContain('one when no page has two')
  })
})

describe('U4 S-5 delta 3 — rules the verifier found untested', () => {
  it('keeps a word written with capitals whole on the page too', async () => {
    await write({ 'pages/rule-a': '# A\n\nset keepPages\nand the limit\n' })
    const answer = await queryMemory(dir, 'keeppages limit')
    expect(missingOf(answer)).toEqual({ 'pages/rule-a': undefined })
  })

  it('asks for two words from four words on', async () => {
    await write({ 'pages/rule-one': '# 1\n\nalpha\n', 'pages/rule-two': '# 2\n\nbravo charlie\n' })
    expect(await listed(dir, 'alpha bravo charlie delta')).toEqual(['pages/rule-two'])
  })

  it('follows links only from the sections of the lines holding the most words', async () => {
    await write({
      'pages/decision-seed':
        '# Seed\n\n## One\n\nalpha bravo [[pages/rule-near]]\n\n## Two\n\nalpha [[pages/rule-far]]\n',
      'pages/rule-near': '# Near\n',
      'pages/rule-far': '# Far\n'
    })
    expect(await listed(dir, 'alpha bravo')).toEqual(['pages/decision-seed', 'pages/rule-near'])
  })

  it('weighs a word lower on a long page than on a short one', async () => {
    await write({
      'pages/rule-a': `# Long\n\nalpha\n${'unrelated filler\n'.repeat(50)}`,
      'pages/rule-z': '# Short\n\nalpha\n'
    })
    expect(await listed(dir, 'alpha')).toEqual(['pages/rule-z', 'pages/rule-a'])
  })

  it('does not count a lone letter of an identifier', async () => {
    await write({ 'pages/rule-a': '# A\n\nvite here\n' })
    const answer = await queryMemory(dir, 'vite e.g')
    expect(missingOf(answer)).toEqual({ 'pages/rule-a': undefined })
  })
})

describe('U4 S-5 delta 3 — no stretch grows with the memory', () => {
  it('gives the process back between pages while it weighs them, as while it reads', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 200; i++) files[`sessions/s${i}`] = '# s\n\npoller\n'
    await write(files)
    const turns = vi.spyOn(globalThis, 'setImmediate')
    try {
      await queryMemory(dir, 'poller')
      // Three turns in 200 pages read, and three in 200 weighed.
      expect(turns.mock.calls.length).toBeGreaterThanOrEqual(6)
    } finally {
      turns.mockRestore()
    }
  })
})

describe('U4 S-5 ship — the query as whole words before the query inside other words', () => {
  it('puts the page saying the word above a heavier page that only holds it inside another', async () => {
    await write({
      'pages/decision-report': '# Weekly\n\nThe report of the reports.\n',
      'roadmap/T1-port': '# Card\n\nThe dev server takes a port of its own.\n'
    })
    for (const graph of [false, true]) {
      const answer = await queryMemory(dir, 'port', { graph })
      expect(ids(answer.pages)).toEqual(['roadmap/T1-port', 'pages/decision-report'])
    }
  })

  it('keeps both above a page without the query as written', async () => {
    await write({
      'pages/decision-apart': '# Apart\n\nThe panel of one port.\n',
      'pages/decision-inside': '# Inside\n\nThe report panels.\n',
      'roadmap/T1-whole': '# Card\n\nOpen the port panel.\n'
    })
    expect(await listed(dir, 'port panel')).toEqual([
      'roadmap/T1-whole',
      'pages/decision-inside',
      'pages/decision-apart'
    ])
  })

  it.each([
    ['at the start of a line', 'Port 80 is taken.'],
    ['at the end of a line', 'it listens on a port'],
    ['between signs', 'the `port` of it'],
    ['joined by an underscore', 'set port_3 here'],
    ['after the word inside another', 'the report names the port'],
    ['on a later line than the word inside another', 'the report\nthe port']
  ])('counts a whole word %s', async (_, line) => {
    await write({
      'pages/decision-report': '# Weekly\n\nThe report.\n',
      'roadmap/T1-port': `# Card\n\n${line}\n`
    })
    expect((await listed(dir, 'port'))[0]).toBe('roadmap/T1-port')
  })

  it.each([
    ['a letter after it', 'the ports'],
    ['a letter before it', 'sport'],
    ['a digit at its side', 'port8080']
  ])('does not count one with %s', async (_, line) => {
    await write({
      'pages/decision-inside': `# Inside\n\n${line}\n`,
      'roadmap/T1-port': '# Card\n\na port\n'
    })
    expect((await listed(dir, 'port'))[0]).toBe('roadmap/T1-port')
  })

  it('looks through a mark before an identifier to what it sits on', async () => {
    // A vowel sign on a letter: the identifier is inside a word.
    await write({
      'pages/decision-marked': '# Marked\n\nकाmemory_query\n',
      'roadmap/T1-plain': '# Card\n\nmemory_query\n'
    })
    expect(await listed(dir, 'memory_query')).toEqual(['roadmap/T1-plain', 'pages/decision-marked'])
    // A variation mark on an emoji: it is not.
    const emoji = await another({
      'pages/decision-marked': '# Marked\n\n⚠️memory_query\n',
      'roadmap/T1-plain': '# Card\n\nmemory_query\n'
    })
    expect(await listed(emoji, 'memory_query')).toEqual([
      'pages/decision-marked',
      'roadmap/T1-plain'
    ])
  })
})

describe('U4 S-5 ship — the parts of a capitalised word stand in a row', () => {
  it.each(['Git Hub', 'git-hub', 'git_hub', 'the git git hub'])(
    'holds the word on %j',
    async (line) => {
      await write({ 'pages/rule-a': `# A\n\n${line}\n` })
      expect(await listed(dir, 'GitHub')).toEqual(['pages/rule-a'])
    }
  )

  it.each(['our git server has a usb hub', 'git and hub', 'hub git', 'git\nhub'])(
    'does not hold it on %j',
    async (line) => {
      await write({ 'pages/rule-a': `# A\n\n${line}\n` })
      expect(await listed(dir, 'GitHub')).toEqual([])
    }
  )

  it('wants every part in its place for a word cut in three', async () => {
    await write({
      'pages/rule-row': '# A\n\nkeep pages alive\n',
      'pages/rule-apart': '# B\n\nkeep the pages alive\n'
    })
    expect(await listed(dir, 'keepPagesAlive')).toEqual(['pages/rule-row'])
  })

  it('reads the parts of a last line with no newline', async () => {
    await write({ 'pages/rule-a': '# A\n\nGit Hub' })
    expect(await listed(dir, 'GitHub')).toEqual(['pages/rule-a'])
  })

  it('keeps the parts when the query also writes the word without capitals', async () => {
    await write({
      'pages/rule-joined': '# A\n\ngithub\n',
      'pages/rule-spaced': '# B\n\nGit Hub\n'
    })
    for (const query of ['GitHub github', 'github GitHub']) {
      expect((await listed(dir, query)).sort(), query).toEqual([
        'pages/rule-joined',
        'pages/rule-spaced'
      ])
    }
  })
})

describe('marks after one letter', () => {
  const mark = '\u0301'

  it('answers a lone combining mark on a line of 100,000 marks at once', async () => {
    await write({ 'pages/rule-marks': `a${mark.repeat(100_000)}\n` })
    const before = performance.now()
    const answer = await queryMemory(dir, mark)
    expect(ids(answer.pages)).toEqual(['pages/rule-marks'])
    expect(performance.now() - before).toBeLessThan(2_000)
  })

  it('still holds a word after a letter with 30 marks', async () => {
    const memory = await another({
      'pages/rule-inside': `a${mark.repeat(30)}port\n`,
      'pages/rule-zwhole': 'the port\n'
    })
    expect(await listed(memory, 'port')).toEqual(['pages/rule-zwhole', 'pages/rule-inside'])
  })
})
