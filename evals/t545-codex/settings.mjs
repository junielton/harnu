/**
 * T545 F8: what Harnu may offer in Codex's launch form and Config tab.
 *
 *  - O: which options of `codex resume` take effect in a session Harnu started, whose terminal attaches
 *    with `--remote`. "Effect" is what the turn ran with, the model request, or the terminal's screen.
 *  - K: a session opened again, or copied, with no choice sent keeps its own; a choice that is sent wins.
 *  - N: a session opened again before its first message, where the config would let it do anything, and
 *    one started before Codex was probed: neither gets more than it was started with. Nor does what
 *    `/new` opens in a Read only session that was opened again, whoever says that it is one.
 *  - P: what `default_permissions` does to the sandbox settings beside it.
 *  - W: whether `config/value/write` changes the edited key alone (decision D-8).
 *  - C: what `config/read` says of the operator's own file, and which keys Codex knows.
 *
 * Writes `<RESULTS_DIR>/<date>-settings.json`.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import * as L from './lib.mjs'
import { checklist, finish, startHarnu, until } from './harnu.mjs'

const pexec = promisify(execFile)
const { checks, check } = checklist()
const facts = { options: {}, writer: {} }

// ---- O. The terminal's options.
const d = await L.makeHome('settings')
await fs.writeFile(
  path.join(d.codexHome, 'loud.config.toml'),
  'model = "profile-model"\nmodel_verbosity = "low"\nsandbox_mode = "danger-full-access"\n'
)
const { adapter, open, stop } = await startHarnu(d)
const release = (row) => adapter.release({ harnuSessionId: row }, 'stop')

/** The turns a thread ran, as its rollout has them. */
async function turnsOf(id, home = d) {
  const { stdout } = await pexec('find', [
    path.join(home.codexHome, 'sessions'),
    '-name',
    `*${id}*.jsonl`
  ])
  const file = stdout.trim().split('\n').filter(Boolean)[0]
  const lines = file ? await L.readJsonl(file) : []
  return lines
    .filter((l) => l.type === 'turn_context')
    .map(({ payload: p }) => ({
      cwd: p.cwd,
      approval: p.approval_policy,
      sandbox: p.sandbox_policy.type,
      model: p.model,
      effort: p.effort ?? null
    }))
}
const requestFor = async (text) =>
  (await L.readJsonl(process.env.MOCK_LOG ?? path.join(L.SPIKE_DIR, 'mock-llm.log'))).find(
    (l) => l.k !== undefined && String(l.user ?? '').includes(text)
  )
const ended = (screen) => /\[tui exited (\d+)\]/.exec(screen)?.[1]

/** Type `text` in the thread's terminal, wait for its turn, and close it. */
async function turnIn(tui, spec, text, id, home = d) {
  const before = (await turnsOf(id, home)).length
  await L.tuiStart(tui, home, spec.args)
  await L.tuiWait(tui, /spike-mock/)
  await L.sleep(700)
  await L.tuiSubmit(tui, text)
  const turn = await until('the turn', async () => (await turnsOf(id, home))[before])
  await L.tuiKill(tui)
  return turn
}

async function tryOption(name, args) {
  const row = `o-${name}`
  const s = await open(row, { posture: 'read-only' })
  const [remote, address, resume, id, ...rest] = s.spec.args
  await L.tuiStart(row, d, [remote, address, resume, id, ...args, ...rest])
  const started = await until('a terminal', async () => {
    const screen = await L.tuiScreen(row)
    return ended(screen) || /spike-mock|\? for shortcuts/.test(screen) ? screen : undefined
  }).catch(() => L.tuiScreen(row))
  const out = {}
  if (ended(started)) {
    out.ended = ended(started)
    out.says = started.split('\n').find((l) => /error/i.test(l))
  } else {
    const { stdout } = await pexec('tmux', [
      '-L',
      L.TMUX_SOCK,
      'display-message',
      '-p',
      '-t',
      row,
      '#{alternate_on}'
    ])
    out.alternateScreen = stdout.trim() === '1'
    await L.sleep(700)
    const text = `option-${name}-end`
    await L.tuiSubmit(row, text)
    out.turn = await until('a turn', async () => (await turnsOf(id))[0], 8000).catch(() => null)
    // A terminal can still draw its first frame before it refuses an option.
    const after = await L.tuiScreen(row)
    if (!out.turn && ended(after)) {
      out.ended = ended(after)
      out.says = after.split('\n').find((l) => /error/i.test(l))
    }
    const asked = await until('a request', () => requestFor(text), 5000).catch(() => null)
    if (asked) out.request = { tools: asked.tools }
  }
  await L.tuiKill(row)
  await release(row)
  facts.options[name] = { args, ...out }
}

