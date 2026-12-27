/**
 * A fake server-shaped client for tests (T545 F3), and the test server it runs, as a script on disk.
 *
 * `node server.cjs <socket>` first starts a grandchild that ignores SIGTERM and holds none of the
 * server's pipes, writes the grandchild's pid to `<socket>.grandchild`, and only then listens. The trap
 * matters: every stop sends SIGTERM to the group first, so a grandchild that died of it would hide a
 * missing SIGKILL. SIGUSR2 makes the server exit on its own, leaving the grandchild behind.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AdapterContext,
  AgentAdapter,
  CapabilityManifest,
  LaunchRequest,
  LaunchResult,
  SessionRef
} from '../../src/shared/agent-adapter'
import { RETURNED_MANIFEST } from './returned-id-adapter'

const SERVER_SOURCE = `
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const net = require('node:net')
const sock = process.argv[2]
process.on('SIGUSR2', () => process.exit(0))
const child = spawn('sh', ['-c', "trap '' TERM; echo ready; exec sleep 30 </dev/null >/dev/null 2>&1"], {
  stdio: ['ignore', 'pipe', 'ignore']
})
child.stdout.once('data', () => {
  writeFileSync(sock + '.grandchild', String(child.pid))
  net.createServer((c) => c.on('error', () => {})).listen(sock)
})
setInterval(() => {}, 1000)
`

/** Write the server script into `dir` and return its path. */
export function writeServerScript(dir: string): string {
  const file = join(dir, 'server.cjs')
  writeFileSync(file, SERVER_SOURCE)
  return file
}

/** The pid of the grandchild the server on `sock` started. */
export const grandchildPid = (sock: string): number =>
  Number(readFileSync(`${sock}.grandchild`, 'utf8'))

export const SERVER_SHAPED_PROVIDER_ID = 'fake-srv'

export const SERVER_SHAPED_MANIFEST: CapabilityManifest = {
  ...RETURNED_MANIFEST,
  provider: SERVER_SHAPED_PROVIDER_ID
}

export interface ServerShapedOptions {
  /** Where the server script and the sockets go. */
  dir: string
  /** Every session holds one server instead of its own. */
  shared?: boolean
  /** `launch` throws after it acquired its server. */
  failLaunch?: boolean
  /** `launch` waits for this after it acquired its server. */
  hold?: () => Promise<void>
}

export interface ServerShapedAdapter extends AgentAdapter {
  /** Every command the host ran, in order. */
  readonly calls: Array<{ command: string; ref: SessionRef; why?: string }>
}

/**
 * A fake server-shaped client: its session is created on a server Harnu runs, so `launch` learns the
 * native id from its own handshake, before the TUI exists. One event races that handshake on purpose.
 */
export function createServerShapedAdapter(opts: ServerShapedOptions): ServerShapedAdapter {
  const calls: ServerShapedAdapter['calls'] = []
  const script = writeServerScript(opts.dir)
  /** key → its socket, short enough for a Unix socket path. */
  const socks = new Map<string, string>()
  let ctx: AdapterContext | null = null
  let counter = 0

  const keyOf = (row: string): string => `srv-${opts.shared ? 'shared' : row}`

  async function hold(req: LaunchRequest): Promise<void> {
    const key = keyOf(req.harnuSessionId)
    const sock = socks.get(key) ?? join(opts.dir, `${socks.size}.sock`)
    socks.set(key, sock)
    await ctx!.servers!.acquire(
      {
        key,
        process: {
          command: process.execPath,
          args: [script, sock],
          cwd: req.cwd,
          env: {},
          secretEnv: []
        },
        socketPath: sock
      },
      req.harnuSessionId
    )
    await opts.hold?.()
  }

  function bind(req: LaunchRequest, nativeId: string): LaunchResult {
    const { harnuSessionId, cwd } = req
    ctx!.emit({
      ref: { harnuSessionId, nativeId },
      at: Date.now(),
      type: 'identity.bound',
      harnuSessionId,
      nativeId
    })
    return { spec: { command: 'true', args: [], cwd, env: {}, secretEnv: [] }, nativeId }
  }

  return {
    id: SERVER_SHAPED_PROVIDER_ID,
    displayName: 'Fake server-shaped client',
    calls,
    async probe() {
      return structuredClone(SERVER_SHAPED_MANIFEST)
    },
    async start(c) {
      ctx = c
    },
    async dispose() {
      ctx = null
    },
    async launch(req) {
      calls.push({ command: 'launch', ref: { harnuSessionId: req.harnuSessionId } })
      await hold(req)
      if (opts.failLaunch) throw new Error('the handshake failed')
      const nativeId = `n-${++counter}`
      ctx!.emit({ ref: { nativeId }, at: Date.now(), type: 'state.changed', state: 'working' })
      return bind(req, nativeId)
    },
    async resume(req) {
      calls.push({ command: 'resume', ref: { harnuSessionId: req.harnuSessionId } })
      await hold(req)
      return bind(req, req.nativeId)
    },
    async release(ref, why) {
      calls.push({ command: 'release', ref, why })
      if (ref.harnuSessionId === undefined) return
      await ctx!.servers!.release(keyOf(ref.harnuSessionId), ref.harnuSessionId)
    }
  }
}
