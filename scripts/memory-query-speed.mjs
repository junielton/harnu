#!/usr/bin/env node
// How fast `memory_query` answers and what it keeps in memory to do so (search spec S-3, AC-4 and
// AC-5; S-4, AC-8 for a query with five phrasings in `also`), on invented pages it writes to a
// temporary folder. It times the search of an older commit on the same pages first, the reference
// for time and memory, and exits non-zero past a limit. The answers are not compared with that
// commit's: the order was changed on purpose, and the recorded answers in the tests hold it.
//
// `--check` ends with what past sessions cost (S-5, AC-12): a warm query with 5 MB of invented
// prompts and replies and a full command log, against the same query without them; `--only past`
// judges that alone.
//
//   node scripts/memory-query-speed.mjs --check [--pages 3600] [--large 8100] [--idle 2000]
//     [--rounds 5] [--runs 3] [--only past]
//   node scripts/memory-query-speed.mjs --sets [--pages 3600] [--large 8100] [--runs 7]
//
// `--sets` judges nothing: it times a query alone and with five phrasings on two sets of pages, one
// where every page holds a word of every search (the worst case) and one where words are spread as
// in ordinary writing.
//
// A warm time and a stall are judged by their median over the rounds, so that one slow spell of a
// busy machine fails nothing by itself. Each case runs in a process of its own, with a heap limit. Run it on a quiet machine: the times
// mean little above a load of 10, and AC-12's are taken below 9. About 420 MB of temporary files at
// most, removed at the end.

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { loadavg, tmpdir } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ensureOldCommit, OLD_COMMIT } from './memory-old-commit.mjs'

/** The commit whose search the new one is compared with. */
const TODAY = OLD_COMMIT.slice(0, 9)
const PAGE_BYTES = 13_000
/** The most pages this writes of one memory: the bound of what it puts on the disk. */
const PAGES_MAX = 20_000
const MB = 1e6
/**
 * AC-4 and AC-5. The warm limits are with the kinds of query, in {@link KINDS}. Times grow when
 * today's warm search at the large size is slower than {@link TODAY_LARGE_MS}.
 */
const LIMITS = { stall: 80, first: 2.5, kept: 100, roots: 200 }
const TODAY_LARGE_MS = 3100
/** Heap and buffers left after the idle time: what a few empty maps may take. */
const RELEASED_MB = 10

const repo = fileURLToPath(new URL('..', import.meta.url))

// ---- The invented memory ----------------------------------------------------

const EN =
  'invoice stock warehouse order picking barcode scanner shipment refund customer report export import queue retry offline cache sync server client request response session token page list filter sort search index build release deploy rollback migration schema column row value total price tax discount currency rounding label printer driver battery network timeout error warning log metric alert dashboard footer header dialog button theme color layout keyboard shortcut focus branch commit merge review test the a of and to is we it'.split(
    ' '
  )
const PT =
  'paginação servidor relatório estoque pedido leitura código etiqueta impressora sincronização fila repetição conexão sessão usuário arquivo configuração versão publicação correção erro aviso cálculo imposto desconto preço moeda arredondamento coluna linha busca índice memória decisão regra armadilha conceito não também então está isso porque quando depois o de que é'.split(
    ' '
  )
const ID =
  'keepPages sessionStore PTYManager src/main/pty.ts memory_query electron-vite config.sync.retryLimit BUG-363 v3.8.1 2099-01-02'.split(
    ' '
  )

/** Queries of up to five words. */
const SHORT = [
  'warehouse',
  'picking barcode scanner shipment',
  'the warehouse stock',
  'sincronização',
  'sincronizacao',
  'barcode scanner',
  'picking barcode scanner shipment refund',
  'quando depois o de que',
  'zzqqxx',
  'zzqqxx wwkkj vvbbn'
]
/** Longer ones, identifiers and paths. */
const LONG = [
  'picking barcode scanner shipment of the warehouse',
  'warehouse refund of the printer driver',
  'Page 1234 about the warehouse stock',
  'why did we choose the offline queue retry',
  'keepPages',
  'PTYManager sessionStore',
  'zzQqXx',
  'config.sync.retryLimit',
  'src/main/pty.ts',
  EN.slice(0, 30).join(' '),
  PT.slice(0, 30).join(' ')
]
/** The kinds of query, each with its warm limit at the two sizes. */
const KINDS = [
  { name: 'up to five words', limits: [100, 150], queries: SHORT },
  { name: 'longer and identifiers', limits: [250, 500], queries: LONG },
  // It stands on most lines of most pages.
  { name: 'a very common word', limits: [125, 200], queries: ['the'] }
]
const QUERIES = KINDS.flatMap((kind) => kind.queries)
/**
 * Queries with five phrasings in `also`, as an agent sends them: a question or a few words, then
 * keyword lines of four to six words in both languages, every word on the pages: the worst case.
 */
