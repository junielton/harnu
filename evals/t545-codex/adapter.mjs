// T545 F5, task 2.6: Harnu's own Codex adapter and server port, run against the installed Codex.
// The other files here play Harnu; this one bundles `src/main/providers/codex/adapter.ts` and
// `src/main/server-port.ts` and drives them as the app does: two sessions started together, a turn with
// an approval answered in the terminal, close, park, resume with history, a server that dies, and no
// process left. HOME and CODEX_HOME are under $SPIKE_DIR and the model is mock-llm.mjs.
// Writes <RESULTS_DIR>/<date>-adapter.json. Run it with SCENARIOS=adapter.mjs ./run.sh.
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { connect as netConnect } from 'node:net'
import { EventEmitter } from 'node:events'
import { build } from 'esbuild'
import WebSocket from 'ws'
import * as L from './lib.mjs'

const pexec = promisify(execFile)
const SRC = path.join(L.HERE, '../../src/main')
const d = await L.makeHome('live')
const userData = path.join(d.root, 'ud')
const checks = {}
const facts = {}
const check = (name, pass, detail) => {
  checks[name] = { pass, ...(detail !== undefined ? { detail } : {}) }
  console.log(`${pass ? 'PASS' : 'FAIL'} — ${name}${pass ? '' : ` — ${JSON.stringify(detail)}`}`)
}

/** Harnu's code as one file, with `electron` replaced by the two calls the adapter makes. */
async function harnu() {
  const outfile = path.join(d.root, 'harnu.mjs')
  await build({
    stdin: {
      contents: `
        export { createCodexAdapter } from './providers/codex/adapter'
        export { createServerPort, realServerPortDeps } from './server-port'
        export { createTelemetryStore } from './telemetry-store'`,
      resolveDir: SRC,
      loader: 'ts'
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'error',
    banner: {
      js: `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);`
    },
    plugins: [
      {
        name: 'electron-stub',
        setup(b) {
          b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `module.exports = { app: { getPath: () => ${JSON.stringify(userData)}, getVersion: () => '0.0.0-eval', isPackaged: false }, ipcMain: { handle() {}, on() {} }, BrowserWindow: class {} }`,
            loader: 'js'
          }))
        }
      }
    ]
  })
  return import(pathToFileURL(outfile).href)
}

/** Harnu's connection, with a cable to pull: while `line.cut`, open ones are gone and none opens. */
const line = { cut: false, open: new Set() }
function openSocket(socketPath) {
  if (line.cut) {
    const dead = new EventEmitter()
    setImmediate(() => {
      dead.emit('error', new Error('connect ECONNREFUSED'))
      dead.emit('close')
    })
    return Object.assign(dead, { send: () => undefined, close: () => undefined })
  }
  const ws = new WebSocket('ws://localhost/', { createConnection: () => netConnect(socketPath) })
  line.open.add(ws)
  ws.on('close', () => line.open.delete(ws))
  return {
    on: (event, fn) => ws.on(event, event === 'message' ? (data) => fn(data.toString('utf8')) : fn),
    send: (text) => ws.send(text),
    close: () => ws.close()
  }
}
function cut() {
  line.cut = true
  for (const ws of line.open) ws.terminate()
}

/** Every process of ours: this one's descendants, and the groups the servers led. */
async function processesOf(pids) {
  const { stdout } = await pexec('ps', ['-axo', 'pid=,pgid=,command='])
  return stdout
    .trim()
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m && (pids.has(+m[2]) || m[3].includes(d.root)))
    .filter((m) => !/ps -axo|tmux/.test(m[3]))
    .map((m) => ({ pid: +m[1], pgid: +m[2], command: m[3].slice(0, 90) }))
}

const until = async (what, fn, timeoutMs = 20_000) => {
  const end = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await L.sleep(50)
  }
}

