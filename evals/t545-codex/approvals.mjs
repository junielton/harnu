// T545 F5, pull request 3: Codex's requests answered through Harnu's own adapter (harnu.mjs) against the
// installed Codex, each in a session with a real terminal: Allow, Deny, an answer in the terminal, a
// file change, a cut connection, a server that dies, a subagent's request, and /new, /resume in the
// terminal. HOME and CODEX_HOME are under $SPIKE_DIR and the model is mock-llm.mjs.
// Writes <RESULTS_DIR>/<date>-approvals.json. Run it with SCENARIOS=approvals.mjs OUTSIDE_DIR=<a folder
// that is not under /tmp or $TMPDIR> ./run.sh.
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as L from './lib.mjs'
import { checklist, finish, processesOf, startHarnu, until } from './harnu.mjs'

const OUTSIDE = process.env.OUTSIDE_DIR
if (!OUTSIDE) throw new Error('OUTSIDE_DIR must be set: a folder that is not under /tmp or $TMPDIR')
await fs.mkdir(OUTSIDE, { recursive: true })
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
const d = await L.makeHome('approvals')
const facts = {}
const { checks, check } = checklist()
const harnu = await startHarnu(d)
const { adapter, port, line, pids, of, states, ends, footer, open } = harnu

/** One session with its terminal, under the names the checks use. */
async function session(name, req = {}, nativeId) {
  const r = await open(name, req, nativeId)
  await L.tuiStart(name, d, r.spec.args)
  await L.tuiWait(name, /Ask Codex|Working|esc to interrupt|Would you like/, { what: 'the TUI' })
  const asked = () => of(name).filter((e) => e.type === 'approval.requested')
  return {
    ...r,
    asked,
    gone: (id) =>
      of(name).findLast((e) => e.type === 'approval.resolved' && e.requestId === id)?.by,
    type: (text) => L.tuiSubmit(name, text),
    request: (n = 1) => until(`request ${n} of ${name}`, () => asked()[n - 1]),
    answer: (q, a) => adapter.answerApproval(q.ref, q.requestId, a),
    ended: (n = 1) => until(`the end of turn ${n} of ${name}`, () => ends(name)[n - 1]),
    bound: () => of(name).filter((e) => e.type === 'identity.bound')
  }
}
const inProj = (f) => existsSync(path.join(d.proj, f))