const PHRASED = [
  {
    query: 'why did we choose the offline queue retry',
    also: [
      'offline cache sync queue import',
      'retry timeout error network session',
      'fila repetição sincronização servidor conexão',
      'export queue rollback deploy release',
      'decisão conceito erro aviso versão'
    ]
  },
  {
    query: 'picking barcode scanner shipment',
    also: [
      'warehouse stock order picking',
      'refund customer invoice report total',
      'leitura código etiqueta impressora',
      'pedido estoque relatório usuário',
      'label printer driver battery network'
    ]
  },
  {
    query: 'PTYManager sessionStore',
    also: [
      'keepPages config.sync.retryLimit',
      'src/main/pty.ts session token',
      'sessão usuário conexão arquivo',
      'electron-vite build release deploy',
      'memory_query search index filter'
    ]
  }
]
/**
 * AC-8, the warm median with five phrasings at the two sizes, as set after it was measured: where
 * every page holds every search's words, and where words are spread as in ordinary writing.
 */
const PHRASED_LIMITS = { worst: [500, 1500], spread: [150, 600] }
/** AC-5: the process's memory after five phrasings, at the small size. */
const PHRASED_RSS = 150
/** AC-12: what past sessions may add to a warm query. */
const PAST_LIMIT = 500
/** Past sessions at their largest: the log is just under the 100 MiB that is kept of it. */
const PROMPT_BYTES = 5 * MB
const LOG_BYTES = 104 * MB
const PAST = [
  { query: 'zzqqxx' },
  { query: 'picking barcode scanner shipment refund' },
  { query: 'the warehouse stock' },
  // Only words that stand in most records: the most there is to weigh.
  { query: 'the a of and to is we it' },
  ...PHRASED,
  {
    query: 'the of and',
    also: [
      'to is we it a',
      'de que não também',
      'então está isso porque',
      'quando depois o é',
      'the a to we'
    ]
  }
]
/** The ones today's search is timed on more than once: the three the limits were first set with. */
const TIMED_TODAY = 3

function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const stem = (i) => `2099-01-01-p${i}`

/** A page of mixed English and Portuguese that holds every word the queries ask for. */
function page(i, pages) {
  const r = rng(i * 7919 + 11)
  const pick = (list) => list[Math.floor(r() * list.length)]
  const word = () => {
    const roll = r()
    return roll < 0.05 ? pick(ID) : roll < 0.3 ? pick(PT) : pick(EN)
  }
  let out =
    `# Page ${i} about the warehouse stock\n\n` +
    `See [[sessions/${stem((i + 1) % pages)}]] and [[decisions]].\n\n` +
    `The picking barcode scanner shipment of the warehouse.\n\n`
  while (Buffer.byteLength(out) < PAGE_BYTES) {
    let s = Array.from({ length: 6 + Math.floor(r() * 12) }, word).join(' ')
    s = s[0].toUpperCase() + s.slice(1) + '.'
    out += r() < 0.08 ? `\n## ${s}\n\n` : s + (r() < 0.6 ? '\n' : ' ')
  }
  return out
}

function writeMemory(dir, pages) {
  if (pages > PAGES_MAX) throw new Error(`at most ${PAGES_MAX} pages`)
  mkdirSync(path.join(dir, 'sessions'), { recursive: true })
  for (let i = 0; i < pages; i++) {
    writeFileSync(path.join(dir, 'sessions', `${stem(i)}.md`), page(i, pages))
  }
  let decisions = '# Decisions\n\n'
  for (let i = 0; i < 80; i++) {
    const id = (n) => `e-${n.toString(16).padStart(8, '0')}`
    decisions +=
      `## The warehouse stock order ${i}\n\nPicking barcode scanner shipment.\n\n` +
      `> entry: ${id(i)} · valid_from=2099-01-01${i % 7 === 0 ? ` · superseded_by=${id(i + 1)}` : ''}\n` +
      `> provenance: session ab · 2099-01-01\n\n`
  }
  writeFileSync(path.join(dir, 'decisions.md'), decisions)
}

// ---- Words spread as in ordinary writing ------------------------------------

/** On nearly every page, as in any prose. */
const EVERYWHERE =
  'the a of and to is it in on for with that this we was are be as at by not or from has have can will when which if but its they our one all new so'.split(
    ' '
  )
const SYLLABLES = 'ba ce di fo gu la me ni po ru sa te vi zo kan lor min pel'.split(' ')
/** Invented words: the word `n` is the same in every run. */
const invented = (n) =>
  SYLLABLES[n % 18] + SYLLABLES[Math.floor(n / 18) % 18] + SYLLABLES[Math.floor(n / 324) % 18]
/** Each subject has words of its own, {@link SUBJECT_WORDS} in a row. */
const SUBJECTS = 70
const SUBJECT_WORDS = 80
const wordOf = (subject, at) => invented(subject * SUBJECT_WORDS + at)

/**
 * A page about three subjects: half of it the words every page holds, a third its subjects' words,
 * the first of each far above the last, and the rest words of any subject.
 */
