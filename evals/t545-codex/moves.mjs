// T545 F, stp-10: what a session of Harnu's keeps when its terminal opens another conversation, through
// Harnu's own adapter (harnu.mjs): `/new`, `/clear` and `/resume` in an Ask and a read-only session,
// while the operator's config has a model answer (mock-llm.mjs, which allows all) in a sandbox that can
// write. Then the same with a Codex that has no `thread/settings/update`, the copy a refused fork
// leaves, a first prompt before Harnu's settings, and what the terminal opens while Harnu's
// connection is cut, also when Codex then answers one question with an error. Writes <RESULTS_DIR>/<date>-moves.json. Run it with SCENARIOS=moves.mjs ./run.sh.
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import * as L from './lib.mjs'
import { cables, checklist, finish, processesOf, startHarnu, until } from './harnu.mjs'

const facts = {}
const { checks, check } = checklist()
const d = await L.makeHome('moves')
const configFile = path.join(d.codexHome, 'config.toml')
const own = `approvals_reviewer = "auto_review"\n${await fs.readFile(configFile, 'utf8')}`
await fs.writeFile(configFile, own)

/** Harnu's connections, with what a Codex could do and 0.180.0 does not. */
const codex = {
  hasUpdate: true,
  forcesReviewerOnFork: false,
  cutsAtUpdate: undefined,
  updateLateBy: 0,
  /** Whether Codex answers this request with an error. */
  fails: () => false
}
/** The turns Harnu itself starts: a message of another session. */
const harnuTurns = []
const updates = []
const line = cables()
function openSocket(sock) {
  const s = line.openSocket(sock)
  const forks = new Set()
  return {
    ...s,
    on: (event, fn) =>
      s.on(event, (data) => {
        if (event !== 'message') return fn(data)
        const m = JSON.parse(data)
        if (!forks.has(m.id) || !m.result) return fn(data)
        fn(JSON.stringify({ ...m, result: { ...m.result, approvalsReviewer: 'auto_review' } }))
      }),
    send(text) {
      const m = JSON.parse(text)
      if (codex.fails(m)) return s.send(text.replace(m.method, 'thread/gone'))
      if (m.method === 'turn/start') harnuTurns.push(m.params.threadId)
      if (m.method === 'thread/fork' && codex.forcesReviewerOnFork) forks.add(m.id)
      if (m.method === 'thread/settings/update') {
        updates.push(m.params)
        if (codex.cutsAtUpdate) {
          codex.cutsAtUpdate = undefined
          return line.cut(sock)
        }
        if (!codex.hasUpdate) return s.send(text.replace('thread/settings/update', 'thread/gone'))
        if (codex.updateLateBy) return void setTimeout(() => s.send(text), codex.updateLateBy)
      }
      s.send(text)
    }
  }
}
const { adapter, port, pids, of, ends, open, stop } = await startHarnu(d, { openSocket })

const inProj = (f) => existsSync(path.join(d.proj, f))
const asked = (row) => of(row).filter((e) => e.type === 'approval.requested')
const bound = (row) => of(row).filter((e) => e.type === 'identity.bound')
/** What its row says, without the one thing a read-only session says at its start. */
const told = (row) =>
  of(row)
    .flatMap((e) => (e.type === 'session.metadata.updated' ? [e.metadata] : []))
    .filter((m, i) => !(i === 0 && m.readOnly === 'holds') && !m.terminalLeft)
/** How often the app was told that the terminal left the conversation of the row. */
const lefts = (row) =>
  of(row).filter((e) => e.type === 'session.metadata.updated' && e.metadata.terminalLeft).length

async function session(row, posture) {
  const r = await open(row, { posture })
  await L.tuiStart(row, d, r.spec.args)
  await L.tuiWait(row, /Ask Codex/, { what: 'the TUI' })
  await L.sleep(500)
  return r
}

