#!/usr/bin/env node
// The live check of memory consolidation (AC-31 of
// docs/specs/2026-11-04-memory-u3-consolidation/spec.md): the app's own consolidation call over a
// planted, invented fixture, several times, each run graded by rule (`memory-runner-eval-core.mjs`).
// Two fixtures, `tests/fixtures/memory-runner/planted` (what must be written) and `planted-tool`
// (what must not): each manifest says which bar applies.
//
//   npm run memory:eval -- --fixture tests/fixtures/memory-runner/planted [--runs 3] [--out <file>]
//   ... --dry-run          the recorded answers of the fixture instead of a model
//   ... --claude <path>    another binary than the installed `claude`
//
// Exit 0 when the bar is met, 1 when it is not, 2 when a run could not be made.
//
// Each digest goes through the runner's own `tick`: the same prompt, arguments, environment, input,
// reading of the answer and writing of pages. The app's code is bundled from src/ with esbuild, and
// stands on stand-ins for what only the app has: Electron, and the list of sessions, which holds the
// fixture's transcripts and nothing else. No real memory or transcript is read.

import { execFile, execFileSync } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  promises as fs,
  readFileSync,
  realpathSync,
  rmSync,
  statSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  decisionSpans,
  gradeRun,
  renderMarkdown,
  renderScreen,
  verdict
} from './memory-runner-eval-core.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))

const USAGE = `usage: memory-runner-eval --fixture <dir> [--runs <n>] [--out <file>]
                          [--dry-run | --claude <path>]

--runs     how many times the fixture is consolidated (default 3).
--out      also write the results to a file, as a Markdown block (the file is replaced).
--dry-run  answer with the fixture's recorded replies: no model is called.
--claude   call this binary instead of the installed claude.`

/** Something that keeps a run from being made: exit 2. */
class SetupError extends Error {}

// ---- the app's code ------------------------------------------------------------

/** What the entry of the bundle takes from the app. */
const ENTRY = `
export {
  tick, signalsOf, setMemoryConsolidation, memoryConsolidationView, closeMemoryRunner
} from './src/main/memory-runner/runtime'
export { stageDigest, listDigests, readLiveTargets } from './src/main/memory-runner/stage'
export { readLines, asProposal } from './src/main/memory-runner/proposals'
export { matchSupersede } from './src/main/memory-runner/core'
export { parseReply } from './src/main/memory-runner/reply'
export { closedCallEnv } from './src/main/memory-runner/policy'
export { resolveClaudePath } from './src/main/claude-cli'
export { parseTypedPage } from './src/main/mcp/memory-pages-core'
export { resolveMemoryLocation } from './src/main/mcp/memory-store'
`

/** What the stand-ins answer from; set for one run at a time. */
const SLOT = '__memoryRunnerEval'

const SPAWN_RUNNER = JSON.stringify(path.join(REPO, 'src/main/spawn-runner.ts'))

const STAND_INS = {
  electron: `
const at = () => globalThis.${SLOT}
module.exports = {
  app: { getPath: () => at().userData },
  ipcMain: { handle() {}, on() {} },
  BrowserWindow: { getAllWindows: () => [] }
}`,
  // The sessions the app would list: the fixture's, and no other.
  fleet: `
export const fleetTranscriptPath = () => undefined
export const fleetProjectsRoot = () => globalThis.${SLOT}.projects
export const getFleetFolders = async () => globalThis.${SLOT}.folders`,
  // The app's own spawn, seen: what the call printed and how long it took.
  spawn: `
export * from ${SPAWN_RUNNER}
import { spawnChild as start } from ${SPAWN_RUNNER}
export function spawnChild(file, args, options) {
  const child = start(file, args, options)
  globalThis.${SLOT}.onChild(child)
  return child
}`,
  raw: 'export default ""'
}

const standIns = {
  name: 'stand-ins',
  setup(build) {
    const to = (filter, name) =>
      build.onResolve({ filter }, () => ({ path: name, namespace: 'stand-in' }))
    to(/^electron$/, 'electron')
    to(/\/fleet-model$/, 'fleet')
    to(/\/spawn-runner$/, 'spawn')
    to(/\?raw$/, 'raw')
    build.onLoad({ filter: /.*/, namespace: 'stand-in' }, (a) => ({
      contents: STAND_INS[a.path],
      loader: 'js',
      resolveDir: REPO
    }))
  }
}

async function loadApp(dir) {
  const { build } = await import('esbuild')
  const outfile = path.join(dir, 'app.cjs')
  await build({
    stdin: { contents: ENTRY, resolveDir: REPO, loader: 'ts' },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['fsevents', '*.node'],
    logLevel: 'silent',
    plugins: [standIns]
  })
  return createRequire(import.meta.url)(outfile)
}