function spreadPage(i, pages) {
  const r = rng(i * 7919 + 13)
  const subjects = [i % SUBJECTS, Math.floor(r() * SUBJECTS), Math.floor(r() * SUBJECTS)]
  const early = (size) => Math.floor(size ** r()) - 1
  const word = () => {
    const roll = r()
    if (roll < 0.5) return EVERYWHERE[early(EVERYWHERE.length)]
    if (roll < 0.85) return wordOf(subjects[Math.floor(r() * 3)], early(SUBJECT_WORDS))
    return invented(early(SUBJECTS * SUBJECT_WORDS))
  }
  let out =
    `# ${wordOf(subjects[0], 0)} ${wordOf(subjects[0], 1)} ${i}\n\n` +
    `See [[sessions/${stem((i + 1) % pages)}]] and [[decisions]].\n\n`
  while (Buffer.byteLength(out) < PAGE_BYTES) {
    let s = Array.from({ length: 6 + Math.floor(r() * 12) }, word).join(' ')
    s = s[0].toUpperCase() + s.slice(1) + '.'
    out += r() < 0.08 ? `\n## ${s}\n\n` : s + (r() < 0.6 ? '\n' : ' ')
  }
  return out
}

function writeSpread(dir, pages) {
  if (pages > PAGES_MAX) throw new Error(`at most ${PAGES_MAX} pages`)
  mkdirSync(path.join(dir, 'sessions'), { recursive: true })
  for (let i = 0; i < pages; i++) {
    writeFileSync(path.join(dir, 'sessions', `${stem(i)}.md`), spreadPage(i, pages))
  }
}

/** A question as asked, then five lines of key words, as an agent sends them. */
const SPREAD_PHRASED = [3, 29, 51].map((subject) => {
  const words = (...at) => at.map((each) => wordOf(subject, each)).join(' ')
  return {
    query: `why does the ${words(2)} ${words(5)} fail when we ${words(9)} it`,
    also: [
      words(2, 5, 9, 14),
      words(3, 5, 11, 20),
      words(2, 7, 9, 31),
      `${words(5)} ${words(9)} with the ${words(17)}`,
      words(1, 4, 14, 23)
    ]
  }
})

/**
 * Past sessions of `checkout` as the app keeps them, under `root`: prompts with their replies, and a
 * full command log. Every word the queries ask for is in most records, the worst case for ranking.
 */
async function writePast(app, root, checkout) {
  const hash = createHash('sha256').update(checkout).digest('hex').slice(0, 24)
  const indexDir = path.join(root, 'userData', 'prompt-index')
  const logDir = path.join(root, 'userData', 'command-log')
  mkdirSync(indexDir, { recursive: true })
  mkdirSync(logDir, { recursive: true })
  mkdirSync(checkout, { recursive: true })
  const r = rng(29)
  const pick = (list) => list[Math.floor(r() * list.length)]
  const word = () => {
    const roll = r()
    return roll < 0.05 ? pick(ID) : roll < 0.3 ? pick(PT) : pick(EN)
  }
  const text = (bytes) => {
    let out = ''
    while (out.length < bytes) out += word() + (r() < 0.1 ? '\n' : ' ')
    return out
  }
  const at = (i) => new Date(Date.UTC(2099, 0, 1) + i * 1000).toISOString()
  // What commands print is full of words that are there once: hashes, ids, long numbers, paths.
  const below = (max) => Math.floor(r() * max)
  const hex = (digits) => Array.from({ length: digits }, () => below(16).toString(16)).join('')
  const file = () => `src/${pick(EN)}/${pick(EN)}-${pick(EN)}${below(900)}.ts`
  const printed = [
    () => `${hex(9)} fix(${pick(EN)}): ${text(30)}`,
    () => `"id": "${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}", "sha256": "${hex(64)}",`,
    () => `    at ${pick(ID)}.${pick(EN)} (${file()}:${below(900)}:${below(80)})`,
    () => `[${below(1e5)}] GET /api/${pick(EN)}/${below(1e7)} 200 ${below(5000)}.${below(99)}ms`,
    () => text(60),
    () => text(60),
    () => text(60),
    () => text(60)
  ]
  const output = (bytes) => {
    let out = ''
    while (out.length < bytes) out += `${pick(printed)()}\n`
    return out
  }

  const sessions = []
  let prompts = 0
  for (let written = 0; written < PROMPT_BYTES;) {
    const i = sessions.length
    const held = Array.from({ length: 20 }, () => {
      const prompt = {
        at: at(prompts++),
        text: text(80 + r() * 200),
        reply: text(200 + r() * 1700)
      }
      written += prompt.text.length + prompt.reply.length
      return prompt
    })
    sessions.push({
      sessionId: `session-${i}`,
      path: path.join(root, 'gone', `${i}.jsonl`),
      folder: checkout,
      size: 1,
      mtimeMs: 1,
      born: i,
      offset: 1,
      mark: '',
      firstAt: held[0].at,
      lastAt: held.at(-1).at,
      prompts: held
    })
  }
  writeFileSync(
    path.join(indexDir, `${hash}.kept.jsonl`),
    await app.serializeIndex(checkout, sessions, async () => {})
  )

  const log = path.join(logDir, `${hash}.jsonl`)
  writeFileSync(log, `${JSON.stringify({ schema: 1, masks: 7, checkout })}\n`)
  let buffer = ''
  let records = 0
  for (let written = 0; written < LOG_BYTES; records++) {
    const line = `${JSON.stringify({
      sessionId: `session-${records % sessions.length}`,
      folder: checkout,
      toolUseId: `toolu_${records}`,
      at: at(records),
      command: `npm run ${pick(EN)} -- ${records}`,
      output: output(r() < 0.3 ? 1900 : 300),
      failed: false,
      cut: false,
      from: path.join(root, 'gone', 'x.jsonl')
    })}\n`
    written += Buffer.byteLength(line)
    buffer += line
    if (buffer.length > 1e6) {
      appendFileSync(log, buffer)
      buffer = ''
    }
  }
  appendFileSync(log, buffer)
  return { prompts, records, bytes: statSync(log).size }
}

