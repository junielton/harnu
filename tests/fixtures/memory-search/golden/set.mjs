/**
 * The invented memory, prompts and queries behind `answers.jsonl` (memory chapter 6, search spec,
 * AC-2). Everything here is made up and drawn from one seed, so it is the same on every machine.
 * `record.mjs` runs it against commit cc8d1f6b1; `tests/memory-words-kept.test.ts` against today.
 *
 * Digests and archive pages are dated in 2099 and no page has an expiry: the record stays valid
 * when old pages start to rank last.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'

function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const EN = (
  'invoice stock warehouse order picking barcode scanner shipment refund customer report export ' +
  'import queue retry offline cache sync server client request response session token page list ' +
  'filter sort search index build release deploy rollback migration schema column row value total ' +
  'price tax discount currency rounding label printer driver battery network timeout error warning ' +
  'log metric alert dashboard footer header dialog button toast theme color font layout keyboard ' +
  'shortcut focus scroll drag drop upload download file folder path branch commit merge rebase diff ' +
  'review test fixture mock assertion coverage lint format typecheck worker thread process memory ' +
  'leak profile heap latency throughput batch stream buffer chunk lock mutex race deadlock'
).split(' ')

const PT = (
  'paginação servidor relatório estoque pedido leitura código etiqueta impressora sincronização ' +
  'fila repetição conexão sessão usuário arquivo configuração versão publicação correção erro ' +
  'aviso cálculo imposto desconto preço moeda arredondamento coluna linha busca índice memória ' +
  'decisão regra armadilha conceito não também então está isso porque quando depois antes sempre'
).split(' ')

const CAMEL = [
  'keepPages',
  'sessionStore',
  'parseHTMLHeader',
  'HTMLParser',
  'PTYManager',
  'useRowReorder',
  'invoiceTotalCents',
  'retryWithBackoff',
  'OfflineQueue',
  'scanBarcodeNow',
  'getUserByID',
  'toUTF8Bytes',
  'v2Api',
  'IOError'
]

const IDENT = [
  'src/billing/invoice-export.ts',
  'src/main/pty.ts',
  'src/sync/offline_queue.ts',
  'memory_query',
  'memory_read',
  'electron-vite',
  'vue-i18n',
  'node-pty',
  'invoice_id',
  'ORDER_STATUS',
  'BUG-363',
  'T192',
  'PROJ-231',
  'v3.8.1',
  '2099-01-02',
  'e.g.',
  'i.e.',
  'config.sync.retryLimit',
  'app:pty-create',
  'C:\\data\\exports',
  '.index/links.json',
  '--force-with-lease',
  'npm run build:linux'
]

const SIGNS = ['→', '—', '·', '“quoted”', '’s', '✓', '✗', '•', '⇒', '…', '≤', '×', '½', '™', '№']

/** Words that fold, lowercase or encode in an unusual way. */
const ODD = [
  'İstanbul',
  'ΣΊΣΥΦΟΣ',
  'Ⱥmbar',
  'Kelvin\u212A',
  '𝒜stral',
  '𐐀deseret',
  '😀',
  '👩‍💻',
  'ＦＵＬＬ',
  'ﬁnal',
  'がぎぐ',
  '한글',
  'Ångström',
  'Straße',
  'ÉCOLE',
  'naïve',
  'İİ'
]