// ---- the binary ----------------------------------------------------------------

/** A `claude` that answers each digest with the fixture's recorded reply. */
async function recordedClaude(dir, fixture) {
  const file = path.join(dir, 'recorded-claude')
  await fs.writeFile(
    file,
    `#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
if (process.argv.includes('--version')) return console.log('none (recorded answers)')
let stdin = ''
process.stdin.on('data', (d) => (stdin += d))
process.stdin.on('end', () => {
  const name = /^digest: sessions\\/(\\S+)$/m.exec(stdin)[1]
  const file = path.join(${JSON.stringify(path.join(fixture, 'replies'))}, name + '.json')
  process.stdout.write(JSON.stringify({ type: 'result', result: fs.readFileSync(file, 'utf8') }))
})
`,
    { mode: 0o755 }
  )
  return file
}

function canRun(binary) {
  try {
    accessSync(binary, constants.X_OK)
    return statSync(binary).isFile()
  } catch {
    return false
  }
}

async function cliVersion(app, binary, cwd) {
  try {
    const { stdout } = await promisify(execFile)(binary, ['--version'], {
      cwd,
      env: app.closedCallEnv(process.env),
      timeout: 10_000
    })
    return stdout.trim() || 'unknown'
  } catch {
    return 'unknown'
  }
}

function commit() {
  const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim()
  try {
    const head = git('rev-parse', '--short=9', 'HEAD')
    return git('status', '--porcelain') ? `${head} (with uncommitted changes)` : head
  } catch {
    return 'unknown'
  }
}

// ---- the fixture ---------------------------------------------------------------

function readFixture(dir, dryRun) {
  let manifest
  try {
    manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  } catch (err) {
    throw new SetupError(`no readable manifest.json in the fixture: ${err.message}`)
  }
  if (manifest.bar !== undefined && (manifest.bar !== 'every-run' || !manifest.cases)) {
    throw new SetupError('the manifest names a bar this script does not grade')
  }
  for (const { digest } of manifest.steps) {
    const files = [`digests/${digest}.md`, `transcripts/${digest}.jsonl`]
    if (dryRun) files.push(`replies/${digest}.json`)
    for (const file of files) {
      if (!existsSync(path.join(dir, file))) throw new SetupError(`the fixture lacks ${file}`)
    }
  }
  return manifest
}

/**
 * The app keeps a folder's memory with the git repository around it. A temporary folder inside one
 * would hand every run that repository's real memory.
 */
function outsideGit(dir) {
  try {
    execFileSync('git', ['-C', dir, 'rev-parse', '--git-dir'], { stdio: 'ignore' })
  } catch {
    return
  }
  throw new SetupError('the temporary folder is inside a git repository: point TMPDIR elsewhere')
}

// ---- one call ------------------------------------------------------------------

/** What one spawned call printed, how it ended and how long it took. */
function watch(child) {
  const seen = { child, out: [], code: null, failed: false, started: Date.now(), ms: null }
  child.stdout?.on('data', (chunk) => seen.out.push(String(chunk)))
  child.once('error', () => (seen.failed = true))
  child.once('close', (code) => {
    seen.code = code
    seen.ms = Date.now() - seen.started
  })
  return seen
}

function envelope(stdout) {
  try {
    const read = JSON.parse(stdout)
    return typeof read === 'object' && read !== null ? read : {}
  } catch {
    return {}
  }
}

/** How a call ended, in the words of the report. The runner's own status decides `ok`. */
function outcomeOf(app, seen, report, stdout) {
  if (!seen) return report?.skipped ? `not sent: ${report.skipped}` : 'did not start'
  if (seen.failed) return 'did not start'
  if (report?.status !== 'error') return report?.status ?? `not sent: ${report?.skipped}`
  if (envelope(stdout).stop_reason === 'refusal') return 'refusal'
  if (seen.code !== 0) return `CLI exited with code ${seen.code}`
  const reply = app.parseReply(stdout)
  if (reply.ok) return 'error'
  return reply.reason === 'the CLI reported an error'
    ? reply.reason
    : `unreadable answer: ${reply.reason}`
}

function answeredBy(read) {
  return Object.keys(read.modelUsage ?? {}).join(', ') || read.model || null
}

/** The token counts as the answer states them. */
function tokensOf({ usage }) {
  if (!usage) return null
  return {
    in: usage.input_tokens,
    cacheWrite: usage.cache_creation_input_tokens,
    cacheRead: usage.cache_read_input_tokens,
    out: usage.output_tokens
  }
}

