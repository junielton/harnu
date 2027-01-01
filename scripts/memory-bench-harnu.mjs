// The Harnu adapter of the memory parity benchmark (spec
// docs/specs/2026-12-29-memory-parity-proof/spec.md, S-4; the interface is in
// memory-bench-parity.mjs).
//
// It bundles the app's own main-process modules from `codeDir` and calls them as the app does: the
// MCP tool handlers, the digest engine, the hook fold, the start injections, the importer's
// first-open pass. What the app does that no function can be called for, it imitates, and says so
// in the result's notes.
//
// A failure inside the app must not be scored as a miss. The run stops when the app says that it
// answers with less, in a field of the answer or in a log. Of what the app does not say, the run
// sees two things and stops on them: a start text that took 600 ms or more, where the app's own
// deadline cuts it short, and, after the next start, a session with no prompts in the index or
// without the digest it is due. It does not see the two waits of 150 ms inside the start text: past
// them the app reads the transcript folder instead of the session list, or leaves out the check
// marks.
//
// HOME, Electron's userData and every path the app sees are inside
// `workDir`: nothing here opens the operator's home.

import { build } from 'esbuild'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { atDaysAgo, sessionUuid, writeClaudeHome } from './memory-bench-corpus.mjs'
import { slugOfPath } from './memory-bench-core.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const RealDate = Date
const UNSUPPORTED = 'unsupported'
/** The memory tools a session is offered (spec, "Cost per session"). */
const MEMORY_TOOLS = ['memory_read', 'memory_query', 'memory_append', 'memory_promote']
/** A timer the engine arms for less than this is due before the next session starts. */
const SOON_MS = 60_000
/** Stands for the body of a page too long for one append, until it is edited in. */
const LONG_BODY = 'long body to be edited in'
/** More catch-up passes than any set needs: past it, something is wrong. */
const MAX_PASSES = 100
/** How long the MCP server gives one call. */
const CALL_LIMIT_MS = 120_000
/** How often, and how long apart, the memory checks are asked until they have looked at the code. */
const CHECK_TRIES = 20
const CHECK_PAUSE_MS = 500
/** How long a patient run waits before it asks again for an answer the app gave in part. */
const ASK_PAUSE_MS = 250
/** After how many asks in a row a patient run says what it is still waiting for, and again. */
const SAY_EVERY_ASKS = 40
/**
 * The app's own deadline for reading transcripts into a start text: `READ_UNTIL_MS` in
 * src/main/handoff-unended.ts and `PENDING_UNTIL_MS` in handoff-injection.ts, neither exported.
 * Past it the app answers with less and says nothing.
 */
const START_TEXT_LIMIT_MS = 600
/**
 * The app trusts what it kept of a page only when the file is older than its clock by more than
 * `RACY_MS` (2 s) in src/main/mcp/memory-page-cache.ts, not exported. A margin goes on top.
 */
const SETTLED_MS = 2500
/** What the adapter is asked for, as far as a failure of the app can change it. */
const STEPS = [
  'seedHistory',
  'seedPages',
  'playSession',
  'boot',
  'nextStart',
  'search',
  'findings',
  'cost',
  'dump'
]

/** `work`, or an error saying `late` when it has not ended in `ms`. */
async function inTime(work, ms, late) {
  let timer
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(late)), ms)))
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Whether the text of a `memory_read` page holds a character of the page's body. */
const holdsBody = (content) => content.replace(/^---\n[\s\S]*?\n---\n/, '').trim() !== ''

/** The app's modules, from `codeDir`. */
const MODULES = [
  'app-locale',
  'claude-reader',
  'detect/task-state-hub',
  'fleet-model',
  'handoff-injection',
  'memory-checks',
  'memory-digest',
  'memory-handoff',
  'pr-stack',
  'session-digests',
  'session-records',
  'mcp/digest-core',
  'mcp/digest-engine',
  'mcp/digest-import',
  'mcp/digest-io',
  'mcp/digest-state',
  'mcp/memory-core',
  'mcp/memory-entries',
  'mcp/memory-global-store',
  'mcp/memory-store',
  'mcp/prompt-index',
  'mcp/tool-handlers'
]

// ---- the sandbox -------------------------------------------------------------------------------

/** `dir` with its links resolved, as far as it exists. */
function realOf(dir) {
  const abs = path.resolve(dir)
  if (existsSync(abs)) return realpathSync(abs)
  const parent = path.dirname(abs)
  return parent === abs ? abs : path.join(realOf(parent), path.basename(abs))
}

