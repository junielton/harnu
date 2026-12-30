#!/usr/bin/env node
/**
 * Run ESLint with a cache that survives, and that a new worktree does not have to build.
 *
 *   node scripts/ci/lint.mjs .            extra arguments go to ESLint
 *
 * - The cache has its own file. A plain `eslint <file>` without `--cache` deletes the one at the
 *   default path (`.eslintcache`), so one ad-hoc run used to make the next full lint start cold.
 * - A worktree with no cache starts from the newest one of a sibling with the same packages.
 *
 * ESLint compares the hash of every file, and the hash of its own version, the Node version and
 * the config, before it trusts an entry, so a file that differs is linted again.
 */
import { execFileSync, spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseWorktrees, seedCache } from './lint-core.mjs'

const ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '../..'))
// ci.yml saves and restores `.eslintcache`; nothing there runs a plain `eslint` to delete it.
const CACHE = process.env.GITHUB_ACTIONS ? '.eslintcache' : 'node_modules/.cache/eslint/cache.json'

try {
  const args = ['worktree', 'list', '--porcelain']
  const listing = execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' })
  const sibling = seedCache(ROOT, parseWorktrees(listing), CACHE)
  if (sibling) console.log(`lint: starting from the cache of ${sibling}`)
} catch (error) {
  console.warn(`lint: starting without a cache (${error.message})`)
}

const eslint = join(
  dirname(createRequire(import.meta.url).resolve('eslint/package.json')),
  'bin/eslint.js'
)
const flags = ['--cache', '--cache-strategy', 'content', '--cache-location', join(ROOT, CACHE)]
const child = spawn(process.execPath, [eslint, ...flags, ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: 'inherit'
})
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
child.on('error', (error) => {
  console.error(error.message)
  process.exitCode = 1
})
child.on('close', (code) => (process.exitCode = code ?? 1))
