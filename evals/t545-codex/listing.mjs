// T545 F5, pull request 4: what `thread/list` and `thread/read` say from a second server, how a thread
// takes Harnu's instructions and MCP server, and whether a fork leaves its source alone.
// Harnu is played by this harness. Every Codex process runs with HOME and CODEX_HOME under $SPIKE_DIR,
// the model is mock-llm.mjs, and the MCP server is a loopback HTTP server of this file.
// Writes <RESULTS_DIR>/<date>-listing.json. Run it with SCENARIOS=listing.mjs ./run.sh.
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import * as L from './lib.mjs'

const pexec = promisify(execFile)
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
const MOCK_LOG = path.join(L.SPIKE_DIR, 'mock-llm.log')
const TOKEN = randomUUID() + randomUUID()
const TOKEN_VAR = 'HARNU_MCP_TOKEN'
const results = {}

async function check(id, fn) {
  if (only && !only.has(id)) return
  try {
    results[id] = await fn()
  } catch (e) {
    results[id] = { pass: false, summary: 'harness error: ' + e.message, screen: e.screen }
  }
  const { pass, summary } = results[id]
  console.log(`${id}: ${pass ? 'PASS' : 'FAIL'} — ${summary}`)
}

const on = (method, threadId) => (m) =>
  m.method === method && (!threadId || m.params?.threadId === threadId)
const sha = (b) => createHash('sha256').update(b).digest('hex')

async function attach(name, d, sock, id) {
  await L.tuiStart(name, d, ['--remote', 'unix://' + sock, 'resume', id])
  await L.tuiWait(name, /Ask Codex|Working|esc to interrupt/, { what: 'the TUI' })
  await L.sleep(800)
}
async function startThread(c, d, name, params = {}) {
  const { thread } = await c.request('thread/start', { cwd: d.proj, ...params })
  await c.request('thread/name/set', { threadId: thread.id, name })
  return thread
}
async function turn(c, threadId, text) {
  const done = c.next(on('turn/completed', threadId), { what: `the end of "${text}"` })
  await c.request('turn/start', { threadId, input: [{ type: 'text', text }] })
  return (await done).params.turn
}
/** `/new` in the terminal: the id of the thread it opens. */
async function newInTui(c, tui) {
  const opened = c.next(on('thread/started'), { what: 'the thread of /new' })
  await L.tuiSubmit(tui, '/new')
  const { thread } = (await opened).params
  await L.sleep(800)
  return thread.id
}
/** What the model was offered for the turns whose prompt starts so. */
const asked = async (prefix) =>
  (await L.readJsonl(MOCK_LOG))
    .filter((e) => e.user?.startsWith(prefix))
    .map((e) => ({
      user: e.user,
      marks: e.marks,
      harnuTools: (e.tools || []).filter((t) => t.includes('mcp__harnu')),
      ...(e.toolOutput ? { toolOutput: e.toolOutput.slice(0, 120) } : {})
    }))

const LIST = {
  sourceKinds: ['cli', 'vscode', 'appServer'],
  modelProviders: [],
  sortKey: 'updated_at',
  limit: 100
}
const row = (t) => ({
  id: t.id,
  name: t.name,
  preview: t.preview,
  source: t.source,
  status: t.status,
  cwd: t.cwd && path.basename(t.cwd),
  branch: t.gitInfo?.branch,
  updatedAt: t.updatedAt,
  modelProvider: t.modelProvider
})

/** Harnu's MCP server, played: streamable HTTP with two tools, behind a bearer token. */
async function mcpServer() {
  const seen = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const authorized = req.headers.authorization === `Bearer ${TOKEN}`
      let m = {}
      try {
        m = JSON.parse(body || '{}')
      } catch {
        // best effort
      }
      seen.push({ http: req.method, method: m.method, tool: m.params?.name, authorized })
      if (!authorized) return res.writeHead(401).end()
      if (req.method !== 'POST') return res.writeHead(405).end()
      if (m.id === undefined) return res.writeHead(202).end()
      const tool = (name, extra = {}) => ({
        name,
        description: name,
        inputSchema: { type: 'object', properties: {} },
        ...extra
      })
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
  return { seen, url: `http://127.0.0.1:${server.address().port}/mcp`, stop: () => server.close() }
}