/**
 * The proposals of one digest, with what became of each. The runner logs one line per proposal of a
 * reply, in the reply's order, and more lines as it settles them.
 */
async function proposalsOf(app, memoryDir, digestPage, stdout, liveBefore) {
  const rows = new Map()
  for (const line of await app.readLines(memoryDir)) {
    if (line.digest !== digestPage) continue
    const row = rows.get(line.id)
    if (row) row.last = line
    else rows.set(line.id, { first: line, last: line })
  }
  const reply = app.parseReply(stdout)
  const said = reply.ok ? reply.proposals : []
  const pageOf = new Map(liveBefore.map((target) => [target.id, target.page]))
  const out = []
  for (const [index, { first, last }] of [...rows.values()].entries()) {
    const proposed = first.state === 'proposed'
    let replaces
    if (last.state === 'applied') {
      const text = await fs.readFile(path.join(memoryDir, `${last.page}.md`), 'utf8')
      replaces = pageOf.get(app.parseTypedPage(text)?.fields.supersedes)
    } else if (last.state === 'parked') {
      replaces = app.matchSupersede(app.asProposal(first), liveBefore)?.target?.page
    }
    out.push({
      kind: said[index]?.kind ?? first.kind,
      title: said[index]?.title ?? first.title,
      decision: last.state,
      reason: last.reason ?? last.code,
      evidence: proposed ? (first.spans ?? []) : [],
      // What the reply cited, refused proposals included.
      cited: [said[index]?.evidence].flat().filter((id) => typeof id === 'string'),
      page: last.page,
      replaces
    })
  }
  return out
}

// ---- one run -------------------------------------------------------------------

/** The fixture consolidated once, from nothing, one digest after the other. */
async function oneRun(app, { dir, fixture, manifest, binary, live }) {
  const userData = path.join(dir, 'userData')
  const checkout = path.join(dir, manifest.repo)
  const transcripts = path.join(dir, 'transcripts')
  const at = {
    userData,
    projects: path.join(dir, 'projects'),
    folders: [
      {
        path: checkout,
        sessions: manifest.steps.map((step) => ({
          sessionId: step.sessionId,
          fullPath: path.join(transcripts, `${step.digest}.jsonl`),
          // Long quiet, so the runner's idle watch never stops a call.
          fileMtime: 0
        }))
      }
    ],
    onChild: (child) => {
      live.seen = watch(child)
    }
  }
  globalThis[SLOT] = at
  await fs.mkdir(userData, { recursive: true })
  await fs.mkdir(checkout, { recursive: true })
  const { memoryDir } = await app.resolveMemoryLocation(checkout)
  await fs.cp(path.join(fixture, 'digests'), path.join(memoryDir, 'sessions'), { recursive: true })
  await fs.cp(path.join(fixture, 'transcripts'), transcripts, { recursive: true })
  await app.setMemoryConsolidation(checkout, true)

  const run = { decisionSpans: {}, operatorSpans: {}, calls: [], proposals: [] }
  for (const name of await app.listDigests(memoryDir)) {
    const step = manifest.steps.findIndex((s) => `${s.digest}.md` === name) + 1
    if (step === 0) continue
    const digest = name.slice(0, -3)
    const text = await fs.readFile(path.join(memoryDir, 'sessions', name), 'utf8')
    const signals = app.signalsOf(text, { unmet: new Set(), redispatched: new Set() })
    const staged = await app.stageDigest({ memoryDir, checkout, digest: name, signals })
    if (!staged) throw new SetupError(`${name} cannot be staged`)
    run.decisionSpans[step] = decisionSpans(staged.input.spans)
    run.operatorSpans[step] = decisionSpans(staged.input.spans, 'operator')
    const liveBefore = await app.readLiveTargets(memoryDir)

    live.seen = null
    await app.tick(
      {
        repo: checkout,
        location: { memoryDir, checkout },
        digest: name,
        bytes: Buffer.byteLength(text),
        sessionId: staged.sessionId,
        staged: staged.input,
        binary,
        alone: false,
        kept: []
      },
      () => {}
    )
    const seen = live.seen
    const stdout = seen ? seen.out.join('') : ''
    const { lastReport } = await app.memoryConsolidationView(checkout)
    const read = envelope(stdout)
    run.calls.push({
      step,
      digest,
      outcome: outcomeOf(app, seen, lastReport, stdout),
      model: answeredBy(read),
      tokens: tokensOf(read),
      ms: seen ? (seen.ms ?? Date.now() - seen.started) : null
    })
    const proposals = await proposalsOf(app, memoryDir, staged.input.digestPage, stdout, liveBefore)
    run.proposals.push(...proposals.map((p) => ({ step, digest, ...p })))
  }
  await app.closeMemoryRunner()
  // A run is made when every call started and at least one of them answered.
  run.made =
    run.calls.every((c) => !/^(not sent|did not start)/.test(c.outcome)) &&
    run.calls.some((c) => c.outcome === 'ok')
  return run
}