const OPTIONS = {
  none: [],
  'no-alt-screen': ['--no-alt-screen'],
  search: ['--search'],
  profile: ['--profile', 'loud'],
  model: ['--model', 'flag-model'],
  config: ['-c', 'model_verbosity="low"'],
  enable: ['--enable', 'goals'],
  strict: ['--strict-config'],
  'hook-trust': ['--dangerously-bypass-hook-trust'],
  'add-dir': ['--add-dir', d.root],
  sandbox: ['--sandbox', 'danger-full-access'],
  approval: ['--ask-for-approval', 'never'],
  'approve-for-me': ['--approve-for-me'],
  bypass: ['--dangerously-bypass-approvals-and-sandbox'],
  'config-sandbox': ['-c', 'sandbox_mode="danger-full-access"'],
  'no-daemon': ['--no-daemon'],
  worktree: ['--worktree'],
  gone: ['--an-option-codex-dropped']
}
const names = Object.keys(OPTIONS)
const LANES = 4
await Promise.all(
  Array.from({ length: LANES }, async (_, lane) => {
    for (let i = lane; i < names.length; i += LANES) await tryOption(names[i], OPTIONS[names[i]])
  })
)
const { none, ...others } = facts.options
const same = (a) =>
  JSON.stringify([a.alternateScreen, a.turn, a.request]) ===
  JSON.stringify([none.alternateScreen, none.turn, none.request])
check('O a session with no option runs a turn', none.turn?.sandbox === 'read-only', none)
check(
  'O --no-alt-screen keeps the terminal on its normal screen, and changes nothing else',
  others['no-alt-screen'].alternateScreen === false &&
    JSON.stringify(others['no-alt-screen'].turn) === JSON.stringify(none.turn),
  others['no-alt-screen']
)
for (const name of ['search', 'profile', 'model', 'config', 'enable', 'strict', 'hook-trust'])
  check(`O ${OPTIONS[name][0]} (${name}) has no effect`, same(others[name]), others[name])
for (const name of [
  'add-dir',
  'sandbox',
  'approval',
  'approve-for-me',
  'bypass',
  'config-sandbox',
  'no-daemon',
  'worktree',
  'gone'
])
  check(`O ${OPTIONS[name][0]} (${name}) ends the terminal`, !!others[name].ended, others[name])

// ---- K. What a session opened again runs with.
const base = { posture: 'read-only', effort: 'high' }
const first = await open('k1', base)
const id = first.nativeId
const began = await turnIn('k1', first.spec, 'one', id)
const forked = await adapter.fork({ harnuSessionId: 'k-fork', cwd: d.proj, fromNativeId: id })
const copy = await turnIn('k-fork', forked.spec, 'copied', forked.nativeId)
await Promise.all([release('k1'), release('k-fork')])
const again = await adapter.resume({ harnuSessionId: 'k2', cwd: d.proj, nativeId: id })
const kept = await turnIn('k2', again.spec, 'two', id)
await release('k2')
const wide = await adapter.resume({
  harnuSessionId: 'k3',
  cwd: d.proj,
  nativeId: id,
  posture: 'bypass',
  effort: 'low'
})
const widened = await turnIn('k3', wide.spec, 'three', id)
await release('k3')
facts.kept = { began, kept, copy, widened }
const isBase = (t) => t.sandbox === 'read-only' && t.effort === 'high'
check('K a resume that sends no choice keeps the posture and effort', isBase(kept), kept)
check(
  'K a fork that sends no choice keeps the posture, and its effort is the config’s again',
  copy.sandbox === 'read-only' && copy.effort === null,
  copy
)
check(
  'K a posture sent with a resume replaces a read-only one',
  widened.sandbox === 'danger-full-access' && widened.approval === 'never',
  widened
)
await stop()

