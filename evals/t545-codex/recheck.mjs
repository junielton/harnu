// T545 F5, task 2.1: the checks R1 to R9 on the installed Codex, beside S1 to S10 (scenarios.mjs).
// Harnu is played by this harness. Every Codex process runs with HOME and CODEX_HOME under $SPIKE_DIR,
// the model is mock-llm.mjs. Each check has a home of its own and they run at the same time.
// Writes <RESULTS_DIR>/<date>-recheck.json. Run it with SCENARIOS=recheck.mjs ./run.sh.
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as L from './lib.mjs'
import { RpcClient } from './rpc.mjs'

const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
const MOCK_LOG = path.join(L.SPIKE_DIR, 'mock-llm.log')
// Codex's workspace-write sandbox lets a command write under /tmp and $TMPDIR, where SPIKE_DIR usually
// is. What must be outside the sandbox goes here instead.
const OUTSIDE = process.env.OUTSIDE_DIR
if (!OUTSIDE) throw new Error('OUTSIDE_DIR must be set: a folder that is not under /tmp or $TMPDIR')
const results = {}

async function check(id, fn) {
  if (only && !only.has(id)) return
  try {
    results[id] = await fn()
  } catch (e) {
    results[id] = { pass: false, summary: 'harness error: ' + e.message, screen: e.screen }
  }
  const { pass, summary } = results[id]
  console.log(`${id}: ${pass === true ? 'PASS' : pass === false ? 'FAIL' : pass} — ${summary}`)
}

const on = (method, threadId) => (m) =>
  m.method === method && (!threadId || m.params?.threadId === threadId)
const isApproval = (m) => /requestApproval$/.test(m.method ?? '') && m.id !== undefined

async function attach(name, d, sock, id, extra = []) {
  await L.tuiStart(name, d, ['--remote', 'unix://' + sock, 'resume', id, ...extra])
  await L.tuiWait(name, /Ask Codex|Working|esc to interrupt/, { what: 'the TUI' })
}

async function startThread(c, d, params = {}, name = 'recheck') {
  const r = await c.request('thread/start', { cwd: d.proj, ...params })
  await c.request('thread/name/set', { threadId: r.thread.id, name })
  return r
}

async function turn(c, threadId, text, { timeoutMs = 25000 } = {}) {
  const done = c.next(on('turn/completed', threadId), { timeoutMs, what: `the end of "${text}"` })
  await c.request('turn/start', { threadId, input: [{ type: 'text', text }] })
  return (await done).params.turn
}

const reply = (t) =>
  (t.items || [])
    .filter((i) => i.type === 'agentMessage')
    .map((i) => i.text)
    .join(' | ')

/** What each turn really ran under, from the thread's own rollout file. */
async function turnContexts(p) {
  return (await L.readJsonl(p))
    .filter((e) => e.type === 'turn_context')
    .map(({ payload: x }) => ({
      approval: x.approval_policy,
      sandbox: x.sandbox_policy?.type ?? x.sandbox_policy,
      model: x.model,
      effort: x.effort
    }))
}

const brief = (m) => {
  const p = m.params ?? {}
  const item = p.item ? `${p.item.type}:${p.item.id}` : undefined
  return {
    method: m.method,
    ...(m.id !== undefined ? { id: m.id } : {}),
    ...(p.threadId ? { threadId: p.threadId } : {}),
    ...(item ? { item } : {}),
    ...(p.itemId ? { itemId: p.itemId } : {}),
    ...(p.status ? { status: p.status } : {}),
    ...(p.requestId !== undefined ? { requestId: p.requestId } : {}),
    ...(p.turn ? { turn: p.turn.status } : {})
  }
}
const inbound = (c, from = 0) =>
  c.log
    .slice(from)
    .filter((e) => e.dir === 'in' && e.msg?.method)
    .map((e) => e.msg)

// ---------------------------------------------------------------- R1
const r1 = () => async () => {
  const d = await L.makeHome('r1')
  const dir = path.join(d.root, 'Application Support', 'codex')
  await fs.mkdir(dir, { recursive: true })
  const srv = await L.startServer(d, 'Application Support/codex/0a1b2c3d.sock')
  const { thread } = await startThread(srv.client, d)
  await attach('r1', d, srv.sock, thread.id)
  const done = srv.client.next(on('turn/completed', thread.id), { what: 'turn/completed' })
  await L.tuiSubmit('r1', 'typed over a socket path with a space')
  const t = (await done).params.turn
  return {
    pass: t.status === 'completed',
    summary: 'the server listens on, and the TUI attaches to, a socket path that holds a space',
    evidence: { socketPath: srv.sock, bytes: Buffer.byteLength(srv.sock), turn: t.status }
  }
}