// ---------------------------------------------------------------- L1: the list, from another server
const l1 = () =>
  check('L1', async () => {
    const d = await L.makeHome('l1')
    const a = await L.startServer(d, 'a.sock')
    const used = await startThread(a.client, d, 'used thread')
    await turn(a.client, used.id, 'L1 a turn')
    const named = await startThread(a.client, d, 'named, no turn')
    const bare = (await a.client.request('thread/start', { cwd: d.proj })).thread
    await attach('l1', d, a.sock, used.id)
    const fresh = await newInTui(a.client, 'l1')
    await new Promise((resolve) => {
      // No stdin: `codex exec` reads an open one to its end.
      const exec = spawn('codex', ['exec', '--skip-git-repo-check', 'L1 exec'], {
        cwd: d.proj,
        env: L.codexEnv(d),
        stdio: 'ignore',
        timeout: 15_000
      })
      exec.on('exit', resolve)
      exec.on('error', resolve)
    })
    // The listing server Harnu would start with no session of its own running.
    const t0 = Date.now()
    const b = await L.startServer(d, 'b.sock')
    const tServer = Date.now() - t0
    const t1 = Date.now()
    const { data, nextCursor } = await b.client.request('thread/list', LIST)
    const listMs = Date.now() - t1
    const own = (await a.client.request('thread/list', LIST)).data
    const read = async (threadId) => {
      try {
        return row((await b.client.request('thread/read', { threadId })).thread)
      } catch (e) {
        return { error: e.rpc ?? e.message }
      }
    }
    const reads = {
      used: await read(used.id),
      namedNoTurn: await read(named.id),
      unnamedNoTurn: await read(bare.id),
      unknown: await read('01990000-0000-7000-8000-000000000000'),
      malformed: await read('not-an-id')
    }
    const ids = data.map((t) => t.id)
    return {
      pass: ids.includes(used.id) && !!reads.unknown.error && !reads.used.error,
      summary: 'a second server lists and reads the threads of a running one',
      evidence: {
        listed: {
          used: ids.includes(used.id),
          namedNoTurn: ids.includes(named.id),
          unnamedNoTurn: ids.includes(bare.id),
          tuiNewNoTurn: ids.includes(fresh)
        },
        rows: data.map(row),
        sameFromItsOwnServer: own.map((t) => t.id).join() === ids.join(),
        nextCursor,
        reads,
        serverMs: tServer,
        listMs
      }
    }
  })

// ---------------------------------------------------------------- L2: instructions and MCP server
const l2 = () =>
  check('L2', async () => {
    const d = await L.makeHome('l2')
    const mcp = await mcpServer()
    const env = { [TOKEN_VAR]: TOKEN }
    const harnu = (mark) => ({
      developerInstructions: `${mark} are the instructions.`,
      config: {
        'mcp_servers.harnu': { url: mcp.url, bearer_token_env_var: TOKEN_VAR }
      }
    })
    let srv = await L.startServer(d, 'l2.sock', { env })
    let c = srv.client
    const t = await startThread(c, d, 'l2', harnu('MARK-ONE'))
    await turn(c, t.id, 'L2a CALL mcp')
    await attach('l2', d, srv.sock, t.id)
    const call = async (text) => {
      const mark = c.log.length
      await L.tuiSubmit('l2', text)
      await L.sleep(3500)
      const requests = c.log
        .slice(mark)
        .filter((e) => e.dir === 'in' && e.msg?.method && e.msg.id !== undefined)
        .map((e) => ({ method: e.msg.method, params: e.msg.params }))
      const screen = await L.tuiScreen('l2')
      return { requests, screen: screen.trim().split('\n').slice(-22) }
    }
    const look = await call('CALL mcp__harnu/look {}')
    const act = await call('CALL mcp__harnu/act {}')
    await L.tuiKeys('l2', 'Escape')
    await L.sleep(800)
    // A second client's resume with no settings, as Harnu sends after a reconnect.
    const c2 = await L.connect(srv.sock)
    await c2.request('thread/resume', { threadId: t.id, excludeTurns: true })
    await turn(c, t.id, 'L2b after a resume without settings')
    const fresh = await newInTui(c, 'l2')
    await L.tuiSubmit('l2', 'L2c in the thread of /new')
    await L.sleep(3000)
    await L.tuiKill('l2')
    const argv = (await pexec('ps', ['-axo', 'args='])).stdout
    await L.stopChild(srv.child)
    // Another run of Harnu: the same thread, with the instructions of that run, then with none.
    srv = await L.startServer(d, 'l2.sock', { env })
    c = srv.client
    await c.request('thread/resume', { threadId: t.id, excludeTurns: true, ...harnu('MARK-TWO') })
    await turn(c, t.id, 'L2d resumed with new ones')
    await L.stopChild(srv.child)
    srv = await L.startServer(d, 'l2.sock')
    c = srv.client
    await c.request('thread/resume', { threadId: t.id, excludeTurns: true })
    await turn(c, t.id, 'L2e resumed with nothing')
    await L.stopChild(srv.child)
    // A server whose token is missing: the session still starts.
    srv = await L.startServer(d, 'l2.sock')
    const noToken = await startThread(srv.client, d, 'no token', harnu('MARK-THREE'))
    const last = await turn(srv.client, noToken.id, 'L2f no token')
    await L.stopChild(srv.child)
    mcp.stop()
    const { stdout } = await pexec('grep', ['-rlF', TOKEN, d.root]).catch(() => ({ stdout: '' }))
    return {
      pass:
        mcp.seen.some((e) => e.method === 'tools/call' && e.authorized) &&
        !argv.includes(TOKEN) &&
        stdout.trim() === '',
      summary:
        'a thread takes the instructions and the HTTP MCP server; the token is on no disk or argv',
      evidence: {
        turns: await asked('L2'),
        look,
        act,
        freshThread: fresh !== t.id,
        mcp: mcp.seen,
        noTokenTurn: last.status,
        filesWithTheToken: stdout.trim().split('\n').filter(Boolean).length,
        tokenInArgv: argv.includes(TOKEN)
      }
    }
  })

