// T545 F5, pull request 4: Harnu's MCP server in a Codex session, through Harnu's own adapter (harnu.mjs)
// and its own list of session tokens, against the installed Codex with a real terminal. Which conversation
// gets the tools, what a command can see of the token, what the token is worth after the session, the
// question before a tool call, and an operator's own server named `harnu`. The server's side is played
// here; Harnu's own is in tests/agent-session-mcp.test.ts. No token is printed or written.
// Writes <RESULTS_DIR>/<date>-mcp.json. Run it with SCENARIOS=mcp.mjs ./run.sh.
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as L from './lib.mjs'
import { checklist, finish, socketOf, startHarnu, until } from './harnu.mjs'

const pexec = promisify(execFile)
const VAR = 'HARNU_MCP_TOKEN'
const LOG = path.join(L.SPIKE_DIR, 'mock-llm.log')
const d = await L.makeHome('mcp')
const toml = path.join(d.codexHome, 'config.toml')
// The operator's own rule for the commands' environment. It must hold beside Harnu's.
await fs.appendFile(toml, '\n[shell_environment_policy]\nexclude = ["OPERATORS_OWN"]\n')
process.env.OPERATORS_OWN = 'hidden by the operator'
const facts = {}
const { checks, check } = checklist()
const harnu = await startHarnu(d)
process.env.OPERATORS_OWN = 'hidden by the operator'
const { adapter, bearers, of, open, states, warnings } = harnu

