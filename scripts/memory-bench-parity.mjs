#!/usr/bin/env node
// Runner of the memory parity benchmark (spec docs/specs/2026-12-29-memory-parity-proof/spec.md,
// S-3): it loads a set, drives one memory tool through it and writes the result file that
// memory-bench-rows.mjs reads. It asks every tool the same questions, in the same order, with the
// same phrasings and limits. Nothing here knows which tool it drives.
//
//   npm run memory:parity -- --tool harnu|ai-memory [--set <dir|name>] [--questions <overlay>]
//                            [--pages <n>] [--code <checkout>] [--out <json>] [--shell]
//   npm run memory:parity -- --fetch [--tool <name>]
//
// ---- the adapter interface ---------------------------------------------------------------------
//
// An adapter is `scripts/memory-bench-<tool>.mjs`, the tool's name without hyphens
// (`memory-bench-harnu.mjs`, `memory-bench-aimemory.mjs`). It exports
//
//   create({ workDir, codeDir, log, now, sessions }) → adapter (may be a promise)
//     workDir   an empty folder of this run; write nowhere else. The runner removes it after close.
//     codeDir   the Harnu checkout under test.
//     log       (message) → void, for progress. It goes to stderr.
//     now       the run's clock in ms. `daysAgo` and `expiresDaysAgo` count back from it (0 days is
//               ten minutes ago: `atDaysAgo` in memory-bench-corpus.mjs).
//     sessions  every session of the set. `writeClaudeHome({ sessions }, { now, only, … })` needs
//               all of them to give a session its time; excluded ones go in a second call with
//               another `repo`.
//     When create throws it has already removed what it made.
//   fetchDownloads({ log })   optional. What `--fetch` runs: download once what a run needs.
//
// The adapter object. Every method may be async, and the runner awaits each before the next. A
// method that runs a program must not block Node (no `execFileSync` in a long one): Ctrl-C has to
// reach the runner, which then calls close().
//
//   version                the tool's version, a non-empty string. Required.
//   seedHistory(sessions)  first call, also with none: the `history` sessions, from before the tool
//                          was installed. Write their transcripts and let the tool do what it does
//                          about them on its own. They are never passed to playSession.
//                          'unsupported': the tool has no way to take history in.
//   seedPages(pages)       the set's pages and the filler, oldest first, each a pages.jsonl line.
//                          Where the tool has no field for `supersedes`, `contradicts`, `files`,
//                          `daysAgo` or `expiresDaysAgo`, write a plain line in the body.
//   playSession(session)   one sessions.jsonl line, secrets written out, oldest first. Its events in
//                          order, then its commits; returns once stored. `end: "crash"` ends with no
//                          session end. An `excluded` one runs in a second folder where the tool's
//                          own exclusion is set; 'unsupported' there: the tool has none.
//   boot(source) → text    what a session is told as it starts, right after a session with a boot
//                          question was played, before nextStart: source 'compact' when it ended by
//                          compaction (it goes on), else 'startup' (a new session). 'unsupported'.
//   nextStart()            once: run the default-on jobs that only a later start or a timer reaches,
//                          then return when the store stops changing.
//   search(text, also?) → { units, quotes, ms, others? } | 'unsupported'
//                          one search. `also` is passed on the second track only (an array, empty for
//                          a question with no phrasings) and `text` alone on the first.
//                          units   strings: pages and digests, each the whole text, in the tool's order.
//                          quotes  strings: raw excerpts (a prompt with its reply, a command), in order.
//                          The first five of each are judged; ask with the tool's own default limits.
//                          ms      the time of the tool's own answer, measured around that call only:
//                                  not the extra reads that fill `units`, not the runner's scoring.
//                          others  on the second track, for a tool that takes the phrasings in more
//                                  than one way: more { units, quotes }, one per extra way, the same
//                                  number on every call. Each subset keeps its best way. `units`,
//                                  `quotes` and `ms` are the first way.
//   findings() → string[][] | 'unsupported'
//                          what the tool's checks found, one list of texts per finding: the whole
//                          text of each page the finding names, or of the finding itself.
//   cost() → { toolDefs, instructions, boot, defaultRead, readPage }
//                          sizes in characters ("Cost per session" in the spec), `boot` for a
//                          'startup' one. A part the tool cannot do is 'unsupported', never 0; a part
//                          it simply does not add is 0.
//   dump() → string        the text of everything stored, source transcripts and models excluded.
//   shell()                optional. What `--shell` opens after the run, before close(); it returns
//                          when the person leaves it, however they leave it.
//   close()                last call, also after a failure or Ctrl-C: remove what the run made
//                          outside workDir.
//
// The runner pins itself to 2 CPUs and lowers its priority (the CLI only): an adapter that runs its
// tool elsewhere gives it the same 2 CPUs.
//
// 'unsupported' means the tool has no way to do it: the keys that rest on it are written
// "unsupported", never 0 and never right. A question that was not asked is not a wrong answer: a
// subset with none has no key. An adapter that throws, or answers out of shape, ends the run with no
// result file.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism, constants, loadavg, setPriority, tmpdir } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { loadSet } from './memory-bench-corpus.mjs'
import { makeFiller } from './memory-bench-filler.mjs'
import { score } from './memory-bench-score.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const SETS = path.join(ROOT, 'tests/fixtures/memory-bench/parity')
const TOOLS = ['harnu', 'ai-memory']
const UNSUPPORTED = 'unsupported'
const COST_PARTS = ['toolDefs', 'instructions', 'boot', 'defaultRead', 'readPage']
const TIMING =
  'ms.p50: the median of one search call per search question, per track, after one discarded ' +
  "call, as the adapter timed the tool's own answer. Scoring is not in it."