// ---- the eval ------------------------------------------------------------------

/**
 * Run the eval. Never throws for what a call does: a refusal, a timeout or an answer that cannot be
 * read is a named outcome of its run.
 *
 * @returns `{ code, report }`; `report` is absent when nothing could be run.
 */
export async function runEval({
  fixture,
  runs = 3,
  claude,
  dryRun = false,
  out,
  log = console.log
}) {
  const live = { seen: null }
  const configDir = process.env.CLAUDE_CONFIG_DIR
  let root = null
  const remove = () => {
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
  // `once` takes the handler off first, so raising the signal again ends the process as it would.
  const interrupted = (signal) => {
    live.seen?.child.kill('SIGKILL')
    remove()
    process.kill(process.pid, signal)
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.once(signal, interrupted)
  try {
    const from = path.resolve(fixture)
    const manifest = readFixture(from, dryRun)
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'harnu-memory-eval-')))
    outsideGit(root)
    const app = await loadApp(root)

    let binary
    if (dryRun) binary = await recordedClaude(root, from)
    else if (claude) binary = path.resolve(claude)
    else binary = await app.resolveClaudePath()
    if (!binary || !canRun(binary)) throw new SetupError(`no claude binary to run at ${binary}`)
    // A dry run reads no settings of the operator's: it sends nothing anywhere.
    if (dryRun) process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-config')

    log(
      dryRun
        ? 'Dry run: the recorded answers of the fixture, no model is called.'
        : `This makes ${runs * manifest.steps.length} calls to the model: ${runs} runs of ${manifest.steps.length} digests.`
    )
    const report = {
      at: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
      mode: dryRun ? 'dry run' : claude ? `binary ${path.basename(binary)}` : 'live',
      commit: commit(),
      cli: await cliVersion(app, binary, root),
      fixture: path.relative(REPO, from) || '.',
      bar: manifest.bar,
      runs: []
    }
    for (let n = 1; n <= runs; n++) {
      const dir = path.join(root, `run-${n}`)
      const run = await oneRun(app, { dir, fixture: from, manifest, binary, live })
      report.runs.push({ n, ...run, ...gradeRun(run, manifest) })
      await fs.rm(dir, { recursive: true, force: true })
      log(`Run ${n} of ${runs}: ${run.calls.map((c) => c.outcome).join(', ')}`)
    }
    log('')
    log(renderScreen(report))
    if (out) {
      // The calls are paid for by now: a folder that is missing must not lose them.
      await fs.mkdir(path.dirname(path.resolve(out)), { recursive: true })
      await fs.writeFile(path.resolve(out), renderMarkdown(report))
    }
    return { code: verdict(report.runs, report.bar), report }
  } catch (err) {
    log(`The run could not be made: ${err instanceof SetupError ? err.message : err.stack}`)
    return { code: 2 }
  } finally {
    remove()
    for (const signal of signals) process.off(signal, interrupted)
    if (configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = configDir
    delete globalThis[SLOT]
  }
}

// ---- the command line ----------------------------------------------------------

function parseArgs(argv) {
  const opts = { runs: 3, dryRun: false }
  const takes = { '--fixture': 'fixture', '--runs': 'runs', '--out': 'out', '--claude': 'claude' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (Object.hasOwn(takes, arg)) {
      if (argv[i + 1] === undefined) throw new SetupError(`${arg} takes a value`)
      opts[takes[arg]] = argv[++i]
    } else throw new SetupError(`unknown argument ${arg}`)
  }
  if (opts.help) return opts
  if (!opts.fixture) throw new SetupError('--fixture is required')
  opts.runs = Number(opts.runs)
  if (!Number.isInteger(opts.runs) || opts.runs < 1) {
    throw new SetupError('--runs takes a whole number, 1 or more')
  }
  if (opts.dryRun && opts.claude) throw new SetupError('--dry-run and --claude do not go together')
  return opts
}

async function main(argv) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (err) {
    console.error(`${err.message}\n\n${USAGE}`)
    return 2
  }
  if (opts.help) {
    console.log(USAGE)
    return 0
  }
  return (await runEval(opts)).code
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
