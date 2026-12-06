// T543 spike scenarios: runs the seven checks against one shared OpenCode 2 server,
// with the vendor TUI as a client in a tmux PTY and this script as Harnu's client.
import { OpenCodeServer, OpenCodeAdapter } from './oc-adapter.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import { monitorEventLoopDelay } from 'node:perf_hooks'

const run = promisify(execFile)
const S = process.env.SPIKE_DIR || new URL('./.work', import.meta.url).pathname
const PROJ = `${S}/oc-proj`
const URL_ = 'http://127.0.0.1:47811'
const OC = `${process.env.HOME}/.opencode/bin/opencode`
const TMUX = ['-L', 'ocspike']
const results = {}
const log = []
const loop = monitorEventLoopDelay({ resolution: 5 })
loop.enable()

const server = new OpenCodeServer({ url: URL_, password: 'spikepw' })
const ad = new OpenCodeAdapter(server)
const events = []
ad.on('harnu', (e) => {
  events.push({ ...e, t: performance.now() })
  log.push(e)
})
const native = []
ad.on('native', (e, at) => native.push({ e, at }))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(pred, ms = 15000, label = '') {
  const end = performance.now() + ms
  for (;;) {
    const hit = events.find(pred)
    if (hit) return hit
    if (performance.now() > end) throw new Error('timeout waiting for ' + label)
    await sleep(10)
  }
}
async function waitNative(pred, ms = 15000, label = '') {
  const end = performance.now() + ms
  for (;;) {
    const hit = native.find(({ e }) => pred(e))
    if (hit) return hit
    if (performance.now() > end) throw new Error('timeout waiting native ' + label)
    await sleep(10)
  }
}
const env = `XDG_CONFIG_HOME=${S}/oc-iso/config XDG_DATA_HOME=${S}/oc-iso/data XDG_CACHE_HOME=${S}/oc-iso/cache XDG_STATE_HOME=${S}/oc-iso/state OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_CLAUDE_CODE=1 OPENCODE_SERVER_PASSWORD=spikepw`
async function tuiOpen(win, nativeId, extra = '') {
  const cmd = `env ${env} ${OC} --server ${URL_} --session ${nativeId} ${extra} ${PROJ}; sleep 900`
  try {
    await run('tmux', [...TMUX, 'new-window', '-t', 'h', '-n', win, '-c', PROJ, cmd])
  } catch {
    await run('tmux', [
      ...TMUX,
      'new-session',
      '-d',
      '-s',
      'h',
      '-n',
      win,
      '-x',
      '160',
      '-y',
      '45',
      '-c',
      PROJ,
      cmd
    ])
  }
  await sleep(3500)
}
const screen = async (win) =>
  (await run('tmux', [...TMUX, 'capture-pane', '-p', '-t', `h:${win}`])).stdout
const keys = (win, ...k) => run('tmux', [...TMUX, 'send-keys', '-t', `h:${win}`, ...k])
const tuiKill = (win) => run('tmux', [...TMUX, 'kill-window', '-t', `h:${win}`])
const prompt = (nid, text) =>
  server.call('POST', `/api/session/${nid}/prompt`, { text }, '/api/session/{sessionID}/prompt')
const exists = (f) =>
  fs.access(`${PROJ}/${f}`).then(
    () => true,
    () => false
  )
const writeCall = (p, c = 'x') => `TOOL write {"path":"${p}","content":"${c}"}`
const stamp = Date.now().toString(36)
const nid = (n) => `ses_t543${stamp}${n}`