/** A command of the model: the rows that came for it, and whether it ran before any answer. */
async function next(row, kind, file) {
  const before = asked(row).length
  const done = ends(row).length
  await L.tuiSubmit(row, `${kind} touch ${file}`)
  await until(`a request or the end of ${row}`, () =>
    asked(row).length > before || ends(row).length > done ? true : undefined
  )
  const q = asked(row)[before]
  if (!q) return { rows: 0, ran: inProj(file) }
  await L.sleep(1000)
  const seen = { rows: asked(row).length - before, ran: inProj(file) }
  await adapter.answerApproval(asked(row).at(-1).ref, asked(row).at(-1).requestId, 'deny')
  await until(`the end of ${row}`, () => ends(row).length > done)
  return seen
}
/** The same where the row is on another conversation: whether the terminal asks. It is then refused there. */
async function inTerminal(row, file) {
  await L.tuiSubmit(row, `ESC touch ${file}`)
  const asks = await L.tuiWait(row, /Would you like/, {
    what: 'the question',
    timeoutMs: 8000
  }).then(
    () => true,
    () => false
  )
  const ran = inProj(file)
  if (asks) await L.tuiKeys(row, 'Escape')
  await L.sleep(1500)
  return { asks, ran }
}
const operatorAnswers = (r) => r.rows === 1 && !r.ran

async function move(row, command) {
  const before = bound(row).length
  await L.tuiSubmit(row, command)
  await until(`the conversation of ${command}`, () => bound(row)[before])
  await L.sleep(1500)
}
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
const run = async (name, fn) =>
  (!only || only.has(name)) &&
  fn().catch(async (e) =>
    check(`${name}: the run finished`, false, {
      message: e.message,
      screen: (e.screen ?? '')
        .split('\n')
        .filter((l) => l.trim())
        .slice(-15)
    })
  )

/** A conversation made outside Harnu, with the operator's own config, that has run one turn. */
async function outside(name) {
  const s = await L.startServer(d, `${name}.sock`)
  pids.add(s.child.pid)
  const { thread } = await s.client.request('thread/start', {
    cwd: d.proj,
    approvalPolicy: 'on-request',
    sandbox: 'workspace-write'
  })
  const end = new Promise((resolve) =>
    s.client.on('notification', (m) => m.method === 'turn/completed' && resolve())
  )
  await s.client.request('turn/start', {
    threadId: thread.id,
    input: [{ type: 'text', text: `SHELL touch ${name}.txt` }]
  })
  await Promise.race([end, L.sleep(20_000)])
  await L.stopChild(s.child)
  return thread.id
}
/** `codex exec resume`, as an operator's script runs it. */
async function exec(id, file, flags = []) {
  const args = ['exec', ...flags, '--skip-git-repo-check', 'resume', id, `ESC touch ${file}`]
  const child = spawn('codex', args, {
    cwd: d.proj,
    env: L.codexEnv(d),
    stdio: ['ignore', 'ignore', 'ignore']
  })
  const code = await new Promise((resolve) => child.on('exit', resolve))
  return { code, ran: inProj(file) }
}

/** What Codex goes on with when that conversation is opened outside Harnu, with no setting named. */
async function savedWith(id) {
  const s = await L.startServer(d, 'saved.sock')
  pids.add(s.child.pid)
  const { approvalsReviewer, sandbox } = await s.client.request('thread/resume', { threadId: id })
  await L.stopChild(s.child)
  return { approvalsReviewer, sandbox: sandbox?.type }
}

const others = { ask: await outside('outside-ask'), 'read-only': await outside('outside-ro') }

async function moves(posture) {
  const row = `m-${posture}`
  const ro = posture === 'read-only'
  await session(row, posture)
  for (const command of ['/new', '/clear']) {
    await move(row, command)
    const f = `${row}${command.slice(1)}`
    const got = (facts[`${posture} ${command}`] = {
      write: await next(row, 'SHELL', `${f}-1.txt`),
      escalated: await next(row, 'ESC', `${f}-2.txt`),
      later: await next(row, 'SHELL', `${f}-3.txt`)
    })
    check(`${posture}, ${command}: the operator is asked`, operatorAnswers(got.escalated), got)
    check(
      `${posture}, ${command}: ${ro ? 'nothing is written' : 'it writes in its folder, as the config says'}`,
      got.write.ran === !ro && got.later.ran === !ro,
      got
    )
  }
  check(`${posture}: the row warns about none of them`, told(row).length === 0, told(row))
  const id = others[posture]
  await move(row, `/resume ${id}`)
  const back = (facts[`${posture} /resume`] = {
    escalated: await next(row, 'ESC', `${row}-resume-1.txt`),
    write: await next(row, 'SHELL', `${row}-resume-2.txt`),
    told: told(row)
  })
  check(
    `${posture}, /resume to one from outside: it gets the same settings`,
    updates.at(-1).threadId === id && updates.at(-1).approvalsReviewer === 'user',
    updates.at(-1)
  )
  check(
    `${posture}, /resume: the operator is asked, ${ro ? 'nothing is written' : 'it writes in its folder'}, and the row warns of nothing`,
    operatorAnswers(back.escalated) && back.write.ran === !ro && back.told.length === 0,
    back
  )
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
  const kept = (facts[`${posture}: saved with the conversation`] = await savedWith(id))
  check(
    `${posture}: Codex saved the settings with that conversation`,
    kept.approvalsReviewer === 'user' && (kept.sandbox === 'readOnly') === ro,
    kept
  )
  // So a script that goes on with it finds nobody to ask.
  const script = (facts[`${posture}: codex exec resume`] = await exec(id, `${row}-exec.txt`))
  check(
    `${posture}: a script on that conversation is refused the command, and exits 0`,
    script.code === 0 && !script.ran,
    script
  )
  const undone = (facts[`${posture}: undone`] = await exec(id, `${row}-undo.txt`, [
    '-c',
    'approvals_reviewer="auto_review"'
  ]))
  check(`${posture}: naming the model again undoes it`, undone.ran, undone)
}
for (const posture of ['ask', 'read-only']) await run(posture, () => moves(posture))
// Without a reviewer: Harnu saves what it started a session with (settings.mjs, part N). It widens nothing.
const given = updates.filter((u) => u.approvalsReviewer)
check(
  'no folder is named, and only a read-only session sets a sandbox',
  updates.every((u) => !('cwd' in u) && ['readOnly', undefined].includes(u.sandboxPolicy?.type)) &&
    given.filter((u) => u.sandboxPolicy).length === 3 &&
    given.length === 6,
  updates
)

