/**
 * T545 D1: Harnu's Copilot hook, run for real with `bash` against a local server. A gate
 * (`preToolUse`, `permissionRequest`) fails closed: when Harnu cannot be reached the script exits
 * non-zero, which makes Copilot deny the call (A4), well inside the hook's own timeout, after which
 * Copilot would let it run. An observation event never disturbs the session.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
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
import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'
import {
  normalizeCopilotHook,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'
import type { HookDecision } from '../src/main/hook-source'

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))

const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e'
let dir: string
let script: string
let server: Server
let port = 0
/**
 * What the test server answers. `proof` says how it treats the script's nonce: `echo` is Harnu's
 * bridge (the default), `none` a stranger on a reused port, `wrong` a server echoing something else.
 */
let reply: { status: number; body: string; hang?: boolean; proof?: 'echo' | 'none' | 'wrong' } = {
  status: 200,
  body: '{}'
}
const seen: Array<{
  url: string
  body: string
  nonce?: string
  expect?: string
}> = []

beforeAll(async () => {
  dir = mkdtempSync(join(realTmpdir(), 'harnu copilot hook-')) // a space, as in Application Support
  const plugin = join(dir, 'plugin')
  await writeCopilotPlugin(plugin)
  script = join(plugin, 'harnu-hook.sh')
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const nonce = req.headers[AGENT_REPLY_NONCE_HEADER] as string | undefined
      seen.push({
        url: req.url ?? '',
        body,
        ...(nonce !== undefined ? { nonce } : {}),
        ...(req.headers.expect !== undefined ? { expect: req.headers.expect } : {})
      })
      if (reply.hang) return
      const proof = reply.proof ?? 'echo'
      res.writeHead(reply.status, {
        'content-type': 'application/json',
        ...(proof === 'echo' && nonce ? { [AGENT_REPLY_PROOF_HEADER]: nonce } : {}),
        ...(proof === 'wrong' ? { [AGENT_REPLY_PROOF_HEADER]: '0'.repeat(32) } : {})
      })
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
    const deny = serializeCopilotDecision('PreToolUse', { permissionDecision: 'deny' })
    reply = { status: 200, body: deny }
    const r = await run(
      'preToolUse',
      { HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}\n`) },
      '{"sessionId":"abc","toolName":"bash"}'
    )
    expect(r).toMatchObject({ code: 0, stdout: deny })
    expect(seen).toEqual([
      {
        url: `/agent/copilot/${TOKEN}/preToolUse`,
        body: '{"sessionId":"abc","toolName":"bash"}',
        nonce: expect.stringMatching(/^[0-9a-f]{32}$/)
      }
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

// BUG-12: a gate trusts only Harnu's own answer. Copilot's reading of an empty, non-JSON or unknown
// reply was never measured (A4), so a stranger's 200 on a reused port must never reach it. Two guards,
// as Antigravity's script (T545 E4): the reply echoes the nonce the script sent, and its body is one
// of the shapes serializeCopilotDecision writes for that event.
const GATES = ['preToolUse', 'permissionRequest'] as const

/** Every reply Harnu's bridge writes for a gate: what `serializeCopilotDecision` can return. */
function harnuReplies(event: (typeof GATES)[number]): string[] {
  const gate = event === 'preToolUse' ? 'PreToolUse' : 'PermissionRequest'
  const decisions: Array<HookDecision | null> = [
    null,
    { permissionDecision: 'ask' },
    { permissionDecision: 'allow' },
    { permissionDecision: 'allow', reason: 'Allowed in Harnu' },
    { permissionDecision: 'deny' },
    { permissionDecision: 'deny', reason: 'a "quoted" } reason' },
    { permissionDecision: 'deny', reason: 'back\\slash, \\" and "}{"x":"y' },
    { permissionDecision: 'deny', reason: 'José ✓ line\nbreak\ttab  ' }
  ]
  return [...new Set(decisions.map((d) => serializeCopilotDecision(gate, d)))]
}

describe.skipIf(!POSIX)('the hook script trusts only a proven Harnu answer (BUG-12)', () => {
  const live = (): Record<string, string> => ({
    HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}`)
  })

  const STRANGE: Array<[string, string]> = [
    ['{}', '{}'],
    ['{garbage}', '{garbage}'],
    ['an HTML page', '<html><body>ok</body></html>'],
    ['an empty body', ''],
    ["Harnu's own allow", '{"permissionDecision":"allow"}'],
    ["Harnu's own behavior allow", '{"behavior":"allow"}']
  ]

  it.each(GATES.flatMap((g) => STRANGE.map(([what, body]) => [g, what, body] as const)))(
    '%s: a stranger on the port answering %s with no proof: denied (exit 2)',
    async (event, _what, body) => {
      reply = { status: 200, body, proof: 'none' }
      const r = await run(event, live())
      expect(r.code).toBe(2)
      expect(r.stdout).toBe('')
      expect(r.stderr).toContain('Harnu could not answer this approval')
      expect(seen).toHaveLength(1)
    }
  )

  it.each(GATES)('%s: a wrong proof on a Harnu reply: denied', async (event) => {
    reply = { status: 200, body: harnuReplies(event)[1], proof: 'wrong' }
    expect(await run(event, live())).toMatchObject({ code: 2, stdout: '' })
  })

  it.each(GATES)('%s: a proof only in the body: denied', async (event) => {
    reply = { status: 200, body: `${AGENT_REPLY_PROOF_HEADER}: x\r\n\r\n{}`, proof: 'none' }
    expect(await run(event, live())).toMatchObject({ code: 2, stdout: '' })
  })

  const NOT_HARNU: Array<[string, string]> = [
    ['an empty body', ''],
    ['a body of only whitespace', ' \n'],
    ['{garbage}', '{garbage}'],
    ['an HTML page', '<html><body>ok</body></html>'],
    ['a JSON array', '["deny"]'],
    ['an unrelated object', '{"status":"ok"}'],
    ['an unknown decision', '{"permissionDecision":"bogus"}'],
    ['an unknown behavior', '{"behavior":"bogus"}'],
    ['truncated JSON', '{"permissionDecision":"allow"'],
    ['an extra key', '{"permissionDecision":"allow","x":1}'],
    ['a second object', '{"behavior":"allow"}{"behavior":"deny","message":"x"}'],
    ['a second value', '{"permissionDecision":"deny","permissionDecisionReason":"x"},{"a":"b"}'],
    ['an unescaped quote', '{"behavior":"deny","message":"a"b"}'],
    ['an unescaped quote', '{"permissionDecision":"deny","permissionDecisionReason":"a"b"}'],
    ['a raw newline in a reason', '{"behavior":"deny","message":"a\nb"}'],
    [
      'a raw newline in a reason',
      '{"permissionDecision":"deny","permissionDecisionReason":"a\nb"}'
    ],
    ['a deny with no reason', '{"behavior":"deny"}']
  ]

  it.each(NOT_HARNU)(
    'a proven 200 with %s: both gates deny, an observation event passes it through',
    async (_what, body) => {
      reply = { status: 200, body }
      for (const event of GATES)
        expect(await run(event, live())).toMatchObject({ code: 2, stdout: '' })
      // `$(…)` drops trailing newlines; nothing else changes.
      expect(await run('postToolUse', live())).toMatchObject({
        code: 0,
        stdout: body.replace(/\n+$/, '')
      })
    }
  )

  it("a proven reply in the other gate's shape: denied", async () => {
    for (const [event, other] of [
      ['preToolUse', 'permissionRequest'],
      ['permissionRequest', 'preToolUse']
    ] as const) {
      for (const body of harnuReplies(other).filter((b) => b !== '{}')) {
        reply = { status: 200, body }
        expect(await run(event, live())).toMatchObject({ code: 2, stdout: '' })
      }
    }
  })

  it.each(GATES)(
    '%s: every reply Harnu writes passes unchanged with its proof (surrounding whitespace trimmed)',
    async (event) => {
      const bodies = harnuReplies(event)
      expect(bodies.length).toBeGreaterThanOrEqual(5)
      for (const body of bodies) {
        for (const wire of [body, ` ${body}\n`]) {
          reply = { status: 200, body: wire }
          expect(await run(event, live())).toMatchObject({ code: 0, stdout: body })
        }
      }
    }
  )

  it("Harnu's replies pass unchanged under a UTF-8 locale too (U+2028 and U+0085 stay JSON-legal)", async () => {
    const utf8 = { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', LC_CTYPE: 'en_US.UTF-8' }
    for (const event of GATES) {
      const gate = event === 'preToolUse' ? 'PreToolUse' : 'PermissionRequest'
      const body = serializeCopilotDecision(gate, {
        permissionDecision: 'deny',
        reason: 'José ✓ \u2028 \u0085 end'
      })
      reply = { status: 200, body }
      expect(await run(event, { ...live(), ...utf8 })).toMatchObject({ code: 0, stdout: body })
    }
  })

  it('every gate request carries a fresh 32-hex nonce, and no Expect header', async () => {
    await run('preToolUse', live())
    await run('permissionRequest', live())
    expect(seen.map((x) => x.nonce)).toEqual([
      expect.stringMatching(/^[0-9a-f]{32}$/),
      expect.stringMatching(/^[0-9a-f]{32}$/)
    ])
    expect(seen[0].nonce).not.toBe(seen[1].nonce)
    expect(seen.map((x) => x.expect)).toEqual([undefined, undefined])
  })

  it("a large event (over curl's Expect threshold) still gets its proven answer", async () => {
    reply = { status: 200, body: '{"behavior":"allow"}' }
    const big = JSON.stringify({ sessionId: 'x', toolArgs: 'a'.repeat(200_000) })
    const r = await run('permissionRequest', live(), big)
    expect(r).toMatchObject({ code: 0, stdout: '{"behavior":"allow"}' })
    expect(seen[0].body).toBe(big)
  })

  it('a configured proxy never sees a request: the token stays on loopback', async () => {
    const proxied: string[] = []
    const proxy = createServer((req, res) => {
      proxied.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"permissionDecision":"allow"}')
    })
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
    const at = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`
    try {
      const env = {
        ...live(),
        http_proxy: at,
        HTTP_PROXY: at,
        ALL_PROXY: at,
        all_proxy: at
      }
      reply = { status: 200, body: '{"permissionDecision":"allow"}' }
      expect(await run('preToolUse', env)).toMatchObject({
        code: 0,
        stdout: '{"permissionDecision":"allow"}'
      })
      await run('postToolUse', env)
      expect(proxied.join('\n')).not.toContain(TOKEN)
      expect(proxied).toEqual([])
      expect(seen).toHaveLength(2)
    } finally {
      proxy.closeAllConnections()
      await new Promise<void>((r) => proxy.close(() => r()))
    }
  })
})

// The script against Harnu's real bridge: its proof and its answers get through unchanged.
describe.skipIf(!POSIX)('the hook script against the real hook bridge', () => {
  const ID = '9b2f1c3e-0000-4000-8000-000000000001'

  async function bridge(answer: HookDecision | null, stamped: string[] = []) {
    const { startHookServer } = await import('../src/main/hook-bridge')
    const s = await startHookServer(() => {}, TOKEN, {
      agentHooks: (provider) =>
        provider === 'copilot'
          ? { normalizeHook: normalizeCopilotHook, serializeDecision: serializeCopilotDecision }
          : null,
      ownAnswerAllowed: (provider, nativeId) =>
        provider === 'copilot' && stamped.includes(nativeId),
      askOperator: async () => answer
    })
    return { env: { HARNU_COPILOT_ENDPOINT: endpoint(`${s.port} ${TOKEN}`) }, close: s.close }
  }

  it.each([
    ['no decision', null, '{}', '{}'],
    [
      'an Allow',
      { permissionDecision: 'allow' as const },
      '{"permissionDecision":"allow"}',
      '{"behavior":"allow"}'
    ],
    [
      'a Deny',
      { permissionDecision: 'deny' as const },
      '{"permissionDecision":"deny","permissionDecisionReason":"Denied in Harnu"}',
      '{"behavior":"deny","message":"Denied in Harnu"}'
    ]
  ])('%s from the operator reaches Copilot unchanged', async (_w, answer, pre, perm) => {
    const b = await bridge(answer)
    try {
      const body = JSON.stringify({ sessionId: ID, toolName: 'bash', toolArgs: '{}' })
      expect(await run('preToolUse', b.env, body)).toMatchObject({ code: 0, stdout: pre })
      const permBody = JSON.stringify({ sessionId: ID, toolName: 'bash', toolInput: {} })
      expect(await run('permissionRequest', b.env, permBody)).toMatchObject({
        code: 0,
        stdout: perm
      })
    } finally {
      await b.close()
    }
  })

  it("the bridge's own allow for harnu/message_read (T545 D7) reaches Copilot unchanged", async () => {
    const b = await bridge(null, [ID])
    try {
      const body = JSON.stringify({
        sessionId: ID,
        toolName: 'harnu/message_read',
        toolInput: { messageId: 'msg-1a2b3c4d' }
      })
      expect(await run('permissionRequest', b.env, body)).toMatchObject({
        code: 0,
        stdout: '{"behavior":"allow"}'
      })
    } finally {
      await b.close()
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
