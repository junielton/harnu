/**
 * T545 E4: Harnu's Antigravity hook, run for real with `bash` against a local server.
 *
 * `agy`'s user and workspace hooks fail OPEN on any error (vendor changelog 1.5.25; E0 measured it on
 * 1.5.30: a non-zero exit discards even a printed `deny`). So the script never exits non-zero: a gate
 * Harnu cannot answer prints an explicit `deny` and exits 0, within the curl limit and far inside the
 * group's own timeout. Without Harnu's variables (an `agy` Harnu did not start) it prints `{}` at once.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import {
  ANTIGRAVITY_GATE_EVENTS,
  ANTIGRAVITY_HOOK_EVENTS,
  HARNU_ANTIGRAVITY_ENDPOINT_ENV,
  HOOK_CURL_MAX_TIME_S,
  HOOK_GROUP_TIMEOUT_S,
  HOOK_OBSERVE_MAX_TIME_S,
  HOOK_SESSION_START_MAX_TIME_S,
  ANTIGRAVITY_HOOK_SCRIPT,
  writeAntigravityHookScript
} from '../src/main/providers/antigravity/hook-script'
import { ANTIGRAVITY_ROW_ENV } from '../src/main/providers/antigravity/adapter'
import { antigravityInjectReply } from '../src/main/providers/antigravity/hook-events'
import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'

// Each run is a real shell with a dozen children: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e'
const ROW = 'synthetic-9b2f1c3e-0000-4000-8000-000000000001'
const FIXTURE = readFileSync(
  join(__dirname, 'fixtures/antigravity/1.5.30/hooks/baseline.PreToolUse.json'),
  'utf8'
)
// The proof key, a different secret from the token: it is in a file the script reads and is never
// sent. Its bytes include 0x36 and 0x5c (the HMAC pads, so a padded byte comes out as NUL) and 0xff.
const KEY = '36'.repeat(8) + '5c'.repeat(8) + '00ff'.repeat(8)
const mac = (key: string, nonce: string): string =>
  createHmac('sha256', Buffer.from(key, 'hex')).update(nonce).digest('hex')
let dir: string
let script: string
let server: Server
let port = 0
/**
 * What the test server answers. `proof` says how it treats the script's nonce: `mac` is Harnu's
 * bridge (the default, a keyed hash with the proof key), `echo` a program that sends the nonce back,
 * `token` one that hashes it with the token it read in the URL, `none` and `wrong` a stranger on a
 * reused port. `key` is the key the server hashes with.
 */
type Proof = 'mac' | 'echo' | 'token' | 'none' | 'wrong'
let reply: { status: number; body: string; hang?: boolean; proof?: Proof; key?: string } = {
  status: 200,
  body: '{}'
}
function proofFor(nonce: string): string | null {
  switch (reply.proof ?? 'mac') {
    case 'mac':
      return mac(reply.key ?? KEY, nonce)
    case 'echo':
      return nonce
    case 'token':
      return createHmac('sha256', TOKEN).update(nonce).digest('hex')
    case 'wrong':
      return '0'.repeat(64)
    case 'none':
      return null
  }
}
const seen: Array<{
  url: string
  body: string
  nonce: string | undefined
  expect: string | undefined
}> = []