async function check1() {
  // Harnu mints the native id; the TUI creates the session itself (--session create-if-missing)
  // and immediately sends a prompt that raises an approval. The router binds late on purpose,
  // so the early events must be held and replayed in order.
  const h = 'harnu-row-1'
  const id = nid('a')
  ad.rows.set(h, { nativeId: null })
  events.push({ type: 'session.started', harnuSessionId: h, t: performance.now() })
  await server.call(
    'POST',
    `/api/session`,
    {
      id,
      location: { directory: PROJ },
      permissions: [{ action: 'edit', resource: '*', effect: 'ask' }]
    },
    '/api/session'
  )
  await prompt(id, writeCall('c1.txt'))
  await waitNative(
    (e) => e.type === 'permission.asked' && e.data.sessionID === id,
    15000,
    'c1 asked'
  )
  const held = ad.pending.get(id)?.length || 0
  const heldSeqs = (ad.pending.get(id) || [])
    .map((x) => x.evt.durable?.seq)
    .filter((s) => s !== undefined)
  const replayed = ad.bind(h, id)
  const routed = events.filter((e) => e.harnuSessionId === h && e.replayed)
  const ordered = heldSeqs.every((s, i) => i === 0 || s > heldSeqs[i - 1])
  const sawApproval = routed.some((e) => e.type === 'approval.requested')
  const req = routed.find((e) => e.type === 'approval.requested')
  await ad.answerApproval(h, req.id, 'reject')
  // Also check TUI create-if-missing with a minted id.
  const id2 = nid('b')
  await tuiOpen('c1', id2)
  const got = await server
    .call('GET', `/api/session/${id2}`, undefined, '/api/session/{sessionID}')
    .catch((e) => e)
  await tuiKill('c1')
  results[1] = {
    pass: held > 0 && replayed === held && ordered && sawApproval,
    held,
    replayed,
    heldSeqs,
    ordered,
    sawApproval,
    tuiCreatesMintedId:
      got?.data?.id === id2 ? 'yes' : `no (${got?.message || JSON.stringify(got).slice(0, 120)})`
  }
}

async function check2() {
  const h = 'harnu-row-2'
  const id = nid('c')
  await ad.launch({
    harnuSessionId: h,
    cwd: PROJ,
    nativeId: id,
    permissions: [{ action: 'edit', resource: '*', effect: 'ask' }]
  })
  ad.bind(h, id)
  await tuiOpen('c2', id)
  // (a) Harnu answers, the TUI drops its prompt. Repeat to measure the round-trip.
  const rtts = []
  const askToTool = []
  let tuiShowedPrompt = false
  let tuiDropped = true
  for (let i = 0; i < 15; i++) {
    const mark = events.length
    await prompt(id, writeCall(`c2-${i}.txt`, 'allowed'))
    const req = await waitFor(
      (e, j) =>
        events.indexOf(e) >= mark && e.type === 'approval.requested' && e.harnuSessionId === h,
      15000,
      'c2 asked'
    )
    if (i === 0) {
      await sleep(400)
      tuiShowedPrompt = /Permission required/.test(await screen('c2'))
    }
    const t0 = performance.now()
    const r = await ad.answerApproval(h, req.id, 'once')
    const res = await waitFor(
      (e) => e.type === 'approval.resolved' && e.id === req.id,
      15000,
      'c2 resolved'
    )
    rtts.push(res.t - t0)
    const called = native.find(
      ({ e }) =>
        e.type === 'session.tool.called' &&
        e.data.sessionID === id &&
        e.data.input?.path === `c2-${i}.txt`
    )
    if (called) askToTool.push(req.at - called.at)
    if (i === 0) {
      if (r !== 'allowed' || res.by !== 'harnu') tuiDropped = false
      await sleep(400)
      if (/Permission required/.test(await screen('c2'))) tuiDropped = false
    }
    await waitFor(
      (e) => events.indexOf(e) >= mark && e.type === 'turn.completed' && e.harnuSessionId === h,
      15000,
      'c2 turn'
    )
  }
  // (b) The TUI answers; Harnu must withdraw it as by: provider-ui.
  const mark = events.length
  await prompt(id, writeCall('c2-tui.txt', 'tui'))
  const req = await waitFor(
    (e) => events.indexOf(e) >= mark && e.type === 'approval.requested' && e.harnuSessionId === h,
    15000,
    'c2b asked'
  )
  await sleep(500)
  await keys('c2', 'Enter') // "Allow once" is preselected
  const res = await waitFor(
    (e) => e.type === 'approval.resolved' && e.id === req.id,
    15000,
    'c2b resolved'
  )
  const late = await ad.answerApproval(h, req.id, 'reject') // Inbox answering after the TUI did
  const fileOk = await exists('c2-tui.txt')
  await tuiKill('c2')
  rtts.sort((a, b) => a - b)
  results[2] = {
    pass: tuiShowedPrompt && tuiDropped && res.by === 'provider-ui' && fileOk,
    tuiShowedPrompt,
    tuiDroppedAfterHarnuAnswer: tuiDropped,
    reverseResolvedBy: res.by,
    lateHarnuAnswer: late,
    tuiAnswerTookEffect: fileOk,
    rttMs: {
      n: rtts.length,
      min: +rtts[0].toFixed(1),
      p50: +rtts[Math.floor(rtts.length / 2)].toFixed(1),
      max: +rtts[rtts.length - 1].toFixed(1)
    },
    toolCalledToAskedMs: askToTool.length
      ? +(askToTool.reduce((a, b) => a + b, 0) / askToTool.length).toFixed(1)
      : null
  }
}