const scenarios = {
  async allow() {
    const s = await session('allow')
    await s.type('ESC touch allow.txt')
    const q = await s.request()
    facts.request = q
    await L.sleep(1000)
    check(
      'nothing runs before the click',
      !inProj('allow.txt') && states('allow').at(-1) === 'needs-input'
    )
    check('Allow is told as allowed', (await s.answer(q, 'allow-once')) === 'allowed')
    await s.ended()
    check('Allow runs the command', inProj('allow.txt'))
    const second = await s.answer(q, 'deny')
    check('a second click answers nothing', second !== 'denied', second)
    check(
      'the dot: idle, working, needs input, working, idle',
      states('allow').join() === 'idle,working,needs-input,working,idle',
      states('allow')
    )
  },
  async deny() {
    const s = await session('deny')
    await s.type('ESC touch deny.txt')
    const q = await s.request()
    check('Deny is told as denied', (await s.answer(q, 'deny')) === 'denied')
    await s.ended()
    await L.sleep(500)
    check('Deny does not run the command', !inProj('deny.txt'))
  },
  async change() {
    const s = await session('change')
    const file = path.join(OUTSIDE, 'change.txt')
    await fs.rm(file, { force: true })
    await s.type(`PATCH ${file}`)
    const q = await s.request()
    facts.change = q.input
    check(
      'a file change shows its file and its text',
      Object.entries(q.input).some(([k, v]) => k === `add ${file}` && /spike/.test(v)),
      q.input
    )
    await s.answer(q, 'allow-once')
    await s.ended()
    check('Allow writes the file', existsSync(file))
    await fs.rm(file, { force: true })
  },
  async terminal() {
    const s = await session('terminal')
    await s.type('ESC touch terminal.txt')
    const q = await s.request()
    await L.tuiWait('terminal', /Would you like to run|Yes, proceed/, { what: 'the prompt' })
    await L.sleep(1200)
    await L.tuiKeys('terminal', 'y')
    await until('the row to go', () => s.gone(q.requestId))
    check('an answer in the terminal clears the row', s.gone(q.requestId) === 'provider-ui')
    check('a click after it is told as settled', (await s.answer(q, 'deny')) === 'already-settled')
    await s.ended()
    check('and changes nothing', inProj('terminal.txt'))
  },
  async cut() {
    const s = await session('cut')
    await s.type('ESC touch cut.txt')
    const q = await s.request()
    line.cut(s.sock)
    await until('the row to go', () => s.gone(q.requestId))
    check('a cut connection drops the row', s.gone(q.requestId) === 'cancelled')
    const late = await s.answer(q, 'allow-once')
    check('a click after it allows nothing', late !== 'allowed' && !inProj('cut.txt'), late)
    line.mend(s.sock)
    const again = await s.request(2)
    check(
      'once connected again the request opens a row of its own',
      again.requestId !== q.requestId
    )
    check('which Allow answers', (await s.answer(again, 'allow-once')) === 'allowed')
    await s.ended()
    check('and the command runs', inProj('cut.txt'))
  },
  async dies() {
    const s = await session('dies')
    await s.type('ESC touch dies.txt')
    const q = await s.request()
    const ours = port.servers().map((x) => x.pid)
    const server = (await processesOf(s.sock, new Set())).find((p) => ours.includes(p.pid))
    process.kill(server.pid, 'SIGKILL')
    await until('the row to go', () => s.gone(q.requestId))
    check('a server that dies drops the row', s.gone(q.requestId) === 'cancelled')
    check('and a click then allows nothing', (await s.answer(q, 'allow-once')) !== 'allowed')
  },
  async subagent() {
    const s = await session('subagent')
    const spawn = (message) => `CALL multi_agent_v1/spawn_agent ${JSON.stringify({ message })}`
    await s.type(spawn('ESC touch kid-1.txt'))
    const q = await s.request()
    check(
      'a subagent’s request is its parent session’s',
      q.ref.nativeId === s.nativeId && q.ref.harnuSessionId === 'subagent',
      q.ref
    )
    check(
      'its dot says needs input',
      states('subagent').at(-1) === 'needs-input',
      states('subagent')
    )
    check('Allow answers it', (await s.answer(q, 'allow-once')) === 'allowed')
    await until('the subagent’s file', () => inProj('kid-1.txt'))
    check('and the subagent’s command runs', true)
    await s.type(spawn('ESC touch kid-2.txt'))
    const q2 = await s.request(2)
    line.cut(s.sock)
    await until('the row to go', () => s.gone(q2.requestId))
    check('a cut connection drops it too', s.gone(q2.requestId) === 'cancelled')
    line.mend(s.sock)
    await until('the connection', () => line.connected(s.sock))
    await L.sleep(2000)
    facts.subagentRequestSentAgain = s.asked().length > 2
    await L.tuiKill('subagent')
    await adapter.release({ harnuSessionId: 'subagent' }, 'stop')
    check('and closing the session leaves its command not run', !inProj('kid-2.txt'))
  },
  async follow() {
    const s = await session('follow')
    await s.type('zebra')
    await s.ended()
    const first = s.nativeId
    await s.type('SLOW 1500 ; ESC touch left.txt')
    await until('the first thread to work', () => states('follow').at(-1) === 'working')
    await s.type('/new')
    await until('the new thread', () => s.bound().length === 2)
    const next = s.bound()[1].nativeId
    check('/new binds the row to the new thread, once', next !== first)
    await L.sleep(2500)
    check('a request of the left thread opens no row', s.asked().length === 0, s.asked())
    check('the row is idle on the new thread', states('follow').at(-1) === 'idle', states('follow'))
    const n = ends('follow').length
    await s.type('ESC touch next.txt')
    const q = await s.request()
    check('a request of the new thread is the row’s', q.ref.nativeId === next, q.ref)
    check('and the dot follows it', states('follow').at(-1) === 'needs-input')
    check('Allow answers the new thread’s request', (await s.answer(q, 'allow-once')) === 'allowed')
    await s.ended(n + 1)
    check('its command runs, the left one does not', inProj('next.txt') && !inProj('left.txt'))
    await until('the count', () => footer('follow')?.turnTokens > 0)
    facts.newThreadFooter = footer('follow')
    check('the footer counts the new thread’s turn', footer('follow').turnTokens > 0)

    // The picker lists every thread of this home, so it is searched by the thread's first prompt.
    await s.type('/resume')
    await L.sleep(1200)
    await L.tuiType('follow', 'zebra')
    await L.sleep(900)
    await L.tuiKeys('follow', 'Enter')
    await until('the way back', () => s.bound().length === 3, 8000).catch(() => {})
    facts.resumeScreen = (await L.tuiScreen('follow'))
      .split('\n')
      .filter((l) => l.trim())
      .slice(-12)
    check('/resume binds the row to the thread it opens', s.bound()[2]?.nativeId === first, {
      bound: s.bound().map((e) => e.nativeId),
      first
    })
    const back = await s.request(2)
    check('whose waiting request opens a row', back.ref.nativeId === first, back.ref)
    check('that Deny answers', (await s.answer(back, 'deny')) === 'denied')
    await L.sleep(1000)
    check('and nothing runs', !inProj('left.txt'))
  },
  async reopen() {
    const s = await session('reopen', { prompt: 'only once' })
    await s.ended()
    await s.type('/new')
    await until('the new thread', () => s.bound().length === 2)
    const next = s.bound()[1].nativeId
    await L.sleep(300)
    await L.tuiKill('reopen')
    await adapter.release({ harnuSessionId: 'reopen' }, 'stop')
    const t = await session('reopen', {}, next)
    check('closed at once and opened again, the row runs the new thread', t.nativeId === next)
    const n = ends('reopen').length
    await t.type('hello again')
    await t.ended(n + 1)
    const screen = await L.tuiScreen('reopen')
    check('and the first prompt is not sent again', !/only once/.test(screen), screen)
  }
}

await Promise.all(
  Object.entries(scenarios).map(async ([name, run]) => {
    if (only && !only.has(name)) return
    await run().catch(async (e) =>
      check(`${name}: the run finished`, false, {
        message: e.message,
        screen: (e.screen ?? (await L.tuiScreen(name).catch(() => '')))
          .split('\n')
          .filter((l) => l.trim())
          .slice(-15),
        events: of(name).slice(-8)
      })
    )
  })
)
await harnu.stop()
await L.cleanup()
await L.sleep(500)
check('no process is left', (await processesOf(d.root, pids)).length === 0)
await finish(d, 'approvals', checks, facts, [[OUTSIDE, '$OUTSIDE']])
