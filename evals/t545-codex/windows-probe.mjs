// T545 F11: which ways into `codex app-server` work on this machine, for the Windows check
// (docs/dev/windows-check-T545-codex.md). Starts one server with a throwaway CODEX_HOME, tries four ways
// to reach it, stops what it started and prints one JSON object. No model is asked and nobody signs in.
//
//   node evals/t545-codex/windows-probe.mjs --codex <path to codex or codex.exe>
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { arch, homedir, platform, release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import WebSocket from 'ws'

const at = process.argv.indexOf('--codex')
const codex = at >= 0 ? process.argv[at + 1] : undefined
if (!codex) {
  console.error('Give --codex <path to codex.exe>.')
  process.exit(2)
}
const root = await mkdtemp(join(tmpdir(), 'hcx-'))
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(CODEX|OPENAI)_/i.test(k))
)
Object.assign(env, { HOME: join(root, 'home'), CODEX_HOME: join(root, 'codex-home') })
await mkdir(env.HOME)
await mkdir(env.CODEX_HOME)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const started = []
function start(args, stdio = ['ignore', 'pipe', 'pipe']) {
  const child = spawn(codex, args, { cwd: root, env, stdio, windowsHide: true })
  const run = { child, said: '', code: null }
  child.stderr.on('data', (d) => (run.said = (run.said + d).slice(-2000)))
  if (stdio[0] === 'ignore')
    child.stdout.on('data', (d) => (run.said = (run.said + d).slice(-2000)))
  child.on('error', (e) => (run.said += String(e)))
  child.on('exit', (code) => (run.code = code ?? 'signal'))
  started.push(run)
  return run
}

/** `initialize` over a WebSocket: the version Codex answers with, or why there is none. */
const ask = (options, url = 'ws://localhost/') =>
  new Promise((resolve) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, handshakeTimeout: 5000, ...options })
    const done = (answer) => {
      clearTimeout(timer)
      ws.on('error', () => {})
      ws.terminate()
      resolve(answer)
    }
    const timer = setTimeout(() => done({ works: false, why: 'no answer in 8 s' }), 8000)
    ws.on('error', (e) => done({ works: false, why: `${e.code ?? ''} ${e.message}`.trim() }))
    ws.on('open', () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'harnu-probe', title: 'Harnu probe', version: '0' } }
        })
      )
    )
    ws.on('message', (m) => {
      const { result } = JSON.parse(String(m))
      if (result) done({ works: true, userAgent: result.userAgent })
    })
  })

/** Ask until it works or the server ended; a server needs a moment to listen. */
async function reach(server, options, url) {
  let answer
  for (let i = 0; i < 10; i++) {
    answer = await ask(typeof options === 'function' ? options() : options, url)
    if (answer.works || server.code !== null) break
    await sleep(500)
  }
  return answer
}
const ended = (s) => (s.code === null ? {} : { serverEnded: s.code, said: s.said.trim() })

const out = { platform: platform(), release: release(), arch: arch(), node: process.version, codex }
out.version = spawnSync(codex, ['--version'], { env, encoding: 'utf8' }).stdout?.trim()
try {
  // 1. The folder Harnu makes for its sockets today.
  const made = join(root, 'made')
  await mkdir(made, { mode: 0o700 })
  const first = start(['app-server', '--listen', `unix://${join(made, 'a.sock')}`])
  await sleep(3000)
  out.socketInFolderMadeByNode = { listens: first.code === null, ...ended(first) }

  // 2 and 3. A folder Codex makes itself: Node's own connection, then Codex's relay over stdio.
  const sock = join(root, 'own', 'b.sock')
  const second = start(['app-server', '--listen', `unix://${sock}`])
  await sleep(3000)
  out.socketInFolderMadeByCodex = { listens: second.code === null, ...ended(second) }
  out.nodeConnectsToSocket = await reach(second, {
    createConnection: () => connect({ path: sock })
  })
  let relay
  out.relayOverStdio = await reach(second, () => ({
    createConnection: () => {
      relay = start(['app-server', 'proxy', '--sock', sock], ['pipe', 'pipe', 'pipe'])
      relay.child.stdin.on('error', () => {})
      return Duplex.from({ readable: relay.child.stdout, writable: relay.child.stdin })
    }
  }))
  if (!out.relayOverStdio.works) out.relayOverStdio.said = relay?.said.trim()

  // 4. A loopback port that wants a token.
  const port = await new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
  const token = randomBytes(32).toString('hex')
  const url = `ws://127.0.0.1:${port}`
  const sha = createHash('sha256').update(token).digest('hex')
  const third = start([
    'app-server',
    '--listen',
    url,
    '--ws-auth',
    'capability-token',
    '--ws-token-sha256',
    sha
  ])
  out.portWithToken = await reach(third, { headers: { Authorization: `Bearer ${token}` } }, url)
  Object.assign(out.portWithToken, ended(third))
  out.portWithoutToken = await ask({}, url)
} finally {
  for (const { child } of started) child.kill()
  await sleep(1000)
  out.stillRunning = started.filter((s) => s.code === null).map((s) => s.child.pid)
  await rm(root, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}
// Neither path may name the account.
const inJson = (p) => JSON.stringify(p).slice(1, -1)
console.log(
  JSON.stringify(out, null, 2)
    .replaceAll(inJson(root), '<scratch>')
    .replaceAll(inJson(homedir()), '<home>')
)
process.exit(0)
