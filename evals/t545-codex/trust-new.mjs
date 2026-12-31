// T545 F5, review of #759, note 10: no conversation the operator opens with `/new` makes Codex trust a
// folder, however the session was opened and whatever their config.toml allows. Harnu asks before its own
// `thread/start` only, so this rests on Codex: it saves a folder that is named, and `/new` names none.
// `newMayWrite` says whether that conversation could make a file. Writes <RESULTS_DIR>/<date>-trust-new.json.
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as L from './lib.mjs'
import { checklist, finish, startHarnu } from './harnu.mjs'

const pexec = promisify(execFile)
const { checks, check } = checklist()
const facts = {}
const d = await L.makeHome('t')
const file = path.join(d.codexHome, 'config.toml')
const base = (await fs.readFile(file, 'utf8'))
  .replace(/^\[projects.*\ntrust_level.*\n/m, '')
  .replace(/^approval_policy.*\nsandbox_mode.*\n/m, '')
await fs.writeFile(file, base)
const entries = async () =>
  (await fs.readFile(file, 'utf8')).split('\n').filter((l) => /^\[projects\.|^trust_level/.test(l))
const { adapter, open } = await startHarnu(d)
const root = await fs.realpath(d.root)
let n = 0
async function repo() {
  const p = path.join(root, 'w', `r${++n}`)
  await fs.mkdir(p, { recursive: true })
  await pexec('git', ['-C', p, 'init', '-q', '-b', 'main'])
  return p
}

/** A read-only session with one turn in a folder nobody trusts, then opened again as `req` says. */
async function scenario(name, req, how = 'resume', settings = '') {
  await fs.writeFile(file, settings + base)
  const cwd = await repo()
  const made = () =>
    fs.access(path.join(cwd, 'made.txt')).then(
      () => true,
      () => false
    )
  const f = (facts[name] = { cwd: path.basename(cwd) })
  const row = `row-${n}`
  const saved = async () => (await entries()).some((l) => l.includes(cwd))
  const first = await open(row, { cwd, posture: 'read-only' })
  await L.tuiStart(`a${n}`, { ...d, proj: cwd }, first.spec.args)
  await L.tuiWait(`a${n}`, /for shortcuts|Ask Codex/, { what: 'the terminal' })
  await L.sleep(1500)
  await L.tuiSubmit(`a${n}`, 'hello')
  await L.sleep(3000)
  if (how === 'first') {
    f.afterTurn = await saved()
    await L.tuiSubmit(`a${n}`, '/new')
    await L.sleep(3000)
    f.afterNew = await saved()
    await L.tuiSubmit(`a${n}`, 'SHELL echo hi > made.txt')
    await L.sleep(4000)
    f.newMayWrite = await made()
    f.afterNewTurn = await saved()
    await L.tuiKill(`a${n}`)
    await adapter.release({ harnuSessionId: row })
    f.entries = await entries()
    check(`${name}: no trust saved`, !(await saved()), f)
    return
  }
  await L.tuiKill(`a${n}`)
  await adapter.release({ harnuSessionId: row })
  f.afterReadOnly = await saved()
  const again = `${row}-b`
  const r = await (
    how === 'fork'
      ? adapter
          .fork({ harnuSessionId: again, cwd, ...req, fromNativeId: first.nativeId })
          .then((x) => ({ ...x }))
      : open(again, { cwd, ...req }, first.nativeId)
  ).catch((e) => ({ error: e.message }))
  if (r.error) return void (f.error = r.error)
  await L.sleep(1000)
  f.afterOpen = await saved()
  await L.tuiStart(`b${n}`, { ...d, proj: cwd }, r.spec.args)
  await L.sleep(4000)
  f.afterTerminal = await saved()
  await L.tuiSubmit(`b${n}`, 'hello')
  await L.sleep(3000)
  f.afterTurn = await saved()
  await L.tuiSubmit(`b${n}`, '/new')
  await L.sleep(3000)
  f.afterNew = await saved()
  await L.tuiSubmit(`b${n}`, 'SHELL echo hi > made.txt')
  await L.sleep(3000)
  f.newMayWrite = await made()
  f.afterNewTurn = await saved()
  await L.tuiKill(`b${n}`)
  await adapter.release({ harnuSessionId: again })
  f.entries = await entries()
  check(`${name}: no trust saved`, !(await saved()), f)
}
const WS = 'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n'
const FULL = 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n'
for (const [config, settings] of Object.entries({
  none: '',
  'workspace-write': WS,
  'full access': FULL
})) {
  await scenario(`config ${config}: read-only start`, {}, 'first', settings)
  for (const posture of ['read-only', 'ask', 'bypass'])
    await scenario(`config ${config}: resume ${posture}`, { posture }, 'resume', settings)
}
await scenario(
  'config workspace-write: resume with no posture',
  { posture: undefined },
  'resume',
  WS
)
await scenario('config workspace-write: fork ask', { posture: 'ask' }, 'fork', WS)

// The same `thread/start` on the same kind of server, with the folder named and as the terminal sends it.
facts.controls = {}
for (const [name, params, saves] of [
  ['the folder named', (cwd) => ({ cwd }), true],
  ['cwd null, as /new sends it', () => ({ cwd: null }), false],
  ['cwd null, full access asked', () => ({ cwd: null, sandbox: 'danger-full-access' }), false]
]) {
  await fs.writeFile(file, WS + base)
  const cwd = await repo()
  const row = `row-${n}`
  const { sock } = await open(row, { cwd, posture: 'read-only' })
  const answer = await (await L.connect(sock)).request('thread/start', params(cwd))
  await L.sleep(700)
  const saved = (await entries()).some((l) => l.includes(cwd))
  const said = { sandbox: answer.sandbox.type, inTheFolder: answer.cwd === cwd, saved }
  facts.controls[name] = said
  check(
    `control, ${name}: ${saves ? 'saved' : 'not saved'}`,
    said.inTheFolder && said.sandbox !== 'readOnly' && saved === saves,
    said
  )
  await adapter.release({ harnuSessionId: row })
}
await finish(d, 'trust-new', checks, facts)