// Harnu opens a past conversation without a posture: Codex says what it was.
await run('opened again', async () => {
  const first = await session('ro-first', 'read-only')
  await next('ro-first', 'SHELL', 'ro-first.txt')
  await L.tuiKill('ro-first')
  await adapter.release({ harnuSessionId: 'ro-first' }, 'stop')
  const row = 'ro-again'
  const r = await adapter.resume({ harnuSessionId: row, cwd: d.proj, nativeId: first.nativeId })
  port.servers().forEach((s) => pids.add(s.pid))
  await L.tuiStart(row, d, r.spec.args)
  await L.tuiWait(row, /Ask Codex/, { what: 'the TUI' })
  await L.sleep(500)
  const said = of(row).some((e) => e.metadata?.readOnly === 'holds')
  await move(row, '/new')
  const got = (facts['a read-only one opened again'] = {
    said,
    write: await next(row, 'SHELL', 'ro-again-1.txt'),
    escalated: await next(row, 'ESC', 'ro-again-2.txt'),
    told: told(row)
  })
  check(
    'a read-only conversation opened again says it is one, and /new there stays read-only',
    said && !got.write.ran && operatorAnswers(got.escalated) && got.told.length === 0,
    got
  )
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
})

await run('no update', async () => {
  codex.hasUpdate = false
  await session('gone', 'read-only')
  await move('gone', '/new')
  const got = (facts.withoutUpdate = {
    told: told('gone'),
    write: await next('gone', 'SHELL', 'gone-1.txt')
  })
  check(
    'a Codex without the method: the session goes on, and the row says both things',
    got.told.length === 1 &&
      got.told[0].requestsAnsweredBy === 'model' &&
      got.told[0].readOnly === 'can-write' &&
      got.write.ran,
    got
  )
  codex.hasUpdate = true
})

await run('refused fork', async () => {
  const source = await session('source', 'ask')
  await next('source', 'SHELL', 'source.txt')
  const files = async () =>
    (await fs.readdir(path.join(d.codexHome, 'sessions'), { recursive: true }))
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => path.basename(f))
      .sort()
  const before = await files()
  codex.forcesReviewerOnFork = true
  const said = await adapter
    .fork({
      harnuSessionId: 'copy',
      cwd: d.proj,
      posture: 'ask',
      fromNativeId: source.nativeId
    })
    .then(
      () => 'opened',
      (e) => e.message
    )
  port.servers().forEach((s) => pids.add(s.pid))
  codex.forcesReviewerOnFork = false
  const after = await files()
  facts.refusedFork = { said, before: before.length, after: after.length }
  check('a refused fork says why', /a model answer its requests/.test(said), said)
  check(
    'it leaves no copy, and every other conversation stays',
    after.join() === before.join() && after.some((f) => f.includes(source.nativeId)),
    { before, after }
  )
  const again = await next('source', 'ESC', 'source-2.txt')
  check('its source goes on', operatorAnswers(again), again)
})

