// How many questions of the merge set are answered in the first five pages, on its parts a, b and c,
// by the search of each commit named. Run from the worktree root:
//
//   node scripts/memory-merge-places.mjs [<commit> ...] [--pages 3600]
//
// `.` is the working tree, and the default. The memory holds `--pages` pages: the set's own and
// invented filler up to that number. It is seeded under TMPDIR once, by the first search that needs
// it, and every search after reads the same files. A question is right when one of the first five
// pages of a search with the usual limit holds every answer word of the question: any such page
// counts, not only the one the question was written from. Each question is asked with its `also`
// phrasings and alone. Halves a and b are the two halves of `merge-set`, by the place of the page in
// `pages.jsonl`; c is the questions of `merge-set-c` over the same pages.

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { atDaysAgo, holds, loadSet } from './memory-bench-corpus.mjs'
import { makeFiller } from './memory-bench-filler.mjs'

const repo = process.cwd()
const args = process.argv.slice(2)
const at = args.indexOf('--pages')
const size = at < 0 ? 3600 : Number(args.splice(at, 2)[1])
const commits = args.length ? args : ['.']
const work = path.join(tmpdir(), 'merge-places')
process.env.HOME = path.join(work, 'home')
mkdirSync(process.env.HOME, { recursive: true })

/** The search and the writer as `commit` has them. */
async function searchOf(commit) {
  let root = repo
  if (commit !== '.') {
    root = path.join(work, 'src', commit)
    rmSync(root, { recursive: true, force: true })
    mkdirSync(root, { recursive: true })
    const tar = execFileSync('git', ['archive', commit, 'src', 'resources'], {
      cwd: repo,
      maxBuffer: 512 * 1024 * 1024
    })
    execFileSync('tar', ['-x', '-C', root], { input: tar })
  }
  const { build } = await import(
    pathToFileURL(path.join(repo, 'node_modules/esbuild/lib/main.js')).href
  )
  const outfile = path.join(work, `search-${commit === '.' ? 'tree' : commit}.mjs`)
  await build({
    stdin: {
      contents:
        "export { appendMemoryEntry, queryMemory } from './src/main/mcp/memory-store'\n" +
        "export { MEMORY_ENTRY_MAX_CHARS } from './src/main/mcp/memory-core'\n",
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
    nodePaths: [path.join(repo, 'node_modules')],
    plugins: [
      {
        // What the search never uses: the app's text files, and Electron.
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
  return import(`${pathToFileURL(outfile).href}?${Date.now()}`)
}

/** The folder of the set `name`; the pages of `merge-set-c` are those of `merge-set`. */
function folderOf(name) {
  const fixtures = path.join(repo, 'tests/fixtures/memory-search')
  if (name === 'merge-set') return path.join(fixtures, name)
  const dir = path.join(work, 'sets', name)
  mkdirSync(dir, { recursive: true })
  copyFileSync(path.join(fixtures, 'merge-set/pages.jsonl'), path.join(dir, 'pages.jsonl'))
  for (const file of ['questions.jsonl', 'phrasings.jsonl']) {
    copyFileSync(path.join(fixtures, name, file), path.join(dir, file))
  }
  return dir
}

/** The memory of `set`, written by `search` when it is not there yet. */
async function memoryOf(name, set, search) {
  const dir = path.join(work, `${name}-${size}`)
  const memoryDir = path.join(dir, 'repo', '.harnu', 'memory')
  if (existsSync(path.join(dir, 'seeded'))) return memoryDir
  rmSync(dir, { recursive: true, force: true })
  const now = Date.now()
  const written = new Map()
  const filler = makeFiller(set, Math.max(0, size - set.pages.length))
  for (const page of [...set.pages, ...filler].sort((a, b) => b.daysAgo - a.daysAgo)) {
    const long = page.body.length > search.MEMORY_ENTRY_MAX_CHARS
    const result = await search.appendMemoryEntry({
      memoryDir,
      page: `pages/${page.kind}-${page.id}`,
      entry: long ? 'long body to be edited in' : page.body,
      title: page.title,
      evidence: ['[[sessions/1970-01-01-00000000]]'],
      author: 'agent',
      ...(page.supersedes ? { supersedes: written.get(page.supersedes).entryId } : {}),
      linkIndex: 'later',
      now: atDaysAgo(page.daysAgo, now)
    })
    if (!result.ok) throw new Error(`page ${page.id}: ${result.error}: ${result.detail}`)
    if (long) {
      const file = path.join(memoryDir, `${result.page}.md`)
      const [head, tail] = readFileSync(file, 'utf8').split('long body to be edited in')
      writeFileSync(file, `${head}${page.body}${tail}`)
    }
    written.set(page.id, result)
  }
  writeFileSync(path.join(dir, 'seeded'), '')
  return memoryDir
}

const sets = new Map()
for (const name of ['merge-set', 'merge-set-c']) sets.set(name, await loadSet(folderOf(name)))

console.log(`pages in each memory: ${size}; right: in the first five, with also / alone`)
for (const commit of commits) {
  const search = await searchOf(commit)
  const tally = new Map()
  for (const [name, set] of sets) {
    const memoryDir = await memoryOf(name, set, search)
    const half = new Map(set.pages.map((p, i) => [p.id, i % 2 ? 'b' : 'a']))
    const phrasings = new Map(set.phrasings.map((p) => [p.question, p.also]))
    for (const q of set.questions.filter((each) => each.ask === 'search')) {
      const right = async (options) => {
        const answer = await search.queryMemory(memoryDir, q.text, { ...options, persist: false })
        return answer.pages.slice(0, 5).some((page) => {
          const text = readFileSync(path.join(memoryDir, `${page.page}.md`), 'utf8')
          return q.answer.every((token) => holds(text, token))
        })
      }
      const part = name === 'merge-set' ? half.get(q.gold) : 'c'
      const key = `${part} ${q.form}`
      const count = tally.get(key) ?? { also: 0, alone: 0, of: 0 }
      tally.set(key, count)
      count.of++
      if (await right({ also: phrasings.get(q.id) })) count.also++
      if (await right({})) count.alone++
    }
  }
  const row = ['a', 'b', 'c'].map((part) => {
    const of = (form) => {
      const { also, alone, of } = tally.get(`${part} ${form}`)
      return `${form} ${also}/${alone} of ${of}`
    }
    return `${part}: ${of('reworded')}, ${of('plain')}`
  })
  console.log(`${commit.padEnd(10)} ${row.join(' | ')}`)
}