const holds = (dir, file) => file === dir || file.startsWith(dir + path.sep)

/** Refuses a work folder that is, holds, or lies in the own folders of the account's real home. */
function awayFromRealHome(workDir, realHome) {
  const work = realOf(workDir)
  const home = realOf(realHome)
  const own = ['.claude', '.harnu'].map((name) => path.join(home, name))
  if (holds(work, home) || own.some((dir) => holds(dir, work))) {
    throw new Error(`refusing to run in ${workDir}: it would touch the real home`)
  }
  return work
}

/** Points every variable a module could find the account by into `home`; returns the way back. */
function isolate(home) {
  const before = { ...process.env }
  for (const name of Object.keys(process.env)) {
    if (/^(GIT_|CLAUDE|HARNU_|CAPY_|XDG_|ANTHROPIC)/.test(name)) delete process.env[name]
  }
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  return () => {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name]
    Object.assign(process.env, before)
  }
}

/** A clock the app reads: it goes on from wherever the run sets it. */
function makeClock(at) {
  let base = at
  let since = RealDate.now()
  const now = () => base + RealDate.now() - since
  class AppDate extends RealDate {
    constructor(...args) {
      super(...(args.length > 0 ? args : [now()]))
    }
    static now() {
      return now()
    }
    static [Symbol.hasInstance](value) {
      return value instanceof RealDate
    }
  }
  return {
    now,
    Date: AppDate,
    set(to) {
      base = to
      since = RealDate.now()
    }
  }
}

const nothing = () => undefined

const fakeElectron = (workDir, version) => ({
  app: {
    getPath: (name) => path.join(workDir, name),
    getVersion: () => version,
    getLocale: () => 'en-US',
    isPackaged: false,
    on: nothing,
    once: nothing
  },
  ipcMain: { handle: nothing, on: nothing, removeHandler: nothing },
  BrowserWindow: class {
    static getAllWindows() {
      return []
    }
  }
})

/** Bundles the app's modules for plain Node and loads them, under `bench`. */
async function loadApp(codeDir, outfile, bench) {
  const outsideTheApp = {
    name: 'outside-the-app',
    setup(b) {
      b.onResolve({ filter: /\?raw$/ }, (a) => ({
        path: path.resolve(a.resolveDir, a.path.slice(0, -'?raw'.length)),
        namespace: 'raw'
      }))
      b.onLoad({ filter: /.*/, namespace: 'raw' }, async (a) => ({
        contents: await readFile(a.path, 'utf8'),
        loader: 'text'
      }))
      b.onResolve({ filter: /^electron$|^node-pty$|\?asset$|\.node$/ }, (a) => ({
        path: a.path,
        namespace: 'stub'
      }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
        contents: `module.exports = ${a.path === 'electron' ? '__bench.electron' : '{}'}`,
        loader: 'js'
      }))
    }
  }
  const main = path.join(codeDir, 'src/main')
  const present = MODULES.filter((m) => existsSync(path.join(main, `${m}.ts`)))
  await build({
    stdin: {
      contents: [
        ...present.map((m) => `export * from './src/main/${m}'`),
        "export { toJSONSchema } from 'zod'"
      ].join('\n'),
      resolveDir: codeDir,
      loader: 'ts'
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    nodePaths: [path.join(ROOT, 'node_modules')],
    define: { 'import.meta.env': '{}' },
    banner: {
      js: [
        "import { createRequire as __createRequire } from 'node:module'",
        'const require = __createRequire(import.meta.url)',
        'const __bench = globalThis.__harnuBench',
        'const Date = __bench.Date',
        'const console = __bench.console'
      ].join('\n')
    },
    plugins: [outsideTheApp]
  })
  globalThis.__harnuBench = bench
  try {
    return await import(/* @vite-ignore */ pathToFileURL(outfile).href)
  } finally {
    delete globalThis.__harnuBench
  }
}

// ---- what an answer holds ----------------------------------------------------------------------

/** The quotes of a `memory_query` answer: prompts and commands in turn, a prompt first. */
export function quotesOf({ prompts = [], commands = [] }) {
  const of = (...parts) => parts.filter(Boolean).join('\n')
  const quotes = []
  for (let i = 0; i < Math.max(prompts.length, commands.length); i++) {
    if (prompts[i]) quotes.push(of(prompts[i].text, prompts[i].reply))
    if (commands[i]) quotes.push(of(commands[i].command, commands[i].output))
  }
  return quotes
}