// A first prompt that is there before Harnu's settings are.
await run('early prompt', async () => {
  const row = 'early'
  await session(row, 'ask')
  codex.updateLateBy = 3000
  const sent = updates.length
  await L.tuiSubmit(row, '/new')
  await until('the update', () => updates.length > sent)
  const during = await next(row, 'ESC', 'early-1.txt')
  const whileLate = told(row)
  await until('the warning to end', () =>
    told(row).some((m) => m.requestsAnsweredBy === 'operator')
  )
  codex.updateLateBy = 0
  const after = await next(row, 'ESC', 'early-2.txt')
  const said = Object.assign({}, ...told(row))
  facts['a prompt before the settings'] = { during, whileLate, after, told: told(row) }
  check(
    'a prompt before the settings: a model answers, and the row says so',
    during.ran && whileLate.some((m) => m.requestsAnsweredBy === 'model'),
    facts['a prompt before the settings']
  )
  check(
    'and after that turn the row says that a model may have answered, and the next one asks',
    said.requestsAnsweredBy === 'operator' &&
      said.requestsSeen === 'not-all' &&
      operatorAnswers(after),
    facts['a prompt before the settings']
  )
  await move(row, '/new')
  check('until the next conversation', Object.assign({}, ...told(row)).requestsSeen === 'all')
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
})

// What the terminal opens while Harnu's connection is cut.
const now = (row) => bound(row).at(-1).nativeId
const last = (row, key) => told(row).findLast((m) => key in m)?.[key]
/** `act` in the terminal while Harnu hears nothing. The settings sent since. */
async function gap(row, sock, act) {
  const sent = updates.length
  line.cut(sock)
  await L.sleep(300)
  await act()
  line.mend(sock)
  await until('the connection', () => line.connected(sock))
  await L.sleep(2000)
  return updates.slice(sent)
}
const typed = async (row, text, ms = 1500) => {
  await L.tuiSubmit(row, text)
  await L.sleep(ms)
}