// ---------------------------------------------------------------- R2
const r2 = () => async () => {
  const d = await L.makeHome('r2')
  let srv = await L.startServer(d, 'r2.sock')
  const plain = await startThread(srv.client, d)
  const high = await startThread(srv.client, d, { config: { model_reasoning_effort: 'high' } })
  const id = high.thread.id
  await turn(srv.client, plain.thread.id, 'R2 plain')
  await attach('r2', d, srv.sock, id)
  const typed = srv.client.next(on('turn/completed', id), { what: 'turn/completed' })
  await L.tuiSubmit('r2', 'R2 high from the TUI')
  await typed
  await L.tuiKill('r2')
  await L.stopChild(srv.child)
  srv = await L.startServer(d, 'r2.sock')
  const resumedPlain = await srv.client.request('thread/resume', { threadId: id })
  await turn(srv.client, id, 'R2 resumed as it was')
  await L.stopChild(srv.child)
  srv = await L.startServer(d, 'r2.sock')
  const resumedLow = await srv.client.request('thread/resume', {
    threadId: id,
    config: { model_reasoning_effort: 'low' }
  })
  await attach('r2b', d, srv.sock, id)
  const typed2 = srv.client.next(on('turn/completed', id), { what: 'turn/completed' })
  await L.tuiSubmit('r2b', 'R2 low after a resume')
  await typed2
  const mock = (await L.readJsonl(MOCK_LOG)).filter((e) => /^R2 /.test(e.user ?? ''))
  const sent = Object.fromEntries(mock.map((e) => [e.user, e.effort]))
  return {
    pass: sent['R2 high from the TUI'] === 'high' && sent['R2 low after a resume'] === 'low',
    summary:
      'config.model_reasoning_effort sets the effort the model is asked for, also from the TUI',
    evidence: {
      answers: {
        plain: plain.reasoningEffort,
        high: high.reasoningEffort,
        resumedAsItWas: resumedPlain.reasoningEffort,
        resumedWithLow: resumedLow.reasoningEffort
      },
      effortInTheModelRequest: sent,
      turnContexts: await turnContexts(high.thread.path)
    }
  }
}

// ---------------------------------------------------------------- R3
const r3 = () => async () => {
  const d = await L.makeHome('r3')
  const srv = await L.startServer(d, 'r3.sock')
  const c = srv.client
  const run = async (tui, extra, text) => {
    const { thread } = await startThread(c, d)
    const mark = c.log.length
    const done = c.next(on('turn/completed', thread.id), { what: `the turn of ${tui}` })
    await attach(tui, d, srv.sock, thread.id, extra)
    await done
    await L.sleep(2500)
    const seen = inbound(c, mark)
    const asked = (await L.readJsonl(MOCK_LOG)).filter((e) => e.user === text).length
    return {
      argvAfterTheId: extra,
      turnsOnTheThread: seen.filter(on('turn/started', thread.id)).length,
      turnsElsewhere: seen.filter(
        (m) => m.method === 'turn/started' && m.params.threadId !== thread.id
      ).length,
      modelRequests: asked
    }
  }
  const [plain, dashed, flags] = [
    await run('r3a', ['R3 first prompt, two words'], 'R3 first prompt, two words'),
    await run('r3b', ['--', '-R3 starts with a dash'], '-R3 starts with a dash'),
    await run(
      'r3c',
      ['--no-alt-screen', '--', 'R3 after a flag\nand a second line'],
      'R3 after a flag\nand a second line'
    )
  ]
  const once = (r) => r.turnsOnTheThread === 1 && r.turnsElsewhere === 0 && r.modelRequests === 1
  return {
    pass: [plain, dashed, flags].every(once),
    summary:
      '`resume <id> "<prompt>"` runs the prompt once on that thread; `--` lets it start with a dash',
    evidence: { plain, dashed, flags }
  }
}

// ---------------------------------------------------------------- R4
const POSTURES = {
  ask: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
  'read-only': { approvalPolicy: 'on-request', sandbox: 'read-only' },
  'read-only-never': { approvalPolicy: 'never', sandbox: 'read-only' },
  bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
  none: {}
}
// What the operator may have saved in config.toml: looser than Harnu's posture, or tighter. (0.180.0
// refuses to start with `approval_policy = "untrusted"` in config.toml: "is no longer supported".)
const SAVED = {
  loose: ['never', 'danger-full-access'],
  tight: ['on-request', 'read-only']
}
const SANDBOX_TYPE = {
  'workspace-write': ['workspaceWrite', 'workspace-write'],
  'read-only': ['readOnly', 'read-only'],
  'danger-full-access': ['dangerFullAccess', 'danger-full-access']
}