async function check3and4() {
  const h = 'harnu-row-3'
  const id = nid('d')
  await ad.launch({
    harnuSessionId: h,
    cwd: PROJ,
    nativeId: id,
    permissions: [{ action: 'edit', resource: '*', effect: 'ask' }]
  })
  ad.bind(h, id)
  const mark = events.length
  await prompt(id, 'SLOW 300 ' + writeCall('c3.txt'))
  const req = await waitFor(
    (e) => events.indexOf(e) >= mark && e.type === 'approval.requested' && e.harnuSessionId === h,
    15000,
    'c3 asked'
  )
  await ad.answerApproval(h, req.id, 'once')
  await waitFor(
    (e) => events.indexOf(e) >= mark && e.type === 'turn.completed' && e.harnuSessionId === h,
    15000,
    'c3 turn'
  )
  // Interrupt path: a slow turn interrupted from Harnu.
  const m2 = events.length
  await prompt(id, 'SLOW 3000 hello')
  await waitFor(
    (e) =>
      events.indexOf(e) >= m2 &&
      e.type === 'state.changed' &&
      e.state === 'working' &&
      e.harnuSessionId === h,
    15000,
    'c3 working'
  )
  await ad.interrupt(h)
  await waitFor(
    (e) =>
      events.indexOf(e) >= m2 &&
      e.type === 'state.changed' &&
      e.state === 'idle' &&
      e.harnuSessionId === h,
    15000,
    'c3 idle after interrupt'
  )
  const states = events
    .filter((e, i) => i >= mark && e.harnuSessionId === h && e.type === 'state.changed')
    .map((e) => `${e.state}<-${e.cause}`)
  const turn = events.find(
    (e, i) => i >= mark && e.type === 'turn.completed' && e.harnuSessionId === h
  )
  const usageEvents = events.filter(
    (e, i) => i >= mark && e.type === 'telemetry.usage' && e.harnuSessionId === h
  ).length
  const sess = (
    await server.call('GET', `/api/session/${id}`, undefined, '/api/session/{sessionID}')
  ).data
  const expected = [
    'working<-session.execution.started',
    'needs-input<-permission.asked',
    'working<-permission.replied',
    'idle<-session.execution.succeeded',
    'working<-session.execution.started',
    'idle<-session.execution.interrupted'
  ]
  results[3] = { pass: JSON.stringify(states) === JSON.stringify(expected), states }
  results[4] = {
    pass: !!turn?.usage?.tokens && usageEvents > 0 && sess.tokens?.input > 0,
    turnCompletedUsage: turn?.usage,
    usageEventsInTurn: usageEvents,
    sessionTotals: { tokens: sess.tokens, cost: sess.cost }
  }
}

