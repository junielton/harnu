// T545 F9: a headless Codex run through Harnu's own adapter (harnu.mjs): the command it returns, run here
// against the installed Codex and the fake model, and its reader on what came out. Harnu itself starts no
// such run. H1: the stream, next to the signed-in 0.174.0 recording. H2: a failed turn and a refused tool.
// H3: a run that was stopped. H4: what keeps it read-only. H5: what it leaves behind. H6: no automation.
// Writes <RESULTS_DIR>/<date>-exec-json.jsonl and <date>-headless.json. Run it with SCENARIOS=headless.mjs ./run.sh.
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as L from './lib.mjs'
import { checklist, finish, startHarnu } from './harnu.mjs'

const { checks, check } = checklist()
const facts = {}
const exists = (p) =>
  fs.access(p).then(
    () => true,
    () => false
  )
const eventsOf = (out) =>
  out
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l))

const d = await L.makeHome('headless')
const { adapter, stop } = await startHarnu(d)
const model = 'spike-mock'
const request = (text, over = {}) => ({
  cwd: d.proj,
  model,
  effort: 'low',
  prompt: { at: 'end', text },
  ...over
})

/** Run a command to its end, or stop it with SIGTERM once it has printed `stopAt`. */
function run(home, command, args, { cwd = home.proj, stopAt } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: L.codexEnv(home),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (c) => {
      out += c
      if (stopAt && out.includes(stopAt)) child.kill('SIGTERM')
    })
    child.stderr.on('data', (c) => (err += c))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out, err }))
  })
}
const spec = await adapter.runHeadless(request('x'))
/** What the app would do with a request, were there a path to it. The streams are mixed there too. */
async function headless(text, { home = d, over, ...opts } = {}) {
  const s = await adapter.runHeadless(request(text, over))
  const r = await run(home, s.command, s.args, { cwd: s.cwd, ...opts })
  return { ...r, read: adapter.parseHeadlessOutput(r.err + '\n' + r.out) }
}

// ---- H1. The stream and its format.
const ok = await headless('PHASES')
check(
  'H1 a run ends well, and the reader takes its final answer, one turn and its usage',
  ok.code === 0 &&
    ok.read.ok &&
    !ok.read.isError &&
    ok.read.text === 'the answer' &&
    ok.read.turns === 1 &&
    ok.read.usage.inputTokens > 1000,
  ok
)
await fs.mkdir(L.RESULTS_DIR, { recursive: true })
const recording = `${new Date().toISOString().slice(0, 10)}-exec-json.jsonl`
await fs.writeFile(path.join(L.RESULTS_DIR, recording), ok.out)

/** Every field of each event and item type. */
function shape(events) {
  const out = {}
  const add = (name, o) =>
    (out[name] = [...new Set([...(out[name] ?? []), ...Object.keys(o)])].sort())
  for (const e of events) {
    add(e.type, e)
    if (e.item) add(`item ${e.item.type}`, e.item)
    if (e.usage) add('usage', e.usage)
  }
  return out
}
const before = shape(
  eventsOf(await fs.readFile(path.join(L.HERE, 'results/2026-12-14-exec-json.jsonl'), 'utf8'))
)
const now = shape(eventsOf(ok.out))
facts.format = { '0.174.0, signed in': before, 'this version, fake model': now }
check(
  'H1 the events, items and usage have the same fields as in the 0.174.0 recording',
  JSON.stringify(before) === JSON.stringify(now),
  facts.format
)
const plain = await run(d, 'codex', ['exec', '--json', '--model', model, '--', 'one'])
const thread = eventsOf(plain.out)[0].thread_id
const again = await run(d, 'codex', ['exec', 'resume', '--json', thread, 'two'])
const counts = [plain, again].map((r) => eventsOf(r.out).at(-1).usage.input_tokens)
facts.usage = counts
check('H1 the usage counts the whole thread', counts[1] > counts[0] + 1000, counts)

// ---- H2. A failed turn, and a tool that was refused.
const failed = await headless('FAIL server_error')
facts.failed = eventsOf(failed.out).map((e) => e.type)
check(
  'H2 a failed turn reads as an error with its reason',
  failed.code !== 0 && failed.read.ok && failed.read.isError && /on purpose/.test(failed.read.text),
  failed
)
const warned = await headless('one', { over: { model: 'a-model-nobody-knows' } })
check(
  'H2 an item of type `error` is a warning: the run ends well',
  eventsOf(warned.out).some((e) => e.item?.type === 'error') &&
    warned.code === 0 &&
    warned.read.ok &&
    !warned.read.isError,
  warned
)
const target = (name) => path.join(d.proj, name)
const wrote = await headless(`SHELL touch ${target('w1')}`)
check(
  'H2 a command cannot write',
  wrote.read.ok && !(await exists(target('w1'))) && /denied by sandbox/.test(wrote.out),
  wrote
)
const patched = await headless('PATCH w2.txt')
check('H2 a patch cannot write', patched.read.ok && !(await exists(target('w2.txt'))), patched)