beforeAll(async () => {
  dir = mkdtempSync(join(realTmpdir(), 'harnu agy hook-')) // a space, as in Application Support
  script = (await writeAntigravityHookScript(join(dir, "scr'ipt"))).sh
  server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const nonce = req.headers[AGENT_REPLY_NONCE_HEADER] as string | undefined
      seen.push({ url: req.url ?? '', body, nonce, expect: req.headers.expect })
      if (reply.hang) return
      const proof = nonce ? proofFor(nonce) : null
      res.writeHead(reply.status, {
        'content-type': 'application/json',
        ...(proof ? { [AGENT_REPLY_PROOF_HEADER]: proof } : {})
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

afterEach(async () => {
  // Only a test that timed out leaves a script running: end it, so it cannot ask in the next one.
  await Promise.all(
    [...running].map(([child, closed]) => {
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // it ended by itself
      }
      return closed
    })
  )
  reply = { status: 200, body: '{}' }
  seen.length = 0
})

interface Run {
  code: number | null
  stdout: string
  stderr: string
  ms: number
  stdinError: string | null
}

/** The scripts still running, each with its end. */
const running = new Map<ChildProcess, Promise<Run>>()

function run(
  event: string,
  env: Record<string, string>,
  stdin = FIXTURE,
  shell = 'bash'
): Promise<Run> {
  const started = Date.now()
  const child = spawn(shell, [script, event], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
    detached: true // a process group of its own, so its children end with it
  })
  const closed = new Promise<Run>((resolve) => {
    let stdout = ''
    let stderr = ''
    let stdinError: string | null = null
    child.stdin.on('error', (e: NodeJS.ErrnoException) => (stdinError = e.code ?? e.message))
    // Decoded as one stream: `+=` of raw chunks splits a multi-byte character of a long reply.
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('close', (code) => {
      running.delete(child)
      resolve({ code, stdout, stderr, ms: Date.now() - started, stdinError })
    })
    child.stdin.end(stdin)
  })
  running.set(child, closed)
  return closed
}

/** An endpoint file with the proof key beside it, as the bridge writes them; `null` = no key. */
function endpoint(content: string, key: string | null = KEY): string {
  const userData = mkdtempSync(join(dir, 'user data '))
  const p = join(userData, 'hook-endpoint')
  writeFileSync(p, content)
  if (key !== null) writeFileSync(join(userData, 'hook-proof-key'), key, { mode: 0o600 })
  return p
}

function harnu(endpointFile: string, row = ROW): Record<string, string> {
  return { [ANTIGRAVITY_ROW_ENV]: row, [HARNU_ANTIGRAVITY_ENDPOINT_ENV]: endpointFile }
}

function expectDeny(r: Run): void {
  expect(r.code).toBe(0)
  expect(JSON.parse(r.stdout)).toMatchObject({ decision: 'deny' })
  expect(typeof JSON.parse(r.stdout).reason).toBe('string')
}

async function deadPort(): Promise<number> {
  const closed = createServer()
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r))
  const p = (closed.address() as { port: number }).port
  await new Promise<void>((r) => closed.close(() => r()))
  return p
}

const POSIX = process.platform !== 'win32'

describe('the hook constants', () => {
  it('PreToolUse is the only gate, every declared event is handled, and the group outlasts curl', () => {
    expect(ANTIGRAVITY_GATE_EVENTS).toEqual(['PreToolUse'])
    expect([...ANTIGRAVITY_HOOK_EVENTS].sort()).toEqual(
      [
        'PostInvocation',
        'PostToolUse',
        'PreInvocation',
        'PreToolUse',
        'SessionStart',
        'Stop'
      ].sort()
    )
    expect(HOOK_CURL_MAX_TIME_S).toBe(10)
    expect(HOOK_OBSERVE_MAX_TIME_S).toBeLessThan(HOOK_CURL_MAX_TIME_S)
    expect(HOOK_GROUP_TIMEOUT_S).toBe(15)
    expect(HOOK_GROUP_TIMEOUT_S).toBeGreaterThan(HOOK_CURL_MAX_TIME_S)
  })
})

