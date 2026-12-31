// Shared helpers for the F1 harness: an isolated Codex home, the app-server Harnu starts,
// the vendor TUI in a tmux PTY, and process bookkeeping. Async I/O only.
// Every Codex process gets HOME and CODEX_HOME under $SPIKE_DIR; nothing here reads or writes
// the operator's ~/.codex.
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
import { RpcClient } from './rpc.mjs'

const pexec = promisify(execFile)
export const HERE = path.dirname(new URL(import.meta.url).pathname)
export const SPIKE_DIR = process.env.SPIKE_DIR
if (!SPIKE_DIR) throw new Error('SPIKE_DIR must be set (a scratch folder outside ~/.codex)')
export const MOCK_PORT = Number(process.env.MOCK_PORT || 47930)
export const TMUX_SOCK = process.env.TMUX_SOCK || 't545f1'
// Where a run writes its results and transcripts. A recheck names a folder of its own, so the recorded
// 0.174.0 run stays as it was recorded.
export const RESULTS_DIR = process.env.RESULTS_DIR || path.join(HERE, 'results')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const started = [] // child processes this harness started, killed in cleanup()

export function homeDirs(name) {
  const root = path.join(SPIKE_DIR, name)
  return {
    root,
    home: path.join(root, 'home'),
    codexHome: path.join(root, 'codex-home'),
    proj: path.join(root, 'proj')
  }
}

// `model` changes fields of the model catalog's one entry, as the catalog of a signed-in Codex sets them.
export async function makeHome(name, { extraToml = '', model } = {}) {
  const d = homeDirs(name)
  await fs.mkdir(d.home, { recursive: true })
  await fs.mkdir(d.codexHome, { recursive: true })
  await fs.mkdir(d.proj, { recursive: true })
  try {
    await fs.access(path.join(d.proj, '.git'))
  } catch {
    await fs.writeFile(path.join(d.proj, 'notes.txt'), 'hello\n')
    await pexec('git', ['init', '-q'], { cwd: d.proj })
  }
  let catalog = path.join(HERE, 'model-catalog.json')
  if (model) {
    const { models, ...rest } = JSON.parse(await fs.readFile(catalog, 'utf8'))
    catalog = path.join(d.codexHome, 'model-catalog.json')
    await fs.writeFile(catalog, JSON.stringify({ ...rest, models: [{ ...models[0], ...model }] }))
  }
  const toml = `model = "spike-mock"
model_provider = "mock"
# One-entry catalog: gpt-5.5 at 0.174.0 with supports_search_tool = false, so MCP tools are
# offered to the model directly instead of behind tool_search.
model_catalog_json = "${catalog}"
approval_policy = "on-request"
sandbox_mode = "workspace-write"
check_for_update_on_startup = false

[model_providers.mock]
name = "mock"
base_url = "http://127.0.0.1:${MOCK_PORT}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0

[projects."${d.proj}"]
trust_level = "trusted"

# What the TUI itself writes when a user dismisses these prompts once (config/src/types.rs, Notice).
[notice]
hide_full_access_warning = true

[notice.model_migrations]
"spike-mock" = "gpt-6-sol"
${extraToml}`
  await fs.writeFile(path.join(d.codexHome, 'config.toml'), toml)
  return d
}

// No CODEX_* or OPENAI_* variable of the caller goes along: one could name a real home or a key.
export function codexEnv(d, extra = {}) {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CODEX|OPENAI)_/.test(k))
  )
  return {
    ...base,
    HOME: d.home,
    CODEX_HOME: d.codexHome,
    RUST_LOG: process.env.RUST_LOG || 'warn',
    ...extra
  }
}

// Start `codex app-server --listen unix://<sock>`; resolve once the socket accepts a client.
export async function startServer(d, sockName, { args = [], env = {} } = {}) {
  const sock = path.join(d.root, sockName)
  await fs.rm(sock, { force: true })
  const t0 = Date.now()
  const logPath = path.join(d.root, sockName + '.log')
  const logFh = await fs.open(logPath, 'a')
  const child = spawn('codex', ['app-server', '--listen', 'unix://' + sock, ...args], {
    cwd: d.proj,
    env: codexEnv(d, env),
    stdio: ['ignore', logFh.fd, logFh.fd],
    detached: true // a process group of its own: its `git` children outlive a pid-only stop
  })
  started.push(child)
  child.on('exit', () => logFh.close().catch(() => {}))
  let client
  for (let i = 0; i < 200; i++) {
    try {
      client = await RpcClient.connect('harnu', sock)
      break
    } catch {
      await sleep(50)
    }
  }
  if (!client) throw new Error('app-server did not accept a connection on ' + sock)
  const tConnect = Date.now()
  const init = await client.initialize(false)
  const tInit = Date.now()
  return {
    child,
    sock,
    logPath,
    client,
    init,
    timing: { connectMs: tConnect - t0, initializeMs: tInit - t0 }
  }
}