const USAGE = `usage: memory-bench-parity --tool ${TOOLS.join('|')} [--set <dir|name>]
         [--questions <overlay>] [--pages <n>] [--code <checkout>] [--out <json>] [--shell]
       memory-bench-parity --fetch [--tool <name>]`

/** By its full address, so no bundler reads the name as a set of files to take in. */
const loadAdapter = (tool) => {
  const file = `memory-bench-${tool.replaceAll('-', '')}.mjs`
  return import(/* @vite-ignore */ new URL(file, import.meta.url).href)
}

// ---- what an adapter answers -------------------------------------------------------------------

const isTexts = (v) => Array.isArray(v) && v.every((t) => typeof t === 'string')
const isWay = (v) => isTexts(v?.units) && isTexts(v?.quotes)
const isSize = (v) => Number.isFinite(v) && v >= 0

function answered(value, fits, what) {
  if (value === UNSUPPORTED || fits(value)) return value
  throw new Error(`the adapter's ${what} answered out of shape`)
}

const isAnswer = (v) =>
  isWay(v) &&
  isSize(v.ms) &&
  (v.others === undefined || (Array.isArray(v.others) && v.others.every(isWay)))

// ---- a run -------------------------------------------------------------------------------------

/** Oldest first; lines of the same day keep their order. */
const byAge = (lines) => [...lines].sort((a, b) => b.daysAgo - a.daysAgo)

/** Drives `adapter` through the set in the spec's order and returns what `score` reads. */
async function drive(adapter, set, pages, log) {
  const history = set.sessions.filter((s) => s.history)
  const historyTaken = (await adapter.seedHistory(history)) !== UNSUPPORTED
  log(`seeding ${pages.length} pages`)
  await adapter.seedPages(byAge(pages))

  const boots = []
  let exclusionKept = true
  for (const session of byAge(set.sessions.filter((s) => !s.history))) {
    if ((await adapter.playSession(session)) === UNSUPPORTED) {
      if (!session.excluded) {
        throw new Error(`the adapter cannot play session "${session.id}", which is not excluded`)
      }
      exclusionKept = false
    }
    const asked = set.questions.filter((q) => q.ask === 'boot' && q.gold === session.id)
    if (asked.length === 0) continue
    const source = session.end === 'compact' ? 'compact' : 'startup'
    const text = answered(await adapter.boot(source), (v) => typeof v === 'string', 'boot')
    boots.push(...asked.map((question) => ({ question, text })))
  }

  await adapter.nextStart()

  const also = new Map(set.phrasings.map((p) => [p.question, p.also]))
  const searches = set.questions.filter((q) => q.ask === 'search')
  const argsOf = {
    plain: (q) => [q.text],
    agent: (q) => [q.text, also.get(q.id) ?? []]
  }
  const tracks = {}
  for (const [track, args] of Object.entries(argsOf)) {
    log(`searching ${searches.length} questions, ${track} track`)
    // One discarded call, so no first call of a track is timed.
    if (searches.length > 0) await adapter.search(...args(searches[0]))
    tracks[track] = []
    for (const question of searches) {
      const answer = answered(await adapter.search(...args(question)), isAnswer, 'search')
      tracks[track].push({ question, answer })
    }
  }

  const findings = answered(
    await adapter.findings(),
    (v) => Array.isArray(v) && v.every(isTexts),
    'findings'
  )
  const cost = await adapter.cost()
  for (const part of COST_PARTS) answered(cost?.[part], isSize, `cost (${part})`)
  const dump = await adapter.dump()
  if (typeof dump !== 'string') throw new Error("the adapter's dump answered out of shape")

  return { set, historyTaken, exclusionKept, boots, tracks, findings, cost, dump }
}