export function makeSet() {
  const random = seeded(20261229)
  const int = (n) => Math.floor(random() * n)
  const pick = (list) => list[int(list.length)]
  const chance = (p) => random() < p
  const hex = () =>
    int(2 ** 32)
      .toString(16)
      .padStart(8, '0')
  const date = () =>
    `2099-${String(1 + int(12)).padStart(2, '0')}-${String(1 + int(28)).padStart(2, '0')}`

  const word = (portuguese) => {
    const roll = random()
    if (roll < 0.04) return pick(CAMEL)
    if (roll < 0.08) return pick(IDENT)
    if (roll < 0.095) return pick(SIGNS)
    if (roll < 0.101) return pick(ODD)
    if (roll < 0.33)
      return pick(['the', 'a', 'of', 'and', 'to', 'is', 'we', 'it', 'o', 'de', 'que'])
    const chosen = portuguese ? pick(PT) : pick(EN)
    if (roll > 0.97) return chosen.toUpperCase()
    // The decomposed form of the same word.
    return roll > 0.9 ? chosen.normalize('NFD') : chosen
  }
  const sentence = (portuguese, words = 6 + int(12)) => {
    const text = Array.from({ length: words }, () => word(portuguese)).join(' ')
    return text[0].toUpperCase() + text.slice(1) + pick(['.', '.', '.', '?', ':', ';'])
  }
  const paragraph = (portuguese) =>
    Array.from({ length: 1 + int(4) }, () => sentence(portuguese)).join(chance(0.5) ? '\n' : ' ')

  const pages = {}
  const global = {}
  const typed = []
  for (const kind of ['decision', 'rule', 'gotcha', 'concept']) {
    for (let i = 0; i < 5; i++) typed.push(`pages/${kind}-${pick(EN)}-${pick(EN)}-${i}`)
  }
  const link = () => (chance(0.5) ? `[[${pick(typed).slice(6)}]]` : `[[decisions#${pick(EN)}]]`)

  const body = (portuguese, sections) => {
    const out = []
    for (let s = 0; s < sections; s++) {
      out.push(`## ${sentence(portuguese, 2 + int(5))}`, '', paragraph(portuguese))
      if (chance(0.5)) out.push('', `- ${sentence(portuguese)}`, `- ${link()} ${sentence(false)}`)
      if (chance(0.2)) out.push('', '```ts', `const ${pick(CAMEL)} = '${pick(IDENT)}'`, '```')
      if (chance(0.3)) out.push('', `See ${link()} and \`${pick(IDENT)}\`.`)
      out.push('')
    }
    return out.join('\n')
  }

  // Long pages of decisions: entries with stamps, some replaced by a later one.
  const decisionsPage = (title, entries) => {
    const ids = Array.from({ length: entries }, () => `e-${hex()}`)
    const blocks = [`# ${title}`, '', '> One entry per decision, newest last.', '']
    ids.forEach((id, i) => {
      const meta = [id, `valid_from=${date()}`]
      if (chance(0.4)) meta.push(`watches=${pick(IDENT)},${pick(EN)}`)
      const replaces = i > 0 && chance(0.15)
      if (replaces) meta.push(`supersedes=${ids[i - 1]}`)
      if (i + 1 < entries && chance(0.15)) meta.push(`superseded_by=${ids[i + 1]}`)
      blocks.push(
        `## ${date()} — ${sentence(chance(0.3), 3 + int(6))}`,
        '',
        paragraph(chance(0.3)),
        '',
        `> entry: ${meta.join(' · ')}`,
        `> provenance: session ${hex()} · branch card/${pick(EN)}-${pick(EN)} · ${date()}`,
        ''
      )
    })
    return blocks.join('\n')
  }

  pages.decisions = decisionsPage('Decisions', 70)
  pages.gotchas = decisionsPage('Gotchas', 20)
  pages.hot = `# Where we left off\n\n${body(false, 3)}`
  pages.index = `# Index\n\n${typed.map((id) => `- [[${id.slice(6)}]] ${sentence(false)}`).join('\n')}\n`
  pages.where = `# Where things live\n\n${body(false, 4)}`
  pages.empty = ''
  pages.blank = '\n\n\n'
  pages['windows-notes'] = `# Windows notes\n\n${body(false, 3)}`.replaceAll('\n', '\r\n')
  pages['mixed-endings'] = 'one stock line\r\nanother order line\nthe last\r line of 𝒜 report\r\n'
  pages['with-bom'] = `\uFEFF---\ntitle: A page with a byte order mark\n---\n${body(false, 2)}`

  typed.forEach((id, i) => {
    const kind = id.slice(6).split('-')[0]
    const extra = []
    if (i === 3) extra.push(`superseded_by: e-${hex()}`)
    if (i === 7) extra.push('retracted: 2099-01-01')
    const front = [
      '---',
      `id: e-${hex()}`,
      `kind: ${kind}`,
      `title: ${sentence(chance(0.3), 3 + int(5)).replace(/:/g, '')}`,
      `valid_from: ${date()}`,
      'author: agent',
      'evidence:',
      `  - ${pick(IDENT)}`,
      ...(chance(0.5) ? [`watches: [${pick(IDENT)}, ${pick(EN)}]`] : []),
      ...extra,
      '---'
    ]
    const head = `# ${sentence(false, 3 + int(4))}`
    const crlf = i % 7 === 5
    const text = `${front.join('\n')}\n\n${head}\n\n${body(i % 3 === 2, 2 + int(5))}`
    pages[id] = crlf ? text.replaceAll('\n', '\r\n') : text
  })

  for (let i = 0; i < 30; i++) {
    const id = `${i % 6 === 5 ? 'archive' : 'sessions'}/${date()}-${hex()}`
    pages[id] = `# ${sentence(chance(0.3), 3 + int(6))}\n\n${body(i % 4 === 3, 1 + int(3))}`
  }
  for (let i = 0; i < 10; i++) {
    const id = `T${100 + i}-${pick(EN)}`
    pages[`roadmap/${id}`] =
      `---\nid: T${100 + i}\ntitle: ${sentence(chance(0.3), 4).replace(/:/g, '')}\n---\n\n` +
      body(i % 5 === 4, 1 + int(2))
  }
  for (let i = 0; i < 5; i++) pages[`learning/${pick(EN)}-${i}`] = `# Learning\n\n${body(false, 2)}`

  // A page of about 100 KB, and one line of 200 KB.
  pages['pages/concept-everything-0'] =
    `---\nid: e-${hex()}\nkind: concept\ntitle: Everything about the warehouse\n` +
    `valid_from: 2099-01-01\nauthor: agent\n---\n\n${body(false, 180)}`
  let long = ''
  while (long.length < 200_000) long += `${word(chance(0.2))} `
  pages['learning/one-long-line'] = `# One long line\n\n${long}\n\nAfter the long line.\n`

  for (let i = 0; i < 6; i++) {
    const kind = i % 2 ? 'gotcha' : 'rule'
    global[`${kind}s/${pick(EN)}-${i}`] =
      `---\nkind: ${kind}\ntitle: ${sentence(i === 4, 4).replace(/:/g, '')}\n` +
      `origin: repo-${hex()}\nvalid_from: 2099-01-01\npromoted_at: 2099-01-02T00:00:00.000Z\n---\n\n` +
      paragraph(i === 4) +
      '\n'
  }

  const sessions = Array.from({ length: 20 }, (_, i) => ({
    sessionId: `session-${String(i).padStart(2, '0')}`,
    firstAt: `2099-01-${String(1 + (i % 9)).padStart(2, '0')}T00:00:00.000Z`,
    born: i,
    prompts: Array.from({ length: 4 + int(8) }, (_, p) => ({
      at: `2099-02-${String(1 + int(28)).padStart(2, '0')}T10:${String(p).padStart(2, '0')}:00.000Z`,
      // A fork repeats what its parent was asked.
      text:
        i % 7 === 1 && p === 0
          ? 'why did we pick electron-vite for the build?'
          : Array.from({ length: 1 + int(3) }, () => sentence(chance(0.3))).join(pick([' ', '\n']))
    }))
  }))

  // ---- Queries -----------------------------------------------------------------

  const ids = Object.keys(pages)
  const lineOf = () => {
    for (;;) {
      const lines = pages[pick(ids)].split(/\r?\n/).filter((line) => line.length > 20)
      if (lines.length) return pick(lines)
    }
  }
  const slice = (min, max) => {
    const line = lineOf()
    const from = int(Math.max(1, line.length - max))
    return line.slice(from, from + min + int(max - min))
  }
  const queries = []
  const add = (query, options) => queries.push(options ? { query, options } : { query })

  // Words: one, two, a handful.
  for (let i = 0; i < 24; i++)
    add(Array.from({ length: 1 + int(3) }, () => word(i % 3 === 2)).join(' '))
  for (const camel of ['keepPages', 'keeppages', 'keep pages', 'HTML parser', 'PTYManager'])
    add(camel)
  for (const camel of ['parse html header', 'getUserByID', 'toUTF8Bytes', 'v2Api', 'IOError'])
    add(camel)
  // Half words and one letter.
  for (const half of [
    'pagin',
    'keepPag',
    'electron-v',
    'invoi',
    'ncroniz',
    'ware',
    'offline_que'
  ]) {
    add(half)
  }
  for (const letter of ['e', 'a', 'é', 'x', 'o', 'T', 'ß', 'ы']) add(letter)
  for (let i = 0; i < 8; i++) add(slice(3, 9))
  // Signs.
  for (const sign of [
    '→',
    '—',
    '::',
    '()',
    '--',
    '/',
    '_',
    '[[',
    '> entry:',
    '·',
    '##',
    "'",
    '…'
  ]) {
    add(sign)
  }
  for (const sign of ['😀', '™', '½', '.', '\\', '| |', '✓ ✗']) add(sign)
  // Identifiers and paths.
  for (const ident of IDENT) add(ident)
  add('why is src/main/pty.ts slow')
  add('pty.ts')
  add('main/pty')
  add('Src/Billing/Invoice-Export.ts invoice_id')
  // Accents, both forms, and odd letters.
  for (const accented of ['paginação', 'paginacao', 'PAGINAÇÃO servidor', 'sessão do usuário']) {
    add(accented)
    add(accented.normalize('NFD'))
  }
  for (const odd of ['istanbul', 'İstanbul', 'σίσυφοσ', 'angstrom', 'straße', 'ecole', 'final'])
    add(odd)
  add('𝒜stral report')
  add('Kelvin\u212A')
  // Whole questions.
  for (const question of [
    'why did we pick electron-vite for the build?',
    'how does the offline queue retry a failed sync request?',
    "what's the rounding rule for invoice totals in another currency?",
    'where is the barcode scanner driver configured?',
    'which branch holds the warehouse stock migration?',
    'when the printer times out, what do we show the customer?',
    'did we decide anything about pagination on the server?',
    'is there a memory leak in the worker thread?',
    'what happens to the cache after a rollback?',
    'how do we format the export of a refund report?',
    'who reviews the schema changes before a release?',
    'why is the footer layout broken after the theme change?',
    'por que escolhemos a paginação no servidor?',
    'como a fila repete um pedido que deu erro de conexão?',
    'qual é a regra de arredondamento do imposto?',
    'onde fica a configuração da impressora de etiqueta?',
    'quando a sincronização falha, o que o usuário vê?',
    'o que decidimos sobre o desconto em outra moeda?',
    'existe alguma armadilha na leitura do código de barras?',
    'como publicamos uma correção da versão anterior?'
  ]) {
    add(question)
  }
  for (const question of [
    'qual a regra do relatório de estoque?',
    'o que mudou no índice da busca?'
  ]) {
    add(question.normalize('NFD'))
  }
  // Only common words.
  for (const common of ['the of and', 'what is it', 'o que é', 'we do it', 'a the', 'de que o']) {
    add(common)
  }
  // As written on a page, and the options of the call.
  while (queries.length < 186) add(slice(8, 60))
  add('stock order', { limit: 1 })
  add('stock order', { limit: 3 })
  add('invoice export', { limit: 20 })
  add('invoice export', { graph: false })
  add('warehouse picking report', { scope: 'repo' })
  add('warehouse picking report', { scope: 'global' })
  add('the', { limit: 20 })
  add('e', { limit: 20 })
  add('decisions', { graph: false, limit: 5 })
  add('  Stock   ')
  add('\t\n')
  add('')
  add('line of 𝒜 report')
  add('order line\nthe last')

  return { pages, global, sessions, queries: queries.slice(0, 200) }
}