async function r4Home(name, [approval, sandbox]) {
  const d = await L.makeHome(name)
  const file = path.join(d.codexHome, 'config.toml')
  const toml = (await fs.readFile(file, 'utf8'))
    .replace(/^approval_policy = .*$/m, `approval_policy = "${approval}"`)
    .replace(/^sandbox_mode = .*$/m, `sandbox_mode = "${sandbox}"`)
  await fs.writeFile(file, toml)
  return d
}

async function r4Case(home, posture) {
  const label = `r4-${home}-${posture}`
  const params = POSTURES[posture]
  const d = await r4Home(label, SAVED[home])
  const out = path.join(OUTSIDE, label)
  await fs.rm(out, { recursive: true, force: true })
  await fs.mkdir(out, { recursive: true })
  const answered = []
  const watch = (c) =>
    c.on('serverRequest', (m) => {
      answered.push(m.method)
      c.respond(m.id, { decision: 'decline' })
    })
  const settings = (r) => ({ approvalPolicy: r.approvalPolicy, sandbox: r.sandbox?.type })
  const typed = async (c, tui, id, text) => {
    const from = answered.length
    const done = c.next(on('turn/completed', id), {
      what: `the end of "${text}"`,
      timeoutMs: 30000
    })
    await L.tuiSubmit(tui, text)
    await done
    return answered.length - from
  }
  let srv = await L.startServer(d, 's.sock')
  watch(srv.client)
  const started = await startThread(srv.client, d, params)
  const id = started.thread.id
  await attach(label + 'a', d, srv.sock, id)
  const attached = await (
    await L.connect(srv.sock, 'reader')
  ).request('thread/resume', { threadId: id })
  const plainAsked = await typed(srv.client, label + 'a', id, `SHELL touch '${out}/plain'`)
  const escalatedAsked = await typed(srv.client, label + 'a', id, `ESC touch '${out}/escalated'`)
  const settingsUpdates = inbound(srv.client)
    .filter((m) => m.method === 'thread/settings/updated')
    .map((m) => ({
      approvalPolicy: m.params.threadSettings.approvalPolicy,
      sandbox: m.params.threadSettings.sandboxPolicy.type
    }))
  await L.tuiKill(label + 'a')
  await L.stopChild(srv.child)
  // A resume in a new server, as Harnu does it: the same posture is sent again.
  srv = await L.startServer(d, 's.sock')
  watch(srv.client)
  const resumed = await srv.client.request('thread/resume', { threadId: id, ...params })
  await attach(label + 'b', d, srv.sock, id)
  const afterResume = await (
    await L.connect(srv.sock, 'reader')
  ).request('thread/resume', {
    threadId: id
  })
  const plainAsked2 = await typed(srv.client, label + 'b', id, `SHELL touch '${out}/plain2'`)
  const contexts = await turnContexts(started.thread.path)
  await L.tuiKill(label + 'b')
  await L.stopChild(srv.child)
  const wantSandbox = SANDBOX_TYPE[params.sandbox] ?? []
  const holds =
    posture === 'none' ||
    ([started, attached, resumed, afterResume].every(
      (r) => r.approvalPolicy === params.approvalPolicy && wantSandbox.includes(r.sandbox?.type)
    ) &&
      contexts.length === 3 &&
      contexts.every(
        (x) => x.approval === params.approvalPolicy && wantSandbox.includes(x.sandbox)
      ))
  return {
    saved: SAVED[home].join(' + '),
    posture,
    holds,
    started: settings(started),
    attached: settings(attached),
    resumed: settings(resumed),
    afterResume: settings(afterResume),
    turnContexts: contexts.map((x) => `${x.approval} + ${x.sandbox}`),
    settingsUpdates,
    outsideWrite: { ran: existsSync(path.join(out, 'plain')), asked: plainAsked },
    escalatedWrite: { ran: existsSync(path.join(out, 'escalated')), asked: escalatedAsked },
    outsideWriteAfterResume: { ran: existsSync(path.join(out, 'plain2')), asked: plainAsked2 }
  }
}

const r4 = () => async () => {
  const cases = await Promise.all(
    Object.keys(SAVED).flatMap((home) =>
      Object.keys(POSTURES).map((posture) =>
        r4Case(home, posture).catch((e) => ({
          posture,
          saved: SAVED[home].join(' + '),
          holds: false,
          error: e.message,
          screen: e.screen
        }))
      )
    )
  )
  return {
    pass: cases.every((x) => x.holds),
    summary: `after the TUI attaches, and after a resume, each turn runs under the posture Harnu set: ${cases.filter((x) => x.holds).length} of ${cases.length}`,
    evidence: { cases }
  }
}

