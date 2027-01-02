// T545 F5: Harnu's own code for the live checks (adapter.mjs, approvals.mjs, guard.mjs, mcp.mjs,
// messages.mjs, titles.mjs, trust.mjs): its Codex adapter, its server port and its token store, bundled
// from `src/main/`, over a connection the check can cut.
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { connect as netConnect } from 'node:net'
import { EventEmitter } from 'node:events'
import { build } from 'esbuild'
import WebSocket from 'ws'
import * as L from './lib.mjs'

const pexec = promisify(execFile)
const SRC = path.join(L.HERE, '../../src/main')

/** Harnu's code as one file, with `electron` replaced by the two calls the adapter makes. */
async function bundle(root, userData, more) {
  const outfile = path.join(root, 'harnu.mjs')
  await build({
    stdin: {
      contents: `
        export { createCodexAdapter } from './providers/codex/adapter'
        export { createServerPort, realServerPortDeps } from './server-port'
        export { createTelemetryStore } from './telemetry-store'
        export { parseEventApproval } from './approval-parse'
        export { originAlias } from '../shared/message-envelope'
        export * as bearers from './mcp/session-bearers'
        ${more}`,
      resolveDir: SRC,
      loader: 'ts'
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'error',
    loader: { '.md': 'text' },
    mainFields: ['module', 'main'],
    banner: {
      js: `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);`
    },
    plugins: [
      {
        name: 'electron-stub',
        setup(b) {
          b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `module.exports = { app: { getPath: () => ${JSON.stringify(userData)}, getVersion: () => '0.0.0-eval', isPackaged: false }, ipcMain: { handle() {}, on() {} }, BrowserWindow: class {} }`,
            loader: 'js'
          }))
        }
      }
    ]
  })
  return import(pathToFileURL(outfile).href)
}

/** Harnu's connections, with cables to pull: while one is cut, its open sockets are gone and none opens. */
export function cables() {
  const cut = new Set()
  const open = new Set()
  return {
    connected: (sock) => [...open].some((o) => o.sock === sock),
    cut(sock) {
      cut.add(sock)
      for (const o of open) if (o.sock === sock) o.ws.terminate()
    },
    mend: (sock) => cut.delete(sock),
    openSocket(sock) {
      if (cut.has(sock)) {
        const dead = new EventEmitter()
        setImmediate(() => {
          dead.emit('error', new Error('connect ECONNREFUSED'))
          dead.emit('close')
        })
        return Object.assign(dead, { send: () => undefined, close: () => undefined })
      }
      const ws = new WebSocket('ws://localhost/', { createConnection: () => netConnect(sock) })
      const one = { sock, ws }
      open.add(one)
      ws.on('close', () => open.delete(one))
      return {
        on: (event, fn) =>
          ws.on(event, event === 'message' ? (data) => fn(data.toString('utf8')) : fn),
        send: (text) => ws.send(text),
        close: () => ws.close()
      }
    }
  }
}

export const socketOf = (spec) =>
  spec.args.find((a) => a.startsWith('unix://')).slice('unix://'.length)

/** The processes that belong to a run: under its folder, or in the group of a server it started. */
export async function processesOf(root, pids) {
  const { stdout } = await pexec('ps', ['-axo', 'pid=,pgid=,command='])
  return stdout
    .trim()
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m && (pids.has(+m[2]) || m[3].includes(root)))
    .filter((m) => !/ps -axo|tmux/.test(m[3]))
    .map((m) => ({ pid: +m[1], pgid: +m[2], command: m[3].slice(0, 90) }))
}

export const until = async (what, fn, timeoutMs = 20_000) => {
  const end = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await L.sleep(50)
  }
}

/** Named checks, their results printed and kept. */
export function checklist() {
  const checks = {}
  return {
    checks,
    check(name, pass, detail) {
      if (checks[name]) throw new Error(`two checks are named "${name}"`)
      checks[name] = { pass, ...(detail !== undefined ? { detail } : {}) }
      console.log(
        `${pass ? 'PASS' : 'FAIL'} — ${name}${pass ? '' : ` — ${JSON.stringify(detail)}`}`
      )
    }
  }
}

