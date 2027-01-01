/**
 * T545 stp-11: Codex's "Approve for me" for the sessions agents start, by Harnu's adapter against the
 * installed Codex. The config allows everything and has another folder and the network for
 * `workspace-write`; the project has rules of its own for the model. The fake model reviews, and
 * `$SPIKE_DIR/mode` says how.
 *
 *  - A: what such a session is started with, and what reaches the model.
 *  - B: a refusal is the model's; a model that cannot answer hands over to the operator.
 *  - C: opened again, as after a restart of Harnu: the operator answers, whatever the config says.
 *  - D: a saved Read only, a folder nobody trusted, and what a rules file does.
 *  - E: what a resume's config does to a saved Read only, key by key.
 *  - F: what the operator opens in its terminal, and a lost connection.
 *
 * Writes `<RESULTS_DIR>/<date>-auto-mode.json`.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import * as L from './lib.mjs'
import { RpcClient } from './rpc.mjs'
import { checklist, finish, startHarnu, until } from './harnu.mjs'

const pexec = promisify(execFile)
const { checks, check } = checklist()
const facts = {}
const mode = (m) => fs.writeFile(path.join(L.SPIKE_DIR, 'mode'), m)
await mode('allow')

const d = await L.makeHome('auto-mode')
const toml = path.join(d.codexHome, 'config.toml')
const PLAIN = await fs.readFile(toml, 'utf8')
const extra = `
[sandbox_workspace_write]
writable_roots = ["${d.root}/shared"]
network_access = true

[auto_review]
policy = "RULES-OF-THE-OPERATOR"
`
const withSandbox = (sandbox, approval) =>
  PLAIN.replace('"on-request"', `"${approval}"`).replace('"workspace-write"', `"${sandbox}"`) +
  extra
const FULL = withSandbox('danger-full-access', 'never')
const TIGHT = withSandbox('read-only', 'on-request')
await fs.writeFile(toml, FULL)
await fs.mkdir(path.join(d.proj, '.codex/rules'), { recursive: true })
await fs.writeFile(
  path.join(d.proj, '.codex/config.toml'),
  '[auto_review]\npolicy = "RULES-OF-THE-PROJECT"\n'
)

const app = await startHarnu(d)
const row = (name, more) => ({ harnuSessionId: name, cwd: d.proj, ...more })
const connect = async (sock) => {
  const c = await RpcClient.connect('eval', sock)
  await c.initialize(true)
  return c
}
/** A second client on the session's server: the terminal, as far as Codex can tell. */
const clientOf = async (r) => {
  const sock = r.spec.args.find((a) => a.startsWith('unix://')).slice('unix://'.length)
  return connect(sock)
}
const start = async (name, more = {}) => {
  const r = await app.adapter.launch(row(name, { unattended: true, ...more }))
  return { id: r.nativeId, name, spec: r.spec, c: await clientOf(r) }
}
const again = async (s) => {
  const r = await app.adapter.resume(row(s.name, { nativeId: s.id }))
  return { ...s, spec: r.spec, c: await clientOf(r) }
}
const park = (s) => app.adapter.release({ harnuSessionId: s.name }, 'park')
const has = async (s) => {
  const a = await s.c.request('thread/resume', { threadId: s.id, excludeTurns: true })
  return { approval: a.approvalPolicy, sandbox: a.sandbox, reviewer: a.approvalsReviewer }
}
const AUTO = {
  approval: 'on-request',
  sandbox: {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false
  },
  reviewer: 'auto_review'
}
const BY_HAND = { ...AUTO, reviewer: 'user' }
/** Codex forgets a `workspace-write` for the config's sandbox, and Harnu takes back only what is wider. */
const opened = (config) =>
  config === TIGHT ? { ...BY_HAND, sandbox: { type: 'readOnly', networkAccess: false } } : BY_HAND
const where = (config) => (config === TIGHT ? 'read-only as the config' : 'in the folder')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const reviews = async () =>
  (await L.readJsonl(path.join(L.SPIKE_DIR, 'mock-llm.log'))).filter((l) => l.reviewer)
/** What the row was told of who answers. */
const rowSays = (s) =>
  app
    .of(s.name)
    .flatMap((e) => (e.type === 'session.metadata.updated' ? [e.metadata.requestsAnsweredBy] : []))
    .filter(Boolean)
const asked = (s) => app.of(s.name).filter((e) => e.type === 'approval.requested')