// ---------------------------------------------------------------- R5
const r5 = () => async () => {
  const d = await L.makeHome('r5', { extraToml: '\n[features]\nrequest_permissions_tool = true\n' })
  const out = path.join(OUTSIDE, 'r5')
  await fs.rm(out, { recursive: true, force: true })
  await fs.mkdir(out, { recursive: true })
  const srv = await L.startServer(d, 'r5.sock')
  const c = srv.client
  const { thread } = await startThread(c, d, POSTURES.ask)
  const ask = `CALL request_permissions ${JSON.stringify({
    reason: 'the recheck writes outside',
    permissions: { file_system: { write: [out] } }
  })}`
  const run = async (file, answer) => {
    const asked = c.next(isApproval, { what: 'a permission request', timeoutMs: 12000 })
    const mark = c.log.length
    const done = turn(c, thread.id, `${ask} >>> SHELL touch '${out}/${file}'`)
    done.catch(() => {})
    const q = await asked
    const others = []
    const more = (m) => {
      if (m.id === q.id) return
      others.push(m.method)
      c.respond(m.id, { decision: 'decline' })
    }
    c.on('serverRequest', more)
    const sent = answer(q)
    if (sent.error) c.respondError(q.id, sent.error.code, sent.error.message)
    else c.respond(q.id, sent)
    const t = await done
    c.off('serverRequest', more)
    return {
      request: { method: q.method, params: q.params },
      answer: sent,
      resolved: inbound(c, mark).some(on('serverRequest/resolved', thread.id)),
      otherRequests: others,
      wrote: existsSync(path.join(out, file)),
      turn: t.status,
      reply: reply(t)
    }
  }
  const allow = await run('allow', (q) => ({ permissions: q.params.permissions, scope: 'turn' }))
  const next = await turn(c, thread.id, `SHELL touch '${out}/next-turn'`)
  const deny = await run('deny', () => ({ permissions: {}, scope: 'turn' }))
  const told = (await L.readJsonl(MOCK_LOG))
    .filter((e) => /^CALL request_permissions/.test(e.user ?? '') && e.toolOutput)
    .map((e) => e.toolOutput)
  return {
    pass:
      allow.wrote &&
      !deny.wrote &&
      !existsSync(path.join(out, 'next-turn')) &&
      deny.turn === 'completed',
    summary:
      'allow for one turn: { permissions: <the ones asked for>, scope: "turn" }; deny: { permissions: {}, scope: "turn" }',
    evidence: {
      allow,
      nextTurn: { wrote: existsSync(path.join(out, 'next-turn')), reply: reply(next) },
      deny,
      toolOutputsTheModelGot: told
    }
  }
}