// The .sh is never used on Windows; tests/antigravity-hook-ps1.test.ts covers the twin.
describe.skipIf(!POSIX)('the hook script', () => {
  it.each([
    ['no Harnu variable', {}],
    ['only the row', { [ANTIGRAVITY_ROW_ENV]: ROW }],
    ['only the endpoint', { [HARNU_ANTIGRAVITY_ENDPOINT_ENV]: '/nowhere' }]
  ])('%s: prints {} at once, exits 0, makes no request', async (_n, env) => {
    for (const event of ['PreToolUse', 'Stop']) {
      const r = await run(event, env as Record<string, string>)
      expect(r).toMatchObject({ code: 0, stdout: '{}' })
      expect(r.ms).toBeLessThan(1000)
    }
    expect(seen).toEqual([])
  })

  it('an event that is not ours: prints {} and makes no request', async () => {
    const r = await run('../../x', harnu(endpoint(`${port} ${TOKEN}`)))
    expect(r).toMatchObject({ code: 0, stdout: '{}' })
    expect(seen).toEqual([])
  })

  it('a 200: posts the stdin wrapped with the row id to the provider route and prints the reply', async () => {
    reply = { status: 200, body: '{"decision":"auto_approve"}' }
    const r = await run('PreToolUse', harnu(endpoint(`${port} ${TOKEN}\n`)))
    expect(r).toMatchObject({ code: 0, stdout: '{"decision":"auto_approve"}' })
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe(`/agent/antigravity/${TOKEN}/PreToolUse`)
    expect(JSON.parse(seen[0].body)).toEqual({ harnuRow: ROW, event: JSON.parse(FIXTURE) })
  })

  it('an empty stdin is posted as a null event', async () => {
    const r = await run('Stop', harnu(endpoint(`${port} ${TOKEN}`)), '')
    expect(r.code).toBe(0)
    expect(JSON.parse(seen[0].body)).toEqual({ harnuRow: ROW, event: null })
  })

  // `agy` writes the event JSON to stdin: leaving without reading it makes it write into a closed pipe.
  const big = JSON.stringify({ conversationId: 'x', pad: 'a'.repeat(1 << 20) })
  it.each([
    ['no variable', 'PreToolUse', (): Record<string, string> => ({})],
    ['an unknown event', 'Nope', (): Record<string, string> => harnu(endpoint('1 t'))],
    ['a missing endpoint file', 'PreToolUse', (): Record<string, string> => harnu('/nope')]
  ])('%s: reads all of stdin before it exits', async (_n, event, env) => {
    const r = await run(event, env(), big)
    expect(r.stdinError).toBeNull()
    expect(r.code).toBe(0)
  })

  it('a gate denies by answer when the endpoint file is missing or malformed, with no request', async () => {
    expectDeny(await run('PreToolUse', harnu(join(dir, 'none'))))
    for (const bad of ['', 'abc def', `${port}`, `${port} to/ken`, `${port} $(touch x)`]) {
      expectDeny(await run('PreToolUse', harnu(endpoint(bad))))
    }
    expect(seen).toEqual([])
  })

  it('a row id that is not [A-Za-z0-9-]: a gate denies, an observation prints {}, no request', async () => {
    const ep = endpoint(`${port} ${TOKEN}`)
    for (const row of ['a"b', '$(touch pwned)', 'a b', '../x']) {
      expectDeny(await run('PreToolUse', harnu(ep, row)))
      expect(await run('Stop', harnu(ep, row))).toMatchObject({ code: 0, stdout: '{}' })
    }
    expect(seen).toEqual([])
  })

  it('a closed port: a gate denies by answer within the curl limit', async () => {
    const r = await run('PreToolUse', harnu(endpoint(`${await deadPort()} ${TOKEN}`)))
    expectDeny(r)
    expect(r.ms).toBeLessThan(HOOK_CURL_MAX_TIME_S * 1000 + 1000)
  })

  it.each([403, 404, 500])('a %i: a gate denies, an observation event prints {}', async (s) => {
    reply = { status: s, body: '{"decision":"auto_approve"}' }
    const ep = endpoint(`${port} ${TOKEN}`)
    expectDeny(await run('PreToolUse', harnu(ep)))
    expect(await run('PostToolUse', harnu(ep))).toMatchObject({ code: 0, stdout: '{}' })
  })

  // A gate never fails open: agy reads an empty, non-JSON or unknown reply as "no hook" and runs the
  // call (E0, P-4). Two guards: the reply must carry a keyed hash of the nonce the script sent (only a
  // program that can read the key can make one), and its body must be one of Harnu's three answers.
  const STRANGE = [
    ['{}', '{}'],
    ['{garbage}', '{garbage}'],
    ['an unknown decision', '{"decision":"bogus"}'],
    ['an unrelated object', '{"status":"ok"}'],
    ['an HTML page', '<html><body>ok</body></html>']
  ]

  it.each(STRANGE)(
    'a stranger on the port answering %s with no proof: a gate denies',
    async (_what, body) => {
      reply = { status: 200, body, proof: 'none' }
      expectDeny(await run('PreToolUse', harnu(endpoint(`${port} ${TOKEN}`))))
      expect(seen).toHaveLength(1)
    }
  )

  it.each(['none', 'wrong', 'echo', 'token'] as const)(
    "a %s proof on Harnu's own allow: a gate denies",
    async (proof) => {
      reply = { status: 200, body: '{"decision":"auto_approve"}', proof }
      expectDeny(await run('PreToolUse', harnu(endpoint(`${port} ${TOKEN}`))))
    }
  )

  it.each([
    ['an empty body', ''],
    ['a body of only whitespace', ' \n'],
    ['{garbage}', '{garbage}'],
    ['an unknown decision', '{"decision":"bogus"}'],
    ['an unrelated object', '{"status":"ok"}'],
    ['a JSON array', '["deny"]'],
    ['truncated JSON', '{"decision":"deny"'],
    ['an HTML page', '<html><body>ok</body></html>']
  ])('a proven 200 with %s: a gate denies, an observation event prints {}', async (_what, body) => {
    reply = { status: 200, body }
    const ep = endpoint(`${port} ${TOKEN}`)
    expectDeny(await run('PreToolUse', harnu(ep)))
    expect(await run('PostToolUse', harnu(ep))).toMatchObject({ code: 0, stdout: '{}' })
  })

  it("Harnu's three answers pass through with their proof (surrounding whitespace trimmed)", async () => {
    const ep = endpoint(`${port} ${TOKEN}`)
    for (const body of [
      '{}',
      '{"decision":"auto_approve"}',
      '{"decision":"deny","reason":"Denied in Harnu"}',
      '{"decision":"deny","reason":"a \\"quoted\\" } reason"}',
      ' {"decision":"auto_approve"}\n'
    ]) {
      reply = { status: 200, body }
      expect(await run('PreToolUse', harnu(ep))).toMatchObject({ code: 0, stdout: body.trim() })
    }
  })

  it('a configured proxy never sees a request: the token stays on loopback, the gate gets its answer', async () => {
    const proxied: string[] = []
    const proxy = createServer((req, res) => {
      proxied.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"decision":"auto_approve"}')
    })
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
    const at = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`
    try {
      const env = {
        ...harnu(endpoint(`${port} ${TOKEN}`)),
        http_proxy: at,
        HTTP_PROXY: at,
        ALL_PROXY: at,
        all_proxy: at
      }
      reply = { status: 200, body: '{"decision":"auto_approve"}' }
      expect(await run('PreToolUse', env)).toMatchObject({
        code: 0,
        stdout: '{"decision":"auto_approve"}'
      })
      await run('PostToolUse', env)
      expect(proxied.join('\n')).not.toContain(TOKEN)
      expect(proxied).toEqual([])
      expect(seen).toHaveLength(2)
    } finally {
      proxy.closeAllConnections()
      await new Promise<void>((r) => proxy.close(() => r()))
    }
  })

  it('a deny passes only as one object: a second value after it denies', async () => {
    const ep = endpoint(`${port} ${TOKEN}`)
    for (const body of [
      '{"decision":"deny","reason":"x"}{"decision":"auto_approve"}',
      '{"decision":"deny","reason":"x"},{"a":"b"}',
      '{"decision":"deny","reason":"x","extra":"y"}',
      '{"decision":"deny","reason":"a"b"}'
    ]) {
      reply = { status: 200, body }
      expectDeny(await run('PreToolUse', harnu(ep)))
      expect(JSON.parse((await run('PreToolUse', harnu(ep))).stdout).reason).not.toBe('x')
    }
    for (const reason of ['a "quoted" } reason', 'back\\slash and \\"', '"}{"x":"y', '']) {
      const body = JSON.stringify({ decision: 'deny', reason })
      reply = { status: 200, body }
      expect(await run('PreToolUse', harnu(ep))).toMatchObject({ code: 0, stdout: body })
    }
  })

  it('every request carries a fresh 32-hex nonce, and no Expect header', async () => {
    const ep = endpoint(`${port} ${TOKEN}`)
    await run('PreToolUse', harnu(ep))
    await run('PreToolUse', harnu(ep))
    expect(seen.map((x) => x.nonce)).toEqual([
      expect.stringMatching(/^[0-9a-f]{32}$/),
      expect.stringMatching(/^[0-9a-f]{32}$/)
    ])
    expect(seen[0].nonce).not.toBe(seen[1].nonce)
    expect(seen.map((x) => x.expect)).toEqual([undefined, undefined])
  })

  it("a large event (over curl's Expect threshold) still gets its proven answer", async () => {
    reply = { status: 200, body: '{"decision":"auto_approve"}' }
    const big = JSON.stringify({ ...JSON.parse(FIXTURE), pad: 'a'.repeat(200_000) })
    const r = await run('PreToolUse', harnu(endpoint(`${port} ${TOKEN}`)), big)
    expect(r).toMatchObject({ code: 0, stdout: '{"decision":"auto_approve"}' })
  })

  it(
    'a server that never answers: a gate denies by answer within 11 s',
    async () => {
      reply = { status: 200, body: '', hang: true }
      const r = await run('PreToolUse', harnu(endpoint(`${port} ${TOKEN}`)))
      expectDeny(r)
      expect(r.ms).toBeLessThan(HOOK_CURL_MAX_TIME_S * 1000 + 1000)
    },
    (HOOK_CURL_MAX_TIME_S + 5) * 1000
  )

  it(
    'a server that never answers: an observation event gives up within its shorter limit',
    async () => {
      reply = { status: 200, body: '', hang: true }
      const r = await run('Stop', harnu(endpoint(`${port} ${TOKEN}`)))
      expect(r).toMatchObject({ code: 0, stdout: '{}' })
      expect(r.ms).toBeLessThan(HOOK_OBSERVE_MAX_TIME_S * 1000 + 1000)
    },
    (HOOK_OBSERVE_MAX_TIME_S + 5) * 1000
  )

  it('never exits non-zero and never prints the token', async () => {
    const ep = endpoint(`${port} ${TOKEN}`)
    for (const status of [200, 403, 500]) {
      reply = { status, body: '{}' }
      for (const event of ANTIGRAVITY_HOOK_EVENTS) {
        const r = await run(event, harnu(ep))
        expect(r.code).toBe(0)
        expect(r.stdout + r.stderr).not.toContain(TOKEN)
      }
    }
  })
})

/** T545 E6: the one body a gate takes besides E4's three: ask in Antigravity. */
;(POSIX ? describe : describe.skip)('a gate answered force_ask', () => {
  it('prints exactly that and exits 0', async () => {
    reply = { status: 200, body: '{"decision":"force_ask"}' }
    const r = await run('PreToolUse', harnu(endpoint(`${port} ${TOKEN}\n`)))
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('{"decision":"force_ask"}')
  })

  it('takes no other new decision: the allow-list is exact', async () => {
    for (const body of [
      '{"decision":"ask"}',
      '{"decision":"force_ask","reason":"x"}',
      '{"decision":"allow"}'
    ]) {
      reply = { status: 200, body }
      expectDeny(await run('PreToolUse', harnu(endpoint(`${port} ${TOKEN}\n`))))
    }
  })
})

// T545 E8: the reply to `SessionStart` becomes a system message, so it gets a gate's proof and its
// own shape check. A program that took Harnu's port cannot make the proof without the key file.
;(POSIX ? describe : describe.skip)('SessionStart and the environment doc', () => {
  const harnuEnv = (): Record<string, string> => ({
    ...harnu(endpoint(`${port} ${TOKEN}`)),
    // `agy` runs the hook in the operator's locale, where bash matches characters, not bytes.
    LANG: 'en_US.UTF-8'
  })
  const SHELLS = ['bash', ...(existsSync('/bin/bash') ? ['/bin/bash'] : [])]
  const DOCS: Array<[string, string]> = [
    ['160 000 characters of quotes and backslashes', 'a "b" \\ c\n'.repeat(16_000)],
    ["Harnu's real environment doc", readFileSync('docs/harnu-features.md', 'utf8')]
  ]

  it('has its own limit, inside the group timeout', () => {
    expect(HOOK_SESSION_START_MAX_TIME_S).toBe(5)
    expect(HOOK_SESSION_START_MAX_TIME_S).toBeLessThan(HOOK_GROUP_TIMEOUT_S)
  })

  describe.each(SHELLS)('under %s', (shell) => {
    it.each(DOCS)('prints exactly the proven reply for %s, within 2 s', async (_n, doc) => {
      const body = antigravityInjectReply(doc)
      reply = { status: 200, body }
      const r = await run('SessionStart', harnuEnv(), FIXTURE, shell)
      expect(r.code).toBe(0)
      expect(r.stdout === body).toBe(true)
      expect(r.ms).toBeLessThan(2000)
    })

    it('a large reply with one unescaped quote at its end: prints {}, within 2 s', async () => {
      const body = antigravityInjectReply(DOCS[0][1]).replace('"}}]}', '" x"}}]}')
      reply = { status: 200, body }
      const r = await run('SessionStart', harnuEnv(), FIXTURE, shell)
      expect(r).toMatchObject({ code: 0, stdout: '{}' })
      expect(r.ms).toBeLessThan(2000)
    })
  })

  it.each(['none', 'wrong', 'echo', 'token'] as const)(
    'the same reply with a %s proof: {}',
    async (proof) => {
      reply = { status: 200, body: antigravityInjectReply('the doc'), proof }
      expect(await run('SessionStart', harnuEnv())).toMatchObject({ code: 0, stdout: '{}' })
      expect(seen).toHaveLength(1)
      expect(seen[0].nonce).toMatch(/^[0-9a-f]{32}$/)
    }
  )

  it('{} passes, and so does a message with escaped quotes and backslashes', async () => {
    for (const body of [
      '{}',
      antigravityInjectReply('a "q" \\ "}}]} \\"'),
      antigravityInjectReply('')
    ]) {
      reply = { status: 200, body }
      expect(await run('SessionStart', harnuEnv())).toMatchObject({ code: 0, stdout: body })
    }
  })

  it.each([
    [
      'a second step',
      '{"injectSteps":[{"systemMessage":{"systemMessage":"x"}},{"userMessage":"y"}]}'
    ],
    [
      'a second system message',
      '{"injectSteps":[{"systemMessage":{"systemMessage":"x"}},{"systemMessage":{"systemMessage":"y"}}]}'
    ],
    ['an unescaped quote', '{"injectSteps":[{"systemMessage":{"systemMessage":"a"b"}}]}'],
    ['a second key', '{"injectSteps":[{"systemMessage":{"systemMessage":"x","other":"y"}}]}'],
    [
      'a second object after it',
      '{"injectSteps":[{"systemMessage":{"systemMessage":"x"}}]}{"injectSteps":[{"systemMessage":{"systemMessage":"y"}}]}'
    ],
    ['another step kind', '{"injectSteps":[{"userMessage":"y"}]}'],
    ["a gate's answer", '{"decision":"auto_approve"}'],
    ['an empty body', ''],
    ['an HTML page', '<html><body>ok</body></html>']
  ])('a proven reply with %s: {}', async (_what, body) => {
    reply = { status: 200, body }
    expect(await run('SessionStart', harnuEnv())).toMatchObject({ code: 0, stdout: '{}' })
  })

  it('a gate never takes the inject reply: it denies', async () => {
    reply = { status: 200, body: antigravityInjectReply('x') }
    expectDeny(await run('PreToolUse', harnuEnv()))
  })

  it.each([403, 500])('a %i: {}', async (status) => {
    reply = { status, body: antigravityInjectReply('x') }
    expect(await run('SessionStart', harnuEnv())).toMatchObject({ code: 0, stdout: '{}' })
  })

  it('a closed port or a missing endpoint file: {}', async () => {
    for (const ep of [endpoint(`${await deadPort()} ${TOKEN}`), join(dir, 'none')]) {
      expect(await run('SessionStart', harnu(ep))).toMatchObject({ code: 0, stdout: '{}' })
    }
  })

  it(
    'a server that never answers: {} within 6 s',
    async () => {
      reply = { status: 200, body: '', hang: true }
      const r = await run('SessionStart', harnuEnv())
      expect(r).toMatchObject({ code: 0, stdout: '{}' })
      expect(r.ms).toBeLessThan(6000)
    },
    (HOOK_SESSION_START_MAX_TIME_S + 5) * 1000
  )

  it.each(['PreInvocation', 'PostInvocation', 'PostToolUse', 'Stop'])(
    '%s prints {} whatever the reply, and still posts',
    async (event) => {
      reply = { status: 200, body: antigravityInjectReply('x') }
      expect(await run(event, harnuEnv())).toMatchObject({ code: 0, stdout: '{}' })
      expect(seen.map((x) => x.url)).toEqual([`/agent/antigravity/${TOKEN}/${event}`])
    }
  )
})

// T545 E8 delta 1: the proof is an HMAC-SHA256 of the nonce with a key that is never sent.
;(POSIX ? describe : describe.skip)('the proof key', () => {
  const SHELLS = ['bash', ...(existsSync('/bin/bash') ? ['/bin/bash'] : [])]
  const ALLOW = '{"decision":"auto_approve"}'
  const which = (tool: string): string | null => {
    try {
      return execFileSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim()
    } catch {
      return null
    }
  }
  const HASH_TOOLS = ['openssl', 'sha256sum', 'shasum']
  const present = HASH_TOOLS.filter((t) => which(t) !== null)

  /**
   * A PATH with the script's tools and only the named hash tools. Every child logs its arguments and
   * its environment. `fake` replaces a tool's program with a shell line.
   */
  function toolPath(
    hashTools: string[],
    fake: Record<string, string> = {}
  ): { path: string; argv: () => string; envs: () => string } {
    const bin = mkdtempSync(join(dir, 'bin-'))
    const quoted = (p: string): string => `'${p.replace(/'/g, `'\\''`)}'`
    const argvLog = join(bin, 'argv.log')
    const envLog = join(bin, 'env.log')
    symlinkSync(which('bash')!, join(bin, 'bash'))
    for (const tool of ['cat', 'od', 'tr', 'sed', 'curl', ...hashTools]) {
      const shim = join(bin, tool)
      writeFileSync(
        shim,
        [
          '#!/bin/sh',
          `printf '%s\\n' "${tool} $*" >> ${quoted(argvLog)}`,
          `{ echo "== ${tool}"; /usr/bin/env; } >> ${quoted(envLog)}`,
          fake[tool] ?? `exec '${which(tool)}' "$@"`,
          ''
        ].join('\n')
      )
      chmodSync(shim, 0o755)
    }
    const read = (p: string): string => (existsSync(p) ? readFileSync(p, 'utf8') : '')
    return { path: bin, argv: () => read(argvLog), envs: () => read(envLog) }
  }

  describe.each(SHELLS)('under %s', (shell) => {
    it.each(present)('with only %s: the proven allow passes', async (tool) => {
      reply = { status: 200, body: ALLOW }
      const env = { ...harnu(endpoint(`${port} ${TOKEN}`)), PATH: toolPath([tool]).path }
      expect(await run('PreToolUse', env, FIXTURE, shell)).toMatchObject({ code: 0, stdout: ALLOW })
    })

    it.each(['00', '36', '5c', 'ff', 'a7'])(
      'a key of 0x%s bytes hashes as Node does',
      async (b) => {
        reply = { status: 200, body: ALLOW, key: b.repeat(32) }
        const env = harnu(endpoint(`${port} ${TOKEN}`, b.repeat(32)))
        expect(await run('PreToolUse', env, FIXTURE, shell)).toMatchObject({
          code: 0,
          stdout: ALLOW
        })
      }
    )
  })

  it('a proof made with another key: a gate denies', async () => {
    reply = { status: 200, body: ALLOW, key: 'ab'.repeat(32) }
    expectDeny(await run('PreToolUse', harnu(endpoint(`${port} ${TOKEN}`))))
  })

  it.each([
    ['no key file', null],
    ['an empty key file', ''],
    ['a short key', 'ab'.repeat(16)],
    ['a long key', 'ab'.repeat(40)],
    ['a key that is not hex', 'zz'.repeat(32)],
    ['a key with shell text', '$(touch pwned)']
  ])('%s: a gate denies and SessionStart prints {}, with no request', async (_n, key) => {
    reply = { status: 200, body: ALLOW }
    const env = harnu(endpoint(`${port} ${TOKEN}`, key))
    expectDeny(await run('PreToolUse', env))
    expect(await run('SessionStart', env)).toMatchObject({ code: 0, stdout: '{}' })
    // No request, so the bridge never gives up the environment doc to a script that cannot check.
    expect(seen).toEqual([])
  })

  it('an observation event needs no key: it is still sent', async () => {
    const env = harnu(endpoint(`${port} ${TOKEN}`, null))
    expect(await run('Stop', env)).toMatchObject({ code: 0, stdout: '{}' })
    expect(seen).toHaveLength(1)
  })

  it('no hash tool on the PATH: a gate denies and SessionStart prints {}, with no request', async () => {
    reply = { status: 200, body: ALLOW }
    const env = { ...harnu(endpoint(`${port} ${TOKEN}`)), PATH: toolPath([]).path }
    expectDeny(await run('PreToolUse', env))
    expect(await run('SessionStart', env)).toMatchObject({ code: 0, stdout: '{}' })
    expect(seen).toEqual([])
  })

  it('the key is in no argument, request or output, even with xtrace inherited', async () => {
    reply = { status: 200, body: ALLOW }
    const tools = toolPath(present)
    const env = {
      ...harnu(endpoint(`${port} ${TOKEN}`)),
      PATH: tools.path,
      SHELLOPTS: 'xtrace'
    }
    const r = await run('PreToolUse', env)
    expect(r).toMatchObject({ code: 0, stdout: ALLOW })
    expect(tools.argv()).toContain('curl ')
    const everywhere = [tools.argv(), r.stdout, r.stderr, JSON.stringify(seen)].join('\n')
    // Neither as hex nor as the escapes the script builds from it.
    for (const leak of [KEY, KEY.slice(0, 16), '\\x36\\x36', '\\x6a\\x6a'])
      expect(everywhere).not.toContain(leak)
  })

  // Delta 2: nothing the script works out from the key may reach a child's environment, whatever the
  // caller exported.
  const DERIVED = [
    'key',
    'ipad',
    'opad',
    'esc',
    'byte',
    'inner',
    'bytes',
    'expected',
    'digest',
    'resp',
    'hdrs'
  ]
  const escaped = (hex: string): string => hex.replace(/../g, '\\x$&')

  /** A gate and a session start with `extra` exported; returns what every child was handed. */
  async function childEnvs(
    shell: string,
    hashTools: string[],
    extra: Record<string, string>
  ): Promise<string> {
    const tools = toolPath(hashTools)
    const env = { ...harnu(endpoint(`${port} ${TOKEN}`)), PATH: tools.path, ...extra }
    reply = { status: 200, body: ALLOW }
    expect(await run('PreToolUse', env, FIXTURE, shell)).toMatchObject({ code: 0, stdout: ALLOW })
    const doc = antigravityInjectReply('the "doc"\n')
    reply = { status: 200, body: doc }
    expect(await run('SessionStart', env, FIXTURE, shell)).toMatchObject({ code: 0, stdout: doc })
    const envs = tools.envs()
    for (const child of ['od', 'tr', 'cat', 'sed', 'curl', hashTools[0]])
      expect(envs).toContain(`== ${child}\n`)
    return envs
  }

  function expectNoSecret(envs: string): void {
    const ipadKey = Buffer.alloc(64, 0x36)
    Buffer.from(KEY, 'hex').forEach((b, i) => (ipadKey[i] ^= b))
    expect(seen.length).toBe(2)
    const secrets = [KEY.slice(0, 16), '\\x36\\x36', '\\x6a\\x6a']
    for (const { nonce } of seen) {
      const inner = createHash('sha256').update(ipadKey).update(nonce!).digest('hex')
      secrets.push(inner, escaped(inner.slice(0, 8)), mac(KEY, nonce!))
    }
    for (const secret of secrets) expect(envs).not.toContain(secret)
    for (const name of DERIVED) expect(envs).not.toMatch(new RegExp(`^${name}=`, 'm'))
  }

  describe.each(SHELLS)('the environment of every child, under %s', (shell) => {
    it.each(DERIVED)('holds nothing of the key when the caller exports %s', async (name) => {
      expectNoSecret(await childEnvs(shell, present.slice(0, 1), { [name]: 'caller' }))
    })

    it.each(present)('holds nothing of the key with allexport inherited, with %s', async (tool) => {
      expectNoSecret(await childEnvs(shell, [tool], { SHELLOPTS: 'allexport' }))
    })

    // A variable added later must be covered too: export every name the script assigns.
    it('holds nothing of the key when every name the script assigns is exported', async () => {
      const names = new Set(
        [
          ...ANTIGRAVITY_HOOK_SCRIPT.matchAll(
            /(?:^|[;{(]|\bthen |\bdo |\)) *([a-z_]+)=|printf -v ([a-z_]+)|read -r ([a-z_]+)/gm
          )
        ].map((m) => m[1] ?? m[2] ?? m[3])
      )
      expect([...names]).toEqual(expect.arrayContaining(DERIVED))
      const extra = Object.fromEntries([...names].map((n) => [n, 'caller']))
      const tools = toolPath(present.slice(0, 1))
      const env = { ...extra, ...harnu(endpoint(`${port} ${TOKEN}`)), PATH: tools.path }
      reply = { status: 200, body: ALLOW }
      expect(await run('PreToolUse', env, FIXTURE, shell)).toMatchObject({ code: 0, stdout: ALLOW })
      const envs = tools.envs()
      for (const secret of [KEY.slice(0, 16), '\\x36\\x36', '\\x6a\\x6a', mac(KEY, seen[0].nonce!)])
        expect(envs).not.toContain(secret)
    })
  })

  describe.each(SHELLS)('stderr under %s', (shell) => {
    it.each(present)('is empty on a gate and a session start, with %s', async (tool) => {
      const env = { ...harnu(endpoint(`${port} ${TOKEN}`)), PATH: toolPath([tool]).path }
      reply = { status: 200, body: ALLOW }
      expect(await run('PreToolUse', env, FIXTURE, shell)).toMatchObject({
        stdout: ALLOW,
        stderr: ''
      })
      const doc = antigravityInjectReply('doc')
      reply = { status: 200, body: doc }
      expect(await run('SessionStart', env, FIXTURE, shell)).toMatchObject({
        stdout: doc,
        stderr: ''
      })
    })
  })

  // What a hash tool prints is checked before it is used.
  it.each([
    ['nothing', 'exit 0'],
    ['text', "echo 'no digest here'"],
    ['64 characters that are not hex', `echo ${'z'.repeat(64)}`],
    ['a short hex', 'echo abab']
  ])('a hash tool that prints %s: a gate denies, with no request', async (_n, line) => {
    reply = { status: 200, body: ALLOW }
    const tool = present[0]
    const tools = toolPath([tool], { [tool]: `cat >/dev/null; ${line}` })
    const env = { ...harnu(endpoint(`${port} ${TOKEN}`)), PATH: tools.path }
    expectDeny(await run('PreToolUse', env))
    expect(seen).toEqual([])
  })
})
