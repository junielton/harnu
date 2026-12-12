#!/usr/bin/env node
// The reference-fleet measurement (T545 D8, plan docs/plans/2026-12-11-T545-D8-measure-windows-flag.md).
//
// Runs the scale-fixture perf suite (T697, `npm run test:perf`) several times at a pinned commit,
// with PERF_REPORT set so every case writes what it measured, then folds the runs into medians.
//
//   node scripts/perf/reference-fleet.mjs --ref 08ad7b35 --runs 5 --label baseline-main --out docs/studies/T545-D8
//   node scripts/perf/reference-fleet.mjs --runs 5 --label integration-copilot --env HARNU_EXPERIMENTAL_CLIENTS=copilot --out …
//   node scripts/perf/reference-fleet.mjs --ref HEAD --overlay src/main/providers/copilot/session-store.ts@ec96c3ce --runs 3 --label copilot-before-index
//   node scripts/perf/reference-fleet.mjs --compare docs/studies/T545-D8/baseline-main.folded.json docs/studies/T545-D8/integration-flag-off.folded.json
//
// Without --ref the suite runs in this checkout as it is. With --ref it runs in a detached worktree
// under the system temp dir, removed at the end. A commit from before D8 has no PERF_REPORT hook, so
// the two reporting files (run-cases.ts, scale.perf.ts) are copied over from this checkout when the
// ref's copies lack it; nothing else in the ref is changed, and the copied files are listed in the
// meta file. `--overlay <path>@<ref>` (with --ref, repeatable) replaces one file of the measured tree
// with its content at another commit: today's cases over yesterday's code, to measure a fix's
// "before". node_modules is linked from this checkout when the lockfiles are identical, else
// installed with `npm ci --ignore-scripts` (the perf suite is pure Node, as in CI).

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, tmpdir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { compareClaude, foldRuns } from './fold-core.mjs'

const REPORTING_FILES = ['tests/perf/support/run-cases.ts', 'tests/perf/scale.perf.ts']

function parseArgs(argv) {
  const out = { runs: 5, env: {}, out: 'docs/studies/T545-D8', overlays: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => argv[++i]
    if (a === '--ref') out.ref = next()
    else if (a === '--runs') out.runs = Number(next())
    else if (a === '--label') out.label = next()
    else if (a === '--out') out.out = next()
    else if (a === '--env') {
      const [k, ...v] = next().split('=')
      out.env[k] = v.join('=')
    } else if (a === '--overlay') {
      const spec = next()
      const at = spec.lastIndexOf('@')
      if (at <= 0) throw new Error(`--overlay wants <path>@<ref>, got ${spec}`)
      out.overlays.push({ path: spec.slice(0, at), ref: spec.slice(at + 1) })
    } else if (a === '--compare') out.compare = [next(), next()]
    else throw new Error(`unknown argument ${a}`)
  }
  return out
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

function osLine() {
  if (process.platform === 'darwin') {
    const v = spawnSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout.trim()
    return `macOS ${v} (${process.arch})`
  }
  return `${process.platform} ${process.arch}`
}

function prepareTree(repo, ref, label, overlays) {
  if (!ref) {
    if (overlays.length > 0) throw new Error('--overlay needs --ref: it never edits this checkout')
    return { dir: repo, overlaid: [], cleanup: () => {} }
  }
  const dir = join(tmpdir(), `harnu-perf-${label}-${process.pid}`)
  git(repo, 'worktree', 'add', '--detach', dir, ref)
  const cleanup = () => {
    // A link is removed as a link (rmSync never follows it); an installed tree is removed whole.
    rmSync(join(dir, 'node_modules'), { recursive: true, force: true })
    git(repo, 'worktree', 'remove', '--force', dir)
  }
  // From here on a failure (a bad --overlay, a failed install) removes the worktree it added.
  try {
    const overlaid = []
    for (const f of REPORTING_FILES) {
      if (!readFileSync(join(dir, f), 'utf8').includes('reportLine')) {
        writeFileSync(join(dir, f), readFileSync(join(repo, f)))
        overlaid.push(f)
      }
    }
    for (const o of overlays) {
      writeFileSync(join(dir, o.path), git(repo, 'show', `${o.ref}:${o.path}`) + '\n')
      overlaid.push(`${o.path}@${git(repo, 'rev-parse', '--short', o.ref)}`)
    }
    const lockHere = readFileSync(join(repo, 'package-lock.json'), 'utf8')
    const lockThere = readFileSync(join(dir, 'package-lock.json'), 'utf8')
    let deps
    if (lockHere === lockThere && existsSync(join(repo, 'node_modules'))) {
      symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'dir')
      deps = 'linked from the measuring checkout (identical package-lock.json)'
    } else {
      execFileSync('npm', ['ci', '--ignore-scripts'], { cwd: dir, stdio: 'inherit' })
      deps = 'npm ci --ignore-scripts'
    }
    return { dir, overlaid, deps, cleanup }
  } catch (err) {
    cleanup()
    throw err
  }
}

function readLines(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
}

function measure(opts) {
  const repo = git(process.cwd(), 'rev-parse', '--show-toplevel')
  const outDir = resolve(opts.out)
  mkdirSync(outDir, { recursive: true })
  const tree = prepareTree(repo, opts.ref, opts.label, opts.overlays)
  const meta = {
    label: opts.label,
    ref: opts.ref ?? 'working tree',
    sha: git(tree.dir, 'rev-parse', 'HEAD'),
    dirty: opts.ref ? false : git(tree.dir, 'status', '--porcelain') !== '',
    node: process.version,
    os: osLine(),
    cpu: cpus()[0]?.model ?? 'unknown',
    cores: cpus().length,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    env: opts.env,
    overlaid: tree.overlaid,
    deps: tree.deps ?? 'this checkout',
    runs: []
  }
  try {
    const runs = []
    for (let n = 1; n <= opts.runs; n++) {
      const file = join(outDir, `${opts.label}-${n}.jsonl`)
      rmSync(file, { force: true })
      const load = loadavg().map((x) => Number(x.toFixed(2)))
      const started = new Date().toISOString()
      const r = spawnSync('npx', ['vitest', 'run', '--config', 'vitest.perf.config.mts'], {
        cwd: tree.dir,
        env: { ...process.env, ...opts.env, PERF_REPORT: file },
        stdio: 'inherit'
      })
      meta.runs.push({ n, started, loadavg: load, exitCode: r.status })
      runs.push(readLines(file))
      console.log(`[reference-fleet] ${opts.label} run ${n}/${opts.runs}: exit ${r.status}`)
    }
    const folded = foldRuns(runs)
    writeFileSync(join(outDir, `${opts.label}.folded.json`), JSON.stringify(folded, null, 2) + '\n')
  } finally {
    writeFileSync(join(outDir, `${opts.label}.meta.json`), JSON.stringify(meta, null, 2) + '\n')
    tree.cleanup()
  }
}

function compare([baseFile, nextFile]) {
  const base = JSON.parse(readFileSync(baseFile, 'utf8'))
  const next = JSON.parse(readFileSync(nextFile, 'utf8'))
  const rows = compareClaude(base, next)
  console.log('| Case | Verdict | Detail |\n| --- | --- | --- |')
  for (const r of rows) console.log(`| \`${r.id}\` | ${r.verdict} | ${r.detail} |`)
  if (rows.some((r) => r.verdict !== 'match')) process.exitCode = 1
}

const opts = parseArgs(process.argv.slice(2))
if (opts.compare) compare(opts.compare)
else {
  if (!opts.label) throw new Error('--label is required')
  measure(opts)
}