// ---- The two searches -------------------------------------------------------

async function bundle(tree, outfile, entry) {
  const { build } = await import('esbuild')
  await build({
    stdin: { contents: entry, resolveDir: tree, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    nodePaths: [path.join(repo, 'node_modules')],
    logLevel: 'error',
    plugins: [
      {
        name: 'outside-the-app',
        setup(b) {
          b.onResolve({ filter: /^electron$|\?raw$/ }, (a) => ({
            path: a.path,
            namespace: 'stub'
          }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = {}' }))
        }
      }
    ],
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
    }
  })
}

async function bundleBoth(dir) {
  const tree = path.join(dir, 'today')
  mkdirSync(tree)
  ensureOldCommit(repo)
  const tar = execFileSync('git', ['archive', TODAY, 'src', 'resources/companion'], {
    cwd: repo,
    maxBuffer: 1 << 29
  })
  execFileSync('tar', ['-x', '-C', tree], { input: tar })
  const search = "export { queryMemory } from './src/main/mcp/memory-store'\n"
  await bundle(tree, path.join(dir, 'today.mjs'), search)
  await bundle(
    repo,
    path.join(dir, 'now.mjs'),
    search +
      "export { configurePageCache, pageCacheContents, releasePageCache } from './src/main/mcp/memory-page-cache'\n" +
      "export { createPromptIndex } from './src/main/mcp/prompt-index'\n" +
      "export { serializeIndex } from './src/main/mcp/prompt-index-core'\n" +
      "export { configurePastWords, pastBuilds, pastBytes } from './src/main/mcp/past-words-index'\n"
  )
}

// ---- Measuring, inside a child ----------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

async function memory() {
  for (let i = 0; i < 5; i++) {
    global.gc()
    await sleep(100)
  }
  const { rss, heapUsed, external } = process.memoryUsage()
  return { rss, kept: heapUsed + external }
}

const over = (now, base) => ({ rss: (now.rss - base.rss) / MB, kept: (now.kept - base.kept) / MB })

/** `run`'s time, and the longest the event loop went without a turn while it ran. */
async function timed(run) {
  const used = process.cpuUsage()
  let stall = 0
  let last = performance.now()
  const beat = setInterval(() => {
    const now = performance.now()
    stall = Math.max(stall, now - last)
    last = now
  }, 1)
  const started = performance.now()
  const answer = await run()
  const ms = performance.now() - started
  const { user, system } = process.cpuUsage(used)
  stall = Math.max(stall, performance.now() - last)
  clearInterval(beat)
  return { ms, cpu: (user + system) / 1000, stall, answer }
}

const ask = (app, dir, query, also) =>
  app.queryMemory(dir, query, { indexBudgetMs: 600_000, ...(also ? { also } : {}) })
/** An answer as one short string: two are the same when their answers are, byte for byte. */
const hashOf = (answer) => createHash('sha256').update(JSON.stringify(answer)).digest('hex')

async function child([mode, work, runs, rounds, idle, ...dirs]) {
  const load = async (name) => import(pathToFileURL(path.join(work, `${name}.mjs`)).href)
  const today = await load('today')
  const now = await load('now')
  const out = {}

  if (mode === 'worst' || mode === 'spread') {
    const [dir] = dirs
    const phrased = mode === 'worst' ? PHRASED : SPREAD_PHRASED
    // The floor memory is counted from, as for the other cases: one query the old way.
    await ask(today, dir, phrased[0].query)
    const base = await memory()
    await ask(now, dir, phrased[0].query)
    const cases = phrased.map(({ query, also }) => ({ query, also, alone: [], five: [] }))
    for (let i = 0; i < runs; i++) {
      for (const each of cases) each.alone.push(await timed(() => ask(now, dir, each.query)))
      if (!i) out.kept = over(await memory(), base)
      for (const each of cases) {
        each.five.push(await timed(() => ask(now, dir, each.query, each.also)))
      }
      if (!i) out.phrasedKept = over(await memory(), base)
    }
    const summed = (list) => ({
      ms: median(list.map((run) => run.ms)),
      cpu: median(list.map((run) => run.cpu)),
      stall: Math.max(...list.map((run) => run.stall))
    })
    out.cases = cases.map(({ query, alone, five }) => ({
      query,
      alone: summed(alone),
      five: summed(five)
    }))
    // Each run's longest stall with five phrasings.
    out.stalls = Array.from({ length: runs }, (_, i) =>
      Math.max(...cases.map(({ five }) => five[i].stall))
    )
    out.load = loadavg()[0]
    return out
  }

  if (mode === 'today') {
    const [dir] = dirs
    out.first = (await timed(() => ask(today, dir, QUERIES[0]))).ms
    out.warm = []
    for (const [q, query] of QUERIES.entries()) {
      const times = []
      // The other kinds are asked once, for a time beside them.
      for (let i = 0; i < (q < TIMED_TODAY ? Math.min(3, runs) : 1); i++) {
        times.push((await timed(() => ask(today, dir, query))).ms)
      }
      out.warm.push(median(times))
    }
    return out
  }

  if (mode === 'past') {
    const [dir, root, checkout] = dirs
    const index = now.createPromptIndex({
      dir: () => path.join(root, 'userData', 'prompt-index'),
      sessions: async () => [],
      refusal: async () => null,
      switchStamp: async () => '',
      // Never cut short here: the time itself is what is judged.
      commandBudgetMs: 600_000
    })
    const search = ({ query, also }, past) =>
      now.queryMemory(dir, query, {
        indexBudgetMs: 600_000,
        ...(also ? { also } : {}),
        ...(past ? { prompts: () => index.search(checkout, query, { build: false, also }) } : {})
      })
    for (const each of PAST) await search(each, false)
    const base = await memory()
    let peak = 0
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 5)
    // The first search starts the build of the word index: how long until it is there, with the
    // process otherwise idle and with other work taking 10 ms of every turn.
    const ready = async (busy) => {
      let other = busy
      const work = () => {
        if (!other) return
        for (const end = performance.now() + 10; performance.now() < end;);
        setImmediate(work)
      }
      let searched = 0
      const run = await timed(async () => {
        work()
        const t0 = performance.now()
        // Past sessions alone, waited for to the end: the memory's search stops waiting at 2 s.
        await index.search(checkout, PAST[0].query, { build: false })
        searched = performance.now() - t0
        await now.pastBuilds()
        other = false
      })
      if (!now.pastBytes()) throw new Error('no word index was built')
      return { ms: run.ms, build: run.ms - searched, stall: run.stall }
    }
    out.busy = await ready(true)
    now.configurePastWords({ ceiling: 0 })
    await index.search(checkout, PAST[0].query, { build: false })
    now.configurePastWords()
    out.idle = await ready(false)
    out.index = now.pastBytes() / MB
    out.pages = now.pageCacheContents().reduce((all, root) => all + root.bytes, 0) / MB
    out.queries = []
    for (const each of PAST) {
      const without = []
      const withPast = []
      const cpu = { without: [], with: [] }
      let stall = 0
      let answer
      for (let r = 0; r < Number(rounds); r++) {
        const off = await timed(() => search(each, false))
        without.push(off.ms)
        cpu.without.push(off.cpu)
        const run = await timed(() => search(each, true))
        withPast.push(run.ms)
        cpu.with.push(run.cpu)
        stall = Math.max(stall, run.stall)
        answer = run.answer
      }
      out.queries.push({
        without: median(without),
        with: median(withPast),
        cpu: median(cpu.with) - median(cpu.without),
        stall,
        prompts: answer.prompts?.length ?? 0,
        commands: answer.commands?.length ?? 0,
        incomplete: answer.promptIndex ?? null
      })
    }
    clearInterval(sample)
    out.kept = over(await memory(), base)
    out.peak = (peak - base.rss) / MB
    out.load = loadavg()[0]
    return out
  }

  // What a process holds after it answered one query the old way is the floor memory is counted from.
  if (mode !== 'fresh') for (const dir of dirs) await ask(today, dir, QUERIES[0])
  const base = await memory()

  if (mode === 'both') {
    await ask(now, dirs[0], QUERIES[0])
    out.first = over(await memory(), base)
    let peak = 0
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 5)
    await ask(now, dirs[1], QUERIES[0])
    clearInterval(sample)
    out.after = over(await memory(), base)
    out.peak = (peak - base.rss) / MB
    out.roots = now.pageCacheContents().map((root) => root.pages.length)
    return out
  }

  const [dir] = dirs
  now.configurePageCache({ idleMs: Number(idle) })
  if (mode === 'fresh') {
    await ask(now, dir, QUERIES[0])
    out.kept = over(await memory(), base)
    return out
  }
  out.rounds = []
  out.answers = []
  out.phrasedAnswers = []
  for (let r = 0; r < rounds; r++) {
    // Every round starts cold, so that each has a first query of its own to stall on.
    if (r) {
      now.releasePageCache()
      await memory()
    }
    const first = await timed(() => ask(now, dir, QUERIES[0]))
    const round = { first: first.ms, stall: first.stall, warm: [], phrased: [], phrasedStall: 0 }
    for (const [q, query] of QUERIES.entries()) {
      const times = []
      for (let i = 0; i < runs; i++) {
        const run = await timed(() => ask(now, dir, query))
        times.push(run.ms)
        round.stall = Math.max(round.stall, run.stall)
        const answer = hashOf(run.answer)
        out.answers[q] ??= answer
        if (answer !== out.answers[q]) out.unsteady = true
      }
      round.warm.push(median(times))
    }
    // Counted on the first round, before anything was read a second time and before the
    // phrasings: what one query at a time leaves is what AC-5 bounds.
    if (!r) out.kept = over(await memory(), base)
    for (const [p, { query, also }] of PHRASED.entries()) {
      const times = []
      for (let i = 0; i < runs; i++) {
        const run = await timed(() => ask(now, dir, query, also))
        times.push(run.ms)
        round.phrasedStall = Math.max(round.phrasedStall, run.stall)
        const answer = hashOf(run.answer)
        out.phrasedAnswers[p] ??= answer
        if (answer !== out.phrasedAnswers[p]) out.unsteady = true
      }
      round.phrased.push(median(times))
    }
    out.rounds.push(round)
    if (!r) out.phrasedKept = over(await memory(), base)
  }
  await sleep(Number(idle) + 500)
  out.released = over(await memory(), base)
  out.releasedRoots = now.pageCacheContents().length
  out.again = hashOf(await ask(now, dir, QUERIES.at(-1))) === out.answers.at(-1)
  out.load = loadavg()[0]
  return out
}

