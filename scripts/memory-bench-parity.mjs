#!/usr/bin/env node
// Runner of the memory parity benchmark (spec docs/specs/2026-12-29-memory-parity-proof/spec.md,
// S-3): it loads a set, drives one memory tool through it and writes the result file that
// memory-bench-rows.mjs reads. It asks every tool the same questions, in the same order, with the
// same phrasings and limits. Nothing here knows which tool it drives.
//
//   npm run memory:parity -- --tool harnu|ai-memory [--set <dir|name>] [--questions <overlay>]
//                            [--pages <n>] [--code <checkout>] [--out <json>] [--shell]
//                            [--history by-hand] [--with <option>]
//   npm run memory:parity -- --fetch [--tool <name>]
//
// The result: `metrics` holds the spec's keys, plus what is not judged: `units.<key>` (the same
// question on units alone) and `unitChars.median` / `unitChars.max` per track (the size of the units
// answered, so a tool that answers with its whole store is seen). `commit` ends in `-dirty` when
// the checkout under test has uncommitted changes outside `docs/reports/`.
//
// ---- the adapter interface ---------------------------------------------------------------------
//
// An adapter is `scripts/memory-bench-<tool>.mjs`, the tool's name without hyphens
// (`memory-bench-harnu.mjs`, `memory-bench-aimemory.mjs`). It exports
//
//   create({ workDir, codeDir, log, now, sessions, history, with }) → adapter (may be a promise)
//     workDir   an empty folder of this run; write nowhere else. The runner removes it after close.
//     codeDir   the Harnu checkout under test.
//     history   'by-hand' with `--history by-hand`: bring the history in with the tool's own command,
//               for a tool whose automatic import did not run. Otherwise not set.
//     with      the `--with` option, one the module lists in `OPTIONS`: a setting of the tool that
//               is not its default. The adapter says so in `notes`. Otherwise not set.
//     log       (message) → void, for progress. It goes to stderr.
//     now       the run's clock in ms. `daysAgo` and `expiresDaysAgo` count back from it (0 days is
//               ten minutes ago: `atDaysAgo` in memory-bench-corpus.mjs).
//     sessions  every session of the set.
//     pages     the set's pages, without the filler. To write transcripts, `writeClaudeHome({
//               sessions, pages }, { home, repo, now, only })` needs all sessions to give a session
//               its time, and the pages to put the files they name in the repository; `home` and
//               `repo` are required, inside workDir. Excluded ones go in a second call with another
//               `repo`.
//     When create throws it has already removed what it made.
//   fetchDownloads({ log })   optional. What `--fetch` runs: download once what a run needs.
//
// The adapter object. Every method may be async, and the runner awaits each before the next. A
// method that runs a program must not block Node (no `execFileSync` in a long one): Ctrl-C has to
// reach the runner, which then calls close().
//
//   version                the tool's version, a non-empty string. Required.
//   notes                  optional strings about how the tool was run that belong with its numbers;
//                          copied into the result file.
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
//                                  0 or more: a time with the command line's cost taken off is
//                                  clamped at 0 by the adapter.
//                          others  second track only, refused on the first: for a tool that takes
//                                  the phrasings in more than one way, more { units, quotes }, one
//                                  per extra way, the same number on every call. `units`, `quotes`
//                                  and `ms` are the first way, which is the one joined call: its `ms`
//                                  is `agent.ms.p50`. Each subset keeps its best way, `expect:
//                                  absent` too. The exclusion case is judged over all ways: an
//                                  excluded token is in no answer at all.
//   findings() → string[][] | 'unsupported'
//                          what the tool's checks found, one list of texts per finding: the whole
//                          text of each page the finding names. The finding's own text only when it
//                          names no page: a message alone holds no token, and reads as not found.
//   cost() → { toolDefs, instructions, boot, defaultRead, readPage, readPageNext? }
//                          sizes in characters ("Cost per session" in the spec), `boot` for a
//                          'startup' one. A part the tool cannot do is 'unsupported', never 0; a part
//                          it simply does not add is 0.
//   dump() → string        the text of everything stored, source transcripts and models excluded.
//   shell()                optional. What `--shell` opens after the run, before close(); it returns
//                          when the person leaves it, however they leave it.
//   close()                last call, also after a failure or Ctrl-C: remove what the run made
//                          outside workDir.
//
// The runner pins itself to 2 CPUs and lowers its priority (the CLI only): an adapter whose tool
// runs elsewhere (a container) gives it the same 2 CPUs and the same low priority.
//
// 'unsupported' means the tool has no way to do it: the keys that rest on it are written
// "unsupported", never 0 and never right. A question that was not asked is not a wrong answer: a
// subset with none has no key. An error is thrown, never turned into 'unsupported': one
// 'unsupported' search makes its whole subsets unsupported, which reads as the other tool's win.
// An adapter that throws, or answers out of shape, ends the run with no result file. The result of
// a finished run is out before shell() and close(), so neither can lose it.