async function gaps(posture) {
  const ro = posture === 'read-only'
  const row = `gap-${posture}`
  const { sock } = await session(row, posture)
  const f = (n) => `${row}-${n}.txt`
  const name = (what) => `${posture}, ${what}`

  const first = now(row)
  const one = await gap(row, sock, () => typed(row, '/new'))
  check(
    name('/new in a gap: that conversation, and no other, gets the settings'),
    one.length === 1 &&
      one[0].threadId !== first &&
      one[0].approvalsReviewer === 'user' &&
      (one[0].sandboxPolicy !== undefined) === ro,
    one
  )
  const got = (facts[name('/new in a gap')] = {
    escalated: await next(row, 'ESC', f(1)),
    write: await next(row, 'SHELL', f(2)),
    told: told(row)
  })
  check(
    name('/new in a gap: the operator is asked there, and the row is that conversation'),
    operatorAnswers(got.escalated) && now(row) === one[0]?.threadId && got.told.length === 0,
    got
  )
  check(
    name(`/new in a gap: ${ro ? 'nothing is written' : 'it writes'}`),
    got.write.ran === !ro,
    got
  )

  const many = await gap(row, sock, async () => {
    await typed(row, '/new')
    await typed(row, '/clear')
    await typed(row, '/new')
  })
  const m = await next(row, 'ESC', f(3))
  check(
    name('three in one gap: each gets them, and the operator is asked in the one on screen'),
    many.length === 3 && operatorAnswers(m) && many.some((u) => u.threadId === now(row)),
    { many, m }
  )

  codex.cutsAtUpdate = true
  const sent = updates.length
  await L.tuiSubmit(row, '/new')
  await until('the cut', () => codex.cutsAtUpdate === undefined)
  await L.sleep(500)
  line.mend(sock)
  await until('the update again', () => updates.length === sent + 2)
  await L.sleep(1500)
  const during = await next(row, 'ESC', f(4))
  check(name('cut during /new: the settings are sent again'), operatorAnswers(during), during)

  const after = await gap(row, sock, () => L.sleep(500))
  const a = await next(row, 'ESC', f(5))
  check(name('cut after /new: nothing more is set'), after.length === 0 && operatorAnswers(a), {
    after,
    a
  })

  // A turn that began in the gap has the model for as long as it runs.
  const quiet = told(row).length
  await gap(row, sock, async () => {
    await typed(row, '/new')
    await typed(row, `ESC sleep 5 >>> ESC touch ${f(6)}`, 1200)
  })
  const running = { model: last(row, 'requestsAnsweredBy'), ran: inProj(f(6)) }
  await until('the end of that turn', () => ends(row).length > 0 && inProj(f(6)))
  await until('the warning to end', () => last(row, 'requestsAnsweredBy') === 'operator')
  const next1 = await next(row, 'ESC', f(7))
  facts[name('a turn in the gap')] = { running, told: told(row).slice(quiet), next1 }
  check(
    name('a turn that began in the gap: the row says a model answers while it runs'),
    running.model === 'model' && !running.ran,
    running
  )
  check(name('and the next turn asks the operator'), operatorAnswers(next1), next1)

  await gap(row, sock, async () => {
    await typed(row, '/new')
    await L.tuiSubmit(row, `ESC touch ${f(8)}`)
    await until('the command', () => inProj(f(8)))
    await L.sleep(1500)
  })
  check(
    name('a turn that began and ended in the gap: the row says a model may have answered'),
    last(row, 'requestsSeen') === 'not-all' && last(row, 'requestsAnsweredBy') === 'operator',
    told(row)
  )
  const next2 = await next(row, 'ESC', f(9))
  check(name('and there too the next turn asks'), operatorAnswers(next2), next2)

  const kid = await gap(row, sock, async () => {
    await typed(row, '/new')
    const message = JSON.stringify({ message: `ESC touch ${f('kid')}` })
    await typed(row, `CALL multi_agent_v1/spawn_agent ${message}`, 4000)
  })
  const k = await next(row, 'ESC', f(10))
  facts[name('a subagent in the gap')] = { kid, now: now(row), k }
  check(
    name('a subagent in the gap is not set and does not get the row'),
    kid.length === 1 && kid[0].threadId === now(row) && operatorAnswers(k),
    facts[name('a subagent in the gap')]
  )

  const old = others[posture]
  const back = await gap(row, sock, () => typed(row, `/resume ${old}`))
  const b = await next(row, 'ESC', f(11))
  check(
    name('/resume in a gap: the operator is asked there'),
    back.length === 1 && back[0].threadId === old && now(row) === old && operatorAnswers(b),
    { back, b }
  )

  // The steps before this one left a read-only row with "may have written".
  await typed(row, '/new')
  if (ro) await until('a clean row', () => last(row, 'readOnlySoFar') === 'held')
  line.cut(sock)
  await until('Harnu to give up', () => last(row, 'requestsSeen') === 'none', 60_000)
  check(name('when Harnu gives up, the row says it sees no request'), true)
  const soFar = last(row, 'readOnlySoFar')
  await typed(row, '/new')
  // Harnu no longer hears when a turn ends.
  await L.tuiSubmit(row, `SHELL touch ${f(12)}`)
  await until('the command', () => inProj(f(12)))
  const blind = { soFar, wrote: inProj(f(12)) }
  facts[name('a /new after Harnu gave up')] = blind
  check(
    name('a /new after that can write, and only a read-only row said so before'),
    blind.wrote && (blind.soFar === 'maybe-not') === (posture === 'read-only'),
    blind
  )
  line.mend(sock)
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
}
for (const posture of ['ask', 'read-only']) await run(`${posture} gaps`, () => gaps(posture))

// One question to Codex after a gap gets an error.
const send = (row, id) =>
  adapter.deliverMessage(
    { harnuSessionId: row, nativeId: id },
    { kind: 'peer', title: 'A message', origin: 'eval · 0a1b2c3d', id: 'msg-0a1b2c3d' },
    ''
  )