/** Harnu's server, played: it takes a token only while Harnu's own list has its session. */
const calls = []
/** The calls that came with a token of a mission step, and which step it said. */
const stepCalls = []
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const own = bearers.sessionOfBearer((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    if (!own) return res.writeHead(401).end()
    if (req.method !== 'POST') return res.writeHead(405).end()
    const m = JSON.parse(body || '{}')
    if (m.id === undefined) return res.writeHead(202).end()
    const tool = (name, extra = {}) => ({
      name,
      description: name,
      inputSchema: { type: 'object', properties: {} },
      ...extra
    })
    if (m.method === 'tools/call') {
      calls.push(m.params.name)
      if (own.scope) stepCalls.push({ ...own.scope, tool: m.params.name })
    }
    const result =
      m.method === 'initialize'
        ? {
            protocolVersion: m.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'harnu', version: '0' }
          }
        : m.method === 'tools/list'
          ? { tools: [tool('look', { annotations: { readOnlyHint: true } }), tool('act')] }
          : { content: [{ type: 'text', text: `${m.params?.name} answered` }] }
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/mcp`
const accepts = (bearer) =>
  fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  }).then((r) => r.status === 200)

const issued = []
/** One session as Harnu starts it: a token of its own, which ends with it. */
async function session(name, nativeId, scope, more) {
  const { bearer, session: own } = bearers.issueSessionBearer(scope)
  issued.push(bearer)
  const mcp = { name: 'harnu', url, headers: { Authorization: `Bearer ${bearer}` } }
  const r = await open(name, { mcp, ...more }, nativeId)
  await L.tuiStart(name, d, r.spec.args)
  await L.tuiWait(name, /Ask Codex/, { what: 'the TUI' })
  await L.sleep(1500)
  return {
    ...r,
    bearer,
    async end() {
      bearers.revokeSessionBearer(own)
      await L.tuiKill(name)
      await adapter.release({ harnuSessionId: name }, 'stop')
    }
  }
}
const LOOK = `SHELL echo "token=\${${VAR}:+SEEN} own=\${OPERATORS_OWN:+SEEN}"`
/** What the model is offered in the conversation the terminal shows, and what a command sees there. */
async function look(tui, key) {
  const text = `${LOOK} # ${key}`
  await L.tuiSubmit(tui, text)
  const seen = await until(`the command of ${key}`, async () => {
    const e = (await L.readJsonl(LOG)).filter((x) => x.user === text)
    return e.some((x) => x.toolOutput) && e
  })
  const out = seen.map((x) => x.toolOutput || '').join('')
  return {
    tools: (seen[0].tools || []).filter((t) => t.includes('harnu')),
    command: /token=\S*\s+own=\S*/.exec(out)?.[0].replace(/["\\n]+$/, '') ?? 'no output'
  }
}
/** The files under the scratch home that hold a token, by kind. */
async function onDisk() {
  const { stdout } = await pexec('grep', [
    '-rlF',
    ...issued.flatMap((b) => ['-e', b]),
    d.root
  ]).catch(() => ({ stdout: '' }))
  const files = stdout.split('\n').filter(Boolean)
  return files.map((f) =>
    path.relative(d.root, f).replace(/[0-9a-f]{8}-[0-9a-f-]{27}[^/]*/, '<conversation>')
  )
}
const hidden = /^token= own=$/
const shown = /^token=SEEN own=$/

try {
  // ------------------------------------------------------------ the conversation Harnu starts
  const other = await session('other')
  await L.tuiSubmit('other', 'the other one')
  await until('its turn', () => harnu.ends('other')[0])
  await other.end()

  const one = await session('one')
  facts.started = await look('one', 'started')
  check(
    'a session gets Harnu’s tools',
    /look.*act|act.*look/.test(facts.started.tools.join()),
    facts.started
  )
  check('its commands do not see the token', hidden.test(facts.started.command), facts.started)
  facts.filesInStarted = await onDisk()
  check('no file holds the token', facts.filesInStarted.length === 0, facts.filesInStarted)
  const { stdout: ps } = await pexec('ps', ['-axo', 'command='])
  check('no command line holds it', !issued.some((b) => ps.includes(b)))

  // ------------------------------------------------------------ the question before a call
  await L.tuiSubmit('one', 'CALL mcp__harnu/look {}')
  await until('the call', () => calls.includes('look'))
  check('a tool that only reads runs without a question', true)
  await L.sleep(1000)
  await L.tuiSubmit('one', 'CALL mcp__harnu/act {}')
  await L.tuiWait('one', /Allow the harnu MCP server/, { what: 'the question' })
  await L.sleep(1500)
  check('Codex’s terminal asks before any other', !calls.includes('act'), calls)
  check(
    'it is no row in the Inbox',
    of('one').every((e) => e.type !== 'approval.requested')
  )
  check(
    'the dot says that the session waits',
    states('one').at(-1) === 'needs-input',
    states('one')
  )
  await L.tuiKeys('one', 'Enter')
  await until('the call', () => calls.includes('act'))
  check('the operator’s answer in the terminal lets it run', true)
  await L.sleep(1000)

  // ------------------------------------------------------------ what the terminal opens itself
  for (const command of ['fork', 'clear', 'new', 'resume']) {
    await L.tuiSubmit('one', `/${command}`)
    await L.sleep(3000)
    if (command === 'resume') {
      await L.tuiType('one', 'other')
      await L.sleep(1000)
      await L.tuiKeys('one', 'Enter')
      await L.sleep(3000)
    }
    facts[command] = await look('one', command)
    // A known limit, stated in docs/user/agent-control.md. A Codex that closes it fails here too.
    check(
      `/${command}: no tools of Harnu, and a command there can read the token`,
      facts[command].tools.length === 0 && shown.test(facts[command].command),
      facts[command]
    )
  }
  facts.filesInOpened = await onDisk()
  check(
    'Codex keeps the token in its shell snapshots of those, and nowhere else',
    facts.filesInOpened.length > 0 &&
      facts.filesInOpened.every((f) => f.includes('/shell_snapshots/')),
    facts.filesInOpened
  )

  // ------------------------------------------------------------ after the end
  check('the token works while the session runs', await accepts(one.bearer))
  await one.end()
  check('it is refused once the session ended', !(await accepts(one.bearer)))
  await until('the snapshots to go', async () => (await onDisk()).length === 0, 10_000).catch(
    () => {}
  )
  facts.filesAfterEnd = await onDisk()
  check('Codex removed the snapshots', facts.filesAfterEnd.length === 0, facts.filesAfterEnd)
  const again = await session('again', one.nativeId)
  facts.resumed = await look('again', 'resumed')
  check(
    'opened again it has the tools, and a new token that stays hidden',
    facts.resumed.tools.length > 0 && hidden.test(facts.resumed.command),
    facts.resumed
  )
  check('the new one works', again.bearer !== one.bearer && (await accepts(again.bearer)))
  check('the old one is still refused', !(await accepts(one.bearer)))
  await again.end()

  // ------------------------------------------------------------ /new, then /resume back (T545 F10)
  // Codex drops a conversation that no connection followed for a minute, and Harnu's server with it.
  for (const [name, dropped] of [
    ['back', false],
    ['dropped', true]
  ]) {
    const s = await session(name)
    await L.tuiSubmit(name, `the way ${name}`)
    await until('its turn', () => harnu.ends(name)[0])
    await L.tuiSubmit(name, '/new')
    await L.sleep(3000)
    if (dropped) {
      const sock = socketOf(s.spec)
      harnu.line.cut(sock)
      await L.sleep(500)
      harnu.line.mend(sock)
      await L.sleep(75_000)
    }
    await L.tuiSubmit(name, '/resume')
    await L.sleep(3000)
    await L.tuiType(name, `the way ${name}`)
    await L.sleep(1000)
    await L.tuiKeys(name, 'Enter')
    await L.sleep(3000)
    const seen = (facts[`${name} again`] = await look(name, `${name} again`))
    const last = of(name).filter((e) => e.type === 'identity.bound')
    check(
      `${name}: the terminal is in the first conversation again`,
      last.at(-1).nativeId === s.nativeId
    )
    check(
      dropped
        ? 'after a lost connection and a minute away it has no tools of Harnu'
        : 'it has Harnu’s tools again',
      dropped ? seen.tools.length === 0 : seen.tools.length > 0,
      seen
    )
    await s.end()
  }

  // ------------------------------------------------------------ F7: a session for a mission step
  // What each step may call is Harnu's server's to say: tests/mission-dispatch-client.test.ts.
  const STEP = { role: 'worker', missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' }
  const worker = await session('worker', undefined, STEP)
  facts.step = await look('worker', 'step')
  check(
    'a step’s session has the tools, and its commands do not see the token',
    facts.step.tools.length > 0 && hidden.test(facts.step.command),
    facts.step
  )
  facts.filesInStep = await onDisk()
  check('no file holds a step’s token', facts.filesInStep.length === 0, facts.filesInStep)
  const { stdout: psStep } = await pexec('ps', ['-axo', 'command='])
  check('no command line holds a step’s token', !issued.some((b) => psStep.includes(b)))
  await L.tuiSubmit('worker', 'CALL mcp__harnu/act {}')
  await L.tuiWait('worker', /Allow the harnu MCP server/, { what: 'the question of the step' })
  await L.sleep(1500)
  check('nothing is allowed ahead for a step: Codex asks', stepCalls.length === 0, stepCalls)
  await L.tuiKeys('worker', 'Enter')
  await until('the step’s call', () => stepCalls.length > 0)
  check(
    'the call names its step to Harnu',
    JSON.stringify(stepCalls) === JSON.stringify([{ ...STEP, tool: 'act' }]),
    stepCalls
  )
  check('a step’s token works while its session runs', await accepts(worker.bearer))
  await worker.end()
  check('and is refused once it ended', !(await accepts(worker.bearer)))

  // ------------------------------------------------------------ stp-11: a model answers in an agent's
  const mode = (m) => fs.writeFile(path.join(L.SPIKE_DIR, 'mode'), m)
  const unattended = { unattended: 'new' }
  const acts = async (row, says) => {
    await mode(says)
    const before = calls.length
    const turns = harnu.ends(row).length
    await L.tuiSubmit(row, 'CALL mcp__harnu/act {}')
    await until('the turn or the question', async () => {
      const asks = /Allow the harnu MCP server/.test(await L.tuiScreen(row))
      return asks || harnu.ends(row).length > turns
    })
    const asks = /Allow the harnu MCP server/.test(await L.tuiScreen(row))
    return { called: calls.length > before, asks }
  }
  const theirsToRun = await session('auto', undefined, undefined, unattended)
  facts.auto = {}
  for (const says of ['allow', 'deny', 'garbage']) facts.auto[says] = await acts('auto', says)
  check(
    'in a session an agent started the model answers before a tool, and may refuse it',
    facts.auto.allow.called && !facts.auto.deny.called && !facts.auto.garbage.called,
    facts.auto
  )
  facts.auto.next = await acts('auto', 'allow')
  check(
    'once it could not answer, Codex’s terminal asks the operator',
    facts.auto.next.asks && !facts.auto.next.called,
    facts.auto
  )
  await theirsToRun.end()

  // ------------------------------------------------------------ an operator's server of that name
  const before = await fs.readFile(toml, 'utf8')
  const theirs = {
    'with an address': `url = "http://127.0.0.1:9/mcp"`,
    'with a command': `command = "node"\nargs = ["${L.HERE}/mcp-echo.mjs"]`,
    'switched off': `enabled = false\ncommand = "node"`
  }
  for (const [kind, lines] of Object.entries(theirs)) {
    await fs.writeFile(toml, `${before}\n[mcp_servers.harnu]\n${lines}\n`)
    const told = warnings.length
    const row = `theirs ${kind}`.replaceAll(' ', '-')
    const s = await session(row)
    facts[row] = await look(row, row)
    check(
      `an own server named harnu, ${kind}: it stays, the session opens, the token is hidden`,
      !/act/.test(facts[row].tools.join()) &&
        hidden.test(facts[row].command) &&
        warnings.slice(told).some((w) => /MCP server/.test(w)),
      { ...facts[row], told: warnings.slice(told) }
    )
    await s.end()
  }
} catch (e) {
  check('the run reached its end', false, `${e.message}\n${e.screen ?? ''}`)
}
await harnu.stop()
server.close()
const text = JSON.stringify([checks, facts])
if (issued.some((b) => text.includes(b))) throw new Error('a token is in the results: not written')
await finish(d, 'mcp', checks, facts)
