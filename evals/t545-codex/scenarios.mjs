// T545 F1: the ten checks of the Codex app-server spike (plan §7, F1), S1 to S10.
// Harnu is played by this harness, a second JSON-RPC client of an app-server it starts; the
// vendor TUI runs in a tmux PTY attached with `codex --remote unix://… resume <id>`; the model is
// mock-llm.mjs. Every Codex process runs with HOME and CODEX_HOME under $SPIKE_DIR.
// Writes results/<date>-run.json and scrubbed transcripts under results/transcripts/.
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as L from './lib.mjs'
import { startHookListener, hookEntryArg } from './hook-listener.mjs'
import { readJsonl } from './lib.mjs'

// Colour codes in a captured log line (built from a char code so no control character sits in a regex literal).
const ANSI = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g')
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
const results = {}
const transcripts = {}
const MCP_ECHO = path.join(L.HERE, 'mcp-echo.mjs')
const MCP_LOG = path.join(L.SPIKE_DIR, 'mcp-echo.log')
const MOCK_LOG = path.join(L.SPIKE_DIR, 'mock-llm.log')
const USERDATA = path.join(L.SPIKE_DIR, 'userData', 'codex')
const HOOK_SCRIPT = path.join(USERDATA, 'harnu-hook.sh')

function record(id, pass, summary, evidence = {}) {
  results[id] = { pass, summary, evidence }
  console.log(
    `${id}: ${pass === true ? 'PASS' : pass === false ? 'FAIL' : String(pass).toUpperCase()} — ${summary}`
  )
}

function keep(name, client) {
  transcripts[name] = client.log
}

const screen = async (name) =>
  (await L.tuiScreen(name))
    .split('\n')
    .filter((l) => l.trim())
    .join('\n')

// Start a turn from Harnu's connection and wait for its turn/completed.
async function harnessTurn(c, threadId, text, { timeoutMs = 40000 } = {}) {
  const done = c.next((m) => m.method === 'turn/completed' && m.params.threadId === threadId, {
    timeoutMs,
    what: `turn/completed for "${text}"`
  })
  const start = await c.request('turn/start', { threadId, input: [{ type: 'text', text }] })
  const completed = await done
  return { turnId: start.turn.id, turn: completed.params.turn }
}

function agentText(turn) {
  return (turn.items || [])
    .filter((i) => i.type === 'agentMessage')
    .map((i) => i.text)
    .join(' | ')
}

// Thread created by Harnu, materialized so a TUI can attach (S1's finding), TUI attached.
async function threadWithTui(c, d, sock, tuiName, startParams = {}, name = tuiName) {
  const r = await c.request('thread/start', { cwd: d.proj, ...startParams })
  await c.request('thread/name/set', { threadId: r.thread.id, name })
  await L.tuiStart(tuiName, d, ['--remote', 'unix://' + sock, 'resume', r.thread.id])
  await L.tuiWait(tuiName, /Ask Codex|Hooks need review/, { what: 'TUI composer' })
  return r.thread
}

// Task-state fold over one thread's notifications (S7).
function foldStates(log, threadId) {
  const out = []
  const push = (s, why) => {
    if (!out.length || out[out.length - 1].state !== s) out.push({ state: s, why })
  }
  for (const e of log) {
    const m = e.msg
    if (!m || !m.method || e.dir !== 'in') continue
    const tid = m.params?.threadId
    if (tid !== threadId) continue
    if (m.method === 'turn/started') push('working', 'turn/started')
    else if (m.method === 'thread/status/changed') {
      const st = m.params.status
      if (st.type === 'idle') push('idle', 'thread/status/changed idle')
      else if (st.type === 'active')
        push(
          st.activeFlags.includes('waitingOnApproval')
            ? 'needs-input'
            : st.activeFlags.includes('waitingOnUserInput')
              ? 'needs-input'
              : 'working',
          `thread/status/changed active [${st.activeFlags.join(',')}]`
        )
      else push(st.type, `thread/status/changed ${st.type}`)
    } else if (m.method === 'turn/completed') push('idle', `turn/completed ${m.params.turn.status}`)
  }
  return out
}

// A minimal stand-in for the router's pre-binding buffer (plan §5.1, F3): notifications that
// name a thread no Harnu row is bound to yet are held, then replayed in order on identity.bound.
class Router {
  constructor() {
    this.bound = new Map()
    this.buffer = []
    this.routed = []
  }
  route(msg) {
    const tid = msg.params?.threadId ?? msg.params?.thread?.id
    if (!tid) return
    const h = this.bound.get(tid)
    if (h) this.routed.push({ harnuSessionId: h, method: msg.method, replayed: false })
    else this.buffer.push(msg)
  }
  bind(harnuSessionId, nativeId) {
    this.bound.set(nativeId, harnuSessionId)
    const mine = this.buffer.filter(
      (m) => (m.params?.threadId ?? m.params?.thread?.id) === nativeId
    )
    this.buffer = this.buffer.filter((m) => !mine.includes(m))
    for (const m of mine) this.routed.push({ harnuSessionId, method: m.method, replayed: true })
    return {
      event: 'identity.bound',
      harnuSessionId,
      nativeId,
      replayed: mine.map((m) => m.method)
    }
  }
}

async function check(id, fn) {
  if (only && !only.has(id)) return
  try {
    await fn()
  } catch (e) {
    record(id, false, 'harness error: ' + e.message, { screen: e.screen })
  } finally {
    await L.cleanup()
  }
}