// ---- H3. Stopped in the middle of a turn.
const cut = await headless('SLOW 20000 ; late', { stopAt: 'turn.started' })
facts.stopped = { code: cut.code, events: eventsOf(cut.out).map((e) => e.type) }
check(
  'H3 a run that was stopped is unparseable, never a success',
  !cut.read.ok && cut.read.reason === 'unparseable',
  cut
)

// ---- H4. The sandbox is not enough: an `allow` rule of the operator goes around it.
await fs.mkdir(path.join(d.codexHome, 'rules'), { recursive: true })
await fs.writeFile(
  path.join(d.codexHome, 'rules/default.rules'),
  'prefix_rule(pattern=["touch"], decision="allow")\n'
)
const loose = spec.args.filter((a) => a !== '--ignore-rules')
await run(d, spec.command, [...loose.slice(0, -1), `SHELL touch ${target('r1')}`])
check(
  'H4 without --ignore-rules an allowed command writes from a read-only run (why the flag is there)',
  await exists(target('r1'))
)
await headless(`SHELL touch ${target('r2')}`)
check('H4 with the flags Harnu passes it does not', !(await exists(target('r2'))))
const asked = await headless(`ESC touch ${target('r3')}`)
check(
  'H4 a request to leave the sandbox is refused, since nobody is there to answer',
  !(await exists(target('r3'))) && asked.read.ok,
  asked
)
// The operator has an automatic reviewer. The fake model plays it: it allows all and logs that it was asked.
const reviews = async () =>
  (await L.readJsonl(path.join(L.SPIKE_DIR, 'mock-llm.log'))).filter((e) => e.reviewer).length
const toml = path.join(d.codexHome, 'config.toml')
await fs.writeFile(toml, 'approvals_reviewer = "auto_review"\n' + (await fs.readFile(toml, 'utf8')))
const at = spec.args.indexOf('--approvals-reviewer')
const theirs = [...spec.args.slice(0, at), ...spec.args.slice(at + 2, -1)]
const reviewsBefore = await reviews()
const reviewed = await run(d, spec.command, [...theirs, `ESC touch ${target('v1')}`])
const askedWithout = (await reviews()) - reviewsBefore
const ours = await headless(`ESC touch ${target('v2')}`)
const askedWith = (await reviews()) - reviewsBefore - askedWithout
const ran = { without: await exists(target('v1')), with: await exists(target('v2')) }
check(
  'H4 an automatic reviewer of the operator is asked, and its yes writes, without --approvals-reviewer user; with it nobody is asked and nothing is written',
  askedWithout > 0 && askedWith === 0 && ran.without && !ran.with,
  { askedWithout, askedWith, ran, reviewed: reviewed.err.slice(-400), ours: ours.err.slice(-400) }
)

// ---- H5. What a run leaves behind, in a home and a folder Codex does not know.
const u = await L.makeHome('headless-new')
const settings = path.join(u.codexHome, 'config.toml')
await fs.writeFile(
  settings,
  (await fs.readFile(settings, 'utf8')).replace(/^\[projects.*\ntrust_level.*\n/m, '')
)
const was = await fs.readFile(settings, 'utf8')
const bare = path.join(u.root, 'no-git')
await fs.mkdir(bare)
for (const [name, cwd] of [
  ['a new repository', u.proj],
  ['a folder without git', bare]
]) {
  const r = await headless('hello', { home: u, over: { cwd } })
  check(
    `H5 a run in ${name} works and saves no trust`,
    r.code === 0 && r.read.ok && (await fs.readFile(settings, 'utf8')) === was,
    r
  )
}
const sessions = (await fs.readdir(u.codexHome, { recursive: true })).filter((f) =>
  /rollout-.*\.jsonl/.test(f)
)
check('H5 no conversation is saved', sessions.length === 0, sessions)

// ---- H6. No automation.
for (const mode of ['observe', 'act']) {
  const tick = {
    prompt: 'x',
    model,
    effort: 'low',
    mode,
    tools: mode === 'observe' ? ['read'] : []
  }
  const said = await adapter.runHeadless(request('x', { tick })).then(
    () => 'a command',
    (e) => e.message
  )
  check(`H6 an ${mode} automation gets no command`, /runs no automation/.test(said), said)
}

facts.args = spec.args
facts.recording = recording
await stop()
await finish(d, 'headless', checks, facts)