// ---- the command -------------------------------------------------------------------------------

/** A set or overlay folder, given as a path or as the name of one beside the public set. */
function folderOf(name) {
  const given = path.resolve(name)
  try {
    if (statSync(given).isDirectory()) return given
  } catch {
    // Not a path from here.
  }
  return path.join(SETS, name)
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

/** Takes the one lock of this benchmark and returns how to let go of it. */
function lock(file) {
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' })
      return () => rmSync(file, { force: true })
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      const pid = Number(readFileSync(file, 'utf8'))
      if (attempt > 0 || (pid > 0 && alive(pid))) {
        throw new Error(`another run is going on (process ${pid}, lock ${file})`)
      }
      rmSync(file, { force: true })
    }
  }
}

function parse(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      tool: { type: 'string' },
      set: { type: 'string', default: 'public' },
      questions: { type: 'string' },
      pages: { type: 'string', default: '3600' },
      code: { type: 'string', default: ROOT },
      out: { type: 'string' },
      fetch: { type: 'boolean', default: false },
      shell: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  })
  if (values.help) return values
  if (values.tool !== undefined && !TOOLS.includes(values.tool)) {
    throw new Error(`--tool is one of ${TOOLS.join(', ')}\n${USAGE}`)
  }
  if (values.tool === undefined && !values.fetch) throw new Error(`--tool is required\n${USAGE}`)
  return values
}

async function fetchAll(options, load, log) {
  let fetched = 0
  for (const tool of options.tool ? [options.tool] : TOOLS) {
    let module
    try {
      module = await load(tool)
    } catch (err) {
      if (options.tool || err.code !== 'ERR_MODULE_NOT_FOUND') throw err
      continue
    }
    if (!module.fetchDownloads) continue
    await module.fetchDownloads({ log })
    fetched++
  }
  if (fetched === 0) throw new Error(`${options.tool ?? 'no tool'} has nothing to download`)
}

const shown = (metric) => {
  if (metric === UNSUPPORTED) return metric
  const value = Array.isArray(metric.value) ? `[${metric.value.join(', ')}]` : metric.value
  return metric.of === undefined ? `${value}` : `${value}/${metric.of}`
}

const loadNow = () => loadavg().map((n) => Math.round(n * 100) / 100)

/** `adapter` with no new call reaching it once `stopped`: only close() still does. */
const stoppable = (adapter, stopped) =>
  new Proxy(adapter, {
    get(target, name) {
      const member = target[name]
      if (typeof member !== 'function' || name === 'then') return member
      return (...args) => (stopped() ? new Promise(() => {}) : target[name](...args))
    }
  })

/**
 * The command. `deps` is how a test drives it: `load(tool)` gives an adapter module, `lockFile`
 * holds the one-run lock.
 */