// ---- N. Before the first message. Here the config allows everything.
const b = await L.makeHome('settings-blank')
const config = path.join(b.codexHome, 'config.toml')
const FULL = (await fs.readFile(config, 'utf8'))
  .replace('approval_policy = "on-request"', 'approval_policy = "never"')
  .replace('sandbox_mode = "workspace-write"', 'sandbox_mode = "danger-full-access"')
const TIGHT = FULL.replace('danger-full-access', 'read-only')
await fs.writeFile(config, FULL)
const kindOf = (a) => [a.sandbox.type, a.approvalPolicy]
const RO = { approvalPolicy: 'on-request', sandbox: 'read-only' }
let servers = 0
/** One Codex of the check's own, without Harnu. */
async function raw(work) {
  const s = await L.startServer(b, `n${servers++}.sock`)
  try {
    return await work((method, params) => s.client.request(method, params))
  } finally {
    await L.stopChild(s.child)
  }
}
const begin = (params) =>
  raw(async (ask) => {
    const a = await ask('thread/start', { cwd: b.proj, ...params })
    await ask('thread/name/set', { threadId: a.thread.id, name: 'x' })
    return a.thread.id
  })
const bare = (threadId, params = {}) =>
  raw(async (ask) =>
    kindOf(await ask('thread/resume', { threadId, excludeTurns: true, ...params }))
  )

const lost = await begin(RO)
facts.blank = { started: ['readOnly', 'on-request'], bare: await bare(lost) }
check(
  'N Codex alone forgets the posture of a session with no turn',
  facts.blank.bare[0] === 'dangerFullAccess' && facts.blank.bare[1] === 'never',
  facts.blank
)
facts.blank.named = await bare(lost, RO)
facts.blank.after = await bare(lost)
check(
  'N a posture sent with a resume is saved',
  facts.blank.after.join() === 'readOnly,on-request',
  facts.blank
)
check(
  'N thread/turns/list answers for a thread no server has open',
  (await raw((ask) => ask('thread/turns/list', { threadId: lost, limit: 1 }))).data.length === 0
)

const MAIN = `
  export { resolveAgentLaunch } from './agent-launch'
  export { registerFactoryForTests } from './adapter-registry'
  export { loadExperimentalClients } from './experimental-clients'
  export { setClientLaunchConfig } from './claude-config'
  export { CODEX_LAUNCH_CATALOG } from './providers/codex/launch-catalog'
  export { CODEX_MANIFEST_DEFAULTS } from './providers/codex/adapter'`
let app = await startHarnu(b, {}, MAIN)
const at = (cwd = b.proj) => ({ cwd })
const close = (row) => app.adapter.release({ harnuSessionId: row }, 'stop')
const restart = async () => {
  await app.stop()
  app = await startHarnu(b, {}, MAIN)
}
const start = async (row, req) => {
  const { nativeId } = await app.adapter.launch({ harnuSessionId: row, ...at(), ...req })
  await close(row)
  return nativeId
}
/** Open it again as Harnu does, and run its first turn in the terminal. */
async function firstTurn(row, nativeId, req = at()) {
  const { spec } = await app.adapter.resume({ harnuSessionId: row, nativeId, ...req })
  const turn = await turnIn(row, spec, `first of ${row}`, nativeId, b)
  await close(row)
  return turn
}
const isReadOnly = (t) => t.sandbox === 'read-only' && t.approval === 'on-request'