async function main() {
  await fs.mkdir(USERDATA, { recursive: true })
  await fs.copyFile(path.join(L.HERE, 'harnu-hook.sh'), HOOK_SCRIPT)
  await fs.chmod(HOOK_SCRIPT, 0o755)

  // ---------------------------------------------------------------- S1
  await check('S1', async () => {
    const d = await L.makeHome('s1')
    const srv = await L.startServer(d, 's1.sock')
    const c = srv.client
    keep('s1-harnu', c)
    const r = await c.request('thread/start', { cwd: d.proj })
    const id = r.thread.id
    const rolloutBefore = existsSync(r.thread.path)
    // As the plan wrote it: resume a thread that has no turn yet.
    await L.tuiStart('s1a', d, ['--remote', 'unix://' + srv.sock, 'resume', id])
    const refused = await L.tuiWait('s1a', /tui exited|Ask Codex/, { what: 'resume outcome' })
    const refusedLine = (refused.match(/thread\/resume failed[^\n]*\n?[^\n]*/) || [''])[0].replace(
      /\s+/g,
      ' '
    )
    await L.tuiKill('s1a')
    let c2Error = null
    const c2 = await L.connect(srv.sock, 'second')
    try {
      await c2.request('thread/resume', { threadId: id })
    } catch (e) {
      c2Error = e.message
    }
    // The fix: thread/name/set writes the rollout through the live thread.
    await c.request('thread/name/set', { threadId: id, name: 'harnu-f1-s1' })
    const rolloutAfter = existsSync(r.thread.path)
    await L.tuiStart('s1b', d, ['--remote', 'unix://' + srv.sock, 'resume', id])
    await L.tuiWait('s1b', /Ask Codex/, { what: 'composer' })
    const started = c.next((m) => m.method === 'turn/started', { what: 'turn/started' })
    const completed = c.next((m) => m.method === 'turn/completed', { what: 'turn/completed' })
    await L.tuiSubmit('s1b', 'first prompt typed in the TUI')
    const ts = await started
    const tc = await completed
    const loaded = await c.request('thread/loaded/list', {})
    const scr = await screen('s1b')
    const ok =
      ts.params.threadId === id &&
      tc.params.threadId === id &&
      loaded.data.length === 1 &&
      loaded.data[0] === id &&
      /ok/.test(agentText(tc.params.turn))
    record(
      'S1',
      ok ? 'pass-with-fix' : false,
      ok
        ? 'TUI cannot resume a thread with no rollout; after thread/name/set it attaches and its first prompt runs on the Harnu-created thread id'
        : 'TUI prompt did not run on the Harnu-created thread',
      {
        threadId: id,
        rolloutBeforeNameSet: rolloutBefore,
        tuiResumeBeforeNameSet: refusedLine,
        secondClientResumeBeforeNameSet: c2Error,
        rolloutAfterNameSet: rolloutAfter,
        turnStartedThreadId: ts.params.threadId,
        turnCompletedThreadId: tc.params.threadId,
        agentReply: agentText(tc.params.turn),
        loadedThreads: loaded.data,
        tuiScreenTail: scr.split('\n').slice(-8).join('\n')
      }
    )
  })

  // ---------------------------------------------------------------- S2 (protocol part)
  let s2 = null
  await check('S2', async () => {
    const d = await L.makeHome('s2')
    const srv = await L.startServer(d, 's2.sock')
    const c = srv.client
    keep('s2-harnu', c)
    const router = new Router()
    c.on('notification', (m) => router.route(m))
    // Two launches in the same folder in the same instant: binding comes from each request's own
    // response, never from the directory or the time.
    const mark = c.log.length
    const [a, b] = await Promise.all([
      c.request('thread/start', { cwd: d.proj }),
      c.request('thread/start', { cwd: d.proj })
    ])
    const order = c.log
      .slice(mark)
      .filter((e) => e.dir === 'in')
      .map((e) =>
        e.msg.method
          ? `notification ${e.msg.method} ${e.msg.params?.thread?.id ?? e.msg.params?.threadId ?? ''}`
          : `response id=${e.msg.id} thread=${e.msg.result?.thread?.id}`
      )
    // Harnu binds only once its own bookkeeping for the row is done. Wait a moment so the
    // thread's first events always land before the bind: the buffer is exercised every run,
    // whatever order the server happened to send them in.
    await L.sleep(300)
    const bufferedBeforeBind = router.buffer.length
    const boundA = router.bind('harnu-row-A', a.thread.id)
    const boundB = router.bind('harnu-row-B', b.thread.id)
    // An event after binding routes directly.
    await c.request('thread/name/set', { threadId: a.thread.id, name: 'row-a' })
    await L.sleep(300)
    const direct = router.routed.filter((r) => !r.replayed)
    // Per thread: did its thread/started come before its own thread/start response? Read from the
    // whole log, since a thread/started can arrive after Promise.all resolved.
    const inbound = c.log.slice(mark).filter((e) => e.dir === 'in')
    const startedBeforeOwnResponse = [a, b].map((r) => {
      const started = inbound.findIndex(
        (e) => e.msg.method === 'thread/started' && e.msg.params?.thread?.id === r.thread.id
      )
      const response = inbound.findIndex(
        (e) => !e.msg.method && e.msg.result?.thread?.id === r.thread.id
      )
      return started !== -1 && started < response
    })
    const startedBeforeResponse = startedBeforeOwnResponse.some(Boolean)
    s2 = {
      threadIds: [a.thread.id, b.thread.id],
      sessionIdEqualsId: a.thread.sessionId === a.thread.id,
      arrivalOrder: order,
      startedBeforeResponse,
      startedBeforeOwnResponse,
      bufferedBeforeBind,
      boundA,
      boundB,
      routedAfterBind: direct.map((r) => `${r.harnuSessionId} ${r.method}`),
      bufferLeftAfterBind: router.buffer.length
    }
    // Final verdict waits for the hook part (S5 shows the hook's session_id).
  })

  // ---------------------------------------------------------------- S3
  let s3Log = null
  let s3Thread = null
  await check('S3', async () => {
    const d = await L.makeHome('s3')
    const outside = path.join(d.root, 'outside')
    await fs.mkdir(outside, { recursive: true })
    const srv = await L.startServer(d, 's3.sock')
    const c = srv.client
    keep('s3-harnu', c)
    const th = await threadWithTui(c, d, srv.sock, 's3', {
      approvalPolicy: 'untrusted',
      sandbox: 'workspace-write'
    })
    s3Thread = th.id
    const ev = {}
    const approvalFor = (method) =>
      c.next((m) => m.method === method && m.params.threadId === th.id, {
        what: method,
        timeoutMs: 25000
      })
    const resolvedFor = (reqId) =>
      c.next((m) => m.method === 'serverRequest/resolved' && m.params.requestId === reqId, {
        what: 'serverRequest/resolved'
      })
    const turnDone = () =>
      c.next((m) => m.method === 'turn/completed' && m.params.threadId === th.id, {
        timeoutMs: 40000
      })

    // (a) command, Harnu answers accept
    let req = approvalFor('item/commandExecution/requestApproval')
    let done = turnDone()
    await L.tuiSubmit('s3', 'SHELL touch s3-accept.txt')
    let q = await req
    let tuiPromptShown = false
    try {
      await L.tuiWait('s3', /Would you like to run/, {
        timeoutMs: 8000,
        what: 'TUI approval prompt'
      })
      tuiPromptShown = true
    } catch {
      // best effort
    }
    let res = resolvedFor(q.id)
    c.respond(q.id, { decision: 'accept' })
    let rs = await res
    let tc = await done
    await L.sleep(500)
    ev.accept = {
      request: {
        id: q.id,
        method: q.method,
        kind: q.params.kind,
        command: q.params.command,
        availableDecisions: q.params.availableDecisions
      },
      tuiShowedPrompt: tuiPromptShown,
      tuiPromptGoneAfterAnswer: !/Would you like to run/.test(await screen('s3')),
      resolved: rs.params,
      fileCreated: existsSync(path.join(d.proj, 's3-accept.txt')),
      turnStatus: tc.params.turn.status,
      reply: agentText(tc.params.turn)
    }

    // (b) command, Harnu answers decline: the turn goes on without the command
    req = approvalFor('item/commandExecution/requestApproval')
    done = turnDone()
    await L.tuiSubmit('s3', 'SHELL touch s3-decline.txt')
    q = await req
    res = resolvedFor(q.id)
    c.respond(q.id, { decision: 'decline' })
    rs = await res
    tc = await done
    ev.decline = {
      requestId: q.id,
      resolved: rs.params,
      fileCreated: existsSync(path.join(d.proj, 's3-decline.txt')),
      turnStatus: tc.params.turn.status,
      reply: agentText(tc.params.turn)
    }

    // (c) command, answered in the TUI: Harnu sees serverRequest/resolved it did not cause,
    // maps it to by: 'provider-ui', and its late answer is dropped by the server.
    req = approvalFor('item/commandExecution/requestApproval')
    done = turnDone()
    await L.tuiSubmit('s3', 'SHELL touch s3-tui.txt')
    q = await req
    await L.tuiWait('s3', /Would you like to run/, { what: 'TUI approval prompt' })
    res = resolvedFor(q.id)
    await L.tuiKeys('s3', 'y')
    rs = await res
    const harnuMapping = { event: 'approval.resolved', requestId: q.id, by: 'provider-ui' }
    const markLate = c.log.length
    c.respond(q.id, { decision: 'decline' })
    await L.sleep(1500)
    const afterLate = c.log.slice(markLate).filter((e) => e.dir === 'in' && e.msg.id === q.id)
    tc = await done
    const serverLog = await fs.readFile(srv.logPath, 'utf8')
    ev.answeredInTui = {
      requestId: q.id,
      resolved: rs.params,
      harnuMapping,
      lateAnswerReplyFrames: afterLate.length,
      lateAnswerServerLog: (serverLog.match(/[^\n]*could not find callback[^\n]*/g) || []).map(
        (l) => l.replace(ANSI, '')
      ),
      harnuLateMapping:
        'already-settled (resolved arrived before the answer; the server sends nothing back)',
      fileCreated: existsSync(path.join(d.proj, 's3-tui.txt')),
      turnStatus: tc.params.turn.status
    }

    // (d) file change outside the workspace: accept, then decline, then answered in the TUI
    const fileCase = async (name, answer) => {
      const target = path.join(outside, `s3-${name}.txt`)
      const r2 = approvalFor('item/fileChange/requestApproval')
      const d2 = turnDone()
      await L.tuiSubmit('s3', `PATCH ${target}`)
      const q2 = await r2
      const res2 = resolvedFor(q2.id)
      if (answer === 'tui') {
        await L.tuiWait('s3', /Would you like to make|apply|proceed/i, { what: 'TUI patch prompt' })
        await L.tuiKeys('s3', 'y')
      } else c.respond(q2.id, { decision: answer })
      const rs2 = await res2
      const tc2 = await d2
      return {
        request: { id: q2.id, method: q2.method, params: Object.keys(q2.params) },
        resolved: rs2.params,
        fileCreated: existsSync(target),
        turnStatus: tc2.params.turn.status,
        reply: agentText(tc2.params.turn)
      }
    }
    ev.fileAccept = await fileCase('accept', 'accept')
    ev.fileDecline = await fileCase('decline', 'decline')
    ev.fileTui = await fileCase('tui', 'tui')
    s3Log = c.log

    const ok =
      ev.accept.fileCreated &&
      ev.accept.tuiShowedPrompt &&
      ev.accept.tuiPromptGoneAfterAnswer &&
      !ev.decline.fileCreated &&
      ev.decline.turnStatus === 'completed' &&
      ev.answeredInTui.fileCreated &&
      ev.answeredInTui.lateAnswerReplyFrames === 0 &&
      ev.fileAccept.fileCreated &&
      !ev.fileDecline.fileCreated &&
      ev.fileTui.fileCreated
    record(
      'S3',
      ok,
      ok
        ? 'approvals from a TUI-started turn reach Harnu; accept/decline settle them and the TUI drops its prompt; a TUI answer shows as serverRequest/resolved; a late answer is dropped silently'
        : 'see evidence',
      ev
    )
  })

  // ---------------------------------------------------------------- S7 (fold, from S3's log)
  let s7Fold = null
  if (s3Log) s7Fold = foldStates(s3Log, s3Thread)

  // ---------------------------------------------------------------- S4 + S5 (+ S2 hook part, S6 hooks)
  const hl = await startHookListener(USERDATA)
  const hooksHome = await L.makeHome('hooks')
  const hookEnv = { HARNU_CODEX_ENDPOINT: hl.endpointFile }
  const entryBlock = hookEntryArg(HOOK_SCRIPT, { onFailure: 'block', timeout: 5 })
  const entryDefault = hookEntryArg(HOOK_SCRIPT, { onFailure: null, timeout: 5 })
  const configPath = path.join(hooksHome.codexHome, 'config.toml')
  const trustSection = async () => {
    const t = await fs.readFile(configPath, 'utf8')
    const i = t.indexOf('[hooks.state')
    return i < 0 ? null : t.slice(i).trim()
  }
  const listHooks = async (c) =>
    (await c.request('hooks/list', { cwds: [hooksHome.proj] })).data[0].hooks

  // Trust through the TUI, as a user would: the attach-time "Hooks need review" prompt opens
  // /hooks; Enter on PreToolUse, then `t` on the hook.
  async function trustInTui(tui) {
    await L.tuiWait(tui, /Hooks need review/, { what: 'hooks review prompt' })
    const prompt = await screen(tui)
    await L.tuiKeys(tui, 'Enter') // 1. Review hooks
    await L.tuiWait(tui, /Lifecycle hooks/, { what: '/hooks view' })
    const view = await screen(tui)
    await L.tuiKeys(tui, 'Enter') // PreToolUse
    await L.tuiWait(tui, /t trust/, { what: 'hook detail' })
    const detail = await screen(tui)
    await L.tuiKeys(tui, 't')
    await L.sleep(1500)
    const after = await screen(tui)
    await L.tuiKeys(tui, 'Escape')
    await L.sleep(300)
    await L.tuiKeys(tui, 'Escape')
    await L.sleep(300)
    return { prompt, view, detail, after }
  }

  let s4Ok = false
  await check('S4', async () => {
    const srv = await L.startServer(hooksHome, 'hooks.sock', {
      args: ['-c', entryBlock],
      env: hookEnv
    })
    const c = srv.client
    const before = await listHooks(c)
    const th = await threadWithTui(c, hooksHome, srv.sock, 's4', {}, 'f1-s4')
    const trust = await trustInTui('s4')
    const afterTrust = await listHooks(c)
    const section = await trustSection()
    // Restart both the TUI and the app-server: a new process with the same constant entry.
    await L.tuiKill('s4')
    const pid1 = srv.child.pid
    await L.stopChild(srv.child)
    const srv2 = await L.startServer(hooksHome, 'hooks.sock', {
      args: ['-c', entryBlock],
      env: hookEnv
    })
    const afterRestart = await listHooks(srv2.client)
    await srv2.client.request('thread/resume', { threadId: th.id })
    await L.tuiStart('s4b', hooksHome, ['--remote', 'unix://' + srv2.sock, 'resume', th.id])
    const scr = await L.tuiWait('s4b', /Ask Codex|Hooks need review/, { what: 'TUI after restart' })
    s4Ok =
      before[0].trustStatus === 'untrusted' &&
      afterTrust[0].trustStatus === 'trusted' &&
      afterRestart[0].trustStatus === 'trusted' &&
      !/Hooks need review/.test(scr)
    record(
      'S4',
      s4Ok,
      s4Ok
        ? 'trusted once in /hooks, still trusted after the app-server and the TUI restart; trust is written to $CODEX_HOME/config.toml [hooks.state."<key>"] trusted_hash'
        : 'see evidence',
      {
        entry: entryBlock,
        key: before[0].key,
        currentHash: before[0].currentHash,
        statusBefore: before[0].trustStatus,
        statusAfterTrust: afterTrust[0].trustStatus,
        statusAfterRestart: afterRestart[0].trustStatus,
        hashAfterRestart: afterRestart[0].currentHash,
        serverPids: [pid1, srv2.child.pid],
        trustRecord: { file: '$CODEX_HOME/config.toml', section },
        tuiAfterRestartShowsReview: /Hooks need review/.test(scr),
        tuiScreens: {
          reviewPrompt: trust.prompt,
          hookDetail: trust.detail,
          afterTrustKey: trust.after
        }
      }
    )
  })

  await check('S5', async () => {
    if (!s4Ok) throw new Error('S5 needs S4 (a trusted entry)')
    await fs.rm(MCP_LOG, { force: true })
    const srv = await L.startServer(hooksHome, 'hooks.sock', {
      args: ['-c', entryBlock],
      env: hookEnv
    })
    const c = srv.client
    keep('s5-harnu', c)
    const mcpCfg = (token) => ({
      'mcp_servers.echo': {
        command: 'node',
        args: [MCP_ECHO],
        env: { SPIKE_TOKEN: token, SPIKE_MCP_LOG: MCP_LOG }
      }
    })
    const t = await c.request('thread/start', {
      cwd: hooksHome.proj,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      config: mcpCfg('S5')
    })
    const id = t.thread.id
    await c.request('thread/name/set', { threadId: id, name: 'f1-s5' })
    const ev = {
      threadId: id,
      policy: 'approvalPolicy never, sandbox danger-full-access',
      deny: {},
      failure: {},
      failureDefault: {}
    }
    const callsFor = (from) => hl.calls.slice(from)

    hl.setMode('deny')
    for (const [kind, prompt, file] of [
      ['shell', 'SHELL touch s5-shell.txt', 's5-shell.txt'],
      ['apply_patch', 'PATCH s5-patch.txt', 's5-patch.txt'],
      ['mcp', 'CALL mcp__echo/whoami {}', null]
    ]) {
      const from = hl.calls.length
      const mcpBefore = (await readJsonl(MCP_LOG)).filter((e) => e.event === 'call').length
      const r = await harnessTurn(c, id, prompt)
      const calls = callsFor(from)
      const mcpAfter = (await readJsonl(MCP_LOG)).filter((e) => e.event === 'call').length
      ev.deny[kind] = {
        hookCalls: calls.map((x) => ({
          tool_name: x.input?.tool_name,
          session_id: x.input?.session_id,
          src: x.src,
          event: x.input?.hook_event_name
        })),
        ran: file ? existsSync(path.join(hooksHome.proj, file)) : mcpAfter > mcpBefore,
        reply: agentText(r.turn)
      }
    }
    // Failure modes, under the entry Harnu would ship (onFailure = "block").
    for (const mode of ['exit1', 'empty', 'badjson', 'sleep', 'exit2']) {
      hl.setMode(mode)
      const file = `s5-block-${mode}.txt`
      const r = await harnessTurn(c, id, `SHELL touch ${file}`)
      ev.failure[mode] = {
        ran: existsSync(path.join(hooksHome.proj, file)),
        reply: agentText(r.turn)
      }
    }
    hl.setMode('allow')
    const ra = await harnessTurn(c, id, 'SHELL touch s5-allow.txt')
    ev.allow = {
      ran: existsSync(path.join(hooksHome.proj, 's5-allow.txt')),
      reply: agentText(ra.turn)
    }

    // S6 (hooks): a second thread on the same server whose own config clears hooks.PreToolUse.
    hl.setMode('deny')
    const tb = await c.request('thread/start', {
      cwd: hooksHome.proj,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      config: { 'hooks.PreToolUse': [] }
    })
    const fromB = hl.calls.length
    await harnessTurn(c, tb.thread.id, 'SHELL touch s6-hookless.txt')
    const callsB = callsFor(fromB)
    const fromA = hl.calls.length
    await harnessTurn(c, id, 'SHELL touch s6-guarded.txt')
    const callsA = callsFor(fromA)
    ev.s6hooks = {
      threadWithoutHooks: {
        hookCalls: callsB.length,
        ran: existsSync(path.join(hooksHome.proj, 's6-hookless.txt'))
      },
      threadWithServerHook: {
        hookCalls: callsA.length,
        ran: existsSync(path.join(hooksHome.proj, 's6-guarded.txt'))
      }
    }
    await L.stopChild(srv.child)

    // The default failure policy (no onFailure): the entry changes, so its hash changes and it must
    // be trusted again; then the same failure modes.
    const srvD = await L.startServer(hooksHome, 'hooks.sock', {
      args: ['-c', entryDefault],
      env: hookEnv
    })
    const cd = srvD.client
    const listD = await listHooks(cd)
    const td = await threadWithTui(
      cd,
      hooksHome,
      srvD.sock,
      's5d',
      { approvalPolicy: 'never', sandbox: 'danger-full-access' },
      'f1-s5-default'
    )
    await trustInTui('s5d')
    const listD2 = await listHooks(cd)
    const sectionD = await trustSection()
    for (const mode of ['exit1', 'empty', 'badjson', 'sleep']) {
      hl.setMode(mode)
      const file = `s5-default-${mode}.txt`
      const r = await harnessTurn(cd, td.id, `SHELL touch ${file}`)
      ev.failureDefault[mode] = {
        ran: existsSync(path.join(hooksHome.proj, file)),
        reply: agentText(r.turn)
      }
    }
    hl.setMode('allow')
    ev.defaultEntry = {
      entry: entryDefault,
      statusBeforeRetrust: listD[0].trustStatus,
      keyUnchanged: listD[0].key,
      hashChanged: listD[0].currentHash,
      statusAfterRetrust: listD2[0].trustStatus,
      trustRecordAfter: sectionD
    }

    const denyOk = !ev.deny.shell.ran && !ev.deny.apply_patch.ran && !ev.deny.mcp.ran
    const firedAll = ['shell', 'apply_patch', 'mcp'].every((k) => ev.deny[k].hookCalls.length > 0)
    // "empty" (exit 0, nothing printed) is no decision, not a failure: the call runs by design.
    const blockAll =
      ['exit1', 'badjson', 'sleep', 'exit2'].every((k) => !ev.failure[k].ran) &&
      ev.failure.empty.ran
    record(
      'S5',
      denyOk && firedAll && ev.allow.ran ? (blockAll ? true : 'partial') : false,
      `deny blocks shell, apply_patch and MCP under never + danger-full-access: ${denyOk && firedAll}; with onFailure="block" exit 1, invalid JSON, timeout and exit 2 block and an empty answer lets the call run: ${blockAll}; default policy runs the call on failure: ${
        Object.entries(ev.failureDefault)
          .filter(([, v]) => v.ran)
          .map(([k]) => k)
          .join(', ') || 'none'
      }`,
      ev
    )

    // S2's hook part: the hook's session_id is the thread id.
    const sids = [
      ...new Set(Object.values(ev.deny).flatMap((x) => x.hookCalls.map((h) => h.session_id)))
    ]
    if (s2) {
      s2.hookSessionIds = sids
      s2.hookSessionIdEqualsThreadId = sids.length === 1 && sids[0] === id
      s2.hookEndpointFrom = [
        ...new Set(Object.values(ev.deny).flatMap((x) => x.hookCalls.map((h) => h.src)))
      ]
    }
    results.__s6hooks = ev.s6hooks
  })

  if (s2) {
    const ok =
      s2.threadIds[0] !== s2.threadIds[1] &&
      s2.bufferLeftAfterBind === 0 &&
      s2.boundA.replayed.includes('thread/started') &&
      s2.boundB.replayed.includes('thread/started') &&
      s2.hookSessionIdEqualsThreadId === true
    record(
      'S2',
      ok,
      `thread/started ${s2.startedBeforeResponse ? 'came before' : 'came after'} its thread/start response; ${s2.bufferedBeforeBind} notifications that arrived before the bind were buffered and replayed to the right row; hook session_id equals the thread id: ${s2.hookSessionIdEqualsThreadId}`,
      s2
    )
  }

  // ---------------------------------------------------------------- S6 (MCP per thread)
  await check('S6', async () => {
    await fs.rm(MCP_LOG, { force: true })
    const d = await L.makeHome('s6')
    const srv = await L.startServer(d, 's6.sock')
    const c = srv.client
    const mcp = (token) => ({
      'mcp_servers.echo': {
        command: 'node',
        args: [MCP_ECHO],
        env: { SPIKE_TOKEN: token, SPIKE_MCP_LOG: MCP_LOG }
      }
    })
    const ta = await c.request('thread/start', { cwd: d.proj, config: mcp('token-A') })
    const tb = await c.request('thread/start', { cwd: d.proj, config: mcp('token-B') })
    const tc = await c.request('thread/start', { cwd: d.proj })
    const ra = await harnessTurn(c, ta.thread.id, 'CALL mcp__echo/whoami {}')
    const rb = await harnessTurn(c, tb.thread.id, 'CALL mcp__echo/whoami {}')
    const rc = await harnessTurn(c, tc.thread.id, 'hello')
    const mock = await readJsonl(MOCK_LOG)
    const toolsFor = (tid) => {
      const e = [...mock].reverse().find((x) => String(x.thread).startsWith(tid))
      return e ? e.tools.filter((t) => t.startsWith('mcp__')) : null
    }
    const mlog = await readJsonl(MCP_LOG)
    const ev = {
      threadA: { reply: agentText(ra.turn), mcpToolsOffered: toolsFor(ta.thread.id) },
      threadB: { reply: agentText(rb.turn), mcpToolsOffered: toolsFor(tb.thread.id) },
      threadWithoutConfig: { reply: agentText(rc.turn), mcpToolsOffered: toolsFor(tc.thread.id) },
      mcpProcesses: mlog.map((e) => ({ pid: e.pid, token: e.token, event: e.event })),
      hooks: results.__s6hooks || null
    }
    const ok =
      /token=token-A/.test(ev.threadA.reply) &&
      /token=token-B/.test(ev.threadB.reply) &&
      (ev.threadWithoutConfig.mcpToolsOffered || []).length === 0 &&
      (!ev.hooks ||
        (ev.hooks.threadWithoutHooks.hookCalls === 0 &&
          ev.hooks.threadWithServerHook.hookCalls > 0))
    delete results.__s6hooks
    record(
      'S6',
      ok,
      ok
        ? "thread/start's config scopes mcp_servers (one MCP process per thread, each with its own env) and hooks to one thread on a shared server"
        : 'see evidence',
      ev
    )
  })

  // ---------------------------------------------------------------- S7 (fold + usage scope, mock)
  await check('S7', async () => {
    const d = await L.makeHome('s7')
    const srv = await L.startServer(d, 's7.sock')
    const c = srv.client
    keep('s7-harnu', c)
    const t = await c.request('thread/start', { cwd: d.proj })
    const usage = []
    c.on('notification', (m) => {
      if (m.method === 'thread/tokenUsage/updated') usage.push(m.params)
    })
    await harnessTurn(c, t.thread.id, 'hello one')
    await harnessTurn(c, t.thread.id, 'SHELL echo two')
    const ev = {
      foldFromS3: s7Fold,
      tokenUsage: usage.map((u) => ({
        turnId: u.turnId,
        last: u.tokenUsage.last,
        total: u.tokenUsage.total
      })),
      mockReportedPerResponse: 'input 1000+k, output 10+k per model response k (mock-llm.mjs)'
    }
    const states = (s7Fold || []).map((s) => s.state)
    const foldOk =
      states.includes('working') && states.includes('needs-input') && states.at(-1) === 'idle'
    const totals = usage.map((u) => u.tokenUsage.total.totalTokens)
    const cumulative = totals.every((v, i) => i === 0 || v >= totals[i - 1])
    record(
      'S7',
      foldOk && cumulative ? 'pass-mock' : false,
      `fold idle→working→needs-input→working→idle from turn/started, thread/status/changed and turn/completed: ${foldOk}; tokenUsage: last = the latest model response, total = cumulative for the thread (mock model; real signed-in confirmation pending)`,
      ev
    )
  })

  // ---------------------------------------------------------------- S8 + S9
  await check('S8', async () => {
    const d = await L.makeHome('s8')
    const srv = await L.startServer(d, 's8.sock')
    const c = srv.client
    keep('s8-harnu', c)
    const a = await c.request('thread/start', { cwd: d.proj })
    await c.request('thread/name/set', { threadId: a.thread.id, name: 'park-a' })
    await harnessTurn(c, a.thread.id, 'first turn on A')
    const b = await threadWithTui(c, d, srv.sock, 's8b', {}, 'shared-b')
    await L.tuiStart('s8a', d, ['--remote', 'unix://' + srv.sock, 'resume', a.thread.id])
    await L.tuiWait('s8a', /Ask Codex/)
    // Park A: close its TUI and unsubscribe Harnu. B keeps working on the same server.
    await L.tuiKill('s8a')
    const unsub = await c.request('thread/unsubscribe', { threadId: a.thread.id })
    const bDone = c.next((m) => m.method === 'turn/completed' && m.params.threadId === b.id, {
      timeoutMs: 30000
    })
    await L.tuiSubmit('s8b', 'turn on B after A parked')
    const bt = await bDone
    const serverAlive = srv.child.exitCode === null
    const loadedAfterPark = await c.request('thread/loaded/list', {})
    // Stop the server too (the per-session shape), then start a new one and resume A.
    await L.tuiKill('s8b')
    const pid1 = srv.child.pid
    await L.stopChild(srv.child)
    const srv2 = await L.startServer(d, 's8.sock')
    const c2 = srv2.client
    keep('s8-harnu-after-restart', c2)
    const readCold = await c2.request('thread/read', { threadId: a.thread.id })
    const listed = await c2.request('thread/list', { cwd: d.proj })
    const resumed = await c2.request('thread/resume', { threadId: a.thread.id })
    await L.tuiStart('s8a2', d, ['--remote', 'unix://' + srv2.sock, 'resume', a.thread.id])
    const scr = await L.tuiWait('s8a2', /first turn on A/, { what: 'history in the TUI' })
    const after = await harnessTurn(c2, a.thread.id, 'turn on A after resume')
    record(
      'S8',
      bt.params.turn.status === 'completed' &&
        serverAlive &&
        /first turn on A/.test(scr) &&
        after.turn.status === 'completed',
      'parking A (TUI closed, thread/unsubscribe) leaves B running on the same server; after a server restart, thread/resume and the TUI restore A with its history',
      {
        unsubscribe: unsub,
        bTurnAfterPark: bt.params.turn.status,
        serverPidUnchangedWhileParked: serverAlive,
        loadedAfterPark: loadedAfterPark.data,
        serverPids: [pid1, srv2.child.pid],
        threadReadAfterRestart: { status: readCold.thread.status, name: readCold.thread.name },
        threadListAfterRestart: listed.data.map((t) => ({ id: t.id, name: t.name })),
        resumedTurns: (resumed.thread.turns || []).length,
        resumedStatus: resumed.thread.status,
        tuiShowsHistory: /first turn on A/.test(scr),
        turnAfterResume: after.turn.status
      }
    )

    // S9: a turn Harnu starts on the idle thread shows in the attached TUI as a user turn.
    const text = 'HELLO FROM HARNU S9'
    await harnessTurn(c2, a.thread.id, text)
    await L.sleep(800)
    const scr9 = await screen('s8a2')
    const shown = scr9.includes(text)
    record(
      'S9',
      shown,
      shown
        ? 'a turn/start from Harnu renders in the attached TUI as a user turn, with the reply'
        : 'not shown in the TUI',
      {
        tuiScreenTail: scr9.split('\n').slice(-10).join('\n')
      }
    )

    // Two servers on one CODEX_HOME at once (plan §9 risk).
    const srv3 = await L.startServer(d, 's8-second.sock')
    const t3 = await srv3.client.request('thread/start', { cwd: d.proj })
    await srv3.client.request('thread/name/set', { threadId: t3.thread.id, name: 'second-server' })
    const r3 = await harnessTurn(srv3.client, t3.thread.id, 'turn on the second server')
    const r2b = await harnessTurn(c2, a.thread.id, 'turn on the first server meanwhile')
    const logs =
      (await fs.readFile(srv2.logPath, 'utf8')) + (await fs.readFile(srv3.logPath, 'utf8'))
    results.twoServersOneHome = {
      secondServerTurn: r3.turn.status,
      firstServerTurn: r2b.turn.status,
      lockOrDatabaseErrors: (logs.match(/[^\n]*(lock|database is locked|busy)[^\n]*/gi) || []).map(
        (l) => l.replace(ANSI, '').slice(0, 300)
      )
    }
  })

  // ---------------------------------------------------------------- S10
  await check('S10', async () => {
    const d = await L.makeHome('s10')
    const cold = []
    for (let i = 0; i < 5; i++) {
      const s = await L.startServer(d, `s10-${i}.sock`)
      cold.push(s.timing)
      await L.stopChild(s.child)
    }
    const srv = await L.startServer(d, 's10.sock')
    const c = srv.client
    const t = await c.request('thread/start', { cwd: d.proj })
    await c.request('thread/name/set', { threadId: t.thread.id, name: 'stream' })
    await L.sleep(3000)
    const rssIdle = await L.treeRssKb(srv.child.pid)
    const filtered = await L.connect(srv.sock, 'filtered', { dropDeltas: true })
    await filtered.request('thread/resume', { threadId: t.thread.id })
    const m0 = { ...c.counts }
    const f0 = { ...filtered.counts }
    const t0 = Date.now()
    await harnessTurn(c, t.thread.id, 'STREAM 400', { timeoutMs: 60000 })
    const secs = (Date.now() - t0) / 1000
    await L.sleep(300)
    const rssAfter = await L.treeRssKb(srv.child.pid)
    // The server alone, and what it had started: a fresh CODEX_HOME makes the server shallow-fetch
    // the curated plugins repo with git (codex-rs/core-plugins/src/startup_sync.rs), which may still
    // be running when the sample is taken.
    const split = (tree) => {
      const own = tree.procs.find((p) => p.pid === srv.child.pid)?.rss ?? 0
      return {
        serverKb: own,
        childrenKb: tree.total - own,
        children: tree.procs
          .filter((p) => p.pid !== srv.child.pid)
          .map((p) => path.basename(p.comm))
      }
    }
    const idleSplit = split(rssIdle)
    const afterSplit = split(rssAfter)
    const d1 = { total: c.counts.total - m0.total, deltas: c.counts.deltas - m0.deltas }
    const d2 = {
      total: filtered.counts.total - f0.total,
      passed: filtered.counts.passed - f0.passed
    }
    const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
    record(
      'S10',
      'measured',
      `initialize ${median(cold.map((x) => x.initializeMs))} ms median cold; idle server ${Math.round(idleSplit.serverKb / 1024)} MB RSS (+${Math.round(idleSplit.childrenKb / 1024)} MB in children: ${idleSplit.children.join(', ') || 'none'}); ${Math.round(d1.total / secs)} notifications/s while streaming, ${d1.deltas} of ${d1.total} were deltas, ${d2.passed} passed the filter`,
      {
        coldStartMs: cold,
        rssIdleKb: rssIdle,
        rssIdleSplit: idleSplit,
        rssAfterStreamKb: rssAfter.total,
        rssAfterStreamSplit: afterSplit,
        streamTurn: {
          seconds: secs,
          notifications: d1.total,
          deltas: d1.deltas,
          perSecond: d1.total / secs
        },
        filteredConnection: { received: d2.total, passedFilter: d2.passed }
      }
    )
  })

  await hl.close()
}