/** The sessions the prompt index holds at least one prompt of. */
async function indexedSessions(dir) {
  const found = new Set()
  for (const name of await readdir(dir).catch(() => [])) {
    if (!name.endsWith('.kept.jsonl')) continue
    for (const line of (await readFile(path.join(dir, name), 'utf8')).split('\n')) {
      const record = line ? JSON.parse(line) : {}
      if (record.prompts?.length) found.add(record.sessionId)
    }
  }
  return found
}

/** Every file below `dir`, but for git's own and the source transcripts. */
async function filesBelow(dir, skip) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const found = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.name === '.git' || full === skip) continue
    if (entry.isDirectory()) found.push(...(await filesBelow(full, skip)))
    else if (entry.isFile()) found.push(full)
  }
  return found
}

// ---- the adapter -------------------------------------------------------------------------------

/**
 * `deps` is how a test plants a failure: `app(modules)` gives back the app's modules, `engine(deps)`
 * and `index(deps)` what the digest engine and the prompt index are built with.
 */
export async function create(context, deps = {}) {
  const { codeDir, log, now, sessions, pages = [] } = context
  const { realHome = userInfo().homedir } = deps
  const workDir = awayFromRealHome(context.workDir, realHome)
  const at = (name) => path.join(workDir, name)
  const [home, userData, repo, other] = ['home', 'userData', 'repo', 'excluded-repo'].map(at)
  const version = JSON.parse(readFileSync(path.join(codeDir, 'package.json'), 'utf8')).version

  const restore = isolate(home)
  try {
    if (realOf(homedir()) === realOf(realHome)) throw new Error('refusing to run in the real home')
    // The CLI makes this folder: without it, the app cannot tell which sessions still run.
    await mkdir(path.join(home, '.claude', 'sessions'), { recursive: true })
    await mkdir(userData, { recursive: true })
    const clock = makeClock(now)
    /** What the app said went wrong. Every warning and error of its own is a failure. */
    const failures = []
    const failed = (...parts) => {
      const said = parts.join(' ')
      failures.push(said)
      log(`harnu: ${said}`)
    }
    const loaded = await loadApp(codeDir, at('app/app.mjs'), {
      Date: clock.Date,
      console: { log: nothing, info: nothing, debug: nothing, warn: failed, error: failed },
      electron: fakeElectron(workDir, version)
    })
    const app = deps.app?.({ ...loaded }) ?? loaded
    // Each folder is a git repository of its own before anything is written to it.
    for (const folder of [repo, other]) {
      writeClaudeHome({ sessions, pages }, { home, repo: folder, now, only: [] })
    }
    await app.configureSessionRecords?.(userData)
    return harnu({
      app,
      clock,
      context,
      codeDir,
      version,
      home,
      userData,
      repo,
      other,
      restore,
      failures,
      failed,
      deps
    })
  } catch (err) {
    restore()
    throw err
  }
}