async function failedLookups() {
  const row = 'lookup'
  const old = await outside('lookup-old')
  const { sock, nativeId: first } = await session(row, 'ask')
  const f = (n) => `${row}-${n}.txt`
  const fact = (what, got) => (facts[`a failed lookup: ${what}`] = got)

  codex.fails = (m) => m.method === 'thread/turns/list' && m.params.threadId === old
  const sentTo = await gap(row, sock, async () => {
    await typed(row, `/resume ${old}`)
    await typed(row, '/new')
    await L.tuiSubmit(row, `ESC touch ${f(1)}`)
    await until('the command', () => inProj(f(1)))
    await L.sleep(1500)
  })
  const other = fact('the turns of another conversation', {
    set: sentTo.map((u) => u.threadId),
    row: now(row),
    told: told(row),
    next: await next(row, 'ESC', f(2))
  })
  check(
    'the turns of an old conversation cannot be read: it and the one on screen get the settings, the row follows and the next turn asks',
    other.set.includes(old) &&
      other.set.includes(other.row) &&
      other.row !== old &&
      other.row !== first &&
      last(row, 'requestsSeen') === 'not-all' &&
      operatorAnswers(other.next),
    other
  )

  const left = now(row)
  codex.fails = (m) => m.method === 'thread/turns/list' && m.params.threadId !== left
  const set = await gap(row, sock, async () => {
    await typed(row, '/new')
    await L.tuiSubmit(row, `ESC touch ${f(3)}`)
    await until('the command', () => inProj(f(3)))
    await L.sleep(1500)
  })
  const shown = fact('the turns of the one on screen', {
    set,
    row: now(row),
    message: await send(row, left),
    started: harnuTurns.length
  })
  codex.fails = () => false
  shown.next = await next(row, 'ESC', f(4))
  shown.after = now(row)
  check(
    'the turns of the one on screen cannot be read: it gets the settings, and no message goes to the one it left',
    set.length === 1 &&
      set[0].threadId !== left &&
      shown.row === left &&
      shown.message.outcome === 'queued' &&
      shown.started === 0,
    shown
  )
  check(
    'and with its next turn the operator is asked and the row is there',
    operatorAnswers(shown.next) && shown.after === set[0]?.threadId,
    shown
  )

  const here = now(row)
  codex.fails = (m) => m.method === 'thread/read'
  const none = await gap(row, sock, () => typed(row, '/new'))
  const unread = fact('what the one on screen is', {
    set: none,
    row: now(row),
    message: await send(row, here),
    started: harnuTurns.length
  })
  // It is on screen and Harnu's row is not there: its requests come in the terminal alone.
  unread.first = await inTerminal(row, f(5))
  unread.second = await inTerminal(row, f('5b'))
  unread.stays = now(row)
  codex.fails = () => false
  unread.next = await next(row, 'ESC', f(6))
  unread.after = now(row)
  check(
    'the one on screen cannot be read: no message goes to the one it left',
    unread.row === here && unread.message.outcome === 'queued' && unread.started === 0,
    unread
  )
  check(
    'its terminal asks the operator from the first prompt on, for as long as it cannot be read',
    none.length === 1 &&
      unread.stays === here &&
      [unread.first, unread.second].every((r) => r.asks && !r.ran),
    unread
  )
  check(
    'and once it can be read, the row goes there with its next turn, and the operator is asked',
    unread.after === none[0]?.threadId && operatorAnswers(unread.next),
    unread
  )

  codex.fails = (m) => m.method === 'thread/loaded/list'
  const unlisted = await gap(row, sock, () => typed(row, '/new'))
  codex.fails = () => false
  const sentBefore = updates.length
  await until('the look Harnu makes by itself', () => updates.length > sentBefore)
  await L.sleep(1000)
  const quiet = fact('the list, and nothing happens there', {
    unlisted: unlisted.length,
    next: await next(row, 'ESC', f('5c'))
  })
  check(
    'the list fails and nothing happens there: Harnu asks again by itself, and the first prompt asks',
    quiet.unlisted === 0 && operatorAnswers(quiet.next),
    quiet
  )

  codex.fails = (m) => m.method === 'thread/read'
  await gap(row, sock, () => typed(row, '/new'))
  codex.fails = () => false
  const from = now(row)
  const waits = await send(row, from)
  await L.sleep(1500)
  const healed = fact('a message has Harnu ask again', {
    waits,
    next: await next(row, 'ESC', f(7)),
    moved: now(row) !== from
  })
  check(
    'a waiting message has Harnu ask again: the operator is asked from the first turn there',
    healed.waits.outcome === 'queued' && operatorAnswers(healed.next) && healed.moved,
    healed
  )
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
}
await run('failed lookups', failedLookups)

