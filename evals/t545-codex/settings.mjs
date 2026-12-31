/**
 * T545 F8: what Harnu may offer in Codex's launch form and Config tab.
 *
 *  - O: which options of `codex resume` take effect in a session Harnu started, whose terminal attaches
 *    with `--remote`. "Effect" is what the turn ran with, the model request, or the terminal's screen.
 *  - K: a session opened again, or copied, with no choice sent keeps its own; a choice that is sent wins.
 *  - W: whether `config/value/write` changes the edited key alone (decision D-8).
 *  - C: what `config/read` says of the operator's own file, and which keys Codex knows.
 *
 * Writes `<RESULTS_DIR>/<date>-settings.json`.
 */
import { execFile } from 'node:child_process'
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
async function turnsOf(id) {
  const { stdout } = await pexec('find', [
    path.join(d.codexHome, 'sessions'),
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
async function turnIn(tui, spec, text, id) {
  const before = (await turnsOf(id)).length
  await L.tuiStart(tui, d, spec.args)
  await L.tuiWait(tui, /spike-mock/)
  await L.sleep(700)
  await L.tuiSubmit(tui, text)
  const turn = await until('the turn', async () => (await turnsOf(id))[before])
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
// Its effort is the default again: only the posture is copied.
check('K a fork that sends no choice keeps the posture', copy.sandbox === 'read-only', copy)
check(
  'K a posture sent with a resume replaces a read-only one',
  widened.sandbox === 'danger-full-access' && widened.approval === 'never',
  widened
)
await stop()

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
  ['MARK-SECRET', '<a token>']
])
