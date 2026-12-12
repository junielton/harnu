/**
 * T545 D1: Harnu's Copilot hook, run for real with `bash` against a local server. A gate
 * (`preToolUse`, `permissionRequest`) fails closed: when Harnu cannot be reached the script exits
 * non-zero, which makes Copilot deny the call (A4), well inside the hook's own timeout, after which
 * Copilot would let it run. An observation event never disturbs the session.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import {
  COPILOT_HOOK_EVENTS,
  HOOK_CURL_MAX_TIME_S,
  HOOK_OBSERVE_MAX_TIME_S,
  HOOK_TIMEOUT_SEC,
  copilotPluginFiles,
  writeCopilotPlugin
} from '../src/main/providers/copilot/hook-plugin'
import { removeHookEndpointSync, writeHookEndpoint } from '../src/main/hook-endpoint-file'

const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e'
let dir: string
let script: string
let server: Server
let port = 0
let reply: { status: number; body: string; hang?: boolean } = { status: 200, body: '{}' }
const seen: Array<{ url: string; body: string }> = []

beforeAll(async () => {
  dir = mkdtempSync(join(realTmpdir(), 'harnu copilot hook-')) // a space, as in Application Support
  const plugin = join(dir, 'plugin')
  await writeCopilotPlugin(plugin)
  script = join(plugin, 'harnu-hook.sh')
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ url: req.url ?? '', body })
      if (reply.hang) return
      res.writeHead(reply.status, { 'content-type': 'application/json' })
      res.end(reply.body)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as { port: number }).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
  rmSync(dir, { recursive: true, force: true })
})

afterEach(() => {
  reply = { status: 200, body: '{}' }
  seen.length = 0
})

function run(
  event: string,
  env: Record<string, string>,
  stdin = '{"sessionId":"x"}'
): Promise<{
  code: number | null
  stdout: string
  stderr: string
  ms: number
  /** Set when the script closed its stdin before reading it all (EPIPE on Linux). */
  stdinError: string | null
}> {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn('bash', [script, event], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env }
    })
    let stdout = ''
    let stderr = ''
    let stdinError: string | null = null
    // A closed pipe must be a result, never an uncaught error that fails the whole run.
    child.stdin.on('error', (e: NodeJS.ErrnoException) => (stdinError = e.code ?? e.message))
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('close', (code) =>
      resolve({ code, stdout, stderr, ms: Date.now() - started, stdinError })
    )
    child.stdin.end(stdin)
  })
}

function endpoint(content: string): string {
  const p = join(dir, `endpoint-${Math.random()}`)
  writeFileSync(p, content)
  return p
}

/**
 * T545 D8: on Windows Copilot runs the `powershell` command of each hook, never the bash script
 * (tests/copilot-hook-ps1.test.ts runs that one), so the bash script's real runs are POSIX only.
 */
const POSIX = process.platform !== 'win32'