// ---------------------------------------------------------------- L3: fork
const l3 = () =>
  check('L3', async () => {
    const d = await L.makeHome('l3')
    // The source stays open on its own server, as a session that runs in Harnu does.
    const home = await L.startServer(d, 'l3a.sock')
    const src = await startThread(home.client, d, 'the source')
    await turn(home.client, src.id, 'L3 one')
    await turn(home.client, src.id, 'L3 two')
    let srv = await L.startServer(d, 'l3.sock')
    let c = srv.client
    const turnsOf = async (id) =>
      (await c.request('thread/turns/list', { threadId: id, limit: 50 })).data.map((t) => t.id)
    const before = (await c.request('thread/read', { threadId: src.id })).thread
    const bytes = sha(await fs.readFile(before.path))
    const turnsBefore = await turnsOf(src.id).catch((e) => e.message)
    const forked = await c.request('thread/fork', {
      threadId: src.id,
      excludeTurns: true,
      cwd: d.proj,
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
      developerInstructions: 'MARK-FORK'
    })
    const id = forked.thread.id
    // No name of Harnu's: it has turns, so its terminal opens it.
    await attach('l3', d, srv.sock, id)
    const screen = await L.tuiScreen('l3')
    const counted = c.log
      .filter((l) => l.dir === 'in' && on('thread/tokenUsage/updated', id)(l.msg))
      .map((l) => l.msg.params.tokenUsage.total.totalTokens)
    const done = c.next(on('turn/completed', id), { what: 'the turn of the fork' })
    await L.tuiSubmit('l3', 'L3 three, in the fork')
    const t = (await done).params.turn
    await L.sleep(500)
    const after = (await c.request('thread/read', { threadId: src.id })).thread
    const listed = (await c.request('thread/list', LIST)).data
    const evidence = {
      newId: id !== src.id,
      answer: {
        sandbox: forked.sandbox,
        approvalPolicy: forked.approvalPolicy,
        forkedFromId: forked.thread.forkedFromId,
        name: forked.thread.name,
        preview: forked.thread.preview,
        source: forked.thread.source
      },
      historyOnScreen: /L3 one/.test(screen) && /L3 two/.test(screen),
      turn: t.status,
      countBeforeItsTurn: counted,
      model: await asked('L3'),
      source: {
        sameFile: sha(await fs.readFile(after.path)) === bytes,
        sameName: after.name === before.name,
        sameUpdatedAt: after.updatedAt === before.updatedAt,
        sameTurns:
          JSON.stringify(await turnsOf(src.id).catch((e) => e.message)) ===
          JSON.stringify(turnsBefore),
        turns: turnsBefore.length
      },
      forkTurns: (await turnsOf(id)).length,
      listed: listed.map(row)
    }
    // The source goes on where it was, while its fork is open.
    evidence.source.nextTurn = (await turn(home.client, src.id, 'L3 four, in the source')).status
    evidence.forkTurnsAfterIt = (await turnsOf(id)).length
    await L.stopChild(srv.child)
    await L.stopChild(home.child)
    srv = await L.startServer(d, 'l3.sock')
    c = srv.client
    const back = await c.request('thread/resume', { threadId: src.id })
    evidence.source.turnsAfterRestart = back.thread.turns?.length
    return {
      pass:
        evidence.newId &&
        evidence.historyOnScreen &&
        t.status === 'completed' &&
        evidence.source.nextTurn === 'completed' &&
        evidence.forkTurnsAfterIt === evidence.forkTurns &&
        evidence.source.sameFile &&
        evidence.source.sameTurns &&
        evidence.source.sameName,
      summary: 'a fork takes the history and a turn, and its source stays as it was',
      evidence
    }
  })

