#!/usr/bin/env node
/**
 * Run Prettier over the repo, skipping files it already found formatted.
 *
 *   node scripts/ci/prettier-cached.mjs --check .
 *   node scripts/ci/prettier-cached.mjs --write .
 *
 * An entry counts only while the file's content, its Prettier options, the Prettier version and
 * the Node version are all the same. The cache has its own file because a plain `prettier` run
 * without `--cache` (lint-staged on every commit, say) deletes the one at the default path.
 *
 * As with any `prettier --cache`, a file edited while Prettier is formatting it can be stored as
 * formatted; CI still catches it.
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openCache } from './prettier-cached-core.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const cache = openCache(join(ROOT, 'node_modules/.cache/prettier'))
const prettier = createRequire(import.meta.url).resolve('prettier/bin/prettier.cjs')
const flags = ['--cache', '--cache-strategy', 'content', '--cache-location', cache.scratch]

const child = spawn(process.execPath, [prettier, ...process.argv.slice(2), ...flags], {
  cwd: ROOT,
  stdio: 'inherit'
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
child.on('error', (error) => {
  console.error(error.message)
  cache.close(null)
  process.exitCode = 1
})
child.on('close', (code) => {
  cache.close(code)
  process.exitCode = code ?? 1
})