describe.skipIf(!POSIX)('the hook script', () => {
  it('no HARNU_COPILOT_ENDPOINT: exits 0 with empty stdout and makes no request', async () => {
    const r = await run('preToolUse', {})
    expect(r).toMatchObject({ code: 0, stdout: '' })
    expect(seen).toEqual([])
  })

  // Copilot writes the event JSON to stdin; a script that exits without reading it leaves Copilot
  // (and this test) writing into a closed pipe. 1 MiB is far past any pipe buffer.
  const big = JSON.stringify({ sessionId: 'x', toolArgs: 'a'.repeat(1 << 20) })
  it.each([
    ['no endpoint', 'preToolUse', () => ({})],
    ['an unknown event', 'notAnEvent', () => ({ HARNU_COPILOT_ENDPOINT: endpoint('1 t') })],
    [
      'an unreadable endpoint file',
      'preToolUse',
      () => ({ HARNU_COPILOT_ENDPOINT: join(dir, 'none') })
    ],
    ['a malformed endpoint line', 'agentStop', () => ({ HARNU_COPILOT_ENDPOINT: endpoint('x y') })]
  ])('%s: reads all of stdin before it exits', async (_name, event, env) => {
    const r = await run(event, env(), big)
    expect(r.stdinError).toBeNull()
    expect(seen).toEqual([])
  })

  it('a 200 with a decision: posts the body to the provider route, prints the reply, exits 0', async () => {
    reply = { status: 200, body: '{"permissionDecision":"deny"}' }
    const r = await run(
      'preToolUse',
      { HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}\n`) },
      '{"sessionId":"abc","toolName":"bash"}'
    )
    expect(r).toMatchObject({ code: 0, stdout: '{"permissionDecision":"deny"}' })
    expect(seen).toEqual([
      { url: `/agent/copilot/${TOKEN}/preToolUse`, body: '{"sessionId":"abc","toolName":"bash"}' }
    ])
  })

  it('endpoint file missing: a gate exits non-zero, an observation event exits 0', async () => {
    const env = { HARNU_COPILOT_ENDPOINT: join(dir, 'nope') }
    expect((await run('preToolUse', env)).code).not.toBe(0)
    expect((await run('permissionRequest', env)).code).not.toBe(0)
    expect(await run('sessionStart', env)).toMatchObject({ code: 0, stdout: '' })
  })

  it('a malformed endpoint file: a gate exits non-zero and makes no request', async () => {
    for (const bad of ['', 'abc def', `${port}`, `${port} to/ken`, `${port} $(touch x)`]) {
      expect((await run('preToolUse', { HARNU_COPILOT_ENDPOINT: endpoint(bad) })).code).not.toBe(0)
    }
    expect(seen).toEqual([])
  })

  it('an event name that is not one of ours: exits 0 and makes no request', async () => {
    const r = await run('../../x', { HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}`) })
    expect(r.code).toBe(0)
    expect(seen).toEqual([])
  })

  it('nothing listening on the port: a gate exits non-zero quickly', async () => {
    const closed = createServer()
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r))
    const dead = (closed.address() as { port: number }).port
    await new Promise<void>((r) => closed.close(() => r()))
    const r = await run('preToolUse', { HARNU_COPILOT_ENDPOINT: endpoint(`${dead} ${TOKEN}`) })
    expect(r.code).not.toBe(0)
    expect(r.ms).toBeLessThan(HOOK_CURL_MAX_TIME_S * 1000 + 1000)
  })

  it(
    'a server that never answers: a gate exits non-zero within the curl max time',
    async () => {
      reply = { status: 200, body: '', hang: true }
      const r = await run('preToolUse', { HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}`) })
      expect(r.code).not.toBe(0)
      expect(r.ms).toBeLessThan(HOOK_CURL_MAX_TIME_S * 1000 + 1500)
    },
    (HOOK_CURL_MAX_TIME_S + 5) * 1000
  )

  it(
    'a server that never answers: an observation event gives up within its shorter limit and exits 0',
    async () => {
      reply = { status: 200, body: '', hang: true }
      const r = await run('sessionStart', { HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}`) })
      expect(r).toMatchObject({ code: 0, stdout: '' })
      expect(r.ms).toBeLessThan(HOOK_OBSERVE_MAX_TIME_S * 1000 + 1500)
      expect(HOOK_OBSERVE_MAX_TIME_S).toBeLessThan(HOOK_CURL_MAX_TIME_S)
    },
    (HOOK_OBSERVE_MAX_TIME_S + 5) * 1000
  )

  it('a 403 or 404: a gate exits non-zero', async () => {
    for (const status of [403, 404]) {
      reply = { status, body: '{}' }
      const r = await run('permissionRequest', {
        HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}`)
      })
      expect(r.code).not.toBe(0)
    }
  })

  it('stdout and stderr never contain the token', async () => {
    const env = { HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}`) }
    for (const status of [200, 403]) {
      reply = { status, body: '{}' }
      const r = await run('preToolUse', env)
      expect(r.stdout + r.stderr).not.toContain(TOKEN)
    }
  })
})

describe('the plugin', () => {
  it('hooks.json: every event, a constant command that holds no port or token, timeout over curl by 30 s', () => {
    const files = copilotPluginFiles("/a dir/with 'quote'")
    const hooks = JSON.parse(files['hooks/hooks.json'].content) as {
      version: number
      hooks: Record<string, Array<{ type: string; bash: string; timeoutSec: number }>>
    }
    expect(hooks.version).toBe(1)
    expect(Object.keys(hooks.hooks).sort()).toEqual([...COPILOT_HOOK_EVENTS].sort())
    for (const [event, [h]] of Object.entries(hooks.hooks)) {
      expect(h.type).toBe('command')
      const script = join("/a dir/with 'quote'", 'harnu-hook.sh').replace(/'/g, "'\\''")
      expect(h.bash).toBe(`bash '${script}' ${event}`)
      expect(h.timeoutSec).toBe(HOOK_TIMEOUT_SEC)
    }
    expect(HOOK_TIMEOUT_SEC - HOOK_CURL_MAX_TIME_S).toBeGreaterThanOrEqual(30)
    expect(JSON.parse(files['plugin.json'].content).name).toBe('harnu')
  })

  it('writeCopilotPlugin is idempotent and leaves the script readable', async () => {
    const plugin = join(dir, 'again')
    await writeCopilotPlugin(plugin)
    await writeCopilotPlugin(plugin)
    expect(statSync(join(plugin, 'harnu-hook.sh')).mode & 0o444).toBeTruthy()
    expect(existsSync(join(plugin, 'hooks', 'hooks.json'))).toBe(true)
  })
})

describe('the endpoint file', () => {
  it('is written 0600 as "port token" and removed on close', async () => {
    const d = mkdtempSync(join(realTmpdir(), 'harnu-endpoint-'))
    const p = await writeHookEndpoint(d, { port: 4321, token: TOKEN })
    // Windows has no mode bits: the per-user profile's ACL protects the file there (plan, item 6).
    if (POSIX) expect(statSync(p).mode & 0o777).toBe(0o600)
    const { readFileSync } = await import('node:fs')
    expect(readFileSync(p, 'utf8')).toBe(`4321 ${TOKEN}\n`)
    removeHookEndpointSync(p)
    expect(existsSync(p)).toBe(false)
    removeHookEndpointSync(p) // a second removal is a no-op
    rmSync(d, { recursive: true, force: true })
  })
})
