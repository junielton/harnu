// T545 BUG-37: what `experimentalApi: true` changes for Harnu. Two clients of one server, one in each mode,
// ask the same things and hear the same turns; every difference is listed. The commands ask for more access,
// which `[features] exec_permission_approvals` lets them do. Writes <RESULTS_DIR>/<date>-modes.json.
// Run it with SCENARIOS=modes.mjs OUTSIDE_DIR=<a folder that is not under /tmp or $TMPDIR> ./run.sh.
import fs from 'node:fs/promises'
import path from 'node:path'
import * as L from './lib.mjs'
import { RpcClient } from './rpc.mjs'
import { checklist, finish } from './harnu.mjs'

const OUTSIDE = process.env.OUTSIDE_DIR
if (!OUTSIDE) throw new Error('OUTSIDE_DIR must be set: a folder that is not under /tmp or $TMPDIR')
await fs.mkdir(OUTSIDE, { recursive: true })
const d = await L.makeHome('modes', {
  extraToml: '\n[features]\nexec_permission_approvals = true\nrequest_permissions_tool = true\n'
})
const { checks, check } = checklist()
const facts = { answers: {}, requests: {} }
const srv = await L.startServer(d, 'm.sock')
const stable = srv.client
const exp = await RpcClient.connect('experimental', srv.sock)
await exp.initialize(true)

/** Every key of a value, with its path; the items of a list count as one. */
function keysOf(v, at = '', into = new Set()) {
  if (Array.isArray(v)) for (const one of v) keysOf(one, `${at}[]`, into)
  else if (v && typeof v === 'object')
    for (const [k, one] of Object.entries(v)) {
      into.add(`${at}.${k}`)
      keysOf(one, `${at}.${k}`, into)
    }
  return into
}
const without = (a, b) => [...a].filter((x) => !b.has(x)).sort()
const same = (one) => one.onlyStable.length + one.onlyExperimental.length === 0
const compare = (a, b) => ({
  onlyStable: without(keysOf(a), keysOf(b)),
  onlyExperimental: without(keysOf(b), keysOf(a))
})

const start = { cwd: d.proj, approvalPolicy: 'on-request', sandbox: 'workspace-write' }
const { thread } = await stable.request('thread/start', start)
const id = thread.id
await stable.request('thread/name/set', { threadId: id, name: 'modes' })
await exp.request('thread/resume', { threadId: id, excludeTurns: true })

const isAsk = (m) => /requestApproval$/.test(m.method ?? '')
const turn = async (text, n) => {
  const ended = [stable, exp].map((c) =>
    c.next((m) => m.method === 'turn/completed' && m.params.threadId === id, { what: 'the end' })
  )
  const asked = [stable, exp].map((c) => c.next(isAsk, { what: `the request of ${n}` }))
  ended.forEach((p) => p.catch(() => {}))
  await stable.request('turn/start', { threadId: id, input: [{ type: 'text', text }] })
  const [a, b] = await Promise.all(asked)
  stable.respond(
    a.id,
    a.method === 'item/permissions/requestApproval'
      ? { permissions: {}, scope: 'turn' }
      : { decision: 'decline' }
  )
  await Promise.all(ended)
  facts.requests[n] = { ...compare(a.params, b.params), experimental: b.params }
  return [a.params, b.params]
}
const wider = (permissions) =>
  `CALL exec_command ${JSON.stringify({
    cmd: 'touch wider.txt',
    sandbox_permissions: 'with_additional_permissions',
    additional_permissions: permissions,
    justification: 'fetch notes'
  })}`
const entry = (access, p) => ({ file_system: { entries: [{ access, path: p }] } })

const [plain] = await turn('ESC touch plain.txt', 'plain')
check('a command that asks for nothing more is the same in both modes', same(facts.requests.plain))
check(
  'its decisions name the rule Codex proposes',
  plain.availableDecisions.some((x) => x.acceptWithExecpolicyAmendment),
  plain
)
for (const [n, permissions] of Object.entries({
  network: { network: { enabled: true } },
  folder: { file_system: { write: [OUTSIDE] } },
  everything: entry('write', { type: 'special', value: { kind: 'root' } }),
  denied: {
    network: { enabled: true },
    ...entry('deny', { type: 'glob_pattern', pattern: `${d.proj}/**/*.key` })
  }
})) {
  const [a, b] = await turn(wider(permissions), n)
  const left = facts.requests[n]
  check(
    `${n}: only the experimental mode says what more is asked`,
    b.additionalPermissions &&
      !left.onlyStable.length &&
      left.onlyExperimental.every((k) => k.startsWith('.additionalPermissions')),
    left
  )
  check(
    `${n}: the stable one has the proposed rule, and no decision that applies it`,
    a.proposedExecpolicyAmendment && a.availableDecisions.join() === 'accept,cancel',
    a
  )
}
await turn(
  `CALL request_permissions ${JSON.stringify({ reason: 'more', permissions: { network: { enabled: true } } })}`,
  'permissions'
)
check('a permission request is the same in both modes', same(facts.requests.permissions))
const [change] = await turn(`PATCH ${path.join(OUTSIDE, 'modes.txt')}`, 'change')
check('a file change is the same in both modes', change && same(facts.requests.change))

// What Harnu asks, with the parameters it sends.
const asks = [
  ['config/read', { cwd: d.proj, includeLayers: true }],
  ['thread/read', { threadId: id }],
  ['thread/turns/list', { threadId: id, limit: 1 }],
  ['thread/resume', { threadId: id, excludeTurns: true }],
  ['thread/list', { sourceKinds: ['cli', 'vscode', 'appServer'], modelProviders: [], limit: 100 }],
  ['thread/start', start],
  ['thread/fork', { threadId: id }],
  ['thread/name/set', { threadId: id, name: 'again' }]
]
for (const [method, params] of asks) {
  const a = await stable.request(method, params)
  const b = await exp.request(method, params)
  facts.answers[method] = compare(a, b)
  check(
    `${method} answers the same in both modes`,
    same(facts.answers[method]),
    facts.answers[method]
  )
}
await L.sleep(1000)

const heard = (c) =>
  c.log.flatMap(({ dir, msg }) =>
    dir === 'in' && msg?.method && msg.id === undefined ? [msg] : []
  )
const methods = (c) => new Set(heard(c).map((m) => m.method))
facts.notifications = {
  both: [...methods(exp)].filter((m) => methods(stable).has(m)).sort(),
  onlyStable: without(methods(stable), methods(exp)),
  onlyExperimental: without(methods(exp), methods(stable))
}
// The fields, for the ones both heard.
facts.notificationFields = Object.fromEntries(
  facts.notifications.both
    .map((m) => {
      const of = (c) => heard(c).filter((x) => x.method === m)
      return [m, compare(of(stable), of(exp))]
    })
    .filter(([, one]) => !same(one))
)
console.log(JSON.stringify(facts.notifications, null, 1), JSON.stringify(facts.notificationFields))
await finish(d, 'modes', checks, facts, [[OUTSIDE, '$OUTSIDE']])