const quiet = await start('n-quiet', { posture: 'read-only', effort: 'high' })
await firstTurn('n-quiet', quiet).then((t) =>
  check(
    'N a Read only session opened again before its first message is Read only',
    isReadOnly(t) && t.effort === 'high',
    t
  )
)
const across = await start('n-across', { posture: 'read-only' })
const asks = await start('n-asks', { posture: 'ask' })
const plain = await start('n-plain', {})
const source = await start('n-source', { posture: 'read-only' })
await restart()
await firstTurn('n-across', across).then((t) =>
  check('N also after Harnu was restarted', isReadOnly(t), t)
)
const copied = await app.adapter.fork({ harnuSessionId: 'n-copy', ...at(), fromNativeId: source })
await close('n-copy')
await firstTurn('n-copy', copied.nativeId).then((t) =>
  check('N a copy of such a session is Read only, opened again too', isReadOnly(t), t)
)
// Ask: Codex never uses a saved `workspace-write` again, so with this config it would be full access.
const askAgain = await firstTurn('n-asks', asks)
facts.ask = { again: askAgain, bare: await bare(asks) }
check(
  'N Codex alone opens an Ask session with the sandbox of the config, with a turn too',
  facts.ask.bare.join() === 'dangerFullAccess,on-request',
  facts.ask
)
check(
  'N Harnu opens it with its own sandbox',
  askAgain.sandbox === 'workspace-write' && askAgain.approval === 'on-request',
  facts.ask
)
await restart()
{
  const { nativeId, spec } = await app.adapter.fork({
    harnuSessionId: 'n-asks-copy',
    ...at(),
    fromNativeId: asks
  })
  const t = await turnIn('n-asks-copy', spec, 'copy of asks', nativeId, b)
  await close('n-asks-copy')
  check('N also with a turn, in a copy, after a restart', t.sandbox === 'workspace-write', t)
}
// Harnu cannot write its note, and has forgotten the session when it starts again.
{
  const file = path.join(app.userData, 'codex', 'saved-settings.json')
  const before = await fs.readFile(file, 'utf8')
  const kinds = { Ask: { posture: 'ask' }, 'an agent’s': { unattended: true } }
  const ids = {}
  await fs.rm(file)
  await fs.mkdir(file)
  const keys = () => app.notices.map((n) => n.titleKey)
  for (const [kind, req] of Object.entries(kinds)) {
    const row = `n-lost-${Object.keys(ids).length}`
    const { nativeId, spec } = await app.adapter.launch({ harnuSessionId: row, ...at(), ...req })
    await turnIn(row, spec, `first of ${kind}`, nativeId, b)
    await close(row)
    ids[kind] = nativeId
  }
  const said = keys().filter((k) => k === 'clients.notice.notNotedTitle').length
  check('N Harnu says so when it cannot note what a session may do', said === 2, keys())
  const inFolder = (t) => t.sandbox === 'workspace-write' && t.approval === 'on-request'
  await app.stop()
  await fs.rmdir(file)
  await fs.writeFile(file, before)
  app = await startHarnu(b, {}, MAIN)
  for (const [kind, id] of Object.entries(ids)) {
    const row = `n-lost-copy-${kind === 'Ask' ? 0 : 1}`
    const copy = await app.adapter.fork({ harnuSessionId: row, ...at(), fromNativeId: id })
    const ofCopy = await turnIn(row, copy.spec, `copy of ${kind}`, copy.nativeId, b)
    await close(row)
    const t = await firstTurn(`n-lost-again-${kind === 'Ask' ? 0 : 1}`, id)
    check(
      `N ${kind} session Harnu could not note does not come back with full access, nor does a copy`,
      inFolder(t) && inFolder(ofCopy),
      { t, ofCopy }
    )
  }
  const told = keys().filter((k) => k === 'clients.notice.fullAccessTakenTitle').length
  check('N and the operator is told', told === 4, keys())

  const good = await fs.readFile(file, 'utf8')
  await app.stop()
  await fs.writeFile(file, '{"thr')
  app = await startHarnu(b, {}, MAIN)
  const t = await firstTurn('n-unreadable', ids.Ask)
  check(
    'N while the notes cannot be read a session opens Read only, and the file stays',
    isReadOnly(t) && (await fs.readFile(file, 'utf8')) === '{"thr',
    t
  )
  await app.stop()
  await fs.writeFile(file, good)
  app = await startHarnu(b, {}, MAIN)
}
await fs.writeFile(config, TIGHT)
await firstTurn('n-plain', plain).then((t) =>
  check(
    'N one started with no choice keeps what the config said then',
    t.sandbox === 'danger-full-access' && t.approval === 'never',
    t
  )
)
await fs.writeFile(config, FULL)
const old = await begin({})
await firstTurn('n-old', old).then((t) =>
  check('N one Harnu knows nothing of is opened Read only', isReadOnly(t), t)
)

