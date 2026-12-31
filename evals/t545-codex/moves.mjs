// T545 F, stp-10: what a session of Harnu's keeps when its terminal opens another conversation, through
// Harnu's own adapter (harnu.mjs): `/new`, `/clear` and `/resume` in an Ask and a read-only session,
// while the operator's config has a model answer (mock-llm.mjs, which allows all) in a sandbox that can
// write. Then the same with a Codex that has no `thread/settings/update`, and the copy a refused fork
// leaves. Writes <RESULTS_DIR>/<date>-moves.json. Run it with SCENARIOS=moves.mjs ./run.sh.
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as L from './lib.mjs'
import { cables, checklist, finish, processesOf, startHarnu, until } from './harnu.mjs'

const facts = {}
const { checks, check } = checklist()
const d = await L.makeHome('moves')
const configFile = path.join(d.codexHome, 'config.toml')
const own = `approvals_reviewer = "auto_review"\n${await fs.readFile(configFile, 'utf8')}`
await fs.writeFile(configFile, own)

/** Harnu's connections, with what a Codex could do and 0.180.0 does not. */
const codex = { hasUpdate: true, forcesReviewerOnFork: false }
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
      if (m.method === 'thread/fork' && codex.forcesReviewerOnFork) forks.add(m.id)
      if (m.method === 'thread/settings/update') {
        updates.push(m.params)
        if (!codex.hasUpdate) return s.send(text.replace('thread/settings/update', 'thread/gone'))
      }
      s.send(text)
    }
  }
}
const { adapter, port, pids, of, ends, open, stop } = await startHarnu(d, { openSocket })

const inProj = (f) => existsSync(path.join(d.proj, f))
const asked = (row) => of(row).filter((e) => e.type === 'approval.requested')
const bound = (row) => of(row).filter((e) => e.type === 'identity.bound')
const told = (row) =>
  of(row).flatMap((e) => (e.type === 'session.metadata.updated' ? [e.metadata] : []))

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
const operatorAnswers = (r) => r.rows === 1 && !r.ran

async function move(row, command) {
  const before = bound(row).length
  await L.tuiSubmit(row, command)
  await until(`the conversation of ${command}`, () => bound(row)[before])
  await L.sleep(1500)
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
  const sent = updates.length
  await move(row, `/resume ${others[posture]}`)
  const back = (facts[`${posture} /resume`] = {
    escalated: await next(row, 'ESC', `${row}-resume-1.txt`),
    write: await next(row, 'SHELL', `${row}-resume-2.txt`),
    told: told(row)
  })
  check(`${posture}, /resume to one from outside: Harnu sets nothing`, updates.length === sent)
  check(
    `${posture}, /resume: the model answers there, and the row says so`,
    back.escalated.rows === 0 &&
      back.escalated.ran &&
      back.told[0]?.requestsAnsweredBy === 'model' &&
      back.told[0]?.readOnly === (ro ? 'can-write' : undefined),
    back
  )
  await move(row, '/new')
  const last = told(row).at(-1)
  check(
    `${posture}: the row stops saying it in the next conversation`,
    last.requestsAnsweredBy === 'operator' && last.readOnly === (ro ? 'holds' : undefined),
    told(row)
  )
  await L.tuiKill(row)
  await adapter.release({ harnuSessionId: row }, 'stop')
}
for (const posture of ['ask', 'read-only']) await run(posture, () => moves(posture))
check(
  'no folder is named, and only a read-only session sets a sandbox',
  updates.every((u) => !('cwd' in u)) &&
    updates.filter((u) => u.sandboxPolicy).length === 3 &&
    updates.length === 6,
  updates
)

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

await stop()
await L.cleanup()
await L.sleep(500)
check('no process is left', (await processesOf(d.root, pids)).length === 0)
await finish(d, 'moves', checks, facts)