// ---------------------------------------------------------------- R6
const r6 = () => async () => {
  const d = await L.makeHome('r6')
  const srv = await L.startServer(d, 'r6.sock')
  const c = srv.client
  const untrusted = { approvalPolicy: 'untrusted', sandbox: 'workspace-write' }
  const pending = async (client, id, file) => {
    const asked = client.next((m) => isApproval(m) && m.params.threadId === id, {
      what: 'a request'
    })
    const r = await client.request('turn/start', {
      threadId: id,
      input: [{ type: 'text', text: `SHELL touch ${file}` }]
    })
    return { q: await asked, turnId: r.turn.id }
  }
  // (a) the turn is interrupted while the request waits
  const a = await startThread(c, d, untrusted)
  const pa = await pending(c, a.thread.id, 'r6-a')
  const markA = c.log.length
  const endA = c.next(on('turn/completed', a.thread.id), {
    what: 'the end of the interrupted turn'
  })
  await c.request('turn/interrupt', { threadId: a.thread.id, turnId: pa.turnId })
  await endA
  await L.sleep(500)
  const interrupted = inbound(c, markA).map(brief)
  // (b) Esc in the TUI while the request waits
  const b = await startThread(c, d, untrusted)
  await attach('r6b', d, srv.sock, b.thread.id)
  await pending(c, b.thread.id, 'r6-b')
  await L.tuiWait('r6b', /Would you like to run/, { what: 'the prompt' })
  const markB = c.log.length
  const endB = c.next(on('turn/completed', b.thread.id), { what: 'the end of the turn after Esc' })
  // The prompt ignores a key that lands in the instant it opens.
  await L.sleep(1200)
  await L.tuiKeys('r6b', 'Escape')
  await endB.catch(async (e) => {
    throw Object.assign(e, { screen: await L.tuiScreen('r6b') })
  })
  await L.sleep(500)
  const escaped = inbound(c, markB)
    .filter((m) => m.params?.threadId === b.thread.id)
    .map(brief)
  await L.tuiKill('r6b')
  // (c) Harnu's connection drops while the request waits, then comes back
  const e = await startThread(c, d, untrusted)
  const c2 = await L.connect(srv.sock, 'harnu')
  await c2.request('thread/resume', { threadId: e.thread.id })
  const pe = await pending(c2, e.thread.id, 'r6-c')
  c.close()
  c2.close()
  await L.sleep(500)
  const c3 = await RpcClient.connect('harnu-again', srv.sock)
  await c3.initialize(false)
  await L.sleep(1000)
  const beforeSubscribe = inbound(c3).filter(isApproval).length
  const again = c3
    .next(isApproval, { what: 'the request again', timeoutMs: 6000 })
    .catch(() => null)
  const res = await c3.request('thread/resume', { threadId: e.thread.id })
  const q2 = await again
  const order = c3.log
    .filter((x) => x.dir === 'in')
    .map((x) => (x.msg.method ? brief(x.msg) : { answer: x.msg.id }))
  let ran = null
  let resolvedAfterAnswer = null
  if (q2) {
    const end = c3.next(on('turn/completed', e.thread.id), { what: 'the end of the turn' })
    const markE = c3.log.length
    c3.respond(q2.id, { decision: 'accept' })
    await end
    ran = existsSync(path.join(d.proj, 'r6-c'))
    resolvedAfterAnswer = inbound(c3, markE).filter(on('serverRequest/resolved')).map(brief)
  }
  // (d) a new turn is asked for while the request waits
  const f = await startThread(c3, d, untrusted)
  const pf = await pending(c3, f.thread.id, 'r6-d')
  const markF = c3.log.length
  const second = await c3
    .request('turn/start', {
      threadId: f.thread.id,
      input: [{ type: 'text', text: 'R6 second turn' }]
    })
    .then(
      (r) => ({ turnId: r.turn.id, sameTurn: r.turn.id === pf.turnId }),
      (err) => ({ error: err.message })
    )
  await L.sleep(1500)
  const duringSecond = inbound(c3, markF).map(brief)
  const resolvedOn = (list) => list.some((m) => m.method === 'serverRequest/resolved')
  return {
    pass: resolvedOn(interrupted) && resolvedOn(escaped) && !!q2 && ran === true,
    summary: `an interrupted turn resolves its request; after a reconnect and thread/resume the request ${q2 ? 'is sent again' : 'is not sent again'}`,
    evidence: {
      interrupted,
      escapedInTheTui: escaped,
      reconnect: {
        firstId: pe.q.id,
        requestsBeforeResume: beforeSubscribe,
        sentAgain: q2
          ? { id: q2.id, sameParams: JSON.stringify(q2.params) === JSON.stringify(pe.q.params) }
          : null,
        resumeStatus: res.thread.status,
        inboundOrder: order,
        ran,
        resolvedAfterAnswer
      },
      secondTurnWhilePending: { answer: second, seen: duringSecond }
    }
  }
}

// ---------------------------------------------------------------- R7
const r7 = () => async () => {
  const run = async (name, extraToml, prompts) => {
    const d = await L.makeHome(name, { extraToml })
    const out = path.join(OUTSIDE, name)
    await fs.rm(out, { recursive: true, force: true })
    await fs.mkdir(out, { recursive: true })
    await fs.writeFile(path.join(out, 'old.txt'), 'one\ntwo\n')
    await fs.writeFile(path.join(out, 'gone.txt'), 'bye\n')
    const srv = await L.startServer(d, 's.sock')
    const c = srv.client
    const { thread } = await startThread(c, d, POSTURES.ask)
    const seen = []
    c.on('serverRequest', (m) => c.respond(m.id, { decision: 'accept' }))
    for (const p of prompts(out)) {
      const mark = c.log.length
      const t = await turn(c, thread.id, p)
      const all = inbound(c, mark)
      const req = all.findIndex(on('item/fileChange/requestApproval'))
      const itemId = all[req]?.params.itemId
      const start = all.findIndex(
        (m) =>
          m.method === 'item/started' &&
          m.params.item.type === 'fileChange' &&
          m.params.item.id === itemId
      )
      const patched = all
        .map((m, i) => ({ m, i }))
        .filter(({ m }) => m.method === 'item/fileChange/patchUpdated')
      seen.push({
        prompt: p.slice(0, 40),
        turn: t.status,
        startedFirst: req >= 0 && start >= 0 && start < req,
        request: all[req]?.params,
        changesAtStart: all[start]?.params.item.changes,
        patchUpdated: patched.map(({ m, i }) => ({
          beforeRequest: i < req,
          afterStarted: start >= 0 && i > start,
          sameItem: m.params.itemId === itemId,
          files: m.params.changes.map((x) => `${x.kind.type} ${x.diff.length}`)
        })),
        changesAtEnd: all
          .find((m) => m.method === 'item/completed' && m.params.item.id === itemId)
          ?.params.item.changes.map((x) => x.kind.type)
      })
    }
    await L.stopChild(srv.child)
    return seen
  }
  const text = (out) =>
    `*** Begin Patch\n*** Add File: ${out}/new.txt\n+new\n*** Update File: ${out}/old.txt\n@@\n one\n-two\n+three\n*** Delete File: ${out}/gone.txt\n*** End Patch\n`
  const [plain, streaming] = await Promise.all([
    run('r7', '', (out) => [
      `PATCH ${out}/a.txt`,
      `PATCHTEXT ${JSON.stringify(text(out))}`,
      `PATCHSTREAM ${out}/s.txt`
    ]),
    run('r7s', '\n[features]\napply_patch_streaming_events = true\n', (out) => [
      `PATCHSTREAM ${out}/s.txt`
    ])
  ])
  const all = [...plain, ...streaming]
  return {
    pass: all.every((x) => x.startedFirst && x.changesAtStart?.length > 0),
    summary: `item/started with the changes came before the request in ${all.filter((x) => x.startedFirst).length} of ${all.length}; patchUpdated: ${plain.flatMap((x) => x.patchUpdated).length} by default, ${streaming.flatMap((x) => x.patchUpdated).length} with apply_patch_streaming_events on`,
    evidence: { byDefault: plain, withStreamingEvents: streaming }
  }
}

