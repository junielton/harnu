/**
 * Records `answers.jsonl`: the answers of the search as commit cc8d1f6b1 had it, over the invented
 * set of `set.mjs`. Run from anywhere in a clone that holds that commit, after `npm install`:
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
import { answersOf } from './set.mjs'

const COMMIT = 'cc8d1f6b1'
const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../..')
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-record-'))

try {
  const tar = execFileSync('git', ['archive', COMMIT, 'src', 'resources'], {
    cwd: repo,
    maxBuffer: 512 * 1024 * 1024
  })
  execFileSync('tar', ['-x', '-C', work], { input: tar })
  const bundle = path.join(work, 'search.mjs')
  await build({
    stdin: {
      contents:
        "export { queryMemory } from './src/main/mcp/memory-store'\n" +
        "export { searchPrompts } from './src/main/mcp/prompt-index-core'\n",
      resolveDir: work,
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
  const lines = await answersOf(await import(pathToFileURL(bundle).href), path.join(work, 'set'))
  await fs.writeFile(path.join(here, 'answers.jsonl'), lines.join('\n') + '\n')
  console.log(`recorded ${lines.length} answers from ${COMMIT}`)
} finally {
  await fs.rm(work, { recursive: true, force: true })
}