function harnu(made) {
  const { app, clock, context, codeDir, version, home, userData, repo, other, restore } = made
  const { failures, failed, deps } = made
  const { callLimitMs = CALL_LIMIT_MS, checkPauseMs = CHECK_PAUSE_MS } = deps
  const { stopwatch = () => performance.now() } = deps
  // A run that only counts answers (the floor test) asks again where the app answered in part,
  // however long it takes. A run whose times are read refuses such an answer.
  const { patient = false, askPauseMs = ASK_PAUSE_MS } = deps
  /** Before asking again: the pause and, every so often, what the run is waiting for. */
  async function again(asked, what) {
    if (asked % SAY_EVERY_ASKS === 0) log(`harnu: still waiting after ${asked} asks: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, askPauseMs))
  }
  const { log, now, sessions, pages = [] } = context
  const ctx = { folder: repo, folders: [], denyFolders: [] }
  const tools = new Map(app.WIRED_TOOLS.map((tool) => [tool.name, tool]))
  const schemaOf = (tool) => app.toJSONSchema(tool.inputSchema, { io: 'input' })
  const takes = (tool, field) => field in (schemaOf(tools.get(tool)).properties ?? {})

  /** One MCP call, as an agent's: the text of the answer. */
  async function call(name, args) {
    const tool = tools.get(name)
    // As the MCP server does before a handler: defaults applied, undeclared fields dropped.
    const answer = await inTime(
      tool.handler(tool.inputSchema.parse(args), ctx),
      callLimitMs,
      `${name} gave no answer in ${callLimitMs / 1000} s`
    )
    const text = answer.content[0].text
    if (answer.isError) throw new Error(`${name}: ${text}`)
    return text
  }

  // ---- what app.memory-digest.ts and memory-import-ipc.ts wire, neither of which can be called

  /** The work started and not yet awaited, and the timers the engine holds. */
  let running = []
  let timers = []
  let saved
  let engine
  let index

  const listed = async () => app.importSessions(await app.getFleetFolders())

  async function resolveSession(sessionId) {
    for (const folder of await app.scanFolders()) {
      for (const s of folder.sessions) {
        if (s.sessionId !== sessionId) continue
        if (!s.fullPath || !s.projectPath) return null
        return {
          transcriptPath: s.fullPath,
          folder: s.projectPath,
          ...(s.gitBranch ? { branch: s.gitBranch } : {}),
          ...(s.created ? { created: s.created } : {}),
          ...(s.summary ? { summary: s.summary } : {}),
          ...(s.whatsHappening ? { whatsHappening: s.whatsHappening } : {}),
          ...(s.firstPrompt ? { firstPrompt: s.firstPrompt } : {})
        }
      }
    }
    return null
  }

  /** What one start of the app holds. */
  function start() {
    const engineDeps = {
      resolveSession,
      readFacts: app.readTranscriptFacts,
      readTruth: app.readTranscriptTruth,
      gatherGit: app.gatherGitEvidence,
      writeDigest: app.writeDigest,
      captureRefusal: app.digestRefusal,
      writeHandoff: app.createHandoffWriter({
        now: clock.now,
        locale: app.appLocale,
        prs: app.lastPrsOf,
        log: nothing,
        folderOfSession: async (id) => (await resolveSession(id))?.folder
      }),
      keptLocal: app.keepsLocal && ((session) => app.keepsLocal(home, session)),
      memoryCheckout: app.memoryCheckout,
      folderExists: app.folderExists,
      subagentTranscripts: async (id) => {
        const session = await resolveSession(id)
        return session ? app.listSubagentTranscripts(session.transcriptPath, id) : []
      },
      commitFileStats: app.commitFileStats,
      saveState: (state) => (saved = structuredClone(state)),
      hasDigest: app.hasDigest,
      heldBrief: app.heldBrief,
      notify: (folder, reason) => failed(`digest failed in ${folder}: ${reason}`),
      now: clock.now,
      setTimer: (fire, ms) => {
        const timer = { fire, ms }
        timers.push(timer)
        return timer
      },
      clearTimer: (timer) => (timers = timers.filter((t) => t !== timer))
    }
    engine = app.createDigestEngine(deps.engine?.(engineDeps) ?? engineDeps, { state: saved })
    const indexDeps = {
      dir: () => path.join(userData, 'prompt-index'),
      sessions: async () => (await listed()).filter((s) => !s.sidechain),
      refusal: app.digestRefusal,
      switchStamp: app.sessionDigestsStamp
    }
    index = app.createPromptIndex(deps.index?.(indexDeps) ?? indexDeps)
    app.setPromptIndex(index)
  }

  /** Waits for what was started, and fires the engine's short timers. */
  async function settle() {
    for (;;) {
      const due = timers.filter((t) => t.ms < SOON_MS)
      timers = timers.filter((t) => t.ms >= SOON_MS)
      running.push(...due.map((t) => t.fire()))
      if (running.length === 0) break
      const waiting = running
      running = []
      await Promise.all(waiting)
    }
    await index.settled()
    await app.sessionRecordsSettled?.()
  }

  app.addTaskEventObserver((ev) => {
    running.push(engine.onTaskEdge(ev))
    const trigger = app.digestTriggerFor({ event: ev.event, taskState: ev.taskState })
    if (trigger === 'none' || trigger === 'cancel-idle') return
    running.push(
      listed().then((all) => {
        const session = all.find((s) => s.sessionId === ev.sessionId)
        return session && index.refreshFolder(session.folder)
      })
    )
  })
  start()

  /** The importer's first-open pass, which the app runs by itself a few seconds after it starts. */
  async function firstOpen() {
    if (!app.importFirstOpen) return
    await app.importFirstOpen({
      sessions: async () => app.importSessions(await app.scanFolders()),
      liveIds: async () => new Set(),
      setting: app.sessionDigestSetting,
      importSession: (args) => engine.importSession(args),
      indexImported: app.indexImported,
      home,
      now: clock.now,
      turn: () => Promise.resolve(),
      leftOut: async () => false,
      stopped: () => false,
      notify: async () => true
    })
    await settle()
  }

  // ---- the clock at a start -------------------------------------------------------------------------

  /**
   * Waits until every file of the memories is older than the cache's margin, and puts the app's
   * clock at the real time, which is after them: what a real start finds, where the pages were
   * written before the app started. With the clock behind the files, the app would rightly trust
   * none of them and read the whole memory again on every search.
   */
  async function afterEveryFile() {
    const { memoryDir } = await memory()
    const dirs = [memoryDir, app.globalRoot?.()].filter(Boolean)
    const files = (await Promise.all(dirs.map((dir) => filesBelow(dir)))).flat()
    let newest = 0
    for (const file of files) newest = Math.max(newest, (await stat(file)).ctimeMs)
    for (let left; (left = newest + SETTLED_MS - RealDate.now()) > 0;) {
      await new Promise((resolve) => setTimeout(resolve, left))
    }
    clock.set(RealDate.now())
  }

  // ---- what a silent failure leaves out ------------------------------------------------------------

  /** The sessions written for the memory's own repository, by the id the app knows them under. */
  const wrote = new Map()
  const has = (session, type) => session.events.some((e) => e.type === type)

  /** An answered session gets a digest; a crashed one only while the next start still reads it. */
  const digestDue = (session) =>
    has(session, 'assistant') &&
    (session.end !== 'crash' || session.daysAgo * 86_400_000 < (app.CATCH_UP_MAX_AGE_MS ?? 0))

  /** Stops the run when the next start left a session out: nothing else says so. */
  async function nothingLeftOut() {
    const indexed = await indexedSessions(path.join(userData, 'prompt-index'))
    const stop = (what, session) => {
      throw new Error(
        `${what} session "${session.id}" after the next start: the app left it out and said ` +
          'nothing, so nothing here counts as a miss. Run it again on a quiet machine.'
      )
    }
    for (const [sessionId, { session, played }] of wrote) {
      if (has(session, 'user') && !indexed.has(sessionId))
        stop('no prompts in the index for', session)
      if (played && digestDue(session) && !(await app.hasDigest(repo, sessionId))) {
        stop('no digest of', session)
      }
    }
  }

  // ---- the run -----------------------------------------------------------------------------------

  /** Writes a session's transcript and commits, and lets the fleet list see it. */
  async function writeTranscript(folder, ids) {
    const written = writeClaudeHome({ sessions, pages }, { home, repo: folder, now, only: ids })
    await app.requestFullRescan()
    return written.sessions
  }

  async function hook(event, session, extra = {}) {
    app.ingest(
      {
        source: 'hook',
        sessionId: session.sessionId,
        event,
        matcher: '',
        ts: clock.now(),
        payload: { transcriptPath: session.transcript, cwd: session.cwd, ...extra }
      },
      () => null
    )
    await settle()
  }

  /** The entry id and the page each set page was written to. */
  const written = new Map()
  const pageOfEntry = new Map()
  let biggest

  const memory = () => app.resolveMemoryLocation(repo)

  async function readPage(memoryDir, page) {
    const read = page.startsWith('global/')
      ? await app.readGlobalPage(app.globalRoot(), page)
      : await app.readMemoryPage(memoryDir, page)
    if (!read.ok) throw new Error(`${page}: ${read.detail}`)
    return read.content
  }

  let boots = 0
  let lastProject
  const adapter = {
    version,
    notes: notes(),
    app,
    repo,
    /** The app's own clock. */
    now: () => clock.now(),
    /** The hook body of the last start asked. */
    lastStart: undefined,

    async seedHistory(history) {
      // The app's first start comes before the first session that is played.
      const oldest = Math.max(0, ...sessions.filter((s) => !s.history).map((s) => s.daysAgo))
      clock.set(atDaysAgo(oldest, now) - 60 * 60_000)
      if (history.length > 0) {
        const made = await writeTranscript(
          repo,
          history.map((s) => s.id)
        )
        for (const { id, sessionId } of made) {
          wrote.set(sessionId, { session: history.find((s) => s.id === id), played: false })
        }
      }
      await firstOpen()
    },

    async seedPages(pages) {
      const { memoryDir, branch } = await memory()
      const has = (field) => takes('memory_append', field)
      let longest = -1
      let count = 0
      for (const page of pages) {
        const created = atDaysAgo(page.daysAgo, now)
        const older = (id) => written.get(id)
        // Only a checkout with `expires` has `localDate`; elsewhere the date is a plain line.
        const day = (ms) => app.localDate?.(ms) ?? new RealDate(ms).toISOString().slice(0, 10)
        const fields = {}
        const lines = []
        if (page.supersedes) {
          if (has('supersedes')) fields.supersedes = older(page.supersedes).entryId
          else lines.push(`This replaces ${older(page.supersedes).page}.`)
        }
        if (page.contradicts) {
          if (has('contradicts')) fields.contradicts = older(page.contradicts).entryId
          else lines.push(`This contradicts ${older(page.contradicts).page}.`)
        }
        if (page.files) {
          if (has('watches')) fields.watches = page.files
          else lines.push(`About ${page.files.join(', ')}.`)
        }
        if (page.expiresDaysAgo !== undefined) {
          const expires = day(atDaysAgo(page.expiresDaysAgo, now))
          if (has('expires')) fields.expires = expires
          else lines.push(`Valid until ${expires}.`)
        }
        const body = [page.body, ...lines].join('\n')
        const long = body.length > app.MEMORY_ENTRY_MAX_CHARS
        const result = await app.appendMemoryEntry({
          memoryDir,
          page: `pages/${page.kind}-${page.id}`,
          entry: long ? LONG_BODY : body,
          title: page.title,
          // A typed page needs evidence; this cites a page that does not exist, so links nothing.
          evidence: ['[[sessions/1970-01-01-00000000]]'],
          author: 'agent',
          ...(branch ? { branch } : {}),
          ...fields,
          linkIndex: 'later',
          now: created
        })
        if (!result.ok) throw new Error(`page ${page.id}: ${result.error}: ${result.detail}`)
        // One `memory_append` cannot carry it: the body goes in as a hand edit of the page would.
        if (long) {
          const file = path.join(memoryDir, `${result.page}.md`)
          const [head, tail] = (await readFile(file, 'utf8')).split(LONG_BODY)
          await writeFile(file, `${head}${body}${tail}`)
          adapter.notes.push(
            `page "${page.id}" is longer than harnu's memory_append takes: its body was put in ` +
              'by editing the page'
          )
        }
        written.set(page.id, result)
        pageOfEntry.set(result.entryId, result.page)
        if (page.body.length > longest) {
          longest = page.body.length
          biggest = result.page
        }
        if (++count % 500 === 0) log(`harnu: ${count} of ${pages.length} pages`)
      }
      await app.refreshLinkIndex(memoryDir, clock.now())
    },

    async playSession(session) {
      if (session.excluded && !app.setSessionDigests) return UNSUPPORTED
      const cwd = session.excluded ? other : repo
      if (session.excluded) await app.setSessionDigests(other, false, clock.now())
      const [made] = await writeTranscript(cwd, [session.id])
      if (!session.excluded) wrote.set(made.sessionId, { session, played: true })
      const run = { ...made, cwd }
      lastProject = path.join(home, '.claude', 'projects', slugOfPath(repo))
      const said = (type) => session.events.findLast((e) => e.type === type)?.text

      clock.set(new RealDate(made.startedAt).getTime())
      await app.noteSessionStarted?.(made.sessionId, 'yours')
      await hook('SessionStart', run)
      clock.set(new RealDate(made.endedAt).getTime())
      await hook('UserPromptSubmit', run, { prompt: said('user') })
      // A crashed session ends in the middle of its turn: no other hook ever comes.
      if (session.end !== 'crash') {
        await hook('Stop', run, { lastAssistantMessage: said('assistant') })
        if (session.end === 'compact') {
          await hook('PreCompact', run)
        } else {
          await hook('SessionEnd', run)
          await app.noteSessionEnded?.(made.sessionId)
        }
      }
      await settle()
      adapter.played = { ...run, id: session.id }
    },

    async boot(source) {
      if (!app.createSessionStartInjection) return UNSUPPORTED
      // A compaction goes on in the same session; a startup is a session nobody has seen.
      const fresh = sessionUuid(`boot:${++boots}`)
      const session =
        source === 'compact'
          ? adapter.played
          : { sessionId: fresh, transcript: path.join(lastProject, `${fresh}.jsonl`) }
      const body = {
        source,
        cwd: repo,
        session_id: session.sessionId,
        transcript_path: session.transcript
      }
      adapter.lastStart = body
      let handoff
      let recap
      for (let asked = 1; ; asked++) {
        const before = stopwatch()
        handoff = await app.createSessionStartInjection()(body, {})
        recap = app.createRecapInjection ? await app.createRecapInjection()(body, {}) : ''
        const took = stopwatch() - before
        if (took < START_TEXT_LIMIT_MS) break
        if (!patient) {
          throw new Error(
            `the start text after session "${adapter.played?.id}" took ${Math.round(took)} ms: ` +
              `from ${START_TEXT_LIMIT_MS} ms on the app answers with less and says nothing, so ` +
              'it is not scored. Run it again on a quiet machine.'
          )
        }
        // Not delivered, so the app records nothing and answers the same start again.
        await again(
          asked,
          `the start text after session "${adapter.played?.id}" in under ` +
            `${START_TEXT_LIMIT_MS} ms (the last took ${Math.round(took)} ms)`
        )
      }
      handoff?.delivered()
      return [handoff?.context, recap].filter(Boolean).join('\n\n')
    },

    async nextStart() {
      await afterEveryFile()
      engine.close()
      index.close()
      await index.settled()
      timers = []
      start()
      await firstOpen()
      const candidates = async () =>
        (await app.scanFolders()).flatMap((folder) =>
          folder.sessions
            .filter((s) => s.fullPath && s.projectPath && Number.isFinite(s.fileMtime))
            .map((s) => ({
              sessionId: s.sessionId,
              folder: s.projectPath,
              transcriptPath: s.fullPath,
              mtimeMs: s.fileMtime
            }))
        )
      for (let pass = 0; ; pass++) {
        if (pass === MAX_PASSES) {
          throw new Error(`the catch-up still wrote after ${MAX_PASSES} passes`)
        }
        const done = await engine.catchUp(await candidates())
        await settle()
        if (done.length === 0) break
      }
      await index.refresh()
      await settle()
      // The catch-up wrote pages of its own: the first search comes after them too.
      await afterEveryFile()
      // A failure the app said is reported as that failure, by the check every step ends with.
      if (failures.length === 0) await nothingLeftOut()
    },

    async search(text, also) {
      const args = { folder: repo, query: text, ...(also ? { also } : {}) }
      const ask = async () => {
        const before = performance.now()
        const answered = await call('memory_query', args)
        const ms = performance.now() - before
        return { answer: JSON.parse(answered), ms }
      }
      let { answer, ms } = await ask()
      // The app says which answers are in part; what it left out it goes on reading.
      const inPart = () => answer.promptIndex !== undefined || answer.graph === 'unavailable'
      for (let asked = 1; patient && inPart(); asked++) {
        await again(
          asked,
          `a whole answer to "${text}" (promptIndex ${answer.promptIndex ?? 'whole'}, ` +
            `graph ${answer.graph})`
        )
        ;({ answer, ms } = await ask())
      }
      // The app answers with less and says it here: scored, that would be a miss.
      if (answer.promptIndex !== undefined) {
        throw new Error(
          `the search answered with promptIndex "${answer.promptIndex}": past prompts and ` +
            'commands are missing from it, so it is not scored'
        )
      }
      if (answer.graph === 'unavailable') {
        throw new Error(
          'the link index was cut at its time limit (graph "unavailable"): this is a failed run, ' +
            'not a fast search. Repeat it on a quiet machine.'
        )
      }
      const { memoryDir } = await memory()
      const units = []
      for (const found of answer.pages) units.push(await readPage(memoryDir, found.page))
      // A rebuild the search asked for ends before the next one is timed.
      await index.settled()
      return { units, quotes: quotesOf(answer), ms }
    },

    async findings() {
      if (!app.checkMemory) return UNSUPPORTED
      const { memoryDir, checkout } = await memory()
      let checked = await app.checkMemory(memoryDir, checkout, clock.now())
      // The code checks ask git and do not wait for it: ask again until they have looked.
      // A checkout without the field has nothing to wait for.
      const tries = patient ? Infinity : CHECK_TRIES
      for (let i = 0; i < tries && checked.codeChecked === false; i++) {
        if (patient && i > 0 && i % SAY_EVERY_ASKS === 0) {
          log(`harnu: still waiting after ${i} asks: the memory checks to have looked at the code`)
        }
        await new Promise((resolve) => setTimeout(resolve, checkPauseMs))
        checked = await app.checkMemory(memoryDir, checkout, clock.now())
      }
      if (checked.codeChecked === false) {
        throw new Error(
          `the memory checks never looked at the code (codeChecked false after ${CHECK_TRIES} tries)`
        )
      }
      const found = []
      for (const flag of checked.flags) {
        const named = [flag.page, pageOfEntry.get(flag.other)].filter(Boolean)
        const texts = []
        for (const page of new Set(named)) texts.push(await readPage(memoryDir, page))
        found.push(texts)
      }
      return found
    },

    async cost() {
      const definitions = MEMORY_TOOLS.filter((name) => tools.has(name)).map((name) => ({
        name,
        description: tools.get(name).description,
        inputSchema: schemaOf(tools.get(name))
      }))
      const doc = readFileSync(path.join(codeDir, 'docs/harnu-features.md'), 'utf8')
      const from = doc.indexOf('**Project memory (when enabled).**')
      const to = doc.indexOf('**Offer a Markdown report', from)
      if (from < 0 || to < 0) throw new Error('docs/harnu-features.md has no memory section')
      const boot = await adapter.boot('startup')
      // What an agent reads to reach the text: the default window of the biggest page and, when
      // that stops before the first character of its body, the window it points to.
      const first = await call('memory_read', { folder: repo, page: biggest })
      const { content, nextLine, nextColumn } = JSON.parse(first)
      let next
      if (content !== undefined && !holdsBody(content) && nextLine) {
        const where = { from_line: nextLine, ...(nextColumn ? { column: nextColumn } : {}) }
        next = await call('memory_read', { folder: repo, page: biggest, ...where })
        if (!holdsBody(JSON.parse(next).content)) {
          throw new Error(`the window after the default read of ${biggest} brought no body either`)
        }
      }
      return {
        toolDefs: JSON.stringify(definitions).length,
        instructions: doc.slice(from, to).length,
        boot: boot === UNSUPPORTED ? boot : boot.length,
        defaultRead: (await call('memory_read', { folder: repo })).length,
        readPage: first.length,
        ...(next ? { readPageNext: next.length } : {})
      }
    },

    async dump() {
      await settle()
      const roots = [path.join(repo, '.harnu'), path.join(other, '.harnu'), home, userData]
      const skip = path.join(home, '.claude', 'projects')
      const texts = []
      for (const root of roots) {
        for (const file of (await filesBelow(root, skip)).sort()) {
          texts.push(await readFile(file, 'utf8'))
        }
      }
      return texts.join('\n')
    },

    async close() {
      try {
        engine.close()
        index.close()
        app.setPromptIndex(null)
        await index.settled()
        await app.sessionRecordsSettled?.()
      } finally {
        restore()
      }
    }
  }
  for (const name of STEPS) {
    const step = adapter[name]
    adapter[name] = async (...args) => {
      const out = await step(...args)
      if (failures.length > 0) {
        const said = failures.join('; ')
        throw new Error(`the app failed, so nothing here counts as a miss: ${said}`)
      }
      return out
    }
  }
  return adapter

  /** What a reader of the result must know about how it was made. */
  function notes() {
    const said = [
      "harnu's own modules run outside Electron: the adapter replays the hook events and session " +
        "records, fires the engine's short timers, and sets the app's clock to each session's times",
      'the digest engine and the first-open pass are wired as memory-digest.ts and ' +
        'memory-import-ipc.ts wire them; the fleet list is read again after each transcript',
      "the start text is the handoff answer and the recap answer joined; the app's two hooks " +
        'deliver them separately',
      "harnu's typed pages need evidence: each cites a page that does not exist"
    ]
    if (!app.checkMemory) said.push('this checkout has no memory checks')
    else if (!app.flagsForRead) {
      said.push(
        "nothing in this checkout shows harnu's memory checks to anyone: this run credits " +
          'harnu with them'
      )
    }
    if (!takes('memory_query', 'also')) said.push('memory_query takes no `also` in this checkout')
    if (!app.importFirstOpen) said.push('this checkout imports no history by itself')
    return said
  }
}
