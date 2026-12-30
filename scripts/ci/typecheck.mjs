#!/usr/bin/env node
/**
 * Typecheck both halves of the app at the same time, each from its own incremental build info.
 *
 *   node scripts/ci/typecheck.mjs                 both projects
 *   node scripts/ci/typecheck.mjs node            main + preload (tsc)
 *   node scripts/ci/typecheck.mjs web [args...]   renderer + Vue (vue-tsc), extra compiler args
 *
 * Every run still reports every error in the project: TypeScript keeps the diagnostics of
 * unchanged files in the build info and prints them again. The cache lives in
 * `node_modules/.cache/typecheck`, so `npm ci` clears it; deleting that folder is always safe.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cacheKey, openCache } from './typecheck-core.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const CACHE_DIR = join(ROOT, 'node_modules/.cache/typecheck')
const PROJECTS = {
  node: { bin: 'typescript/bin/tsc', config: 'tsconfig.node.json' },
  web: { bin: 'vue-tsc/bin/vue-tsc.js', config: 'tsconfig.web.json' }
}

const require = createRequire(import.meta.url)
const children = new Set()

function cacheFor(name, config) {
  // npm rewrites this file on every install, so it stands for the version of every package.
  // Without it nothing says which compiler wrote the build info, so check from scratch.
  const installed = join(ROOT, 'node_modules/.package-lock.json')
  if (!existsSync(installed)) return null
  const inputs = [installed, join(ROOT, config)].map((path) => readFileSync(path, 'utf8'))
  return openCache(CACHE_DIR, name, cacheKey([process.version, ...inputs]))
}

function check(name, extraArgs) {
  const { bin, config } = PROJECTS[name]
  const cache = cacheFor(name, config)
  const args = [require.resolve(bin), '--noEmit', '-p', config, '--composite', 'false']
  if (cache) args.push('--incremental', '--tsBuildInfoFile', cache.scratch)
  if (process.stdout.isTTY) args.push('--pretty')

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...args, ...extraArgs], { cwd: ROOT })
    children.add(child)
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk) => (output += chunk))
    child.on('error', (error) => (output += `${error.message}\n`))
    child.on('close', (code) => {
      children.delete(child)
      // null (killed) and codes above 2 (a crash) are not a finished check.
      if (code === 0 || code === 1 || code === 2) cache?.publish()
      else cache?.discard()
      resolve({ name, code: code ?? 1, output })
    })
  })
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    for (const child of children) child.kill(signal)
    process.exitCode = 1
  })
}

const [only, ...extraArgs] = process.argv.slice(2)
if (only !== undefined && !Object.hasOwn(PROJECTS, only)) {
  console.error(
    `unknown project "${only}": use ${Object.keys(PROJECTS).join(' or ')}, or none for both`
  )
  process.exit(2)
}

const names = only === undefined ? Object.keys(PROJECTS) : [only]
const results = await Promise.all(names.map((name) => check(name, extraArgs)))
for (const { name, code, output } of results) {
  process.stdout.write(output)
  if (code !== 0) console.error(`typecheck:${name} failed (exit ${code})`)
}
if (results.some(({ code }) => code !== 0)) process.exitCode = 1