/**
 * Harnu's adapter, started in `d` as the app starts it, and what it says about each row. `more` is
 * further exports of `src/main/` for the bundle, given back as `code`.
 */
export async function startHarnu(d, over = {}, more = '') {
  const userData = path.join(d.root, 'ud')
  const env = L.codexEnv(d)
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]
  Object.assign(process.env, env)
  await fs.mkdir(userData, { recursive: true })
  const h = await bundle(d.root, userData, more)
  const port = h.createServerPort(h.realServerPortDeps())
  const store = h.createTelemetryStore({
    now: Date.now,
    captureFleet: () => {},
    cachePath: () => null,
    send: () => {}
  })
  const line = cables()
  const adapter = h.createCodexAdapter({
    log: () => {},
    openSocket: line.openSocket,
    reconnectDelaysMs: Array(200).fill(100),
    ...over
  })
  const events = []
  const warnings = []
  const notices = []
  await adapter.start({
    dataDir: userData,
    servers: port,
    notice: (n) => void notices.push(n),
    log: {
      info: () => undefined,
      warn(m) {
        warnings.push(m)
        console.log('  warn', m)
      },
      error: (m) => console.log('  error', m)
    },
    emit(e) {
      events.push({ t: Date.now(), ...e })
      store.ingestAdapter(e.ref.harnuSessionId, e)
    }
  })
  const of = (row) => events.filter((e) => e.ref.harnuSessionId === row)
  const pids = new Set()
  return {
    adapter,
    bearers: h.bearers,
    originAlias: h.originAlias,
    code: h,
    port,
    line,
    events,
    warnings,
    notices,
    userData,
    pids,
    of,
    states: (row) => of(row).flatMap((e) => (e.type === 'state.changed' ? [e.state] : [])),
    ends: (row) => of(row).filter((e) => e.type === 'turn.completed'),
    /** What the Inbox row of a request is drawn from, by the function the Inbox uses. */
    rowOf: ({ ref, requestId, ...e }) =>
      h.parseEventApproval(
        {
          ...e,
          provider: 'codex',
          address: `codex:${ref.nativeId}`,
          ref,
          adapterRequestId: requestId
        },
        { requestId, createdAtMs: e.at }
      ),
    footer: (row) => store.getTelemetryPayload().perSession.find((t) => t.sessionId === row),
    async open(row, req, nativeId) {
      const t0 = Date.now()
      const full = { harnuSessionId: row, cwd: d.proj, posture: 'ask', ...req }
      const r = await (nativeId ? adapter.resume({ ...full, nativeId }) : adapter.launch(full))
      port.servers().forEach((s) => pids.add(s.pid))
      return { ...r, ms: Date.now() - t0, sock: socketOf(r.spec) }
    },
    async stop() {
      await adapter.dispose().catch(() => {})
      port.stopAllNow()
    }
  }
}

/** Writes `<RESULTS_DIR>/<date>-<name>.json` and ends the process with the number of failures. */
export async function finish(d, name, checks, facts, secrets = []) {
  await L.cleanup()
  const { stdout } = await pexec('codex', ['--version'], { env: L.codexEnv(d) })
  await fs.mkdir(L.RESULTS_DIR, { recursive: true })
  const file = path.join(L.RESULTS_DIR, `${new Date().toISOString().slice(0, 10)}-${name}.json`)
  let text = JSON.stringify(
    { date: new Date().toISOString(), codex: stdout.trim(), checks, facts },
    null,
    2
  )
  for (const [a, b] of [[await fs.realpath(d.root), '$SPIKE'], [d.root, '$SPIKE'], ...secrets])
    text = text.split(a).join(b)
  await fs.writeFile(file, text + '\n')
  const failed = Object.values(checks).filter((c) => !c.pass).length
  console.log(`${Object.keys(checks).length - failed} passed, ${failed} failed; wrote ${file}`)
  process.exit(failed ? 1 : 0)
}