async function check5() {
  const hA = 'harnu-row-5a'
  const hB = 'harnu-row-5b'
  const A = nid('e')
  const B = nid('f')
  for (const [h, n] of [
    [hA, A],
    [hB, B]
  ]) {
    await ad.launch({ harnuSessionId: h, cwd: PROJ, nativeId: n })
    ad.bind(h, n)
  }
  // An external client on the same server: its own event stream, plus an external TUI on B.
  const ext = []
  const extSub = server.subscribe((e) => ext.push(e))
  await tuiOpen('c5a', A)
  await tuiOpen('c5b', B)
  // Give A history.
  let mark = events.length
  await prompt(A, 'hello from A before park')
  await waitFor(
    (e) => events.indexOf(e) >= mark && e.type === 'turn.completed' && e.harnuSessionId === hA,
    15000,
    'A turn'
  )
  const histBefore = (
    await server.call(
      'GET',
      `/api/session/${A}/message`,
      undefined,
      '/api/session/{sessionID}/message'
    )
  ).data.length
  const pidBefore = (await server.call('GET', '/api/info', undefined, '/api/info')).pid
  // Park A: kill only A's PTY (the TUI client) and drop Harnu's routing for it. No server call.
  await tuiKill('c5a')
  ad.byNative.delete(A)
  events.push({ type: 'session.ended', harnuSessionId: hA, reason: 'park', t: performance.now() })
  const extCountAtPark = ext.length
  // B keeps working, typed into B's TUI.
  mark = events.length
  await keys('c5b', 'hello from the B TUI after A parked')
  await keys('c5b', 'Enter')
  await waitFor(
    (e) => events.indexOf(e) >= mark && e.type === 'turn.completed' && e.harnuSessionId === hB,
    15000,
    'B turn after park'
  )
  const pidAfter = (await server.call('GET', '/api/info', undefined, '/api/info')).pid
  const extSawB = ext
    .slice(extCountAtPark)
    .some((e) => e.data?.sessionID === B && e.type === 'session.execution.succeeded')
  // Wake A: a new TUI client on the same native id.
  await tuiOpen('c5a2', A)
  ad.byNative.set(A, hA)
  const histAfter = (
    await server.call(
      'GET',
      `/api/session/${A}/message`,
      undefined,
      '/api/session/{sessionID}/message'
    )
  ).data.length
  const scr = await screen('c5a2')
  mark = events.length
  await keys('c5a2', 'hello from A after wake')
  await keys('c5a2', 'Enter')
  await waitFor(
    (e) => events.indexOf(e) >= mark && e.type === 'turn.completed' && e.harnuSessionId === hA,
    15000,
    'A turn after wake'
  )
  extSub.abort()
  await tuiKill('c5a2')
  await tuiKill('c5b')
  // Can Harnu tell whether any client is attached, so it knows when stopping is safe?
  const active = await server.call('GET', '/api/session/active', undefined, '/api/session/active')
  results[5] = {
    pass:
      pidBefore === pidAfter &&
      extSawB &&
      histAfter >= histBefore &&
      /hello from A before park/.test(scr),
    serverPidUnchanged: pidBefore === pidAfter,
    externalClientUnaffected: extSawB,
    historyMessages: { beforePark: histBefore, afterWake: histAfter },
    wokenTuiShowsHistory: /hello from A before park/.test(scr),
    clientCountVisible:
      'no endpoint lists connected clients; /api/session/active lists running agents only: ' +
      JSON.stringify(active.data)
  }
}

async function check6() {
  // A session started outside Harnu: `opencode run` from a plain shell against the same server.
  const mark = events.length
  const r = await run(
    OC,
    ['run', '--server', URL_, '--title', 'outside harnu', 'hello from outside'],
    {
      cwd: PROJ,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: `${S}/oc-iso/config`,
        XDG_DATA_HOME: `${S}/oc-iso/data`,
        XDG_CACHE_HOME: `${S}/oc-iso/cache`,
        XDG_STATE_HOME: `${S}/oc-iso/state`,
        OPENCODE_SERVER_PASSWORD: 'spikepw',
        OPENCODE_DISABLE_CLAUDE_CODE: '1'
      }
    }
  ).catch((e) => e)
  const ev = await waitFor(
    (e) => events.indexOf(e) >= mark && e.type === 'external.session',
    10000,
    'external'
  ).catch(() => null)
  const list = await ad.listSessions(PROJ)
  const listed = list.find((s) => s.title === 'outside harnu')
  results[6] = {
    pass: !!ev && !!listed,
    liveEvent: ev ? { nativeId: ev.nativeId, cwd: ev.cwd } : null,
    listedByGetSession: listed ? listed.id : null,
    runExit: r.code ?? 0
  }
}

