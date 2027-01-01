/**
 * Records, over the invented set of `set.mjs` and the long queries of `long.mjs`: `long.jsonl` and
 * `pages.jsonl` (which pages each query finds) as commit cc8d1f6b1 had the search, and
 * `answers.jsonl` as the checked-out commit has it, for the order and the other forms of a word, and
 * `pages-by-form.jsonl` the pages each query finds beside those of cc8d1f6b1: the other forms of a
 * word add pages, and it refuses to record when one of the old pages is no longer found. It refuses to run while `src/` has uncommitted changes, so that the record is
 * always of a commit. Run from anywhere in a clone, after `npm install` (a clone that does not hold
 * cc8d1f6b1 gets it from origin):
 *
 *   node tests/fixtures/memory-search/golden/record.mjs
 *
 * The bytes are the same on every run.
 */
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { answersOf, pagesOf } from './set.mjs'
import { answersOfLong } from './long.mjs'
import { ensureOldCommit, OLD_COMMIT } from '../../../../scripts/memory-old-commit.mjs'

const COMMIT = OLD_COMMIT.slice(0, 9)
const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../..')
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
if (git('status', '--porcelain', '--', 'src')) {
  console.error('record: src/ has uncommitted changes. Commit them first, then record again.')
  process.exit(1)
}
ensureOldCommit(repo)
/** Whose order of the pages is recorded. */
const head = git('rev-parse', '--short', 'HEAD')
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-record-'))

/** The search as `commit` had it, bundled under `work`. */
async function searchAt(commit) {
  const at = path.join(work, commit)
  await fs.mkdir(at)
  const tar = execFileSync('git', ['archive', commit, 'src', 'resources'], {
    cwd: repo,
    maxBuffer: 512 * 1024 * 1024
  })
  execFileSync('tar', ['-x', '-C', at], { input: tar })
  const bundle = path.join(at, 'search.mjs')
  await build({
    stdin: {
      contents:
        "export { queryMemory } from './src/main/mcp/memory-store'\n" +
        "export { searchPrompts } from './src/main/mcp/prompt-index-core'\n",
      resolveDir: at,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: bundle,
    // What the search never uses: the app's text files, and Electron.
    plugins: [
      {
        name: 'unused',
        setup(on) {
          on.onResolve({ filter: /\?raw$|^electron$/ }, ({ path }) => ({ path, namespace: 'none' }))
          on.onLoad({ filter: /./, namespace: 'none' }, () => ({ contents: 'module.exports = {}' }))
        }
      }
    ],
    nodePaths: [path.join(repo, 'node_modules')],
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
    },
    logLevel: 'error'
  })
  return { at, app: await import(pathToFileURL(bundle).href) }
}

try {
  const ordered = await searchAt(head)
  const lines = await answersOf(ordered.app, path.join(work, 'set'))
  await fs.writeFile(path.join(here, 'answers.jsonl'), lines.join('\n') + '\n')
  console.log(`recorded ${lines.length} answers from ${head}, the checked-out commit`)
  const old = await searchAt(COMMIT)
  const sets = await pagesOf(old.app, path.join(work, 'sets'))
  await fs.writeFile(path.join(here, 'pages.jsonl'), sets.join('\n') + '\n')

  const now = await pagesOf(ordered.app, path.join(work, 'sets-now'))
  const added = sets.map((line, i) => {
    const { query, pages } = JSON.parse(line)
    const found = JSON.parse(now[i]).pages
    const lost = pages.filter((page) => !found.includes(page))
    if (lost.length) throw new Error(`${head} no longer finds ${lost[0]} for: ${query}`)
    return JSON.stringify({ query, pages: found.filter((page) => !pages.includes(page)) })
  })
  await fs.writeFile(path.join(here, 'pages-by-form.jsonl'), added.join('\n') + '\n')

  const words = path.join(work, 'words.mjs')
  await build({
    entryPoints: [path.join(old.at, 'src/main/mcp/memory-words-core.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: words,
    logLevel: 'error'
  })
  const long = await answersOfLong(await import(pathToFileURL(words).href), 'read')
  await fs.writeFile(path.join(here, 'long.jsonl'), long.join('\n') + '\n')
  console.log(`recorded ${long.length} long queries from ${COMMIT}`)
} finally {
  await fs.rm(work, { recursive: true, force: true })
}
