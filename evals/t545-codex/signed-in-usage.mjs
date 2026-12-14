// S7's signed-in part (plan D-1 option c): one real model session, run by the operator, to record
// the scope of thread/tokenUsage/updated with a real provider, and F9's `codex exec --json` fixture.
// The agent never signs in; the operator does, in a scratch home this script prepares.
//
//   node signed-in-usage.mjs setup <scratch-dir>   # writes <scratch-dir>/codex-home/config.toml
//   HOME=<scratch-dir>/home CODEX_HOME=<scratch-dir>/codex-home codex login
//   node signed-in-usage.mjs run <scratch-dir>     # two short turns + one exec, writes results/
//   rm -rf <scratch-dir>                           # removes the credentials again
//
// Credentials stay in <scratch-dir>/codex-home/auth.json (cli_auth_credentials_store = "file"),
// never in the keychain entry or the ~/.codex of the operator's own Codex.
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { RpcClient } from './rpc.mjs'

const pexec = promisify(execFile)
const [cmd, dirArg] = process.argv.slice(2)
if (!['setup', 'run'].includes(cmd) || !dirArg) {
  console.error('usage: node signed-in-usage.mjs setup|run <scratch-dir>')
  process.exit(2)
}
const root = path.resolve(dirArg)
const home = path.join(root, 'home')
const codexHome = path.join(root, 'codex-home')
const proj = path.join(root, 'proj')
if (path.resolve(codexHome) === path.join(os.homedir(), '.codex'))
  throw new Error('refusing to use ~/.codex')
const env = { ...process.env, HOME: home, CODEX_HOME: codexHome }

if (cmd === 'setup') {
  for (const d of [home, codexHome, proj]) await fs.mkdir(d, { recursive: true })
  await fs.writeFile(
    path.join(codexHome, 'config.toml'),
    `cli_auth_credentials_store = "file"\ncheck_for_update_on_startup = false\napproval_policy = "never"\nsandbox_mode = "read-only"\n\n[projects."${proj}"]\ntrust_level = "trusted"\n`
  )
  console.log(
    `Now sign in:\n  HOME='${home}' CODEX_HOME='${codexHome}' codex login\nthen run:\n  node ${path.relative(process.cwd(), process.argv[1])} run '${root}'`
  )
  process.exit(0)
}

const sock = path.join(root, 'usage.sock')
await fs.rm(sock, { force: true })
const child = spawn('codex', ['app-server', '--listen', 'unix://' + sock], {
  cwd: proj,
  env,
  stdio: ['ignore', 'ignore', 'inherit']
})
let c
for (let i = 0; i < 200 && !c; i++) {
  try {
    c = await RpcClient.connect('harnu', sock, { dropDeltas: true })
  } catch {
    await new Promise((r) => setTimeout(r, 50))
  }
}
const out = {
  date: new Date().toISOString(),
  codex: (await pexec('codex', ['--version'], { env })).stdout.trim()
}
try {
  await c.initialize(false)
  const account = await c.request('account/read', {}).catch((e) => ({ error: e.message }))
  out.accountType = account?.account?.type ?? account?.error ?? null // no email or id is kept
  const usage = []
  const limits = []
  c.on('notification', (m) => {
    if (m.method === 'thread/tokenUsage/updated') usage.push(m.params)
    if (m.method === 'account/rateLimits/updated') limits.push(m.params)
  })
  const t = await c.request('thread/start', { cwd: proj })
  const turns = []
  for (const text of ['Reply with the single word: ok', 'Reply with the single word: again']) {
    const done = c.next((m) => m.method === 'turn/completed' && m.params.threadId === t.thread.id, {
      timeoutMs: 120000
    })
    const s = await c.request('turn/start', {
      threadId: t.thread.id,
      input: [{ type: 'text', text }]
    })
    const d = await done
    turns.push({ turnId: s.turn.id, status: d.params.turn.status })
  }
  out.model = t.model
  out.turns = turns
  out.tokenUsage = usage.map((u) => ({
    turnId: u.turnId,
    last: u.tokenUsage.last,
    total: u.tokenUsage.total,
    modelContextWindow: u.tokenUsage.modelContextWindow
  }))
  out.rateLimitNotifications = limits.length
  out.rateLimitsRead = await c.request('account/rateLimits/read', {}).then(
    (r) => Object.keys(r || {}),
    (e) => ({ error: e.message })
  )
  out.modelList = await c.request('model/list', {}).then(
    (r) => (r.data || []).map((m) => m.id || m.model || m.slug),
    (e) => ({ error: e.message })
  )
} finally {
  c?.close()
  child.kill('SIGTERM')
}
// F9's fixture: the event stream of one headless run.
// stdin is closed at once: with a piped stdin, `codex exec` reads it to the end and appends it to the
// prompt, so an open pipe makes it wait forever (seen on the 2026-12-14 signed-in run).
const execRun = pexec(
  'codex',
  ['exec', '--json', '--skip-git-repo-check', 'Reply with the single word: ok'],
  {
    cwd: proj,
    env,
    maxBuffer: 10 * 1024 * 1024,
    timeout: 180000
  }
)
execRun.child.stdin?.end()
const ex = await execRun.catch((e) => ({ stdout: e.stdout || '', stderr: String(e.message) }))
out.execJsonEventTypes = ex.stdout
  .split('\n')
  .filter(Boolean)
  .map((l) => {
    try {
      return JSON.parse(l).type
    } catch {
      return 'unparsed'
    }
  })
const day = new Date().toISOString().slice(0, 10)
const dir = path.join(path.dirname(new URL(import.meta.url).pathname), 'results')
await fs.mkdir(dir, { recursive: true })
const scrub = (s) => s.split(root).join('$SCRATCH').split(os.homedir()).join('~')
await fs.writeFile(
  path.join(dir, `${day}-signed-in.json`),
  scrub(JSON.stringify(out, null, 2)) + '\n'
)
await fs.writeFile(path.join(dir, `${day}-exec-json.jsonl`), scrub(ex.stdout))
console.log(
  JSON.stringify(
    { tokenUsage: out.tokenUsage, execJsonEventTypes: out.execJsonEventTypes },
    null,
    2
  )
)
console.log(
  'Wrote results/' +
    `${day}-signed-in.json and results/${day}-exec-json.jsonl. Remove the scratch home: rm -rf '${root}'`
)
process.exit(0)