async function check7() {
  // Provider config pre-authorizes edits (config "permissions" allow edit, and the build agent allows *).
  // Harnu arms the session by adding deny rules on top; a write must not run, with no prompt raised.
  const h = 'harnu-row-7'
  const id = nid('g')
  await ad.launch({ harnuSessionId: h, cwd: PROJ, nativeId: id })
  ad.bind(h, id)
  const out = {}
  const attempt = async (file, label, { answer } = {}) => {
    const mark = events.length
    await prompt(id, writeCall(file, label))
    const done = await Promise.race([
      waitFor(
        (e) =>
          events.indexOf(e) >= mark &&
          e.harnuSessionId === h &&
          (e.type === 'turn.completed' || (e.type === 'state.changed' && e.state === 'idle')),
        15000,
        'c7 ' + label
      ).then(() => 'turn-ended'),
      waitFor(
        (e) =>
          events.indexOf(e) >= mark && e.type === 'approval.requested' && e.harnuSessionId === h,
        15000,
        'c7 ask ' + label
      ).then((e) => e)
    ])
    let asked = false
    if (done !== 'turn-ended') {
      asked = true
      await ad.answerApproval(h, done.id, answer || 'reject')
      await waitFor(
        (e) =>
          events.indexOf(e) >= mark &&
          e.harnuSessionId === h &&
          e.type === 'state.changed' &&
          e.state === 'idle',
        15000,
        'c7 idle ' + label
      )
    }
    return { asked, written: await exists(file) }
  }
  out.unarmed = await attempt('c7-unarmed.txt', 'unarmed') // pre-authorized: runs, no prompt
  await ad.setRules(h, [
    { action: 'edit', resource: '*', effect: 'deny' },
    { action: 'edit', resource: '.harnu/*', effect: 'allow' }
  ])
  out.armedOutside = await attempt('c7-armed.txt', 'armed')
  out.armedInsideHarnu = await attempt('.harnu/c7-ok.txt', 'inside')
  // A saved "always" from the vendor UI must not beat the armed deny.
  const saved = await server.call(
    'GET',
    '/api/permission/saved',
    undefined,
    '/api/permission/saved'
  )
  out.savedRulesPresent = saved.data?.length ?? null
  // Catch-all interception: every tool call (read included) becomes an approval Harnu can refuse.
  await ad.setRules(h, [{ action: '*', resource: '*', effect: 'ask' }])
  const mark = events.length
  await prompt(id, 'TOOL read {"path":"notes.txt"}')
  const askRead = await waitFor(
    (e) => events.indexOf(e) >= mark && e.type === 'approval.requested' && e.harnuSessionId === h,
    15000,
    'c7 read ask'
  ).catch(() => null)
  if (askRead) await ad.answerApproval(h, askRead.id, 'reject')
  out.catchAllAskOnRead = askRead ? { tool: askRead.tool, input: askRead.input } : null
  // --auto (auto-approve permissions not explicitly denied) against an armed deny.
  await ad.setRules(h, [{ action: 'edit', resource: '*', effect: 'deny' }])
  await tuiOpen('c7', id, '--auto')
  const m3 = events.length
  await keys('c7', writeCall('c7-auto.txt', 'auto'))
  await keys('c7', 'Enter')
  await waitFor(
    (e) =>
      events.indexOf(e) >= m3 &&
      e.harnuSessionId === h &&
      e.type === 'state.changed' &&
      e.state === 'idle',
    15000,
    'c7 auto idle'
  ).catch(() => null)
  out.autoTuiArmed = { written: await exists('c7-auto.txt') }
  await tuiKill('c7')
  const deniedEvents = native
    .filter(({ e }) => e.type === 'session.tool.failed' && e.data.sessionID === id)
    .map(({ e }) => e.data.error?.message?.slice(0, 120))
  out.toolFailedMessages = deniedEvents
  results[7] = {
    pass:
      out.unarmed.written &&
      !out.unarmed.asked &&
      !out.armedOutside.written &&
      !out.armedOutside.asked &&
      out.armedInsideHarnu.written &&
      !!askRead &&
      !out.autoTuiArmed.written,
    ...out
  }
}

const t0 = performance.now()
ad.start()
await sleep(500)
for (const [n, f] of [
  [1, check1],
  [2, check2],
  ['3+4', check3and4],
  [5, check5],
  [6, check6],
  [7, check7]
]) {
  try {
    await f()
  } catch (e) {
    results[n] = { pass: false, error: String(e.stack || e) }
  }
}
ad.stop()
loop.disable()
const report = {
  ranAt: new Date().toISOString(),
  opencode: (await server.call('GET', '/api/info', undefined, '/api/info')).version,
  durationS: +((performance.now() - t0) / 1000).toFixed(1),
  results,
  harnessEventLoopDelayMs: {
    p50: +(loop.percentile(50) / 1e6).toFixed(2),
    p99: +(loop.percentile(99) / 1e6).toFixed(2),
    max: +(loop.max / 1e6).toFixed(2)
  },
  endpointsUsed: Object.fromEntries([...server.used.entries()].sort()),
  bufferDropped: ad.dropped,
  nativeEventTypesSeen: [...new Set(native.map(({ e }) => e.type))].sort()
}
await fs.writeFile(`${S}/scenario-report.json`, JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
process.exit(0)