// ---------------------------------------------------------------- L4: where the settings do not reach
const l4 = () =>
  check('L4', async () => {
    const d = await L.makeHome('l4')
    const mcp = await mcpServer()
    const env = { [TOKEN_VAR]: TOKEN }
    const harnu = (mark) => ({
      developerInstructions: `${mark} are the instructions.`,
      config: { 'mcp_servers.harnu': { url: mcp.url, bearer_token_env_var: TOKEN_VAR } }
    })
    let srv = await L.startServer(d, 'l4.sock', { env })
    let c = srv.client
    // A session of the operator's own, started outside Harnu.
    const outside = await startThread(c, d, 'outside')
    await turn(c, outside.id, 'L4a started outside')
    // A `/new` thread, joined with Harnu's settings while the terminal has it open.
    await attach('l4', d, srv.sock, outside.id)
    const fresh = await newInTui(c, 'l4')
    await c.request('thread/name/set', { threadId: fresh, name: 'fresh' })
    await c.request('thread/resume', { threadId: fresh, excludeTurns: true, ...harnu('MARK-JOIN') })
    await turn(c, fresh, 'L4b joined with settings')
    await L.tuiKill('l4')
    await L.stopChild(srv.child)
    srv = await L.startServer(d, 'l4.sock', { env })
    c = srv.client
    await c.request('thread/resume', {
      threadId: outside.id,
      excludeTurns: true,
      ...harnu('MARK-LATE')
    })
    await turn(c, outside.id, 'L4c resumed in Harnu')
    await turn(c, outside.id, 'L4d its second turn')
    const compacted = c.next(on('turn/completed', outside.id), { what: 'the compaction' })
    await c.request('thread/compact/start', { threadId: outside.id })
    await compacted
    await turn(c, outside.id, 'L4e after a compaction')
    // Named, never used, opened again on another server.
    const unused = await startThread(c, d, 'unused', harnu('MARK-UNUSED'))
    await L.stopChild(srv.child)
    srv = await L.startServer(d, 'l4.sock', { env })
    c = srv.client
    await c.request('thread/resume', {
      threadId: unused.id,
      excludeTurns: true,
      ...harnu('MARK-AGAIN')
    })
    await turn(c, unused.id, 'L4f unused, opened again')
    await L.stopChild(srv.child)
    mcp.stop()
    const turns = await asked('L4')
    const of = (k) => turns.find((t) => t.user.startsWith(k))
    return {
      pass: of('L4c').harnuTools.length > 0,
      summary: 'a session started outside Harnu gets the MCP server when Harnu resumes it',
      evidence: { turns }
    }
  })