import { execFileSync } from 'node:child_process'
import {
  accessSync,
  existsSync,
  constants as fsConstants,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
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
         [--history by-hand] [--with <option>]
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

/** One step of a run: what stops it says which. */
async function during(step, work) {
  try {
    return await work()
  } catch (err) {
    throw new Error(`${step}: ${err.message}`, { cause: err })
  }
}

/** Drives `adapter` through the set in the spec's order and returns what `score` reads. */
async function drive(adapter, set, pages, log) {
  const history = set.sessions.filter((s) => s.history)
  const seeded = await during('seeding the history', () => adapter.seedHistory(history))
  const historyTaken = seeded !== UNSUPPORTED
  log(`seeding ${pages.length} pages`)
  await during('seeding the pages', () => adapter.seedPages(byAge(pages)))

  const boots = []
  let exclusionKept = true
  for (const session of byAge(set.sessions.filter((s) => !s.history))) {
    const played = await during(`playing session "${session.id}"`, () =>
      adapter.playSession(session)
    )
    if (played === UNSUPPORTED) {
      if (!session.excluded) {
        throw new Error(`the adapter cannot play session "${session.id}", which is not excluded`)
      }
      exclusionKept = false
    }
    const asked = set.questions.filter((q) => q.ask === 'boot' && q.gold === session.id)
    if (asked.length === 0) continue
    const source = session.end === 'compact' ? 'compact' : 'startup'
    const told = await during(`the start text after session "${session.id}"`, () =>
      adapter.boot(source)
    )
    const text = answered(told, (v) => typeof v === 'string', 'boot')
    boots.push(...asked.map((question) => ({ question, text })))
  }

  await during('the next start', () => adapter.nextStart())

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
    const ask = (question) =>
      during(`question "${question.id}", ${track} track`, () => adapter.search(...args(question)))
    if (searches.length > 0) await ask(searches[0])
    tracks[track] = []
    for (const question of searches) {
      const answer = answered(await ask(question), isAnswer, 'search')
      if (track === 'plain' && answer.others !== undefined) {
        throw new Error("the adapter's search gave `others` on the first track")
      }
      tracks[track].push({ question, answer })
    }
  }

  const findings = answered(
    await during('the findings', () => adapter.findings()),
    (v) => Array.isArray(v) && v.every(isTexts),
    'findings'
  )
  const cost = await during('the costs', () => adapter.cost())
  for (const part of COST_PARTS) answered(cost?.[part], isSize, `cost (${part})`)
  if (cost.readPageNext !== undefined) answered(cost.readPageNext, isSize, 'cost (readPageNext)')
  const dump = await during('the dump', () => adapter.dump())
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

/**
 * One place per account, whatever `TMPDIR` is, so two runs cannot pass each other. A test hands in
 * a `dir` of its own, so that it neither stops a real run nor is stopped by one.
 */
export function lockPath(dir = process.platform === 'win32' ? tmpdir() : '/tmp') {
  return path.join(dir, `harnu-memory-parity-${process.getuid?.() ?? 0}.lock`)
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
      history: { type: 'string' },
      with: { type: 'string' },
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
  if (values.history !== undefined && values.history !== 'by-hand') {
    throw new Error(`--history is by-hand or not given\n${USAGE}`)
  }
  if (values.tool === undefined && !values.fetch) throw new Error(`--tool is required\n${USAGE}`)
  return values
}

/** Whether the result can be written there, asked before anything starts. */
function checkOut(out) {
  const dir = path.dirname(path.resolve(out))
  try {
    accessSync(dir, fsConstants.W_OK)
    if (!statSync(dir).isDirectory()) throw new Error('not a folder')
  } catch {
    throw new Error(`--out: ${dir} is not a folder that can be written to`)
  }
  if (existsSync(out) && statSync(out).isDirectory()) throw new Error(`--out: ${out} is a folder`)
}

/** A holdout with no phrasings would ask its second track with the question alone. */
function checkPhrased(set, overlay) {
  const phrased = new Set(set.phrasings.map((p) => p.question))
  const bare = set.questions.filter(
    (q) => q.ask === 'search' && q.form === 'reworded' && !phrased.has(q.id)
  )
  if (bare.length === 0) return
  const names = bare.map((q) => q.id).join(', ')
  throw new Error(`overlay ${overlay}: no phrasings line for ${names}`)
}

/**
 * The commit of the checkout under test, marked when what is there is not what it names. Reports are
 * not the code: a result written among them would otherwise give the next size another commit.
 */
function commitOf(codeDir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  // Without the optional locks `git status` would rewrite that checkout's index.
  const git = (...args) =>
    execFileSync('git', ['--no-optional-locks', '-C', codeDir, ...args], {
      encoding: 'utf8',
      env
    }).trim()
  const head = git('rev-parse', 'HEAD')
  const changed = git('status', '--porcelain', '--', '.', ':(exclude)docs/reports')
  return changed ? `${head}-dirty` : head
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
 * The command. `deps` is how a test drives it: `load(tool)` gives an adapter module, and the
 * one-run lock is in the folder `lockDir`, or is the file `lockFile`.
 */
export async function main(argv, deps = {}) {
  const {
    load = loadAdapter,
    log = (message) => console.error(message),
    print = (line) => console.log(line),
    lockFile = lockPath(deps.lockDir)
  } = deps
  const options = parse(argv)
  if (options.help) return print(USAGE)
  if (options.fetch) return fetchAll(options, load, log)
  if (options.out) checkOut(options.out)

  // A run that fails says so about an older result, so it is not taken for this one's.
  let delivered = false
  const sayLeft = () => {
    if (!delivered && options.out && existsSync(options.out)) {
      log(`${options.out} was left as it was: it is from an earlier run`)
    }
  }
  try {
    await runOnce(options, { load, log, print, lockFile, sayLeft, done: () => (delivered = true) })
  } catch (err) {
    sayLeft()
    throw err
  }
}

/** Prints the numbers and writes the result file. */
function deliver(result, out, print) {
  if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`)
  print(
    `${result.tool} ${result.version} · set ${result.set} · ${result.pages} pages · ${result.commit}`
  )
  const width = Math.max(...Object.keys(result.metrics).map((key) => key.length))
  for (const [key, metric] of Object.entries(result.metrics)) {
    print(`${key.padEnd(width)}  ${shown(metric)}`)
  }
}

/** One run, from loading the set to the result in the person's hands. */
async function runOnce(options, { load, log, print, lockFile, sayLeft, done }) {
  const setDir = folderOf(options.set)
  const overlay = options.questions && folderOf(options.questions)
  const set = await loadSet(setDir, { overlay })
  if (overlay) checkPhrased(set, overlay)
  const size = Number(options.pages)
  if (!Number.isInteger(size) || size < set.pages.length) {
    throw new Error(`--pages is a whole number, at least the set's ${set.pages.length} pages`)
  }
  const codeDir = realpathSync(options.code)
  const commit = commitOf(codeDir)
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
    sayLeft()
    try {
      await close()
    } finally {
      tidy()
      process.exit(130)
    }
  }
  // SIGHUP: the terminal was closed.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.on(signal, interrupt)

  try {
    const module = await load(options.tool)
    // An option an adapter does not know would be passed over, and the result read as if it held.
    if (options.with !== undefined && !module.OPTIONS?.includes(options.with)) {
      throw new Error(`--with: ${options.tool} has no option "${options.with}"`)
    }
    const { history } = options
    const { sessions, pages: notes } = set
    const context = { workDir, codeDir, log, now: Date.now(), sessions, pages: notes, history }
    context.with = options.with
    creating = module.create(context)
    const adapter = stoppable(await creating, () => interrupted)
    if (typeof adapter.version !== 'string' || !adapter.version.trim()) {
      throw new Error('the adapter gives no version')
    }
    if (options.shell && !adapter.shell) throw new Error(`--shell: ${options.tool} has no shell`)

    const start = loadNow()
    const collected = await drive(adapter, set, pages, log)
    const result = {
      schema: 1,
      tool: options.tool,
      version: adapter.version,
      ...(adapter.notes && { notes: adapter.notes }),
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
    // Out before the shell and the close, so nothing that happens in them loses a finished run.
    deliver(result, options.out, print)
    done()
    if (options.shell) await adapter.shell()
    await close()
  } catch (err) {
    await close().catch((again) => log(`close failed too: ${again.message}`))
    throw err
  } finally {
    for (const signal of signals) process.off(signal, interrupt)
    tidy()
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