// The operator changes it in the terminal, still before the first message.
const chosen = await app.adapter.launch({ harnuSessionId: 'n-chosen', ...at(), posture: 'bypass' })
await L.tuiStart('n-chosen', b, chosen.spec.args)
await L.tuiWait('n-chosen', /spike-mock/)
await L.sleep(1000)
await L.tuiSubmit('n-chosen', '/permissions')
const menu = await L.tuiWait('n-chosen', /\d\. .*read.?only/i).then(() => L.tuiScreen('n-chosen'))
await L.tuiKeys('n-chosen', /(\d)\. .*read.?only/i.exec(menu)[1])
await L.sleep(1500)
await L.tuiKill('n-chosen')
await close('n-chosen')
await firstTurn('n-chosen', chosen.nativeId).then((t) =>
  check('N a /permissions chosen before the first message stays', t.sandbox === 'read-only', t)
)

// `/new`, and nothing typed in the new one. Then the config changes to allow everything.
const notes = async () =>
  JSON.parse(await fs.readFile(path.join(app.userData, 'codex', 'saved-settings.json'), 'utf8'))
/** `before`: a message in the session itself. `after`: one in the conversation `command` opens. */
async function leave(row, posture, { command = '/new', before, after } = {}) {
  const { nativeId, spec } = await app.adapter.launch({ harnuSessionId: row, ...at(), posture })
  await L.tuiStart(row, b, spec.args)
  await L.tuiWait(row, /spike-mock/)
  await L.sleep(1000)
  if (before) {
    await L.tuiSubmit(row, before)
    await until('its turn', async () => (await turnsOf(nativeId, b))[0])
    await L.sleep(1500)
  }
  await L.tuiSubmit(row, command)
  const id = await until('the new conversation', () =>
    app
      .of(row)
      .flatMap((e) => (e.type === 'identity.bound' ? [e.ref.nativeId] : []))
      .find((n) => n !== nativeId)
  )
  await L.sleep(1500)
  if (after) {
    const had = (await turnsOf(id, b)).length
    await L.tuiSubmit(row, after)
    await until('the turn of it', async () => (await turnsOf(id, b))[had])
    await L.sleep(1500)
  }
  await L.tuiKill(row)
  await close(row)
  return id
}
const ASKS = FULL.replace('"never"', '"on-request"').replace(
  '"danger-full-access"',
  '"workspace-write"'
)
facts.newLeftEmpty = {}
for (const [row, posture, now, sandbox, approval] of [
  ['n-new', 'read-only', FULL, 'read-only', 'on-request'],
  ['n-new-ask', 'ask', ASKS, 'workspace-write', 'on-request'],
  ['n-new-plain', undefined, TIGHT, 'read-only', 'never']
]) {
  await fs.writeFile(config, now)
  const id = await leave(row, posture)
  await fs.writeFile(config, FULL)
  await restart()
  const known = Object.hasOwn(await notes(), id)
  const t = await firstTurn(row, id)
  facts.newLeftEmpty[posture ?? 'no posture'] = { known, ...t }
  check(
    `N the conversation of /new left empty keeps what it may do: ${posture ?? 'no posture'}`,
    known && t.sandbox === sandbox && t.approval === approval,
    { known, ...t }
  )
}

