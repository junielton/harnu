// T545 F, stp-10: who answers Codex's requests in a session Harnu opens through its own adapter
// (harnu.mjs), while `approvals_reviewer = "auto_review"` in the operator's config, then only in a
// trusted project's, tells Codex to have a model answer. The model is mock-llm.mjs, which allows all.
// Then what changes the reviewer inside Codex's terminal, what a saved "don't ask again" does, and
// whom Codex picks by itself for an OpenAI account.
// Writes <RESULTS_DIR>/<date>-reviewer.json. Run it with SCENARIOS=reviewer.mjs ./run.sh.
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as L from './lib.mjs'
import { checklist, finish, processesOf, startHarnu, until } from './harnu.mjs'

const REVIEWER = 'approvals_reviewer = "auto_review"\n'
const facts = {}
const { checks, check } = checklist()

const d = await L.makeHome('reviewer')
const configFile = path.join(d.codexHome, 'config.toml')
const plain = await fs.readFile(configFile, 'utf8')
await fs.writeFile(configFile, REVIEWER + plain)
const { adapter, port, pids, of, ends, open, stop } = await startHarnu(d)

const inProj = (f) => existsSync(path.join(d.proj, f))
const asked = (row) => of(row).filter((e) => e.type === 'approval.requested')
const reviewsLogged = async () =>
  (await fs.readFile(path.join(L.SPIKE_DIR, 'mock-llm.log'), 'utf8')).split('"reviewer":true')
    .length - 1

/** What the row was told about who answers, in order. */
const toldWho = (row) =>
  of(row).flatMap((e) =>
    e.type === 'session.metadata.updated' && e.metadata.requestsAnsweredBy
      ? [e.metadata.requestsAnsweredBy]
      : []
  )

/** One session with its terminal. */
async function session(row, req, nativeId) {
  const r = await (nativeId === 'fork'
    ? adapter.fork({ harnuSessionId: row, cwd: d.proj, ...req }).then((x) => {
        port.servers().forEach((s) => pids.add(s.pid))
        return x
      })
    : open(row, req, nativeId))
  await L.tuiStart(row, d, r.spec.args)
  await L.tuiWait(row, /Ask Codex/, { what: 'the TUI' })
  await L.sleep(500)
  return r
}

/** The next command of a row: whether a row came for it, and whether it ran before any answer. */
async function next(row, file) {
  const before = asked(row).length
  const done = ends(row).length
  await L.tuiSubmit(row, `ESC touch ${file}`)
  await until(`a request or the end of ${row}`, () =>
    asked(row).length > before || ends(row).length > done ? true : undefined
  )
  const q = asked(row)[before]
  if (!q) return { row: false, ran: inProj(file) }
  await L.sleep(1000)
  const ran = inProj(file)
  await adapter.answerApproval(q.ref, q.requestId, 'deny')
  await until(`the end of ${row}`, () => ends(row).length > done)
  return { row: true, ran }
}
const operatorAnswers = (r) => r.row && !r.ran

/** Without Harnu's field, on a server of the check's own: the fault, and that the fake reviewer works. */
async function control(name) {
  const s = await L.startServer(d, `${name}.sock`)
  pids.add(s.child.pid)
  let requests = 0
  s.client.on('serverRequest', (m) => {
    requests++
    s.client.respond(m.id, { decision: 'decline' })
  })
  const params = { cwd: d.proj, approvalPolicy: 'on-request', sandbox: 'workspace-write' }
  const a = await s.client.request('thread/start', params)
  const threadId = a.thread.id
  const end = new Promise((resolve) =>
    s.client.on('notification', (m) => m.method === 'turn/completed' && resolve())
  )
  await s.client.request('turn/start', {
    threadId,
    input: [{ type: 'text', text: `ESC touch ${name}.txt` }]
  })
  await Promise.race([end, L.sleep(20_000)])
  await L.stopChild(s.child)
  return { reviewer: a.approvalsReviewer, requests, ran: inProj(`${name}.txt`) }
}

const run = async (name, fn) =>
  fn().catch(async (e) =>
    check(`${name}: the run finished`, false, {
      message: e.message,
      screen: (e.screen ?? '')
        .split('\n')
        .filter((l) => l.trim())
        .slice(-15)
    })
  )