// ---- The run ----------------------------------------------------------------

function spawn(dir, mode, { runs, rounds, idle }, ...memories) {
  const run = spawnSync(
    process.execPath,
    [
      '--expose-gc',
      '--max-old-space-size=1500',
      fileURLToPath(import.meta.url),
      '--child',
      mode,
      dir,
      String(runs),
      String(rounds),
      String(idle),
      ...memories
    ],
    { encoding: 'utf8', maxBuffer: 1 << 29, env: { ...process.env, HOME: path.join(dir, 'home') } }
  )
  if (run.status !== 0) throw new Error(`${mode} failed: ${run.stderr || run.signal}`)
  return JSON.parse(run.stdout)
}

const ms = (values) => [values].flat().map((v) => Math.round(v))
const named = (query) => (query.length > 40 ? `${query.slice(0, 37)}...` : query)
const mb = (use) => `heap+buffers +${use.kept.toFixed(1)} MB, RSS +${use.rss.toFixed(1)} MB`

/** The two sets side by side, at both sizes. */
function sets(dir, sizes, times) {
  for (const pages of sizes) {
    for (const [mode, write] of [
      ['worst', writeMemory],
      ['spread', writeSpread]
    ]) {
      const memoryDir = path.join(dir, `${mode}-${pages}`)
      write(memoryDir, pages)
      const run = spawn(dir, mode, times, memoryDir)
      console.log(`\n${pages} pages, ${mode} set, load ${run.load.toFixed(1)}`)
      console.log('  wall / CPU ms, longest stall ms: the query alone | with five in `also`')
      for (const { query, alone, five } of run.cases) {
        const cell = ({ ms, cpu, stall }) =>
          [ms, cpu, stall].map((v) => String(Math.round(v)).padStart(5)).join(' /')
        console.log(`  ${cell(alone)}  |${cell(five)}  ${named(query)}`)
      }
      rmSync(memoryDir, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

async function main(args) {
  const number = (flag, fallback) => {
    const at = args.indexOf(flag)
    return at < 0 ? fallback : Number(args[at + 1])
  }
  const check = args.includes('--check')
  const sizes = [number('--pages', 3600), number('--large', 8100)]
  const idle = number('--idle', 2000)
  const runs = number('--runs', args.includes('--sets') ? 7 : 3)
  const rounds = number('--rounds', 5)
  const times = { runs, rounds, idle }
  const dir = mkdtempSync(path.join(tmpdir(), 'memory-query-speed-'))
  const failed = []
  /** `load` is what the machine carried while `value` was measured. */
  const limit = (name, value, most, unit, load) => {
    const ok = value <= most
    if (!ok) failed.push(name)
    const at = load === undefined ? '' : `, load ${load.toFixed(1)}`
    console.log(
      `  ${ok ? 'ok  ' : 'FAIL'} ${name}: ${value.toFixed(1)}${unit} (limit ${most.toFixed(1)}${unit}${at})`
    )
  }
  try {
    console.log(`load ${loadavg()[0].toFixed(1)} at the start`)
    mkdirSync(path.join(dir, 'home'))
    await bundleBoth(dir)
    if (args.includes('--sets')) {
      sets(dir, sizes, times)
      return
    }
    const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null
    const memories = sizes.map((pages, i) => {
      const memoryDir = path.join(dir, `m${i}`)
      writeMemory(memoryDir, pages)
      return memoryDir
    })
    if (only !== 'past') await judgePages()
    await judgePast()
    console.log(`\nload ${loadavg()[0].toFixed(1)} at the end`)

    async function judgePast() {
      const root = path.join(dir, 'past')
      const checkout = path.join(root, 'repo')
      const app = await import(pathToFileURL(path.join(dir, 'now.mjs')).href)
      const held = await writePast(app, root, checkout)
      const run = spawn(dir, 'past', times, memories[0], root, checkout)
      console.log(
        `\npast sessions: ${held.prompts} prompts with replies, ${held.records} commands in ${(held.bytes / MB).toFixed(1)} MB (load ${loadavg()[0].toFixed(1)})`
      )
      console.log(`  warm over ${sizes[0]} pages, ms: without | with | added | added CPU | stall`)
      for (const [q, { query, also }] of PAST.entries()) {
        const row = run.queries[q]
        const cells = [row.without, row.with, row.with - row.without, row.cpu, row.stall]
        console.log(
          `  ${cells.map((v) => String(ms(v)).padStart(5)).join(' |')}  ${also ? 'five phrasings: ' : ''}${named(query)}`
        )
        if (row.incomplete) failed.push(`past: ${query} was answered in part`)
      }
      console.log(`  kept: ${mb(run.kept)}, peak RSS +${run.peak.toFixed(1)} MB`)
      console.log(
        `  word index: ${run.index.toFixed(1)} MB counted (pages ${run.pages.toFixed(1)} MB), built in ${ms(run.idle.build)} ms after a first search of ${ms(run.idle.ms - run.idle.build)} ms (stall ${ms(run.idle.stall)}); with 10 ms of other work in every turn ${ms(run.busy.build)} ms after ${ms(run.busy.ms - run.busy.build)} ms (stall ${ms(run.busy.stall)})`
      )
      limit('past sessions stall while the index is built', run.idle.stall, LIMITS.stall, ' ms')
      const added = (phrased) =>
        Math.max(
          ...PAST.map((each, q) =>
            !!each.also === phrased ? run.queries[q].with - run.queries[q].without : 0
          )
        )
      limit('past sessions add to a warm query', added(false), PAST_LIMIT, ' ms', run.load)
      limit('past sessions add, five phrasings', added(true), PAST_LIMIT, ' ms', run.load)
      limit(
        'past sessions longest stall',
        Math.max(...run.queries.map((row) => row.stall)),
        LIMITS.stall,
        ' ms',
        run.load
      )
      limit('past sessions kept heap+buffers', run.kept.kept, LIMITS.roots, ' MB', run.load)
      limit('past sessions peak RSS', run.peak, LIMITS.roots, ' MB', run.load)
    }

    async function judgePages() {
      const second = path.join(dir, 'second')
      writeMemory(second, sizes[0])

      const today = memories.map((m) => spawn(dir, 'today', times, m))
      const timedToday = today[1].warm.slice(0, TIMED_TODAY)
      const ratio = Math.max(1, Math.max(...timedToday) / TODAY_LARGE_MS)
      console.log(
        `today's warm search at ${sizes[1]} pages: ${ms(timedToday).join(' / ')} ms; time limits x${ratio.toFixed(2)}`
      )

      for (const [i, pages] of sizes.entries()) {
        const run = spawn(dir, 'new', times, memories[i])
        console.log(`\n${pages} pages`)
        const stalls = run.rounds.map((round) => round.stall)
        const warm = QUERIES.map((_, q) => median(run.rounds.map((round) => round.warm[q])))
        console.log(
          `  first query: today ${ms(today[i].first)} ms, now ${ms(run.rounds[0].first)} ms`
        )
        console.log(`  longest stall of each round: ${ms(stalls).join(' / ')} ms`)
        console.log(`  warm, ms: now (median of ${rounds} rounds) | worst round | today`)
        for (const [q, query] of QUERIES.entries()) {
          const worst = Math.max(...run.rounds.map((round) => round.warm[q]))
          const cells = [warm[q], worst, today[i].warm[q]].map((v) => String(ms(v)).padStart(5))
          console.log(`  ${cells.join(' |')}  ${named(query)}`)
        }
        console.log(`  kept:  ${mb(run.kept)}`)
        console.log(`  after ${idle} ms idle: ${mb(run.released)}`)
        const phrased = PHRASED.map((_, p) => median(run.rounds.map((round) => round.phrased[p])))
        console.log('  warm with five phrasings, ms: median of the rounds | worst round')
        for (const [p, { query }] of PHRASED.entries()) {
          const worst = Math.max(...run.rounds.map((round) => round.phrased[p]))
          const cells = [phrased[p], worst].map((v) => String(ms(v)).padStart(5))
          console.log(`  ${cells.join(' |')}  ${named(query)}`)
        }
        const phrasedStalls = run.rounds.map((round) => round.phrasedStall)
        console.log(`  longest stall of each round with them: ${ms(phrasedStalls).join(' / ')} ms`)
        console.log(`  kept after them: ${mb(run.phrasedKept)}`)
        if (run.unsteady) failed.push(`${pages}: a query answered two ways`)
        if (!run.again) failed.push(`${pages}: another answer after the release`)
        if (run.releasedRoots) failed.push(`${pages}: still kept after the idle time`)
        for (const { name, limits, queries } of KINDS) {
          limit(
            `${pages} warm median, ${name}`,
            Math.max(...queries.map((query) => warm[QUERIES.indexOf(query)])),
            limits[i] * ratio,
            ' ms',
            run.load
          )
        }
        limit(
          `${pages} warm median, five phrasings, every word on every page`,
          Math.max(...phrased),
          PHRASED_LIMITS.worst[i] * ratio,
          ' ms',
          run.load
        )
        limit(
          `${pages} longest stall, five phrasings`,
          median(phrasedStalls),
          LIMITS.stall * ratio,
          ' ms',
          run.load
        )
        limit(
          `${pages} first query`,
          run.rounds[0].first / today[i].first,
          LIMITS.first,
          'x today',
          run.load
        )
        limit(`${pages} longest stall`, median(stalls), LIMITS.stall * ratio, ' ms', run.load)
        limit(`${pages} left after idle`, run.released.kept, RELEASED_MB, ' MB')
        if (i === 0) {
          limit(`${pages} kept heap+buffers`, run.kept.kept, LIMITS.kept, ' MB')
          limit(`${pages} RSS over one query of today's`, run.kept.rss, LIMITS.kept, ' MB')
          limit(`${pages} RSS after five phrasings`, run.phrasedKept.rss, PHRASED_RSS, ' MB')
          const fresh = spawn(dir, 'fresh', times, memories[i])
          console.log(`  over a process that never searched (no limit): ${mb(fresh.kept)}`)
        }

        const spreadDir = path.join(dir, `spread${i}`)
        writeSpread(spreadDir, pages)
        const spread = spawn(dir, 'spread', { ...times, runs: rounds }, spreadDir)
        console.log(`\n${pages} pages, words spread as in writing`)
        console.log('  warm, ms (median): the query alone | with five in `also`')
        for (const { query, alone, five } of spread.cases) {
          const cells = [alone.ms, five.ms].map((v) => String(ms(v)).padStart(5))
          console.log(`  ${cells.join(' |')}  ${named(query)}`)
        }
        console.log(`  kept:  ${mb(spread.kept)}`)
        console.log(`  kept after five phrasings: ${mb(spread.phrasedKept)}`)
        limit(
          `${pages} warm median, five phrasings, words spread`,
          Math.max(...spread.cases.map(({ five }) => five.ms)),
          PHRASED_LIMITS.spread[i] * ratio,
          ' ms',
          spread.load
        )
        limit(
          `${pages} longest stall, five phrasings, words spread`,
          median(spread.stalls),
          LIMITS.stall * ratio,
          ' ms',
          spread.load
        )
        if (i === 0) {
          limit(`${pages} kept heap+buffers, words spread`, spread.kept.kept, LIMITS.kept, ' MB')
          limit(
            `${pages} RSS after five phrasings, words spread`,
            spread.phrasedKept.rss,
            PHRASED_RSS,
            ' MB'
          )
        }
        rmSync(spreadDir, { recursive: true, force: true, maxRetries: 3 })
      }

      const both = spawn(dir, 'both', times, memories[1], second)
      console.log(`\n${sizes[1]} pages, then a second memory of ${sizes[0]}`)
      console.log(`  after the first: ${mb(both.first)}`)
      console.log(`  after both:      ${mb(both.after)}, peak RSS +${both.peak.toFixed(1)} MB`)
      console.log(`  pages kept by memory: ${both.roots.join(', ')}`)
      limit('all memories kept heap+buffers', both.after.kept, LIMITS.roots, ' MB')
      limit('all memories RSS', both.after.rss, LIMITS.roots, ' MB')
      limit('all memories peak RSS', both.peak, LIMITS.roots, ' MB')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
  if (failed.length) console.log(`\nfailed: ${failed.join('; ')}`)
  if (check && failed.length) process.exitCode = 1
}

const args = process.argv.slice(2)
if (args[0] === '--child') {
  const [mode, work, runs, rounds, idle, ...dirs] = args.slice(1)
  const out = await child([mode, work, Number(runs), Number(rounds), idle, ...dirs])
  process.stdout.write(JSON.stringify(out))
  process.exit(0)
} else {
  await main(args)
}