export async function connect(sock, name = 'harnu-2', opts = {}) {
  const c = await RpcClient.connect(name, sock, opts)
  await c.initialize(false)
  return c
}

function signalGroup(child, signal) {
  try {
    process.kill(-child.pid, signal)
  } catch {
    // the whole group is gone
  }
}

export async function stopChild(child) {
  if (!child?.pid) return
  const gone = child.exitCode !== null || child.signalCode
  const done = new Promise((r) => child.once('exit', r))
  signalGroup(child, 'SIGTERM')
  if (!gone) await Promise.race([done, sleep(5000)])
  signalGroup(child, 'SIGKILL')
}

export async function rssKb(pid) {
  try {
    const { stdout } = await pexec('ps', ['-o', 'rss=', '-p', String(pid)])
    return Number(stdout.trim())
  } catch {
    return null
  }
}

// Sum RSS over a process and its descendants (the app-server may spawn helpers).
export async function treeRssKb(pid) {
  const { stdout } = await pexec('ps', ['-axo', 'pid=,ppid=,rss=,comm='])
  const rows = stdout
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .map(([p, pp, r, ...c]) => ({ pid: +p, ppid: +pp, rss: +r, comm: c.join(' ') }))
  const keep = new Set([pid])
  let grew = true
  while (grew) {
    grew = false
    for (const r of rows)
      if (keep.has(r.ppid) && !keep.has(r.pid)) {
        keep.add(r.pid)
        grew = true
      }
  }
  const mine = rows.filter((r) => keep.has(r.pid))
  return { total: mine.reduce((a, r) => a + r.rss, 0), procs: mine }
}

// ---- tmux (the vendor TUI in a PTY) ----
async function tmux(...args) {
  const { stdout } = await pexec('tmux', ['-L', TMUX_SOCK, ...args])
  return stdout
}

export async function tuiStart(name, d, codexArgs, { env = {}, cols = 160, rows = 45 } = {}) {
  const e = codexEnv(d, env)
  const envArgs = ['HOME', 'CODEX_HOME', 'RUST_LOG', ...Object.keys(env)].flatMap((k) => [
    '-e',
    `${k}=${e[k]}`
  ])
  const cmd = ['codex', ...codexArgs].map((a) => `'${String(a).replace(/'/g, `'\\''`)}'`).join(' ')
  await tmux(
    'new-session',
    '-d',
    '-s',
    name,
    '-x',
    String(cols),
    '-y',
    String(rows),
    '-c',
    d.proj,
    ...envArgs,
    `${cmd}; echo "[tui exited $?]"; sleep 600`
  )
}

export async function tuiScreen(name) {
  return tmux('capture-pane', '-p', '-t', name)
}

export async function tuiKeys(name, ...keys) {
  await tmux('send-keys', '-t', name, ...keys)
}

export async function tuiType(name, text) {
  await tmux('send-keys', '-t', name, '-l', text)
}

export async function tuiWait(name, re, { timeoutMs = 20000, what } = {}) {
  const end = Date.now() + timeoutMs
  let last = ''
  while (Date.now() < end) {
    last = await tuiScreen(name)
    if (re.test(last)) return last
    await sleep(250)
  }
  const err = new Error(`TUI ${name}: timed out waiting for ${what || re}`)
  err.screen = last
  throw err
}

export async function tuiKill(name) {
  try {
    await tmux('kill-session', '-t', name)
  } catch {
    // best effort
  }
}

export async function tuiPanePid(name) {
  const out = await tmux('list-panes', '-t', name, '-F', '#{pane_pid}')
  return Number(out.trim())
}

export async function cleanup() {
  for (const c of started) await stopChild(c)
  try {
    await pexec('tmux', ['-L', TMUX_SOCK, 'kill-server'])
  } catch {
    // best effort
  }
}

export async function readJsonl(p) {
  try {
    return (await fs.readFile(p, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  } catch {
    return []
  }
}

// Type a prompt and submit it. The TUI treats keys that arrive in one burst as a paste, so
// an Enter sent right after the text lands in the composer as a newline; pause first.
export async function tuiSubmit(name, text) {
  await tuiType(name, text)
  await sleep(600)
  await tuiKeys(name, 'Enter')
}
