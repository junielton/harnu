#!/usr/bin/env node
// What `also` buys a search (search spec S-4, AC-7): the public set of the memory parity
// benchmark, filled to 3,600 pages in a temporary folder, and its page questions asked of the
// app's own `queryMemory`, alone and with the phrasings committed beside them. A question is right
// when one of the first five pages holds every answer token, as the benchmark judges it. Exits
// non-zero below a bar.
//
//   node scripts/memory-query-also-check.mjs [--pages 3600] [--set <folder> [--half a|b]]
//
// `--set` asks another set and judges no bar, and `--half` only the questions of every other page of
// it: how the ranking rule was chosen (tests/fixtures/memory-search/rank-set/README.md).

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg, tmpdir } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { atDaysAgo, holds, loadSet } from './memory-bench-corpus.mjs'
import { makeFiller } from './memory-bench-filler.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const SET = path.join(repo, 'tests/fixtures/memory-bench/parity/public')
/** Stands for the body of a page too long for one append, until it is edited in. */
const LONG_BODY = 'long body to be edited in'
const FIRST = 5
const PAGES_MAX = 20_000

async function loadApp(outfile) {
  const { build } = await import('esbuild')
  await build({
    stdin: {
      contents:
        "export { appendMemoryEntry, queryMemory } from './src/main/mcp/memory-store'\n" +
        "export { MEMORY_ENTRY_MAX_CHARS } from './src/main/mcp/memory-core'\n" +
        "export { localDate } from './src/main/mcp/memory-entries'\n",
      resolveDir: repo,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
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
  return import(pathToFileURL(outfile).href)
}

/** The set's pages and the filler as typed pages, oldest first, as the benchmark seeds them. */
async function seed(app, memoryDir, pages) {
  const now = Date.now()
  const written = new Map()
  for (const page of [...pages].sort((a, b) => b.daysAgo - a.daysAgo)) {
    const fields = {
      ...(page.supersedes ? { supersedes: written.get(page.supersedes).entryId } : {}),
      ...(page.contradicts ? { contradicts: written.get(page.contradicts).entryId } : {}),
      ...(page.files ? { watches: page.files } : {}),
      ...(page.expiresDaysAgo !== undefined
        ? { expires: app.localDate(atDaysAgo(page.expiresDaysAgo, now)) }
        : {})
    }
    const long = page.body.length > app.MEMORY_ENTRY_MAX_CHARS
    const result = await app.appendMemoryEntry({
      memoryDir,
      page: `pages/${page.kind}-${page.id}`,
      entry: long ? LONG_BODY : page.body,
      title: page.title,
      // A typed page needs evidence; this cites a page that does not exist, so links nothing.
      evidence: ['[[sessions/1970-01-01-00000000]]'],
      author: 'agent',
      ...fields,
      linkIndex: 'later',
      now: atDaysAgo(page.daysAgo, now)
    })
    if (!result.ok) throw new Error(`page ${page.id}: ${result.error}: ${result.detail}`)
    if (long) {
      const file = path.join(memoryDir, `${result.page}.md`)
      const [head, tail] = readFileSync(file, 'utf8').split(LONG_BODY)
      writeFileSync(file, `${head}${page.body}${tail}`)
    }
    written.set(page.id, result)
  }
}

async function main(args) {
  const flag = (name) => {
    const at = args.indexOf(name)
    return at < 0 ? undefined : args[at + 1]
  }
  const size = Number(flag('--pages') ?? 3600)
  const own = flag('--set')
  const half = flag('--half')
  if (half !== undefined && half !== 'a' && half !== 'b') throw new Error('--half is a or b')
  if (!Number.isInteger(size) || size > PAGES_MAX) throw new Error(`at most ${PAGES_MAX} pages`)
  const dir = mkdtempSync(path.join(tmpdir(), 'memory-query-also-'))
  process.env.HOME = path.join(dir, 'home')
  try {
    console.log(`load ${loadavg()[0].toFixed(1)} at the start`)
    const set = await loadSet(own ? path.resolve(own) : SET)
    const app = await loadApp(path.join(dir, 'app.mjs'))
    const memoryDir = path.join(dir, 'repo', '.harnu', 'memory')
    await seed(app, memoryDir, [...set.pages, ...makeFiller(set, size - set.pages.length)])
    console.log(`${size} pages written`)

    const golds = new Set(
      set.pages.filter((_, i) => !half || i % 2 === (half === 'a' ? 0 : 1)).map((p) => p.id)
    )
    const also = new Map(set.phrasings.map((p) => [p.question, p.also]))
    // The questions the benchmark counts under `right.pages.*`.
    const questions = set.questions.filter(
      (q) =>
        q.ask === 'search' &&
        golds.has(q.gold) &&
        q.expect !== 'absent' &&
        (q.tags ?? []).every((t) => t === 'cross')
    )
    const right = async (q, phrasings) => {
      const answer = await app.queryMemory(memoryDir, q.text, { also: phrasings })
      return answer.pages.slice(0, FIRST).some((page) => {
        const text = readFileSync(path.join(memoryDir, `${page.page}.md`), 'utf8')
        return q.answer.every((token) => holds(text, token))
      })
    }
    const results = []
    for (const q of questions) {
      const phrasings = also.get(q.id)
      if (!phrasings?.length) throw new Error(`no phrasings for ${q.id}`)
      results.push({ q, alone: await right(q), withAlso: await right(q, phrasings) })
    }

    const of = (form, lang) =>
      results.filter(({ q }) => q.form === form && (!lang || q.lang === lang))
    const count = (list, key) => list.filter((r) => r[key]).length
    const percent = (n, total) => `${n} of ${total} (${((100 * n) / total).toFixed(0)} %)`
    console.log('\nright in the first five        alone            with `also`')
    for (const [name, list] of [
      ['plain', of('plain')],
      ['plain, pt', of('plain', 'pt')],
      ['reworded', of('reworded')],
      ['reworded, en', of('reworded', 'en')],
      ['reworded, pt', of('reworded', 'pt')]
    ]) {
      const [alone, withAlso] = ['alone', 'withAlso'].map((key) =>
        percent(count(list, key), list.length).padEnd(16)
      )
      console.log(`${name.padEnd(30)} ${alone} ${withAlso}`)
    }

    const failed = []
    const bar = (name, value, least) => {
      const ok = value >= least
      if (!ok) failed.push(name)
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}: ${value.toFixed(3)} (at least ${least})`)
    }
    const share = (list, key) => count(list, key) / list.length
    console.log('')
    if (!own) {
      bar('reworded with also', share(of('reworded'), 'withAlso'), 0.4)
      bar('reworded Portuguese with also', share(of('reworded', 'pt'), 'withAlso'), 0.25)
      bar('plain alone', share(of('plain'), 'alone'), 0.85)
      bar(
        'plain right with also, over alone',
        count(of('plain'), 'withAlso') / count(of('plain'), 'alone'),
        1
      )
    }

    const named = (list) => list.map(({ q }) => q.id).join(', ') || 'none'
    console.log(`\nplain lost by also: ${named(of('plain').filter((r) => r.alone && !r.withAlso))}`)
    console.log(`wrong with also: ${named(results.filter((r) => !r.withAlso))}`)
    console.log(`\nload ${loadavg()[0].toFixed(1)} at the end`)
    if (failed.length) {
      console.log(`failed: ${failed.join('; ')}`)
      process.exitCode = 1
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

await main(process.argv.slice(2))