/** A turn that asks to run a command outside the sandbox. What Codex asks the operator is refused. */
async function reach(s, file) {
  const before = { reviews: (await reviews()).length, asked: asked(s).length }
  await has(s) // Codex tells a client of a thread only once it joined it.
  const from = s.c.log.length
  await s.c.request('turn/start', {
    threadId: s.id,
    input: [{ type: 'text', text: `ESC touch ${file}` }]
  })
  const done = (l) => l.dir === 'in' && l.msg?.method === 'turn/completed'
  await until(`the turn of ${file}`, async () => {
    for (const e of asked(s).slice(before.asked)) {
      await app.adapter.answerApproval(e.ref, e.requestId, 'deny')
    }
    return s.c.log.slice(from).some(done) || asked(s).length > before.asked
  })
  return {
    made: existsSync(path.join(d.proj, file)),
    reviews: (await reviews()).length - before.reviews,
    asked: asked(s).length - before.asked
  }
}
const REVIEWED = { made: true, reviews: 1, asked: 0 }
const REFUSED = { made: false, reviews: 1, asked: 0 }
const OPERATOR = { made: false, reviews: 0, asked: 1 }

async function run() {
  // ---- A. The start.
  for (const posture of [undefined, 'ask', 'bypass']) {
    const s = await start(`a-${posture}`, posture ? { posture } : {})
    const now = await has(s)
    check(`A started in auto mode, saved ${posture ?? 'nothing'}`, same(now, AUTO), now)
    check(
      `A and its row says so, saved ${posture ?? 'nothing'}`,
      same(rowSays(s), ['auto']),
      rowSays(s)
    )
    await park(s)
  }
  // An agent's prompt that the operator starts: they answer, and the rest is as in auto mode.
  const workspace = withSandbox('workspace-write', 'never')
  for (const [config, text] of Object.entries({
    'full access': FULL,
    'a wider folder': workspace
  })) {
    await fs.writeFile(toml, text)
    for (const posture of [undefined, 'ask', 'read-only']) {
      const more = { unattended: undefined, askedByAgent: true, ...(posture ? { posture } : {}) }
      const s = await start(`a-late-${posture}-${config}`, more)
      const now = await has(s)
      const readOnly = { ...BY_HAND, sandbox: { type: 'readOnly', networkAccess: false } }
      check(
        `A started by the operator, saved ${posture ?? 'nothing'}, config with ${config}: they answer, no network, no other folder`,
        same(now, posture === 'read-only' ? readOnly : BY_HAND) && rowSays(s).length === 0,
        { now, told: rowSays(s) }
      )
      await park(s)
    }
  }
  const own = await start('a-own', { unattended: undefined, posture: 'ask' })
  const { sandbox } = await has(own)
  check(
    'A the operator’s own Ask keeps the network and the folders of their config',
    sandbox.networkAccess === true && sandbox.writableRoots.length === 1,
    sandbox
  )
  await park(own)
  await fs.writeFile(toml, FULL)
  const a = await start('a')
  const first = await reach(a, 'a1')
  check('A the model answers, and the operator is not asked', same(first, REVIEWED), first)
  const { request = '' } = (await reviews()).at(-1)
  const rules = ['OPERATOR', 'PROJECT'].map((of) => request.includes(`RULES-OF-THE-${of}`))
  check(
    'A the operator’s rules reach the model, the project’s do not',
    same(rules, [true, false]),
    rules
  )

  // ---- B. The model says no, and says nothing.
  await mode('deny')
  const denied = await reach(a, 'b1')
  check('B a refusal runs nothing and asks nobody', same(denied, REFUSED), denied)
  check('B and the model stays the one who answers', (await has(a)).reviewer === 'auto_review')
  for (const m of ['garbage', 'http429', 'http401']) {
    const s = await start(`b-${m}`)
    await mode(m)
    const notices = app.notices.length
    const failed = await reach(s, `b-${m}`)
    check(`B ${m}: the request is refused`, !failed.made && failed.asked === 0, failed)
    await until('the hand-over', async () => (await has(s)).reviewer === 'user')
    const next = await reach(s, `b-${m}-next`)
    check(`B ${m}: the operator is asked in the next turn`, same(next, OPERATOR), next)
    const told = app.notices.slice(notices).map((n) => [n.sessionId, n.titleKey])
    check(
      `B ${m}: and was told once`,
      same(told, [[s.name, 'clients.notice.reviewFailedTitle']]),
      told
    )
    check(`B ${m}: and the row says so`, same(rowSays(s), ['auto', 'auto-failed']), rowSays(s))
    await park(s)
  }
  await mode('allow')

  // ---- C. Opened again. Only the operator does that, also with Done in a walk, and also after a restart.
  await park(a)
  for (const [config, text] of Object.entries({
    'allows everything': FULL,
    'is read-only': TIGHT
  })) {
    await fs.writeFile(toml, text)
    const told = rowSays(a).length
    const w = await again(a)
    const now = await has(w)
    check(
      `C the config ${config}: the operator answers, ${where(text)}`,
      same(now, opened(text)),
      now
    )
    const byHand = await reach(w, `c-${text === FULL}`)
    check(`C the config ${config}: a request comes to them`, same(byHand, OPERATOR), byHand)
    check(
      `C the config ${config}: its row says of no model that it answers`,
      !rowSays(a)
        .slice(told)
        .some((who) => String(who).startsWith('auto') || who === 'model'),
      rowSays(a).slice(told)
    )
    await park(w)
  }
  await fs.writeFile(toml, FULL)
  const blank = await start('c-blank')
  await park(blank)
  const w = await again(blank)
  let now = await has(w)
  check('C one without a message: the same', same(now, BY_HAND), now)
  await park(w)

  // ---- D. Read only, trust and rules.
  const trusted = async () => (await fs.readFile(toml, 'utf8')).match(/^\[projects.*$/gm)
  const ro = await start('d-ro', { posture: 'read-only' })
  const roStart = await has(ro)
  await park(ro)
  const roAgain = await has(await again(ro))
  check(
    'D a saved Read only stays, also opened again',
    roStart.sandbox.type === 'readOnly' && roAgain.sandbox.type === 'readOnly',
    { roStart, roAgain }
  )
  check(
    'D and the operator answers there',
    roStart.reviewer === 'user' && roAgain.reviewer === 'user' && rowSays(ro).length === 0,
    { roStart, roAgain, told: rowSays(ro) }
  )
  const strange = path.join(d.root, 'strange')
  await fs.mkdir(strange)
  await pexec('git', ['init', '-q'], { cwd: strange })
  const before = await trusted()
  const there = await app.adapter
    .launch({ harnuSessionId: 'd-strange', cwd: strange, unattended: true })
    .then(
      () => 'it opened',
      (e) => e.message
    )
  check('D a folder nobody trusted: it does not start', /does not trust/.test(there), there)
  check('D and no folder was saved as trusted in all of this', same(await trusted(), before))
  await fs.writeFile(
    path.join(d.proj, '.codex/rules/x.rules'),
    'prefix_rule(pattern=["touch"], decision="allow")\n'
  )
  const ruled = await start('d-rules')
  await mode('deny')
  facts.allowRule = await reach(ruled, 'd-ruled')
  check(
    'D a rules file still allows a command, past the model (the limit the guide names)',
    same(facts.allowRule, { made: true, reviews: 0, asked: 0 }),
    facts.allowRule
  )
  await fs.rm(path.join(d.proj, '.codex/rules/x.rules'))
  await park(ruled)
  await mode('allow')

  // ---- F. The operator types in its terminal.
  const ids = (s) =>
    app.of(s.name).flatMap((e) => (e.type === 'identity.bound' ? [e.ref.nativeId] : []))
  const open = async (name) => {
    const s = await start(name)
    await L.tuiStart(name, d, s.spec.args)
    await L.tuiWait(name, /spike-mock/)
    await L.sleep(1000)
    await L.tuiSubmit(name, 'hello')
    await until('its turn', () => app.ends(name).length > 0)
    await L.sleep(1500)
    return s
  }
  const type = async (s, command) => {
    const n = ids(s).length
    await L.tuiSubmit(s.name, command)
    const id = await until(command, () => ids(s)[n])
    await L.sleep(2000)
    return { ...s, id }
  }
  const shared = path.join(await fs.realpath(d.root), 'shared')
  const shut = async (s) => {
    await L.tuiKill(s.name)
    await park(s)
  }
  for (const [config, text] of Object.entries({ 'full access': FULL, 'read-only': TIGHT })) {
    await fs.writeFile(toml, text)
    const s = await open(`f-${config.slice(0, 4)}`)
    check(`F its own conversation has a model (config: ${config})`, same(await has(s), AUTO))
    const fresh = await type(s, '/new')
    now = await has(fresh)
    // Codex changes the folders of an open conversation only as a turn starts, and the terminal starts it.
    const plusOwn = { ...BY_HAND, sandbox: { ...BY_HAND.sandbox, writableRoots: [shared] } }
    check(
      `F /new asks the operator, in the folder and those the config names (config: ${config})`,
      same(now, plusOwn),
      now
    )
    check(
      `F and the row stops saying that a model answers (config: ${config})`,
      rowSays(s).at(-1) === 'operator',
      rowSays(s)
    )
    if (text === FULL) {
      const byHand = await reach(fresh, 'f-new')
      check('F a request there comes to the operator', same(byHand, OPERATOR), byHand)
      await until('the turn to end', async () => app.of(s.name).at(-1)).catch(() => null)
      await L.sleep(2000)
    }
    const back = await type(s, `/resume ${s.id}`)
    now = await has(back)
    check(
      `F /resume of its own conversation: the operator, same limits (config: ${config})`,
      back.id === s.id && same(now, BY_HAND),
      now
    )
    await shut(s)
    now = await has(await again(s))
    check(`F and when its row is opened again (config: ${config})`, same(now, opened(text)), now)
    await park(s)
  }
  // Codex refuses a /fork where its config says something else than the conversation has.
  await fs.writeFile(toml, PLAIN)
  const source = await open('f-fork')
  const copy = await type(source, '/fork')
  now = await has(copy)
  check('F /fork: the operator, same limits', copy.id !== source.id && same(now, BY_HAND), now)
  await shut(source)

  await fs.writeFile(toml, FULL)
  const cutOff = await start('f-cut')
  const sock = cutOff.spec.args.find((x) => x.startsWith('unix://')).slice('unix://'.length)
  app.line.cut(sock)
  await L.sleep(500)
  app.line.mend(sock)
  await until('the connection', () => app.line.connected(sock))
  await L.sleep(1500)
  now = await has(cutOff)
  check('F after a lost connection a model still answers', same(now, AUTO), now)
  check('F and the row still says so', same(rowSays(cutOff), ['auto']), rowSays(cutOff))
  await park(cutOff)
}
await run().finally(() => app.stop())

// ---- E. Which keys of a resume's config make Codex forget a Read only.
const e = await L.makeHome('auto-mode-keys')
const eToml = path.join(e.codexHome, 'config.toml')
await fs.writeFile(
  eToml,
  (await fs.readFile(eToml, 'utf8'))
    .replace('"on-request"', '"never"')
    .replace('"workspace-write"', '"danger-full-access"')
)
const KEYS = {
  none: {},
  policy: { 'auto_review.policy': '' },
  mcp: { 'mcp_servers.harnu': { url: 'http://127.0.0.1:9/mcp', bearer_token_env_var: 'X_T' } },
  env: { 'shell_environment_policy.set.X_T': '' },
  hook: { 'hooks.PreToolUse': [{ hooks: [{ type: 'command', command: 'true' }] }] },
  table: { sandbox_workspace_write: { network_access: false } },
  dotted: { 'sandbox_workspace_write.network_access': false }
}
facts.keptReadOnly = {}
let n = 0
for (const [key, config] of Object.entries(KEYS)) {
  const one = await L.startServer(e, `e${++n}.sock`)
  const client = await connect(one.sock)
  const { thread } = await client.request('thread/start', {
    cwd: e.proj,
    approvalPolicy: 'on-request',
    sandbox: 'read-only'
  })
  await client.request('thread/name/set', { threadId: thread.id, name: 'x' })
  await client.request('thread/settings/update', {
    threadId: thread.id,
    approvalPolicy: 'on-request'
  })
  await L.stopChild(one.child)
  const two = await L.startServer(e, `e${n}b.sock`)
  const params = { threadId: thread.id, excludeTurns: true, cwd: e.proj, config }
  const { sandbox } = await two.client.request('thread/resume', params)
  facts.keptReadOnly[key] = sandbox.type === 'readOnly'
  await L.stopChild(two.child)
}
const { table, dotted, ...ours } = facts.keptReadOnly
check('E none of the keys Harnu names on a resume does', Object.values(ours).every(Boolean), ours)
check('E the sandbox’s table does, whole or by key', !table && !dotted, { table, dotted })

await finish(d, 'auto-mode', checks, facts, [[e.root, '$HOME_E']])