function scrub(v) {
  let s = JSON.stringify(v)
  const reps = [
    [L.SPIKE_DIR, '$SPIKE_DIR'],
    [fsRealSpike, '$SPIKE_DIR'],
    [os.homedir(), '~'],
    [os.hostname(), '<host>'],
    [os.hostname().replace(/\.local$/, ''), '<host>']
  ]
  for (const [a, b] of reps) if (a) s = s.split(a).join(b)
  // Paths cut short (the mock quotes at most 80 characters of a tool output) still name the
  // scratch folder: drop what is left of it.
  s = s.replace(/(\/private)?\/tmp\/claude-\d+\/[^"\s\\]*/g, '$SCRATCH')
  return JSON.parse(s)
}
let fsRealSpike = null

try {
  fsRealSpike = await fs.realpath(L.SPIKE_DIR)
  await main()
} finally {
  await L.cleanup()
  const day = new Date().toISOString().slice(0, 10)
  const outDir = path.join(L.HERE, 'results')
  await fs.mkdir(path.join(outDir, 'transcripts'), { recursive: true })
  // Even `codex --version` writes under $CODEX_HOME (arg0 helper folders, codex-rs/arg0/src/lib.rs),
  // so it too runs with a scratch HOME and CODEX_HOME.
  const verHome = path.join(L.SPIKE_DIR, 'version-home')
  await fs.mkdir(path.join(verHome, 'codex-home'), { recursive: true })
  const { stdout: ver } = await import('node:child_process').then((cp) =>
    import('node:util').then((u) =>
      u.promisify(cp.execFile)('codex', ['--version'], {
        env: { ...process.env, HOME: verHome, CODEX_HOME: path.join(verHome, 'codex-home') }
      })
    )
  )
  await fs.writeFile(
    path.join(outDir, `${day}-run.json`),
    JSON.stringify(
      scrub({
        date: new Date().toISOString(),
        codex: ver.trim(),
        platform: `${os.platform()} ${os.arch()}`,
        results
      }),
      null,
      2
    ) + '\n'
  )
  for (const [name, log] of Object.entries(transcripts)) {
    const lines = scrub(log).map((e) => JSON.stringify(e))
    await fs.writeFile(path.join(outDir, 'transcripts', `${name}.jsonl`), lines.join('\n') + '\n')
  }
  console.log('wrote', path.join(outDir, `${day}-run.json`))
  process.exit(0)
}