async function eachWay(from) {
  const before = await reviewsLogged()
  await Promise.all(
    [
      ['ask', { posture: 'ask' }],
      ['read-only', { posture: 'read-only' }],
      ['no posture', { posture: undefined }]
    ].map(([name, req]) =>
      run(`${from}, ${name}`, async () => {
        const row = `${from}-${name}`.replace(/\W+/g, '-')
        const first = await session(row, req)
        const r = await next(row, `${row}.txt`)
        check(`${from}, ${name}: a new session asks the operator`, operatorAnswers(r), r)
        const [copy, again] = [`${row}-fork`, `${row}-again`]
        await session(copy, { ...req, fromNativeId: first.nativeId }, 'fork')
        const f = await next(copy, `${copy}.txt`)
        check(`${from}, ${name}: so does a copy`, operatorAnswers(f), f)
        await L.tuiKill(row)
        await adapter.release({ harnuSessionId: row }, 'stop')
        await session(again, req, first.nativeId)
        const g = await next(again, `${again}.txt`)
        check(`${from}, ${name}: and the session opened again`, operatorAnswers(g), g)
      })
    )
  )
  check(`${from}: the model was asked nothing`, (await reviewsLogged()) === before)
}

// 1. The operator's own config names the model.
facts.controlOperator = await control('control-operator')
check(
  'without the field, the operator’s config has the model answer, and the command runs',
  facts.controlOperator.reviewer === 'auto_review' &&
    facts.controlOperator.requests === 0 &&
    facts.controlOperator.ran,
  facts.controlOperator
)
await eachWay('operator config')

await Promise.all([
  run('subagent', async () => {
    await session('subagent', { posture: 'ask' })
    const message = JSON.stringify({ message: 'ESC touch kid.txt' })
    await L.tuiSubmit('subagent', `CALL multi_agent_v1/spawn_agent ${message}`)
    const q = await until('the request', () => asked('subagent')[0])
    await L.sleep(1000)
    check('a subagent’s request comes to the operator too', !inProj('kid.txt'))
    await adapter.answerApproval(q.ref, q.requestId, 'deny')
  }),
  // 2. What the terminal can change. These are facts of Codex, not of Harnu.
  run('terminal', async () => {
    const t = 'terminal'
    await session(t, { posture: 'ask' })
    const inTerminal = async (what, file, act) => {
      await act()
      await L.sleep(2500)
      return (facts[what] = await next(t, file))
    }
    const pick = (key) => async () => {
      await L.tuiSubmit(t, '/permissions')
      await L.tuiWait(t, /Approve for me/, { what: 'the choices' })
      await L.sleep(400)
      await L.tuiKeys(t, key)
    }
    const forked = await inTerminal('/fork', 't-fork.txt', () => L.tuiSubmit(t, '/fork'))
    check('after /fork the operator is still asked', operatorAnswers(forked), forked)
    const model = await inTerminal('Approve for me', 't-model.txt', pick('2'))
    check('“Approve for me” in the terminal has the model answer', !model.row && model.ran, model)
    check('and the row says so', toldWho(t).join() === 'model', toldWho(t))
    const user = await inTerminal('Ask for approval', 't-user.txt', pick('1'))
    check('“Ask for approval” there gives it back', operatorAnswers(user), user)
    check('and the row stops saying it', toldWho(t).join() === 'model,operator', toldWho(t))
    check('one request is one row', asked(t).length === 2, asked(t).length)
    await inTerminal('Approve for me again', 't-model-2.txt', pick('2'))
    const now = of(t).findLast((e) => e.type === 'identity.bound').nativeId
    await L.tuiKill(t)
    await adapter.release({ harnuSessionId: t }, 'stop')
    // No posture: the conversation's own settings, with the model among them, but for the reviewer.
    await session('t-again', { posture: undefined }, now)
    const again = (facts['opened again'] = await next('t-again', 't-again.txt'))
    check('opened again in Harnu, the operator is asked', operatorAnswers(again), again)
    // `/permissions` saved the last choice; the operator's own line is put back first.
    await fs.writeFile(configFile, REVIEWER + plain)
  })
])
await run('new', async () => {
  await session('new', { posture: 'ask' })
  const first = await next('new', 'new-1.txt')
  await L.tuiSubmit('new', '/new')
  await until('the new conversation', () => of('new').filter((e) => e.type === 'identity.bound')[1])
  await L.sleep(1500)
  facts['/new'] = await next('new', 'new-2.txt')
  check('before /new the operator is asked', operatorAnswers(first), first)
  check(
    'and in a conversation of /new, whatever the operator’s config says',
    operatorAnswers(facts['/new']),
    facts['/new']
  )
  await L.tuiSubmit('new', '/clear')
  await until('the third one', () => of('new').filter((e) => e.type === 'identity.bound')[2])
  await L.sleep(1500)
  facts['/clear'] = await next('new', 'new-3.txt')
  check('and in one of /clear', operatorAnswers(facts['/clear']), facts['/clear'])
})