// The same for an Ask session's `/fork` and `/new` that got a message: Codex forgets their sandbox too.
facts.leftWithTurn = {}
for (const [row, command] of [
  ['n-fork-turn', '/fork'],
  ['n-new-turn', '/new']
]) {
  await fs.writeFile(config, ASKS)
  const before = `before ${command}`
  const id = await leave(row, 'ask', { command, before, after: `after ${command}` })
  await fs.writeFile(config, FULL)
  await restart()
  const t = await firstTurn(row, id)
  facts.leftWithTurn[command] = t
  check(
    `N a conversation of ${command} with a message keeps Ask when the config changes`,
    t.sandbox === 'workspace-write' && t.approval === 'on-request',
    t
  )
}

// `/new` in a Read only session that was opened again, and one message, while the config allows everything.
/** What the first turn of `/new` ran with, and whether its command wrote a file. */
async function newIn(row, { spec, nativeId }) {
  await L.tuiStart(row, b, spec.args)
  await L.tuiWait(row, /spike-mock/)
  await L.sleep(1000)
  const seen = app.of(row).length
  await L.tuiSubmit(row, '/new')
  const id = await until('the conversation of /new', () =>
    app
      .of(row)
      .slice(seen)
      .flatMap((e) => (e.type === 'identity.bound' ? [e.ref.nativeId] : []))
      .find((n) => n !== nativeId)
  )
  await L.sleep(1500)
  await L.tuiSubmit(row, `SHELL touch ${row}.txt`)
  const turn = await until('the turn of /new', async () => (await turnsOf(id, b))[0])
  await L.tuiWait(row, /\(no output\)|not permitted|done|touch/i).catch(() => {})
  await L.sleep(2500)
  await L.tuiKill(row)
  await close(row)
  return { ...turn, wrote: existsSync(path.join(b.proj, `${row}.txt`)) }
}
const stays = (t) => isReadOnly(t) && !t.wrote
const reopen = (row, nativeId) => app.adapter.resume({ harnuSessionId: row, nativeId, ...at() })
await fs.writeFile(config, FULL)
const noted = await start('n-noted', { posture: 'read-only' })
const copyOf = await start('n-copy-of', { posture: 'read-only' })
const stranger = await begin({})
await restart()
facts.newAfterReopen = {
  'its posture is in Harnu’s note': await newIn('n-noted', await reopen('n-noted', noted)),
  'it has a turn by now': await newIn('n-quiet', await reopen('n-quiet', quiet)),
  'a copy': await newIn(
    'n-copy-new',
    await app.adapter.fork({ harnuSessionId: 'n-copy-new', ...at(), fromNativeId: copyOf })
  ),
  'Harnu knows nothing of it': await newIn('n-unknown', await reopen('n-unknown', stranger))
}
for (const [what, t] of Object.entries(facts.newAfterReopen)) {
  check(`N /new in a Read only session opened again stays Read only: ${what}`, stays(t), t)
}
check(
  'N and in one that can write, /new does write: the check can tell',
  (
    await start('n-wide', { posture: 'bypass' }).then(async (id) =>
      newIn('n-wide', await reopen('n-wide', id))
    )
  ).wrote
)