// ---------------------------------------------------------------- L5: who sees the token
const l5 = () =>
  check('L5', async () => {
    const d = await L.makeHome('l5')
    const toml = path.join(d.codexHome, 'config.toml')
    // The operator's own rule for the commands' environment. It must hold beside Harnu's.
    await fs.appendFile(toml, '\n[shell_environment_policy]\nexclude = ["OPERATORS_OWN"]\n')
    const srv = await L.startServer(d, 'l5.sock', {
      env: { [TOKEN_VAR]: TOKEN, OPERATORS_OWN: 'hidden by the operator', PLAIN: 'yes' }
    })
    const c = srv.client
    const look = `SHELL echo "token=\${${TOKEN_VAR}:+SEEN} own=\${OPERATORS_OWN:+SEEN} plain=\${PLAIN:+SEEN}"`
    const base = { approvalPolicy: 'never', sandbox: 'workspace-write' }
    const seen = async (key, id) => {
      await turn(c, id, `${look} # ${key}`)
      const calls = (await L.readJsonl(MOCK_LOG)).filter((e) => e.user?.endsWith(`# ${key}`))
      const text = calls.map((e) => e.toolOutput || '').join('')
      return /token=\S* ?own=\S* ?plain=\S*/.exec(text)?.[0]?.replace(/["\\n]+$/, '') ?? text
    }
    const plain = await startThread(c, d, 'plain', base)
    const rule = { config: { [`shell_environment_policy.set.${TOKEN_VAR}`]: '' } }
    const hiding = await startThread(c, d, 'hiding', { ...base, ...rule })
    await attach('l5', d, srv.sock, hiding.id)
    // Joined with Harnu's rule while the terminal has it open: a loaded thread takes no setting.
    const fresh = await newInTui(c, 'l5')
    await c.request('thread/name/set', { threadId: fresh, name: 'fresh' })
    await c.request('thread/resume', { threadId: fresh, excludeTurns: true, ...rule })
    const evidence = {
      asItIs: await seen('L5a', plain.id),
      withHarnusRule: await seen('L5b', hiding.id),
      threadOfNew: await seen('L5c', fresh)
    }
    await L.tuiKill('l5')
    await L.stopChild(srv.child)
    return {
      pass: /token= own= plain=SEEN/.test(evidence.withHarnusRule),
      summary: 'commands do not see the token with one setting, and the operator’s own rule holds',
      evidence
    }
  })

// ---------------------------------------------------------------- L6: the operator's own instructions
const own = (mark) => `developer_instructions = "${mark} is the rule."\n`
const l6 = () =>
  check('L6', async () => {
    const WRITES = { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
    const READS = { approvalPolicy: 'on-request', sandbox: 'read-only' }
    /** One start in a home and a project with rules of their own: what Codex says, then what it sends. */
    const start = async (
      key,
      { known = true, project = true, worktree = false, params = WRITES }
    ) => {
      const d = await L.makeHome(`l6-${key}`)
      const file = path.join(d.codexHome, 'config.toml')
      const toml = await fs.readFile(file, 'utf8')
      const trust = /\[projects[^\n]*\ntrust_level[^\n]*\n/
      await fs.writeFile(file, own('MARK-HOME') + (known ? toml : toml.replace(trust, '')))
      if (project) {
        await fs.mkdir(path.join(d.proj, '.codex'), { recursive: true })
        await fs.writeFile(path.join(d.proj, '.codex/config.toml'), own('MARK-PROJECT'))
      }
      let cwd = d.proj
      if (worktree) {
        cwd = path.join(d.root, 'wt')
        const git = (...args) => pexec('git', ['-C', d.proj, ...args])
        await git('add', '-A')
        await git('-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-qm', 'x')
        await git('worktree', 'add', '-q', cwd)
      }
      const srv = await L.startServer(d, `l6-${key}.sock`)
      const c = srv.client
      const read = async () => {
        const { config, layers } = await c.request('config/read', { cwd, includeLayers: true })
        return {
          says: config.developer_instructions,
          leftOut: layers
            .filter((l) => l.disabledReason)
            .map((l) => l.config.developer_instructions)
        }
      }
      const before = await read()
      const { thread } = await c.request('thread/start', { cwd, ...params })
      const after = await read()
      await turn(c, thread.id, `L6 ${key}`)
      await L.stopChild(srv.child)
      const trusted = trust.test(await fs.readFile(file, 'utf8'))
      return { before, after, trusted, model: (await asked(`L6 ${key}`))[0]?.marks }
    }
    const cases = {
      home: { project: false },
      project: {},
      worktree: { worktree: true },
      unknown: { known: false },
      'unknown-from-config': { known: false, params: {} }, // the home config names a sandbox that writes
      'unknown-read-only': { known: false, params: READS },
      replaced: { params: { ...WRITES, developerInstructions: 'MARK-SENT' } }
    }
    const evidence = Object.fromEntries(
      await Promise.all(Object.entries(cases).map(async ([k, v]) => [k, await start(k, v)]))
    )
    // Not of a folder the start itself trusted: once in about 90 runs its first turn still had the home
    // config's text. Harnu sends nothing of its own there (`besideOwn` in thread-params.ts).
    const model = Object.entries(evidence)
      .filter(([k]) => k !== 'unknown' && k !== 'unknown-from-config')
      .map(([, e]) => String(e.model))
    return {
      pass:
        model.join() ===
          'developer:MARK-HOME,developer:MARK-PROJECT,developer:MARK-PROJECT,developer:MARK-HOME,developer:MARK-SENT' &&
        /MARK-HOME/.test(evidence.unknown.before.says) &&
        /MARK-PROJECT/.test(evidence.unknown.before.leftOut[0]) &&
        evidence.unknown.trusted &&
        evidence['unknown-from-config'].trusted &&
        !evidence['unknown-read-only'].trusted,
      summary:
        'config/read says which rules count, and names the ones of a project it left out; a start that may write trusts an unknown folder',
      evidence
    }
  })

// ---------------------------------------------------------------- L7: one writer for each conversation
/** A plain terminal leaves a daemon and its updater behind. Only those of this home are stopped. */
async function stopDaemon(d) {
  const stop = ['app-server', 'daemon', 'stop']
  await pexec('codex', stop, { env: L.codexEnv(d) }).catch(() => {})
  const { stdout } = await pexec('ps', ['-axo', 'pid=,command='])
  for (const line of stdout.split('\n')) {
    if (line.includes(`${d.codexHome}/packages/app-server-daemon/`))
      process.kill(parseInt(line, 10))
  }
}
async function oneWriter(d) {
  // A plain terminal, as a person opens it: it keeps its conversation in a daemon of its own.
  await L.tuiStart('l7', d, [])
  await L.tuiWait('l7', /Ask Codex/, { what: 'the TUI' })
  await L.sleep(2500) // it still starts its daemon, and drops a key pressed meanwhile
  await L.tuiSubmit('l7', 'L7 hello')
  const srv = await L.startServer(d, 'l7.sock')
  let id
  for (const end = Date.now() + 30_000; !id && Date.now() < end; await L.sleep(500)) {
    id = (await srv.client.request('thread/list', LIST)).data[0]?.id
  }
  const open = () =>
    srv.client.request('thread/resume', { threadId: id, excludeTurns: true }).then(
      () => 'opened',
      (e) => e.message.replace(id, '<id>')
    )
  const whileOpen = await open()
  const copied = await srv.client
    .request('thread/fork', { threadId: id, excludeTurns: true })
    .then((r) => r.thread.id !== id)
  await L.tuiSubmit('l7', '/quit')
  await L.tuiWait('l7', /tui exited/, { what: 'the end of the terminal' })
  const quit = Date.now()
  const afterQuit = await open()
  let last = afterQuit
  while (last !== 'opened' && Date.now() - quit < 120_000) {
    await L.sleep(1000)
    last = await open()
  }
  const heldForSeconds = Math.round((Date.now() - quit) / 1000)
  await L.stopChild(srv.child)
  return {
    pass: /already has an active writer/.test(whileOpen) && copied && last === 'opened',
    summary:
      'a conversation a plain terminal has open is refused, also for a while after it quit; a copy is not',
    evidence: { whileOpen, copied, afterQuit, last, heldForSeconds }
  }
}
const l7 = () =>
  check('L7', async () => {
    const d = await L.makeHome('l7')
    try {
      return await oneWriter(d)
    } finally {
      await stopDaemon(d)
    }
  })

await Promise.all([l1(), l2(), l3(), l4(), l5(), l6(), l7()])
await L.cleanup()
const d = L.homeDirs('version')
await fs.mkdir(d.codexHome, { recursive: true })
await fs.mkdir(d.home, { recursive: true })
const { stdout } = await pexec('codex', ['--version'], { env: L.codexEnv(d) })
await fs.mkdir(L.RESULTS_DIR, { recursive: true })
const file = path.join(L.RESULTS_DIR, `${new Date().toISOString().slice(0, 10)}-listing.json`)
let text = JSON.stringify(
  { date: new Date().toISOString(), codex: stdout.trim(), results },
  null,
  2
)
for (const p of [await fs.realpath(L.SPIKE_DIR), L.SPIKE_DIR]) text = text.split(p).join('$SPIKE')
if (text.includes(TOKEN)) throw new Error('the token is in the results: nothing written')
await fs.writeFile(file, text + '\n')
console.log('wrote', file)
process.exit(Object.values(results).every((r) => r.pass) ? 0 : 1)