export async function main(argv, deps = {}) {
  const {
    load = loadAdapter,
    log = (message) => console.error(message),
    print = (line) => console.log(line),
    lockFile = path.join(tmpdir(), 'harnu-memory-parity.lock')
  } = deps
  const options = parse(argv)
  if (options.help) return print(USAGE)
  if (options.fetch) return fetchAll(options, load, log)

  const setDir = folderOf(options.set)
  const overlay = options.questions && folderOf(options.questions)
  const set = await loadSet(setDir, { overlay })
  const size = Number(options.pages)
  if (!Number.isInteger(size) || size < set.pages.length) {
    throw new Error(`--pages is a whole number, at least the set's ${set.pages.length} pages`)
  }
  const codeDir = realpathSync(options.code)
  const commit = execFileSync('git', ['-C', codeDir, 'rev-parse', 'HEAD'], {
    encoding: 'utf8'
  }).trim()
  const pages = [...set.pages, ...makeFiller(set, size - set.pages.length)]

  const unlock = lock(lockFile)
  const workDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'memory-parity-')))
  let creating
  let closed
  let interrupted = false
  // Once, whoever asks first: the run, its failure or a signal. A signal during create waits for
  // the adapter it has to close.
  const close = () =>
    (closed ??= Promise.resolve(creating).then(
      (made) => made?.close(),
      () => {}
    ))
  const tidy = () => {
    rmSync(workDir, { recursive: true, force: true })
    unlock()
  }
  const interrupt = async () => {
    interrupted = true
    log('interrupted: closing')
    try {
      await close()
    } finally {
      tidy()
      process.exit(130)
    }
  }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)

  let result
  try {
    const module = await load(options.tool)
    const context = { workDir, codeDir, log, now: Date.now(), sessions: set.sessions }
    creating = module.create(context)
    const adapter = stoppable(await creating, () => interrupted)
    if (typeof adapter.version !== 'string' || !adapter.version.trim()) {
      throw new Error('the adapter gives no version')
    }
    if (options.shell && !adapter.shell) throw new Error(`--shell: ${options.tool} has no shell`)

    const start = loadNow()
    const collected = await drive(adapter, set, pages, log)
    result = {
      schema: 1,
      tool: options.tool,
      version: adapter.version,
      commit,
      set: [setDir, overlay]
        .filter(Boolean)
        .map((dir) => path.basename(dir))
        .join('+'),
      pages: size,
      // Everything that may differ between two runs of the same code is under `ms`.
      ms: {
        included: TIMING,
        cpus: availableParallelism(),
        loadAverage: { start, end: loadNow() }
      },
      metrics: score(collected)
    }
    if (options.shell) await adapter.shell()
    await close()
  } catch (err) {
    await close().catch((again) => log(`close failed too: ${again.message}`))
    throw err
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    tidy()
  }

  if (options.out) writeFileSync(options.out, `${JSON.stringify(result, null, 2)}\n`)
  print(`${result.tool} ${result.version} · set ${result.set} · ${result.pages} pages · ${commit}`)
  const width = Math.max(...Object.keys(result.metrics).map((key) => key.length))
  for (const [key, metric] of Object.entries(result.metrics)) {
    print(`${key.padEnd(width)}  ${shown(metric)}`)
  }
}

/** Node names this module by its real path, so the path it was started with is resolved too. */
function startedHere() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

/**
 * Speed is measured on 2 CPUs. This pins the runner, and so a tool that runs inside it or under
 * it; a tool that runs elsewhere (a container) is limited by its adapter. `ms.cpus` in the result
 * says what the run really had.
 */
function limitCpus() {
  try {
    const status = readFileSync('/proc/self/status', 'utf8')
    const list = /^Cpus_allowed_list:\s*(\S+)/m.exec(status)[1]
    const cpus = list.split(',').flatMap((range) => {
      const [from, to = from] = range.split('-').map(Number)
      return Array.from({ length: to - from + 1 }, (_, i) => from + i)
    })
    const two = cpus.slice(0, 2).join(',')
    execFileSync('taskset', ['-a', '-p', '-c', two, String(process.pid)], { stdio: 'ignore' })
  } catch {
    // Not Linux, or no taskset: run on what there is.
  }
}

if (startedHere()) {
  // The machine is shared with the person using it: the run and what it starts give way.
  try {
    setPriority(constants.priority.PRIORITY_LOW)
  } catch {
    // Not allowed here: run as it is.
  }
  limitCpus()
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message)
    process.exitCode = 1
  })
}