const events = []
let port
let adapter
try {
  const env = L.codexEnv(d)
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]
  Object.assign(process.env, env)
  await fs.mkdir(userData, { recursive: true })

  const h = await harnu()
  port = h.createServerPort(h.realServerPortDeps())
  const store = h.createTelemetryStore({
    now: Date.now,
    captureFleet: () => {},
    cachePath: () => null,
    send: () => {}
  })
  adapter = h.createCodexAdapter({
    log: () => {},
    openSocket,
    reconnectDelaysMs: Array(200).fill(100)
  })
  await adapter.start({
    dataDir: userData,
    servers: port,
    log: {
      info: () => undefined,
      warn: (m) => console.log('  warn', m),
      error: (m) => console.log('  error', m)
    },
    emit(e) {
      events.push({ t: Date.now(), ...e })
      store.ingestAdapter(e.ref.harnuSessionId, e)
    }
  })
  const of = (row) => events.filter((e) => e.ref.harnuSessionId === row)
  const states = (row) => of(row).flatMap((e) => (e.type === 'state.changed' ? [e.state] : []))
  const ends = (row) => of(row).filter((e) => e.type === 'turn.completed')
  const footer = (row) => store.getTelemetryPayload().perSession.find((t) => t.sessionId === row)
  const pids = new Set()
  const note = () => port.servers().forEach((s) => pids.add(s.pid))
  const open = async (row, req, nativeId) => {
    const t0 = Date.now()
    const full = { harnuSessionId: row, cwd: d.proj, posture: 'ask', ...req }
    const r = await (nativeId ? adapter.resume({ ...full, nativeId }) : adapter.launch(full))
    note()
    return { ...r, ms: Date.now() - t0 }
  }

  // ── Two sessions started together ─────────────────────────────────────────────────────────────
  const [a, b] = await Promise.all([
    open('row-a', { prompt: 'ESC touch a.txt', effort: 'high' }),
    open('row-b', { prompt: '-b says hello' })
  ])
  facts.launchMs = [a.ms, b.ms]
  check('two launches at once get two threads', a.nativeId !== b.nativeId, [a.nativeId, b.nativeId])
  const bound = (row) => of(row).filter((e) => e.type === 'identity.bound')
  check(
    'each row is bound once, to its own answer',
    bound('row-a').length === 1 &&
      bound('row-a')[0].nativeId === a.nativeId &&
      bound('row-b').length === 1 &&
      bound('row-b')[0].nativeId === b.nativeId
  )
  check('each has a server of its own', port.servers().length === 2, port.servers())
  const dirMode = (await fs.stat(path.join(userData, 'codex'))).mode & 0o777
  check('only the operator can reach the sockets', dirMode === 0o700, dirMode.toString(8))

  // ── A turn, its approval answered in the terminal ──────────────────────────────────────────────
  await Promise.all([L.tuiStart('live-a', d, a.spec.args), L.tuiStart('live-b', d, b.spec.args)])
  await until('the request of row-a', () => states('row-a').includes('needs-input'))
  await L.tuiWait('live-a', /Would you like to run|Yes, proceed/, { what: 'the prompt' })
  await L.sleep(1200)
  await L.tuiKeys('live-a', 'y')
  await until('the turn of row-a', () => ends('row-a').length === 1)
  await until('the turn of row-b', () => ends('row-b').length === 1)
  check(
    'the dot goes idle, working, needs input, working, idle',
    states('row-a').join() === 'idle,working,needs-input,working,idle',
    states('row-a')
  )
  check('the other row only works', states('row-b').join() === 'idle,working,idle', states('row-b'))
  const tokensA = of('row-a').flatMap((e) => (e.type === 'telemetry.updated' ? [e.telemetry] : []))
  facts.tokensRowA = tokensA
  check(
    'the footer counts the turn',
    footer('row-a')?.turnTokens === tokensA.at(-1).sessionTokens && footer('row-a').turnTokens > 0,
    footer('row-a')
  )

  // ── Close one, park the other ──────────────────────────────────────────────────────────────────
  await Promise.all([L.tuiKill('live-a'), L.tuiKill('live-b')])
  const before = events.length
  await Promise.all([
    adapter.release({ harnuSessionId: 'row-a' }, 'stop'),
    adapter.release({ harnuSessionId: 'row-b', nativeId: b.nativeId }, 'park')
  ])
  check('no server is left after a close and a park', port.servers().length === 0)
  check('and no process', (await processesOf(pids)).length === 0, await processesOf(pids))
  check('and nothing was said about it', events.length === before, events.slice(before))

  // ── Resume, with its history ───────────────────────────────────────────────────────────────────
  events.length = 0
  const again = await open('row-b', {}, b.nativeId)
  facts.resumeMs = again.ms
  check('the parked session is the same thread', again.nativeId === b.nativeId)
  await L.tuiStart('live-b2', d, again.spec.args)
  const screen = await L.tuiWait('live-b2', /-b says hello[\s\S]*ok/, { what: 'the history' })
  check('its terminal shows the history', /-b says hello/.test(screen))
  await until('the count so far', () => of('row-b').some((e) => e.type === 'telemetry.updated'))
  check('the count so far is no turn', footer('row-b')?.turnTokens === null, footer('row-b'))
  const start = of('row-b')
    .filter((e) => e.type === 'telemetry.updated')
    .at(-1).telemetry
  await L.tuiSubmit('live-b2', 'one more')
  await until('the turn after the resume', () => ends('row-b').length === 1)
  const total = of('row-b')
    .filter((e) => e.type === 'telemetry.updated')
    .at(-1).telemetry
  check(
    'the turn after it counts only its own tokens',
    footer('row-b').turnTokens === total.sessionTokens - start.sessionTokens &&
      footer('row-b').turnTokens > 0,
    { start, total, turn: footer('row-b').turnTokens }
  )

  // ── A lost connection ──────────────────────────────────────────────────────────────────────────
  const sock = again.spec.args.find((a) => a.startsWith('unix://')).slice('unix://'.length)
  const witness = await L.connect(sock, 'witness')
  await witness.request('thread/resume', { threadId: b.nativeId, excludeTurns: true })
  const lastTurn = async () =>
    (await witness.request('thread/turns/list', { threadId: b.nativeId, limit: 1 })).data[0]
  const seen = (method) =>
    witness.log.filter((e) => e.dir === 'in' && e.msg?.method === method).length
  const totalOf = () =>
    of('row-b').findLast((e) => e.telemetry?.sessionTokens !== undefined).telemetry
  /** What Codex counted, whether Harnu heard it or not. */
  const realTotal = () =>
    witness.log.findLast((e) => e.msg?.method === 'thread/tokenUsage/updated').msg.params.tokenUsage
      .total.totalTokens
  const joined = async () => {
    line.cut = false
    await until('the new connection', () => line.open.size > 0)
    await L.sleep(500)
  }
  /** One more turn, heard whole: its tokens as Codex counted them, and as the footer shows them. */
  const nextTurn = async (text) => {
    const before = realTotal()
    const done = ends('row-b').length
    shown.length = 0
    await L.tuiSubmit('live-b2', text)
    await until(`the turn "${text}"`, () => ends('row-b').length === done + 1)
    await L.sleep(300)
    return { real: realTotal() - before, turn: footer('row-b').turnTokens }
  }
  const shown = []
  const watch = setInterval(() => shown.push(footer('row-b')?.turnTokens ?? null), 20)

  let from = totalOf().sessionTokens
  await L.tuiSubmit('live-b2', 'SLOW 3000')
  await until('the turn to cut into', () => states('row-b').at(-1) === 'working')
  const running = await lastTurn()
  check('Codex lists the turn that runs', running?.status === 'inProgress', running)
  cut()
  await L.sleep(500)
  line.cut = false
  await until('its end', () => ends('row-b').length === 2)
  check(
    'a connection lost and found within a turn keeps its count',
    footer('row-b').turnTokens > 0 && footer('row-b').turnTokens === totalOf().sessionTokens - from,
    { from, total: totalOf(), turn: footer('row-b').turnTokens }
  )

  from = totalOf().sessionTokens
  await L.tuiSubmit('live-b2', 'SLOW 1500')
  await until('the turn that ends unseen', () => states('row-b').at(-1) === 'working')
  cut()
  const doneBefore = seen('turn/completed')
  const startedBefore = seen('turn/started')
  await until('its unseen end', () => seen('turn/completed') > doneBefore)
  await L.tuiSubmit('live-b2', 'SLOW 3000')
  await until('the unseen start', () => seen('turn/started') > startedBefore)
  shown.length = 0
  line.cut = false
  await until('the end of the second', () => ends('row-b').length === 3)
  await L.sleep(300)
  check(
    'a turn whose start was missed has no count, never the sum of two',
    shown.slice(5).every((n) => n === null || n === 0) && footer('row-b').turnTokens === null,
    { from, total: totalOf().sessionTokens, shown: [...new Set(shown)] }
  )

  from = totalOf().sessionTokens
  await L.tuiSubmit('live-b2', 'and one more')
  await until('the turn after it', () => ends('row-b').length === 4)
  check(
    'the turn after that counts again',
    footer('row-b').turnTokens > 0 && footer('row-b').turnTokens === totalOf().sessionTokens - from,
    { from, total: totalOf(), turn: footer('row-b').turnTokens }
  )

  // A whole turn that nobody heard.
  cut()
  const done = seen('turn/completed')
  await L.tuiSubmit('live-b2', 'nobody hears this one')
  await until('the turn nobody heard', () => seen('turn/completed') > done)
  await joined()
  const known = totalOf().sessionTokens
  check(
    'after a whole turn was missed the last count is gone',
    footer('row-b').turnTokens === null,
    { known, real: realTotal(), turn: footer('row-b').turnTokens }
  )
  const afterMissed = await nextTurn('the one after it')
  check(
    'the turn after a missed one has no count, never the sum of two',
    shown.every((n) => n === null) && afterMissed.turn === null,
    { ...afterMissed, unheard: known, shown: [...new Set(shown)] }
  )
  const counted = await nextTurn('and the next')
  check(
    'the one after that counts again',
    counted.real > 0 && counted.turn === counted.real,
    counted
  )

  // A turn whose start was missed, and a second loss while it runs.
  await L.tuiSubmit('live-b2', 'SLOW 1500')
  await until('the turn before', () => states('row-b').at(-1) === 'working')
  cut()
  const [completed, begun] = [seen('turn/completed'), seen('turn/started')]
  await until('its unseen end', () => seen('turn/completed') > completed)
  await L.tuiSubmit('live-b2', 'SLOW 6000')
  await until('the unseen start', () => seen('turn/started') > begun)
  await joined()
  shown.length = 0
  cut()
  await L.sleep(300)
  await joined()
  const stillRuns = states('row-b').at(-1) === 'working'
  const endsBefore = ends('row-b').length
  await until('its end', () => ends('row-b').length > endsBefore)
  await L.sleep(300)
  check(
    'a second loss brings no sum back',
    stillRuns && shown.every((n) => n === null) && footer('row-b').turnTokens === null,
    { stillRuns, shown: [...new Set(shown)], turn: footer('row-b').turnTokens }
  )
  const last = await nextTurn('the last one')
  check('and the turn after it counts', last.real > 0 && last.turn === last.real, last)
  clearInterval(watch)
  witness.ws.close()

  // ── Interrupt ──────────────────────────────────────────────────────────────────────────────────
  const heardEnds = ends('row-b').length
  await L.tuiSubmit('live-b2', 'SLOW 15000')
  await until('the slow turn', () => states('row-b').at(-1) === 'working')
  await until('its start', async () => {
    await adapter.interrupt({ harnuSessionId: 'row-b' })
    await L.sleep(300)
    return ends('row-b').length === heardEnds + 1
  })
  check('interrupt ends the turn', states('row-b').at(-1) === 'idle', states('row-b'))

  // ── A server that dies ─────────────────────────────────────────────────────────────────────────
  events.length = 0
  process.kill(port.servers()[0].pid, 'SIGKILL')
  await until('the loss', () => states('row-b').includes('unknown'))
  await L.sleep(4000)
  check(
    'a server that dies is told once',
    events.map((e) => e.kind ?? e.state).join() === 'disconnected,unknown',
    events
  )
  await L.tuiKill('live-b2')
  await adapter.release({ harnuSessionId: 'row-b' }, 'stop')
  check('no server is left at the end', port.servers().length === 0)
  check('and no process', (await processesOf(pids)).length === 0, await processesOf(pids))
  facts.serverPids = pids.size
} catch (e) {
  check('the run finished', false, {
    message: e.message,
    screen: e.screen,
    events: events.slice(-8)
  })
} finally {
  await adapter?.dispose().catch(() => {})
  port?.stopAllNow()
  await L.cleanup()
  const { stdout } = await pexec('codex', ['--version'], { env: L.codexEnv(d) })
  await fs.mkdir(L.RESULTS_DIR, { recursive: true })
  const file = path.join(L.RESULTS_DIR, `${new Date().toISOString().slice(0, 10)}-adapter.json`)
  const text = JSON.stringify(
    { date: new Date().toISOString(), codex: stdout.trim(), checks, facts },
    null,
    2
  )
  const real = await fs.realpath(d.root)
  await fs.writeFile(file, text.split(real).join('$SPIKE').split(d.root).join('$SPIKE') + '\n')
  const failed = Object.values(checks).filter((c) => !c.pass).length
  console.log(`${Object.keys(checks).length - failed} passed, ${failed} failed; wrote ${file}`)
  process.exit(failed ? 1 : 0)
}