// ---------------------------------------------------------------- R8
/** The threads a message ties to a parent: [child, parent], from the three places Codex says it. */
function linksOf(m) {
  const { item, thread, threadId } = m.params ?? {}
  if (m.method === 'thread/started' && thread.parentThreadId)
    return [{ by: 'thread/started', child: thread.id, parent: thread.parentThreadId }]
  if (item?.type === 'collabAgentToolCall')
    return item.receiverThreadIds.map((child) => ({
      by: `${m.method} collabAgentToolCall`,
      child,
      parent: item.senderThreadId
    }))
  if (item?.type === 'subAgentActivity')
    return [{ by: `${m.method} subAgentActivity`, child: item.agentThreadId, parent: threadId }]
  return []
}

const r8 = () => async () => {
  const run = async (name, extraToml, spawn) => {
    const d = await L.makeHome(name, { extraToml })
    const srv = await L.startServer(d, 's.sock')
    const c = srv.client
    const { thread } = await startThread(c, d, {
      approvalPolicy: 'untrusted',
      sandbox: 'workspace-write'
    })
    await attach(name, d, srv.sock, thread.id)
    const known = new Set([thread.id])
    const spawnAndAsk = async (prompt, depth) => {
      const mark = c.log.length
      const asked = c
        .next((m) => isApproval(m) && !known.has(m.params.threadId), {
          what: 'a request of a subagent',
          timeoutMs: 8000
        })
        .catch(() => null)
      await c.request('turn/start', {
        threadId: thread.id,
        input: [{ type: 'text', text: prompt }]
      })
      const q = await asked
      if (!q) return { depth, request: null, seen: inbound(c, mark).map(brief) }
      const child = q.params.threadId
      known.add(child)
      const read = await c.request('thread/read', { threadId: child }).catch((e) => ({ e }))
      const all = inbound(c, mark)
      const at = all.indexOf(q)
      const links = all.flatMap((m, i) =>
        linksOf(m).map((l) => ({ ...l, beforeTheRequest: i < at }))
      )
      const file = /touch (\S+?)'?$/.exec(q.params.command ?? '')?.[1]
      const sessionStatus = all.slice(0, at).filter(on('thread/status/changed', thread.id)).at(-1)
      const resolved = c.next(on('serverRequest/resolved', child), { what: 'resolved' })
      const ended = c.next(on('turn/completed', child), { what: "the end of the subagent's turn" })
      c.respond(q.id, { decision: 'accept' })
      await resolved
      await ended
      return {
        depth,
        request: { method: q.method, threadId: child, command: q.params.command },
        carriesTheSessionsId: child === thread.id,
        links: links.filter((l) => l.child === child),
        chainBefore: links.filter((l) => l.beforeTheRequest).map((l) => `${l.child} < ${l.parent}`),
        threadReadParent: read.thread?.parentThreadId ?? read.e?.message ?? null,
        sessionStatusWhileItWaits: sessionStatus?.params.status ?? null,
        ran: file ? existsSync(path.join(d.proj, file)) : null
      }
    }
    const rows = []
    const prompts = [0, 1, 2, 3].map((i) => [spawn(`ESC touch ${name}-${i}`, i), 1])
    prompts.push([spawn(spawn(`ESC touch ${name}-grand`, 8), 9), 2])
    for (const [prompt, depth] of prompts) {
      rows.push(await spawnAndAsk(prompt, depth))
      if (!rows.at(-1).request) break
    }
    const childNotifications = [
      ...new Set(
        inbound(c)
          .filter((m) => m.params?.threadId && m.params.threadId !== thread.id)
          .map((m) => m.method)
      )
    ]
    await L.tuiKill(name)
    await L.stopChild(srv.child)
    const all = inbound(c)
    const linkAt = all.findIndex((m) => linksOf(m).length > 0)
    const turnAt = all.findIndex(
      (m) => m.method === 'turn/started' && m.params.threadId !== thread.id
    )
    return {
      sessionThread: thread.id,
      linkBeforeFirstTurn: linkAt >= 0 && turnAt >= 0 && linkAt < turnAt,
      firstLink: linkAt >= 0 ? { method: all[linkAt].method, item: all[linkAt].params.item } : null,
      rows,
      childNotifications
    }
  }
  const v1 = (message) => `CALL multi_agent_v1/spawn_agent ${JSON.stringify({ message })}`
  const v2 = (message, i) =>
    `CALL collaboration/spawn_agent ${JSON.stringify({ fork_turns: 'none', task_name: `task_${i}`, message })}`
  const [byDefault, multiAgentV2] = await Promise.all([
    run('r8', '\n[agents]\nmax_depth = 3\n', v1),
    run('r8v2', '\n[features]\nmulti_agent_v2 = true\n', v2)
  ])
  const placed = (x) =>
    x.rows.filter(
      (r) =>
        r.request &&
        (r.links.some((l) => l.beforeTheRequest) ||
          /^[0-9a-f-]{36}$/.test(r.threadReadParent ?? ''))
    )
  // multi_agent_v2 (off by default) encrypts the subagent's task, so the mock's subagent never asks. What
  // it can show is whether the link comes before the subagent's first turn.
  const v2Linked = multiAgentV2.linkBeforeFirstTurn
  const before = (x) => x.rows.filter((r) => r.links?.some((l) => l.beforeTheRequest)).length
  return {
    pass: placed(byDefault).length === byDefault.rows.length,
    summary: `a subagent's request carries ${byDefault.rows.some((r) => r.carriesTheSessionsId) ? "the parent's" : 'its own'} thread id. By default a notification had linked it to its parent before the request in ${before(byDefault)} of ${byDefault.rows.length}; with multi_agent_v2 on, subAgentActivity linked it before its first turn: ${v2Linked}`,
    evidence: { byDefault, multiAgentV2 }
  }
}

