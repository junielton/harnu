// T545 F5, task 2.6: Harnu's own Codex adapter and server port, run against the installed Codex.
// The other files here play Harnu; this one drives `src/main/providers/codex/adapter.ts` and
// `src/main/server-port.ts` (harnu.mjs) as the app does: two sessions started together, a turn with
// an approval answered in the terminal, close, park, resume with history, a server that dies, and no
// process left. HOME and CODEX_HOME are under $SPIKE_DIR and the model is mock-llm.mjs.
// Writes <RESULTS_DIR>/<date>-adapter.json. Run it with SCENARIOS=adapter.mjs ./run.sh.
import fs from 'node:fs/promises'
import path from 'node:path'
import * as L from './lib.mjs'
import { checklist, finish, processesOf, startHarnu, until } from './harnu.mjs'

const d = await L.makeHome('live')
const facts = {}
const { checks, check } = checklist()
let harnu
try {
  harnu = await startHarnu(d)
  const { adapter, port, line, events, userData, pids, of, states, ends, footer, open } = harnu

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
  check(
    'and no process',
    (await processesOf(d.root, pids)).length === 0,
    await processesOf(d.root, pids)
  )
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
  // Nothing happens while the connection is gone, so the turn must still count.
  line.cut(again.sock)
  await L.sleep(500)
  line.mend(again.sock)
  await until('the connection again', () => line.connected(again.sock))
  await L.sleep(500)
  await L.tuiSubmit('live-b2', 'one more')
  await until('the turn after the resume', () => ends('row-b').length === 1)
  const total = of('row-b')
    .filter((e) => e.type === 'telemetry.updated')
    .at(-1).telemetry
  check(
    'the turn after it counts only its own tokens, also after a connection lost and found',
    footer('row-b').turnTokens === total.sessionTokens - start.sessionTokens &&
      footer('row-b').turnTokens > 0,
    { start, total, turn: footer('row-b').turnTokens }
  )

  // ── A lost connection ──────────────────────────────────────────────────────────────────────────
  const { sock } = again
  const cut = () => line.cut(sock)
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
    line.mend(sock)
    await until('the new connection', () => line.connected(sock))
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
  line.mend(sock)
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
  line.mend(sock)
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

  // ── The operator's own instructions ────────────────────────────────────────────────────────────
  const config = path.join(d.codexHome, 'config.toml')
  const toml = await fs.readFile(config, 'utf8')
  await fs.writeFile(config, 'developer_instructions = "MARK-OWN is the rule."\n' + toml)
  const told = { instructions: 'MARK-HARNU is what Harnu says.' }
  const inTui = async (name, spec, text) => {
    await L.tuiStart(name, d, spec.args)
    await L.tuiWait(name, /Ask Codex/, { what: 'the TUI' })
    await L.tuiSubmit(name, text)
    let seen
    await until(`the turn "${text}"`, async () => {
      const log = await L.readJsonl(path.join(L.SPIKE_DIR, 'mock-llm.log'))
      seen = log.find((e) => e.user === text)?.marks
      return seen !== undefined
    })
    await L.sleep(800)
    return seen.filter((m) => m.startsWith('developer:')).join()
  }
  const BOTH = 'developer:MARK-OWN,developer:MARK-HARNU'
  const [first, plain] = await Promise.all([open('row-c', told), open('row-e', {})])
  const [atStart, without] = await Promise.all([
    inTui('own-c', first.spec, 'rules at the start'),
    inTui('own-e', plain.spec, 'rules without Harnu')
  ])
  check('both texts reach the model, the operator’s first', atStart === BOTH, atStart)
  check('without Harnu’s, the operator’s alone', without === 'developer:MARK-OWN', without)
  const copy = await adapter.fork({
    harnuSessionId: 'row-f',
    cwd: d.proj,
    posture: 'ask',
    ...told,
    fromNativeId: plain.nativeId
  })
  port.servers().forEach((s) => pids.add(s.pid))
  await L.tuiKill('own-e')
  await adapter.release({ harnuSessionId: 'row-e' }, 'stop')
  const resumed = await open('row-e', told, plain.nativeId)
  // A conversation with turns takes new instructions at its next compaction.
  const compacted = async (name, sock, id, spec, text) => {
    const c = await L.connect(sock, name)
    await c.request('thread/resume', { threadId: id, excludeTurns: true })
    await c.request('thread/compact/start', { threadId: id })
    await L.sleep(2000)
    c.ws.close()
    return inTui(name, spec, text)
  }
  const copySock = copy.spec.args.find((a) => a.startsWith('unix://')).slice('unix://'.length)
  const [atResume, atFork] = await Promise.all([
    compacted('own-e2', resumed.sock, plain.nativeId, resumed.spec, 'rules after a resume'),
    compacted('own-f', copySock, copy.nativeId, copy.spec, 'rules in a copy')
  ])
  check('so they do after a resume', atResume === BOTH, atResume)
  check('and in a copy', atFork === BOTH, atFork)
  await Promise.all(['own-c', 'own-e2', 'own-f'].map((n) => L.tuiKill(n)))
  await Promise.all(
    ['row-c', 'row-e', 'row-f'].map((r) => adapter.release({ harnuSessionId: r }, 'stop'))
  )
  await fs.writeFile(config, toml)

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
  check(
    'and no process after the last one',
    (await processesOf(d.root, pids)).length === 0,
    await processesOf(d.root, pids)
  )
  facts.serverPids = pids.size
} catch (e) {
  check('the run finished', false, {
    message: e.message,
    screen: e.screen,
    events: harnu?.events.slice(-8)
  })
}
await harnu?.stop()
await finish(d, 'adapter', checks, facts)