/** Writes the memory under `root` and answers where the two layers are. */
export async function writeSet(root, set) {
  const memoryDir = path.join(root, 'memory')
  const globalRoot = path.join(root, 'global')
  for (const [dir, files] of [
    [memoryDir, set.pages],
    [globalRoot, set.global]
  ]) {
    for (const [page, content] of Object.entries(files)) {
      const file = path.join(dir, `${page}.md`)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, content)
    }
  }
  return { memoryDir, globalRoot }
}

/**
 * One line per query: the JSON of what `memory_query` answers, then of what the search over past
 * prompts answers for the same words.
 */
export async function answersOf({ queryMemory, searchPrompts }, root) {
  const set = makeSet()
  const { memoryDir, globalRoot } = await writeSet(root, set)
  const lines = []
  for (const { query, options } of set.queries) {
    const answer = await queryMemory(memoryDir, query, {
      globalRoot,
      persist: false,
      indexBudgetMs: 120_000,
      ...options
    })
    const prompts = await searchPrompts(set.sessions, query, async () => {})
    lines.push(
      JSON.stringify({
        query,
        answer,
        prompts: prompts.map((holders) =>
          holders.map(({ session, prompt, line, missing }) => [
            session.sessionId,
            session.prompts.indexOf(prompt),
            line,
            missing
          ])
        )
      })
    )
  }
  return lines
}