// ---------------------------------------------------------------- R9
/** What Codex says about a thread the terminal opens, and about every other thread. */
const r9 = () => async () => {
  const run = async (name, steps, extraToml = '') => {
    const d = await L.makeHome(name, { extraToml })
    const srv = await L.startServer(d, 's.sock')
    const c = srv.client
    const { thread } = await startThread(c, d, {}, 'zebra')
    await attach(name, d, srv.sock, thread.id)
    await turn(c, thread.id, 'hello')
    const rows = {}
    /** What came for a thread but the first one, or of the kinds that tell a thread was opened. */
    const step = async (what, act, wait = 1800) => {
      const mark = c.log.length
      await act()
      await L.sleep(wait)
      rows[what] = inbound(c, mark)
        .filter((m) => /^thread\/(started|goal\/)/.test(m.method))
        .map((m) => {
          const t = m.params.thread
          return t
            ? {
                method: m.method,
                threadSource: t.threadSource,
                ephemeral: t.ephemeral,
                parent: t.parentThreadId ?? null,
                forkedFrom: t.forkedFromId ?? null,
                first: t.id === thread.id
              }
            : { method: m.method, first: m.params.threadId === thread.id }
        })
      return rows[what]
    }
    await steps({ c, d, srv, first: thread.id, step, type: (t) => L.tuiSubmit(name, t) })
    await L.tuiKill(name)
    await L.stopChild(srv.child)
    return rows
  }
  const pick = async (name, type) => {
    await type('/resume')
    await L.sleep(1200)
    await L.tuiType(name, 'zebra')
    await L.sleep(900)
    await L.tuiKeys(name, 'Enter')
  }
  const spawn = `CALL multi_agent_v1/spawn_agent ${JSON.stringify({ message: 'hi' })}`
  const extra = {}
  const [opened, others, goalsOff] = await Promise.all([
    run('r9', async ({ c, first, step, type }) => {
      const [made] = await step('/new', () => type('/new'))
      extra.newIsNotTheFirst = made?.first === false
      const next = c.log.findLast((e) => e.msg?.method === 'thread/started').msg.params.thread.id
      const join = () =>
        c.request('thread/resume', { threadId: next, excludeTurns: true }).then(
          () => 'joined',
          (e) => e.message.split(next).join('<id>')
        )
      extra.emptyThreadUnnamed = await join()
      await c.request('thread/name/set', { threadId: next, name: 'next' })
      extra.emptyThreadNamed = await join()
      await step('a turn in the new thread', () => type('hello again'))
      await step('/resume', () => pick('r9', type))
      const asked = c.next((m) => isApproval(m) && m.params.threadId === first, {
        what: 'a request'
      })
      await type('ESC touch r9.txt')
      const q = await asked
      const resent = c.next((m) => isApproval(m), { what: 'the request again' })
      await step('Harnu joins it again while a request waits', () =>
        c.request('thread/resume', { threadId: first, excludeTurns: true })
      )
      extra.pendingRequestSentAgain = (await resent).id === q.id
      const done = c.next(on('turn/completed', first), { what: 'the end' })
      c.respond(q.id, { decision: 'accept' })
      await done
    }),
    run('r9b', async ({ c, step, type }) => {
      await step('a subagent', () => type(spawn), 3000)
      extra.subagentSpawned = inbound(c).some((m) => linksOf(m).length > 0)
      await step('/fork', () => type('/fork'))
      await step('/clear', () => type('/clear'))
      await step('a turn before /side', () => type('hello once more'))
      await step('/side', () => type('/side hello'), 2500)
    }),
    run(
      'r9c',
      async ({ step, type }) => {
        await step('/new', () => type('/new'))
        await step('a turn in it', () => type('hello again'))
        await step('/resume', () => pick('r9c', type))
      },
      '\n[features]\ngoals = false\n'
    )
  ])
  const users = (rows) => rows.filter((r) => r.threadSource === 'user' && !r.ephemeral && !r.parent)
  const pass =
    users(opened['/new']).length === 1 &&
    users(others['/fork']).length === 1 &&
    users(others['/clear']).length === 1 &&
    users(others['a subagent']).length === 0 &&
    extra.subagentSpawned &&
    others['/side'].length > 0 &&
    users(others['/side']).length === 0 &&
    opened['/resume'].some((r) => /goal/.test(r.method) && r.first) &&
    extra.emptyThreadNamed === 'joined' &&
    extra.pendingRequestSentAgain
  return {
    pass,
    summary: `/new, /clear and /fork send thread/started with threadSource "user"; a subagent sends none, and /side sends one that is ephemeral. /resume sends only a goal notification of the thread it opens, and with the goals feature off ${goalsOff['/resume'].length ? 'too' : 'nothing'}. An empty thread can be joined once it has a name`,
    evidence: { opened, others, goalsOff, ...extra }
  }
}