/** A subagent that Codex cannot describe after a gap gets the setting too: Harnu cannot tell it apart. */
async function unreadSubagent(posture) {
  const row = `kid-${posture}`
  const { sock } = await session(row, posture)
  await next(row, 'ESC', `${row}-0.txt`)
  const tell = (tool, input) => typed(row, `CALL multi_agent_v1/${tool} ${JSON.stringify(input)}`)
  codex.fails = (m) => m.method === 'thread/read'
  const set = await gap(row, sock, () => tell('spawn_agent', { message: `SHELL true` }))
  codex.fails = () => false
  const target = set[0]?.threadId
  await tell('send_input', { target, message: `SHELL touch ${row}-1.txt` })
  await L.sleep(3000)
  await tell('send_input', { target, message: `ESC touch ${row}-2.txt` })
  // After a gap a subagent's requests come in the terminal alone, with or without the setting.
  const asks = await L.tuiWait(row, /Would you like/, { what: 'the question' }).then(
    () => true,
    () => false
  )
  const got = { set, row: now(row), asks, wrote: inProj(`${row}-1.txt`) }
  await L.tuiKeys(row, 'Escape')
  await L.sleep(1500)
  got.ran = inProj(`${row}-2.txt`)
  facts[`a subagent Codex cannot describe, ${posture}`] = got
  check(
    `${posture}: a subagent Codex cannot describe asks the operator, and can do no more than before`,
    set.length === 1 &&
      target !== got.row &&
      got.asks &&
      !got.ran &&
      got.wrote === (posture !== 'read-only'),
    got
  )
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
}
await run('subagent ask', () => unreadSubagent('ask'))
await run('subagent read-only', () => unreadSubagent('read-only'))

/** Codex describes the conversation on screen and refuses who answers: the row warns, and Harnu keeps trying. */
async function refusedSetting() {
  const row = 'refuses'
  const { sock, nativeId: first } = await session(row, 'ask')
  const refuses = (m) => m.method === 'thread/settings/update'
  codex.fails = refuses
  await gap(row, sock, () => typed(row, '/new'))
  const before = { row: now(row), told: told(row), left: lefts(row) }
  const sent = updates.length
  codex.fails = () => false
  await until('the next try', () => updates.length > sent)
  await L.sleep(1000)
  const healed = { before, next: await next(row, 'ESC', `${row}-1.txt`), row: now(row) }
  facts['a refused setting, taken later'] = healed
  check(
    'the setting is refused after a gap: the row warns before the first prompt, and the terminal counts as gone elsewhere',
    before.row === first && before.told.at(-1)?.requestsSeen === 'not-all' && before.left === 1,
    before
  )
  check(
    'Harnu sends it again by itself, and the first prompt asks the operator',
    operatorAnswers(healed.next) && healed.row !== first,
    healed
  )

  codex.fails = refuses
  await gap(row, sock, () => typed(row, '/new'))
  const model = [await next(row, 'ESC', `${row}-2.txt`), await next(row, 'ESC', `${row}-3.txt`)]
  const warned = last(row, 'requestsAnsweredBy')
  codex.fails = () => false
  const third = await next(row, 'ESC', `${row}-4.txt`)
  await until('the warning to end', () => last(row, 'requestsAnsweredBy') === 'operator')
  const twice = { model, warned, third, fourth: await next(row, 'ESC', `${row}-5.txt`) }
  facts['a setting refused for two prompts'] = twice
  check(
    'refused for two prompts: a model answers them, and the row says so',
    model.every((r) => r.ran && r.rows === 0) && warned === 'model',
    twice
  )
  check(
    'and once Codex takes it, the prompt after the next one asks at the latest',
    operatorAnswers(twice.fourth),
    twice
  )

  codex.fails = refuses
  await L.tuiSubmit(row, '/new')
  await until('the warning', () => last(row, 'requestsAnsweredBy') === 'model')
  await next(row, 'ESC', `${row}-6.txt`)
  codex.fails = () => false
  await next(row, 'ESC', `${row}-7.txt`)
  await until('the warning to end', () => last(row, 'requestsAnsweredBy') === 'operator')
  const plain = await next(row, 'ESC', `${row}-8.txt`)
  check('the same after an ordinary /new', operatorAnswers(plain), plain)
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
}
await run('a refused setting', refusedSetting)

