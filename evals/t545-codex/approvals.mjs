// T545 F5, pull request 3: Codex's requests answered through Harnu's own adapter (harnu.mjs) against the
// installed Codex, each in a session with a real terminal: Allow, Deny, an answer in the terminal, a
// file change, a command that asks for more access, a cut connection, a server that dies, a subagent's
// request, and /new, /resume in the terminal. HOME and CODEX_HOME are under $SPIKE_DIR and the model is mock-llm.mjs.
// Writes <RESULTS_DIR>/<date>-approvals.json. Run it with SCENARIOS=approvals.mjs OUTSIDE_DIR=<a folder
// that is not under /tmp or $TMPDIR> ./run.sh.
import fs from 'node:fs/promises'
import http from 'node:http'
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

/** Harnu again, over a home with a Codex feature on (`access`). */
let wide, wideHome
/** And over one with a rule, for the commands that leave the sandbox (`sandbox`). */
let loose, looseHome

const scenarios = {
  async allow() {
    const s = await session('allow')
    await s.type('ESC touch allow.txt')
    const q = await s.request()
    facts.request = q
    const row = harnu.rowOf(q)
    check(
      'a plain command has Allow at once',
      row.view === 'whole' && row.answers.join() === 'allow,deny' && !('access' in row),
      row
    )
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
  // BUG-37. `[features] exec_permission_approvals` lets a command ask for more access. Its Allow gives it.
  async access() {
    const second = path.join(L.homeDirs('access').root, 'second')
    await fs.mkdir(second, { recursive: true })
    const extraToml = `
[features]
exec_permission_approvals = true
request_permissions_tool = true

[sandbox_workspace_write]
writable_roots = ["${second}"]
`
    wideHome = await L.makeHome('access', { extraToml })
    wide = await startHarnu(wideHome)
    const { spec } = await wide.open('access', {})
    await L.tuiStart('access', wideHome, spec.args)
    await L.tuiWait('access', /Ask Codex/, { what: 'the TUI' })
    const asked = () => wide.of('access').filter((e) => e.type === 'approval.requested')
    let turns = 0
    /** One command that asks for `permissions`: the row Harnu opens, and what Codex's terminal says. */
    const ask = async (cmd, permissions) => {
      const args = {
        cmd,
        sandbox_permissions: 'with_additional_permissions',
        additional_permissions: permissions,
        justification: 'fetch notes'
      }
      turns++
      await L.tuiSubmit('access', `CALL exec_command ${JSON.stringify(args)}`)
      const q = await until(`request ${turns} of access`, () => asked()[turns - 1])
      const screen = await L.tuiWait('access', /Permission rule: \S/, { what: 'the prompt' })
      const terminal = screen.split('Permission rule: ').at(-1).split('\n')[0].trim()
      const row = wide.rowOf(q)
      facts.access ??= {}
      facts.access[cmd.replaceAll(OUTSIDE, '$OUTSIDE')] = { terminal, input: q.input, row }
      const answer = async (a) => {
        const told = await wide.adapter.answerApproval(q.ref, q.requestId, a)
        await until(`the end of turn ${turns}`, () => wide.ends('access')[turns - 1])
        return told
      }
      return { q, row, answer }
    }
    let hits = 0
    const web = http.createServer((_, res) => res.end(`hit ${++hits}\n`)).listen(0, '127.0.0.1')
    await new Promise((r) => web.once('listening', r))
    const fetchIt = `curl -s -m 3 http://127.0.0.1:${web.address().port}/ > net.txt`
    try {
      const net = await ask(fetchIt, { network: { enabled: true } })
      check(
        'a command that asks for the network says so in its row',
        JSON.stringify(net.row.access) === '[{"kind":"network"}]',
        net.row
      )
      check(
        'and its Allow waits for the full call, which shows it',
        net.row.view === 'part' && /network/.test(net.row.toolInput.additionalPermissions),
        net.row
      )
      check('nothing reaches the network before the click', hits === 0)
      await net.answer('allow-once')
      check('Allow gives the command the network', hits === 1, hits)
      const again = await ask(fetchIt, { network: { enabled: true } })
      check(
        'the same command asks again: Allow was for once',
        again.q.requestId !== net.q.requestId
      )
      await again.answer('deny')
      check('Deny gives it nothing', hits === 1, hits)
    } finally {
      web.close()
    }

    const file = path.join(OUTSIDE, 'access.txt')
    await fs.rm(file, { force: true })
    const folder = await ask(`echo x > '${file}'`, { file_system: { write: [OUTSIDE] } })
    check(
      'a command that asks for a folder to write names the folder',
      JSON.stringify(folder.row.access) ===
        JSON.stringify([{ kind: 'write', path: await fs.realpath(OUTSIDE) }]) &&
        folder.row.view === 'part',
      folder.row
    )
    await folder.answer('allow-once')
    check('Allow lets it write there', existsSync(file))
    await fs.rm(file, { force: true })

    const unknown = { type: 'special', value: { kind: 'unknown', path: ':not_yet' } }
    const odd = await ask(`echo x > '${file}'`, {
      file_system: { entries: [{ access: 'write', path: unknown }] }
    })
    check(
      'access Harnu cannot read offers no Allow',
      odd.row.access === 'unreadable' && odd.row.answers.join() === 'deny',
      odd.row
    )
    await odd.answer('deny')

    // A folder named by the workspace: Codex gives it in every root, and a full path as it is.
    await fs.mkdir(path.join(wideHome.proj, 'docs'))
    await fs.symlink(OUTSIDE, path.join(wideHome.proj, 'out'))
    const inRoots = (subpath) =>
      ask(`echo x > '${file}'`, {
        file_system: {
          entries: [
            {
              access: 'write',
              path: { type: 'special', value: { kind: 'project_roots', subpath } }
            }
          ]
        }
      })
    const real = { proj: await fs.realpath(wideHome.proj), second: await fs.realpath(second) }
    const outside = await fs.realpath(OUTSIDE)
    for (const [what, subpath, paths] of [
      ['a folder', 'docs', [path.join(real.proj, 'docs'), path.join(real.second, 'docs')]],
      ['a link that leads outside', 'out', [outside, path.join(real.second, 'out')]]
    ]) {
      const r = await inRoots(subpath)
      check(
        `${what} named by the workspace shows where it is in each root`,
        JSON.stringify(r.row.access) ===
          JSON.stringify(paths.map((p) => ({ kind: 'write', path: p }))),
        r.row
      )
      await r.answer('deny')
    }
    const up = await inRoots('docs/../../second')
    check(
      'one that goes up offers no Allow',
      up.row.access === 'unreadable' && up.row.answers.join() === 'deny',
      up.row
    )
    await up.answer('deny')
    // More permissions for the turn: there a full path does give that folder.
    const full = { kind: 'project_roots', subpath: OUTSIDE }
    const more = {
      reason: 'more',
      permissions: {
        file_system: { entries: [{ access: 'write', path: { type: 'special', value: full } }] }
      }
    }
    turns++
    await L.tuiSubmit(
      'access',
      `CALL request_permissions ${JSON.stringify(more)} >>> SHELL echo x > '${file}'`
    )
    const q = await until('the request for more', () => asked()[turns - 1])
    const row = wide.rowOf(q)
    facts.access['more, a full path'] = { input: q.input, row }
    check(
      'a full path in its place shows as that folder',
      JSON.stringify(row.access) === JSON.stringify([{ kind: 'write', path: outside }]),
      row
    )
    await wide.adapter.answerApproval(q.ref, q.requestId, 'allow-once')
    await until('the end of the turn', () => wide.ends('access')[turns - 1])
    check('and Allow does let the turn write there', existsSync(file))
    await fs.rm(file, { force: true })

    turns++
    await L.tuiSubmit('access', 'ESC touch plain.txt')
    const plain = wide.rowOf(await until('the plain request', () => asked()[turns - 1]))
    check(
      'a command that asks for nothing more is as with the feature off',
      plain.view === 'whole' && !('access' in plain) && plain.answers.join() === 'allow,deny',
      plain
    )
  },
  // Which allowed commands leave Codex's sandbox. Codex's request has no field that says it.
  async sandbox() {
    looseHome = await L.makeHome('sandbox', {
      extraToml: '\n[features]\nexec_permission_approvals = true\n'
    })
    await fs.mkdir(path.join(looseHome.codexHome, 'rules'), { recursive: true })
    await fs.writeFile(
      path.join(looseHome.codexHome, 'rules', 'default.rules'),
      'prefix_rule(pattern = ["cp"], decision = "prompt")\n'
    )
    loose = await startHarnu(looseHome)
    facts.sandbox = {}
    const start = async (name, req) => {
      const { spec } = await loose.open(name, req)
      await L.tuiStart(name, looseHome, spec.args)
      await L.tuiWait(name, /Ask Codex/, { what: 'the TUI' })
      const asked = () => loose.of(name).filter((e) => e.type === 'approval.requested')
      let seen = 0
      const next = async () => {
        const q = await until(`request ${++seen} of ${name}`, () => asked()[seen - 1])
        const row = loose.rowOf(q)
        return {
          q,
          row,
          allow: () => loose.adapter.answerApproval(q.ref, q.requestId, 'allow-once')
        }
      }
      let turns = 0
      const ended = () => until(`the end of turn ${++turns}`, () => loose.ends(name)[turns - 1])
      return { type: (text) => L.tuiSubmit(name, text), next, ended }
    }
    const out = (f) => path.join(OUTSIDE, f)
    /** Allow each request of one command: what its rows said, and whether it wrote outside the sandbox. */
    const run = async (s, what, file, text, times = 1) => {
      await fs.rm(out(file), { force: true })
      await s.type(text)
      const rows = []
      for (let i = 0; i < times; i++) {
        const { row, allow } = await s.next()
        rows.push({ says: row.mayLeaveSandbox === true, answers: row.answers, reason: row.reason })
        await allow()
      }
      await s.ended()
      const left = existsSync(out(file))
      await fs.rm(out(file), { force: true })
      facts.sandbox[what] = { rows, left }
      return { says: rows.map((r) => r.says), left }
    }
    const tells = (what, r, says, left) =>
      check(what, r.says.join() === says.join() && r.left === left, r)

    const ask = await start('sb-ask', {})
    tells(
      'a command that asks to leave the sandbox leaves it, and its row says it may',
      await run(ask, 'escalated', 'esc.txt', `ESC touch '${out('esc.txt')}'`),
      [true],
      true
    )
    tells(
      'one that a rule asks about stays in it; Codex does not say so, and the row says it may leave',
      await run(ask, 'rule', 'rule.txt', `SHELL cp notes.txt '${out('rule.txt')}'`),
      [true],
      false
    )
    tells(
      'one that a rule asks about and that asks to leave it leaves it, with the same reason on its row',
      await run(ask, 'rule and escalated', 'both.txt', `ESC cp notes.txt '${out('both.txt')}'`),
      [true],
      true
    )
    check(
      'so the row cannot tell the two apart',
      facts.sandbox['rule and escalated'].rows[0].reason ===
        facts.sandbox.rule.rows[0].reason.replace('rule.txt', 'both.txt'),
      facts.sandbox
    )
    const wider = {
      cmd: `touch '${out('wider.txt')}'`,
      sandbox_permissions: 'with_additional_permissions',
      additional_permissions: { network: { enabled: true } },
      justification: 'fetch notes'
    }
    const wide = `CALL exec_command ${JSON.stringify(wider)}`
    tells(
      'one that asks for more access stays in it, and its row does not say it may leave',
      await run(ask, 'more access', 'wider.txt', wide),
      [false],
      false
    )
    tells(
      'in a read-only session a command leaves it too',
      await run(
        await start('sb-read', { posture: 'read-only' }),
        'read-only',
        'read.txt',
        `ESC touch '${out('read.txt')}'`
      ),
      [true],
      true
    )
    // The granular policy is the one under which Codex asks a second time, after the sandbox stopped a command.
    const toml = path.join(looseHome.codexHome, 'config.toml')
    const granular =
      '{ granular = { sandbox_approval = true, rules = true, mcp_elicitations = true, request_permissions = true, skill_approval = true } }'
    await fs.writeFile(toml, (await fs.readFile(toml, 'utf8')).replace('"on-request"', granular))
    tells(
      'with a granular policy one that a rule asks about leaves it when Codex asks a second time',
      await run(
        await start('sb-twice', { posture: undefined }),
        'asked twice',
        'twice.txt',
        `SHELL cp notes.txt '${out('twice.txt')}'`,
        2
      ),
      [true, true],
      true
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

/** Runs one scenario; what goes wrong in it is a failed check with what was on screen. */
async function attempt(name) {
  if (only && !only.has(name)) return
  await scenarios[name]().catch(async (e) =>
    check(`${name}: the run finished`, false, {
      message: e.message,
      screen: (e.screen ?? (await L.tuiScreen(name).catch(() => '')))
        .split('\n')
        .filter((l) => l.trim())
        .slice(-15),
      events: (loose ?? wide ?? harnu).events.slice(-8)
    })
  )
}
// Harnu reads the home from its environment, so those with a home of their own come last, one at a time.
const { access, sandbox, ...together } = scenarios
await Promise.all(Object.keys(together).map(attempt))
await harnu.stop()
await attempt(access.name)
await wide?.stop()
await attempt(sandbox.name)
await loose?.stop()
await L.cleanup()
await L.sleep(500)
const left = [
  ...(await processesOf(d.root, pids)),
  ...(wide ? await processesOf(wideHome.root, wide.pids) : []),
  ...(loose ? await processesOf(looseHome.root, loose.pids) : [])
]
check('no process is left', left.length === 0, left)
await finish(d, 'approvals', checks, facts, [
  [OUTSIDE, '$OUTSIDE'],
  ...(wide ? [[await fs.realpath(wideHome.root), '$ACCESS']] : []),
  ...(loose ? [[await fs.realpath(looseHome.root), '$SANDBOX']] : [])
])