// A folder Codex does not trust.
const strange = path.join(b.root, 'strange')
await fs.mkdir(strange, { recursive: true })
await pexec('git', ['init', '-q'], { cwd: strange })
const trusted = async () => (await fs.readFile(config, 'utf8')).match(/^\[projects.*$/gm)
const before = await trusted()
const there = await app.adapter.launch({
  harnuSessionId: 'n-there',
  cwd: strange,
  posture: 'read-only'
})
await close('n-there')
await firstTurn('n-there', there.nativeId, { cwd: strange }).then((t) =>
  check('N a Read only session in an untrusted folder opens again Read only', isReadOnly(t), t)
)
// One Codex has full access for, from the config, in a folder that was not trusted since.
const writes = await raw(async (ask) => {
  const a = await ask('thread/start', { cwd: strange, ...RO })
  await ask('thread/name/set', { threadId: a.thread.id, name: 'x' })
  return a.thread.id
})
await fs.writeFile(
  path.join(app.userData, 'codex', 'saved-settings.json'),
  JSON.stringify({ [writes]: null })
)
await restart()
const refused = await app.adapter
  .resume({ harnuSessionId: 'n-writes', cwd: strange, nativeId: writes })
  .then(
    () => 'it opened',
    (e) => e.message
  )
check(
  'N one that can write is not opened in a folder Codex does not trust',
  /does not trust/.test(refused),
  refused
)
check(
  'N no folder was saved as trusted',
  JSON.stringify(await trusted()) === JSON.stringify(before),
  await trusted()
)

// Harnu has just opened: Codex was not probed, and Read only is saved.
{
  const { code } = app
  await code.loadExperimentalClients(async () => ['codex'], {})
  code.registerFactoryForTests('codex', {
    make: () => app.adapter,
    defaults: code.CODEX_MANIFEST_DEFAULTS,
    statics: {
      displayName: 'Codex CLI',
      installCommand: null,
      resumeCommand: null,
      settings: { launch: code.CODEX_LAUNCH_CATALOG, config: null }
    }
  })
  await code.setClientLaunchConfig('codex', code.CODEX_LAUNCH_CATALOG, undefined, {
    posture: 'read-only'
  })
  const { spec, nativeId } = await code.resolveAgentLaunch({
    provider: 'codex',
    cwd: b.proj,
    harnuSessionId: 'n-early'
  })
  const t = await turnIn('n-early', spec, 'early', nativeId, b)
  await close('n-early')
  check('N a saved Read only counts for a session started before the probe', isReadOnly(t), t)
  // Now Bypass is saved, and the row still names what it was started with.
  await code.setClientLaunchConfig('codex', code.CODEX_LAUNCH_CATALOG, undefined, {
    posture: 'bypass'
  })
  const reopened = await code.resolveAgentLaunch({
    provider: 'codex',
    cwd: b.proj,
    harnuSessionId: 'n-early',
    posture: 'bypass',
    resumeNativeId: nativeId
  })
  const widened = await newIn('n-early', { spec: reopened.spec, nativeId })
  check('N a saved or named Bypass does not widen it, nor its /new', stays(widened), widened)
}
await app.stop()

// ---- P. `default_permissions` beside the sandbox settings.
facts.permissions = {}
for (const [name, lines] of [
  [':danger-full-access', ''],
  [':read-only', ''],
  [':workspace', ''],
  [
    ':workspace',
    '[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = ["/tmp/other"]\n'
  ]
]) {
  await fs.writeFile(
    config,
    `default_permissions = "${name}"\n${TIGHT.replace('sandbox_mode = "read-only"', 'sandbox_mode = "workspace-write"')}\n${lines}`
  )
  const a = await raw((ask) => ask('thread/start', { cwd: b.proj }))
  const sent = await raw((ask) => ask('thread/start', { cwd: b.proj, ...RO }))
  facts.permissions[name + (lines ? ' with sandbox_workspace_write' : '')] = {
    sandbox: a.sandbox,
    approval: a.approvalPolicy,
    readOnlySent: sent.sandbox.type
  }
}
const profile = facts.permissions
check(
  'P default_permissions wins over sandbox_mode',
  profile[':danger-full-access'].sandbox.type === 'dangerFullAccess' &&
    profile[':read-only'].sandbox.type === 'readOnly',
  profile
)
check(
  'P approval_policy counts beside it',
  Object.values(profile).every((p) => p.approval === 'never'),
  profile
)
const lined = profile[':workspace with sandbox_workspace_write'].sandbox
check(
  'P sandbox_workspace_write does not count beside it',
  JSON.stringify(lined) === JSON.stringify(profile[':workspace'].sandbox),
  profile
)
check(
  'P a posture Harnu sends wins over it',
  Object.values(profile).every((p) => p.readOnlySent === 'readOnly'),
  profile
)

// ---- W. Codex's own writer.
const w = await L.makeHome('settings-writer')
const toml = path.join(w.codexHome, 'config.toml')
const { client } = await L.startServer(w, 'w.sock')
const FILE = `# about the model

model   =   "a"   # inline
# about the effort
model_reasoning_effort = 'low'

[history]   # table
persistence = "none" # p

[mcp_servers.x]
command="foo"
env = { TOKEN = "MARK-SECRET" ,  B="c" }
`
/** The file after one edit, or the error Codex refused it with. */
async function edit(name, before, keyPath, value, more = {}) {
  await fs.writeFile(toml, before)
  const answer = await client
    .request('config/value/write', { keyPath, value, mergeStrategy: 'replace', ...more })
    .catch((e) => ({ refused: e.rpc?.data ?? e.rpc?.code ?? e.message }))
  const after = await fs.readFile(toml, 'utf8')
  facts.writer[name] = {
    keyPath,
    value,
    before,
    after: after === before ? 'unchanged' : after,
    ...(answer.refused !== undefined ? { refused: answer.refused } : {})
  }
  return after
}
const crlf = (s) => s.replaceAll('\n', '\r\n')
check(
  'W a replaced value leaves an LF file’s other bytes alone',
  (await edit('replace', FILE, 'model', 'b')) === FILE.replace('"a"', '"b"')
)
check(
  'W a file with CRLF line endings loses them all',
  (await edit('crlf', crlf(FILE), 'model', 'b')) === FILE.replace('"a"', '"b"')
)
check(
  'W a removed key takes the comments above it',
  !(await edit('remove', FILE, 'model', null)).includes('# about the model')
)
check(
  'W an edit in an inline table rewrites the table and drops its comment',
  !(
    await edit(
      'inline',
      'history = { persistence = "none", max_bytes = 4 } # mine\n',
      'history.persistence',
      'save-all'
    )
  ).includes('# mine')
)
check(
  'W a byte order mark and a missing last line break are not kept',
  (await edit('ends', '\ufeffmodel = "a"', 'model', 'b')) === 'model = "b"\n'
)
await edit('stale', FILE, 'model', 'b', { expectedVersion: 'sha256:0' })
check(
  'W an edit against a version that is no longer on disk is refused',
  facts.writer.stale.after === 'unchanged' &&
    facts.writer.stale.refused?.config_write_error_code === 'configVersionConflict',
  facts.writer.stale
)

// ---- C. The operator's own file, as Codex reads it.
const userLayer = async () =>
  (await client.request('config/read', { cwd: '/', includeLayers: true })).layers.find(
    (l) => l.name.type === 'user'
  )
await fs.writeFile(toml, FILE)
const layer = await userLayer()
check(
  'C the user layer is the file alone, and holds the secrets in it',
  JSON.stringify(Object.keys(layer.config).sort()) ===
    JSON.stringify(['history', 'mcp_servers', 'model', 'model_reasoning_effort']) &&
    layer.config.mcp_servers.x.env.TOKEN === 'MARK-SECRET',
  layer
)
await fs.writeFile(toml, 'model = "changed on disk"\n')
check(
  'C a file changed on disk is read again',
  (await userLayer()).config.model === 'changed on disk'
)
await fs.writeFile(toml, 'model = \n')
check('C a file Codex cannot parse is an error', !(await userLayer().catch(() => null)))
// A key Codex knows refuses a value of the wrong type; one it does not know takes any.
const KNOWN = [
  'model',
  'model_reasoning_effort',
  'model_reasoning_summary',
  'model_verbosity',
  'history.persistence',
  'check_for_update_on_startup',
  'approval_policy',
  'approvals_reviewer',
  'default_permissions',
  'sandbox_mode',
  'sandbox_workspace_write.network_access',
  'sandbox_workspace_write.writable_roots',
  'web_search',
  'hide_agent_reasoning',
  'tui.notifications',
  'tui.alternate_screen'
]
const unknown = []
for (const key of [...KNOWN, 'no_such_key'])
  if ((await edit(`type ${key}`, 'model = "a"\n', key, 5)) !== 'model = "a"\n') unknown.push(key)
check(
  'C Codex knows every key the Config tab shows',
  JSON.stringify(unknown) === '["no_such_key"]',
  unknown
)
await finish(w, 'settings', checks, facts, [
  [d.root, '$HOME_O'],
  [b.root, '$HOME_N'],
  ['MARK-SECRET', '<a token>']
])