function scrub(v) {
  let s = JSON.stringify(v)
  for (const [a, b] of [
    [real, '$SPIKE_DIR'],
    [L.SPIKE_DIR, '$SPIKE_DIR'],
    [OUTSIDE, '$OUTSIDE'],
    [os.homedir(), '~'],
    [os.hostname(), '<host>'],
    [os.hostname().replace(/\.local$/, ''), '<host>']
  ])
    if (a) s = s.split(a).join(b)
  s = s.replace(/(\/private)?\/tmp\/claude-\d+\/[^"\s\\]*/g, '$SCRATCH')
  return JSON.parse(s)
}

const real = await fs.realpath(L.SPIKE_DIR)
try {
  await fs.mkdir(OUTSIDE, { recursive: true })
  await Promise.all(
    Object.entries({
      R1: r1(),
      R2: r2(),
      R3: r3(),
      R5: r5(),
      R6: r6(),
      R7: r7(),
      R8: r8(),
      R9: r9()
    }).map(([id, fn]) => check(id, fn))
  )
  await check('R4', r4())
} finally {
  await L.cleanup()
  const v = L.homeDirs('version-home')
  await fs.mkdir(v.codexHome, { recursive: true })
  await fs.mkdir(v.home, { recursive: true })
  const { stdout } = await promisify(execFile)('codex', ['--version'], { env: L.codexEnv(v) })
  await fs.mkdir(L.RESULTS_DIR, { recursive: true })
  const file = path.join(L.RESULTS_DIR, `${new Date().toISOString().slice(0, 10)}-recheck.json`)
  await fs.writeFile(
    file,
    JSON.stringify(
      scrub({
        date: new Date().toISOString(),
        codex: stdout.trim(),
        platform: `${os.platform()} ${os.arch()}`,
        results
      }),
      null,
      2
    ) + '\n'
  )
  console.log('wrote', file)
  process.exit(0)
}