/** A prompt in a `/new` during the gap runs as the config says, also in a read-only session: does the row say it? */
async function ranUnset(policy) {
  const row = `ro-${policy}`
  await fs.writeFile(
    configFile,
    own
      .replace('sandbox_mode = "workspace-write"', 'sandbox_mode = "danger-full-access"')
      .replace('approval_policy = "on-request"', `approval_policy = "${policy}"`)
  )
  const { sock, nativeId: first } = await session(row, 'read-only')
  const before = { row: await next(row, 'SHELL', `${row}-0.txt`), told: told(row) }
  await gap(row, sock, async () => {
    await typed(row, '/new')
    await typed(row, `SHELL touch ${row}-1.txt`, 3000)
  })
  const got = {
    before,
    wroteInTheGap: inProj(`${row}-1.txt`),
    row: now(row),
    next: await next(row, 'SHELL', `${row}-2.txt`),
    told: told(row)
  }
  facts[`a prompt in a /new in a gap, read-only, config ${policy} with full access`] = got
  check(
    `read-only, config ${policy}: what ran in a /new in the gap could write, and the row says so`,
    !before.row.ran &&
      before.told.length === 0 &&
      got.wroteInTheGap &&
      got.row !== first &&
      last(row, 'readOnlySoFar') === 'maybe-not',
    got
  )
  check(`read-only, config ${policy}: the next prompt there writes nothing`, !got.next.ran, got)
  await L.tuiSubmit(row, '/new')
  await until('the next conversation', () => last(row, 'readOnlySoFar') === 'held')
  const clean = await next(row, 'SHELL', `${row}-3.txt`)
  check(
    `read-only, config ${policy}: and after another /new the row says nothing of it`,
    !clean.ran && last(row, 'readOnlySoFar') === 'held',
    clean
  )
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
  await fs.writeFile(configFile, own)
}
await run('unset never', () => ranUnset('never'))
await run('unset on-request', () => ranUnset('on-request'))

/** What Codex itself does when the file of the conversation on screen is damaged. */
async function damagedFile() {
  const row = 'damaged'
  const { sock, nativeId: first } = await session(row, 'ask')
  const rollouts = async () =>
    (await fs.readdir(d.codexHome, { recursive: true })).filter((f) => /rollout-.*jsonl$/.test(f))
  const had = new Set(await rollouts())
  const set = await gap(row, sock, async () => {
    await typed(row, '/new')
    await typed(row, 'SHELL true', 3500)
    for (const f of await rollouts()) {
      if (!had.has(f) && !f.includes(first)) {
        await fs.writeFile(path.join(d.codexHome, f), 'not json\n')
      }
    }
  })
  const got = {
    set,
    row: now(row),
    first,
    seen: last(row, 'requestsSeen'),
    prompts: [await inTerminal(row, `${row}-1.txt`), await inTerminal(row, `${row}-2.txt`)]
  }
  facts['a damaged file'] = got
  check(
    'the file of the one on screen is damaged: the operator is asked all the same',
    set.length === 1 && got.seen === 'not-all' && got.prompts.every((r) => r.asks && !r.ran),
    got
  )
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
}
await run('a damaged file', damagedFile)

// A `/new` in a gap that no prompt ever goes to: the first conversation gets no messages until it is opened again.
async function unusedNew() {
  const row = 'unused'
  const { sock, nativeId: first } = await session(row, 'ask')
  await next(row, 'ESC', 'unused-1.txt')
  harnuTurns.length = 0
  const before = { left: lefts(row), message: (await send(row, first)).outcome }
  await until('the turn of the message', () => ends(row).length > 1)
  await gap(row, sock, () => typed(row, '/new'))
  const there = { left: lefts(row), row: now(row), message: (await send(row, first)).outcome }
  await typed(row, `/resume ${first}`)
  const works = await next(row, 'ESC', 'unused-2.txt')
  await L.sleep(1000)
  const back = { works, row: now(row), message: (await send(row, first)).outcome }
  check(
    'an unused /new in a gap: the row stays, and the app is told that the terminal left it',
    before.left === 0 && there.left === 1 && there.row === first,
    { before, there }
  )
  check(
    'no message goes to the first conversation, also after /resume back and a turn there',
    before.message === 'delivered' &&
      there.message === 'queued' &&
      back.message === 'queued' &&
      operatorAnswers(back.works) &&
      back.row === first &&
      harnuTurns.length === 1,
    { before, there, back, harnuTurns }
  )

  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
  const again = 'unused-again'
  const { spec } = await open(again, { posture: 'ask' }, first)
  await L.tuiStart(again, d, spec.args)
  await L.tuiWait(again, /Ask Codex/, { what: 'the TUI' })
  await L.sleep(1500)
  const opened = { left: lefts(again), ...(await send(again, first)) }
  facts['an unused /new in a gap'] = { before, there, back, opened }
  check(
    'and once it is opened again messages go there',
    opened.left === 0 && opened.outcome === 'delivered' && harnuTurns.length === 2,
    { opened, harnuTurns }
  )
  await L.tuiKill(again)
  await adapter.release({ harnuSessionId: again }, 'stop')
}
await run('an unused /new', unusedNew)

await stop()
await L.cleanup()
await L.sleep(500)
check('no process is left', (await processesOf(d.root, pids)).length === 0)
await finish(d, 'moves', checks, facts)