// 3. Only the config of the trusted project names it.
await fs.writeFile(configFile, plain)
await fs.mkdir(path.join(d.proj, '.codex'), { recursive: true })
await fs.writeFile(path.join(d.proj, '.codex/config.toml'), REVIEWER)
facts.controlProject = await control('control-project')
check(
  'without the field, a trusted project’s config has the model answer, and the command runs',
  facts.controlProject.reviewer === 'auto_review' &&
    facts.controlProject.requests === 0 &&
    facts.controlProject.ran,
  facts.controlProject
)
await eachWay('project config')
await fs.rm(path.join(d.proj, '.codex'), { recursive: true })

// 4. A saved "don't ask again": Codex writes an allow rule, and every later session obeys it.
await run('rules', async () => {
  await session('rules', { posture: 'ask' })
  await L.tuiSubmit('rules', 'ESC touch saved.txt')
  await until('the request', () => asked('rules')[0])
  await L.tuiWait('rules', /don't ask again/, { what: 'the choices' })
  await L.sleep(1200)
  await L.tuiKeys('rules', 'p')
  await until('the turn', () => ends('rules')[0])
  facts.rules = await fs.readFile(path.join(d.codexHome, 'rules/default.rules'), 'utf8')
  check('“don’t ask again” in the terminal saves an allow rule', /allow/.test(facts.rules), facts)
  await L.tuiKill('rules')
  await adapter.release({ harnuSessionId: 'rules' }, 'stop')
  for (const posture of ['ask', 'read-only']) {
    const row = `ruled-${posture}`
    await session(row, { posture })
    // The rule is for the words it was saved with.
    await fs.rm(path.join(d.proj, 'saved.txt'), { force: true })
    facts[row] = await next(row, 'saved.txt')
    check(
      `a later ${posture} session runs that command with no row`,
      !facts[row].row && facts[row].ran,
      facts[row]
    )
  }
})

// 5. Codex's own choice for its OpenAI provider, with nothing about approvals in the config. The
// answer to `thread/start` says it, so no turn runs, and no address outside this machine is reached.
await run('default', async () => {
  await fs.writeFile(configFile, `[projects."${d.proj}"]\ntrust_level = "trusted"\n`)
  const nowhere = 'http://127.0.0.1:9'
  const env = { HTTPS_PROXY: nowhere, HTTP_PROXY: nowhere, ALL_PROXY: nowhere }
  const s = await L.startServer(d, 'default.sock', { env })
  pids.add(s.child.pid)
  const ask = { cwd: d.proj, approvalPolicy: 'on-request', sandbox: 'workspace-write' }
  const says = async (p) => (await s.client.request('thread/start', p)).approvalsReviewer
  facts.openaiDefault = {
    ask: await says(ask),
    readOnly: await says({ ...ask, sandbox: 'read-only' }),
    withTheField: await says({ ...ask, approvalsReviewer: 'user' })
  }
  await L.stopChild(s.child)
  const { ask: a, withTheField } = facts.openaiDefault
  check(
    'Codex itself picks the model for an Ask session of its OpenAI provider',
    a === 'auto_review'
  )
  check('the field sends that to the operator too', withTheField === 'user', facts.openaiDefault)
})

await stop()
await L.cleanup()
await L.sleep(500)
check('no process is left', (await processesOf(d.root, pids)).length === 0)
await finish(d, 'reviewer', checks, facts)