/** Files of the repo's memory per piece: with the global ones, under the highest limit. */
const PIECE = 13

/**
 * One line per query: the names of every page with a hit, sorted. The memory is cut into pieces of
 * fewer files than the highest limit, so no answer drops a page for its place in the order.
 */
export async function pagesOf({ queryMemory }, root) {
  const set = makeSet()
  const files = Object.entries(set.pages)
  const found = set.queries.map(() => new Set())
  for (let at = 0; at < files.length; at += PIECE) {
    const piece = { pages: Object.fromEntries(files.slice(at, at + PIECE)), global: set.global }
    const { memoryDir, globalRoot } = await writeSet(path.join(root, String(at)), piece)
    for (let i = 0; i < set.queries.length; i++) {
      const { query, options } = set.queries[i]
      const answer = await queryMemory(memoryDir, query, {
        globalRoot,
        persist: false,
        indexBudgetMs: 120_000,
        ...options,
        graph: false,
        limit: 20
      })
      if (answer.pages.length >= 20) throw new Error(`a piece filled the answer: ${query}`)
      for (const page of answer.pages) found[i].add(`${page.layer ?? ''} ${page.page}`)
    }
  }
  return set.queries.map(({ query }, i) => JSON.stringify({ query, pages: [...found[i]].sort() }))
}
