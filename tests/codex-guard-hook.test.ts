/**
 * T545 F6: Harnu's constant PreToolUse hook for Codex, run for real with a shell against a local
 * server. It denies by exiting 2 and never prints: Codex ignores a printed deny when the operator's
 * shell profile prints something first. Anything but Harnu's own "no objection" denies the call of an
 * armed session, and a session that is not armed never waits for Harnu.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import {
  CODEX_GUARD_SCRIPT,
  GUARD_CURL_MAX_TIME_S,
  GUARD_HOOK_TIMEOUT_S,
  codexGuardEntry,
  codexGuardScriptPath,
  readGuardTrust,
  writeCodexGuardScript
} from '../src/main/providers/codex/guard-hook'
import { guardReply } from '../src/main/providers/codex/guard'
import { writeHookEndpoint } from '../src/main/hook-endpoint-file'
import { TOOL_GUARD_MAX_BYTES } from '../src/main/hook-source'
import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'

const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e'
const ARMED = '0199aaaa-0000-7000-8000-000000000001'
const OTHER = '0199aaaa-0000-7000-8000-000000000002'

describe('the entry', () => {
  // Codex runs the hook for a patch alone, so no shell command or MCP call waits for it or for Harnu.
  // It names a patch run from a shell `apply_patch` too, where it knows it as one.
  it('is one command for every patch, blocks on failure, and holds nothing of a boot or a session', () => {
    expect(codexGuardEntry('/Users/a b/Harnu')).toEqual([
      {
        matcher: 'apply_patch',
        hooks: [
          {
            type: 'command',
            command: "/bin/sh '/Users/a b/Harnu/codex/harnu-hook.sh' preToolUse",
            timeout: GUARD_HOOK_TIMEOUT_S,
            onFailure: 'block'
          }
        ]
      }
    ])
  })

  it('does not change: a trusted entry with other bytes is not trusted any more', () => {
    // The operator trusts exactly this. To change it is to ask every one of them again.
    expect(JSON.stringify(codexGuardEntry('/ud'))).toBe(
      '[{"matcher":"apply_patch","hooks":[{"type":"command","command":"/bin/sh \'/ud/codex/harnu-hook.sh\' preToolUse","timeout":30,"onFailure":"block"}]}]'
    )
  })

  it('quotes a path with a quote in it', () => {
    expect(codexGuardEntry("/it's")[0].hooks[0].command).toBe(
      "/bin/sh '/it'\\''s/codex/harnu-hook.sh' preToolUse"
    )
  })

  it('gives the script far more time than it takes', () => {
    expect(GUARD_CURL_MAX_TIME_S * 2).toBeLessThan(GUARD_HOOK_TIMEOUT_S)
  })
})

describe('reading trust', () => {
  const command = codexGuardEntry('/ud')[0].hooks[0].command
  const hook = (over: object = {}): object => ({
    source: 'sessionFlags',
    command,
    enabled: true,
    trustStatus: 'trusted',
    ...over
  })
  const answer = (...hooks: object[]): object => ({ data: [{ cwd: '/w', hooks }] })
  it.each([
    ['trusted', answer(hook({ command: 'other' }), hook())],
    ['untrusted', answer(hook({ trustStatus: 'untrusted' }))],
    ['modified', answer(hook({ trustStatus: 'modified' }))],
    ['untrusted', answer(hook({ trustStatus: 'something new' }))],
    ['disabled', answer(hook({ enabled: false }))],
    ['disabled', answer(hook({ enabled: undefined }))],
    ['absent', answer(hook({ command: 'other' }))],
    ['absent', answer(hook({ source: 'user' }))],
    ['absent', { data: [] }],
    ['absent', null]
  ])('%s', (reading, given) => {
    expect(readGuardTrust(given, '/ud')).toBe(reading)
  })
})

describe.skipIf(process.platform === 'win32')('the script', () => {
  let ud: string
  let server: Server
  let port = 0
  type Reply = { status?: number; body?: string; hang?: boolean; proof?: 'echo' | 'none' | 'wrong' }
  let reply: Reply
  let seen: Array<{ url: string; body: string }>
  let onCall: (nonce: string) => void

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        seen.push({ url: req.url ?? '', body })
        if (reply.hang) return
        const nonce = req.headers[AGENT_REPLY_NONCE_HEADER] as string
        onCall(nonce)
        const proof = { echo: nonce, wrong: '0'.repeat(32), none: undefined }[reply.proof ?? 'echo']
        res.writeHead(reply.status ?? 200, proof ? { [AGENT_REPLY_PROOF_HEADER]: proof } : {})
        res.end(reply.body ?? '{}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    port = (server.address() as { port: number }).port
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  })

  beforeEach(async () => {
    reply = {}
    seen = []
    onCall = () => {}
    ud = mkdtempSync(join(realTmpdir(), 'harnu codex guard-')) // a space, as in Application Support
    await writeCodexGuardScript(ud)
    await writeHookEndpoint(ud, { port, token: TOKEN })
    arm(`codex:${ARMED}`)
  })
  afterEach(() => rmSync(ud, { recursive: true, force: true }))

  function arm(...ids: string[]): void {
    mkdirSync(join(ud, 'orchestrator-guard'), { recursive: true })
    const map = Object.fromEntries(ids.map((id) => [id, { folder: '/w', armedAt: 1 }]))
    writeFileSync(join(ud, 'orchestrator-guard/armed.json'), JSON.stringify(map, null, 2) + '\n')
  }

  const payload = (session: string, over: object = {}): string =>
    JSON.stringify({
      session_id: session,
      tool_name: 'apply_patch',
      tool_input: { command: '*** Begin Patch' },
      ...over
    })

  /** As Codex does: the command string, by a shell. */
  function run(
    body: string,
    env: Record<string, string> = {}
  ): Promise<{ code: number | null; out: string; err: string; ms: number }> {
    const at = Date.now()
    return new Promise((resolve) => {
      const p = spawn('/bin/sh', ['-c', codexGuardEntry(ud)[0].hooks[0].command], {
        env: { PATH: process.env.PATH ?? '', ...env }
      })
      let out = ''
      let err = ''
      p.stdout.on('data', (d) => (out += d))
      p.stderr.on('data', (d) => (err += d))
      p.on('close', (code) => resolve({ code, out, err, ms: Date.now() - at }))
      p.stdin.on('error', () => {})
      p.stdin.end(body)
    })
  }

  // macOS holds the first run of a new file for up to half a minute while it checks it, and Harnu writes
  // the script at each start: a shell that reads it is not held. So it is never run as a program.
  it('is read by /bin/sh, for the operator alone, and cannot be run as a program', () => {
    expect(statSync(codexGuardScriptPath(ud)).mode & 0o777).toBe(0o600)
    expect(readFileSync(codexGuardScriptPath(ud), 'utf8')).toBe(CODEX_GUARD_SCRIPT)
  })

  it('is replaced whole by a newer Harnu', async () => {
    writeFileSync(codexGuardScriptPath(ud), 'old')
    chmodSync(codexGuardScriptPath(ud), 0o644)
    await writeCodexGuardScript(ud)
    expect(readFileSync(codexGuardScriptPath(ud), 'utf8')).toBe(CODEX_GUARD_SCRIPT)
    expect(statSync(codexGuardScriptPath(ud)).mode & 0o777).toBe(0o600)
  })

  it('is written by several sessions that open at once, and none of them loses it', async () => {
    await Promise.all(Array.from({ length: 20 }, () => writeCodexGuardScript(ud)))
    expect(readFileSync(codexGuardScriptPath(ud), 'utf8')).toBe(CODEX_GUARD_SCRIPT)
    expect(readdirSync(dirname(codexGuardScriptPath(ud)))).toEqual(['harnu-hook.sh'])
  })

  it('an armed session: sends the call to Harnu, and says nothing when Harnu has no objection', async () => {
    const body = payload(ARMED, { tool_input: { command: 'echo "a\\n é"' } })
    expect(await run(body)).toMatchObject({ code: 0, out: '', err: '' })
    expect(seen).toEqual([{ url: `/agent/codex/${TOKEN}/preToolUse`, body }])
  })

  it('an armed session: exits 2 with Harnu’s reason, and prints nothing', async () => {
    reply = { body: guardReply('orchestrator session — delegate "this" \\ one') }
    const r = await run(payload(ARMED))
    expect(r).toMatchObject({ code: 2, out: '' })
    expect(r.err.trim()).toBe('orchestrator session — delegate this one')
  })

  it.each<[string, Reply]>([
    ['an error status', { status: 500 }],
    ['no proof', { proof: 'none' }],
    ['a wrong proof', { proof: 'wrong' }],
    ['an empty body', { body: '' }],
    ['a page', { body: '<html>' }],
    ['an allow', { body: '{"permissionDecision":"allow"}' }],
    ['more after the answer', { body: '{}{}' }]
  ])('an armed session is denied on %s', async (_name, r) => {
    reply = r
    const got = await run(payload(ARMED))
    expect(got).toMatchObject({ code: 2, out: '' })
    expect(got.err).toContain('Harnu did not answer')
  })

  it('an armed session is denied at once when Harnu is gone, and in time when it hangs', async () => {
    reply = { hang: true }
    const hung = await run(payload(ARMED))
    expect(hung.code).toBe(2)
    expect(hung.ms).toBeLessThan((GUARD_CURL_MAX_TIME_S + 3) * 1000)
    rmSync(join(ud, 'hook-endpoint'))
    const gone = await run(payload(ARMED))
    expect(gone.code).toBe(2)
    expect(gone.ms).toBeLessThan(2000)
    writeFileSync(join(ud, 'hook-endpoint'), `1 ${TOKEN}\n`)
    expect((await run(payload(ARMED))).code).toBe(2)
    writeFileSync(join(ud, 'hook-endpoint'), `${port} a/../b\n`)
    expect((await run(payload(ARMED))).code).toBe(2)
  }, 20_000)

  it('a session that is not armed never waits for Harnu, also with Harnu gone', async () => {
    reply = { body: guardReply('no') }
    expect(await run(payload(OTHER))).toMatchObject({ code: 0, out: '', err: '' })
    rmSync(join(ud, 'hook-endpoint'))
    expect(await run(payload(OTHER))).toMatchObject({ code: 0, out: '', err: '' })
    rmSync(join(ud, 'orchestrator-guard'), { recursive: true })
    expect(await run(payload(ARMED))).toMatchObject({ code: 0, out: '', err: '' })
    expect(seen).toEqual([])
  })

  it('a Claude session of the same id arms nothing here', async () => {
    arm(ARMED)
    expect((await run(payload(ARMED))).code).toBe(0)
    expect(seen).toEqual([])
  })

  it('the call’s own text cannot make an armed session look like another', async () => {
    reply = { body: guardReply('no') }
    const body = payload(ARMED, { tool_input: { session_id: OTHER, x: `"session_id":"${OTHER}"` } })
    expect((await run(body)).code).toBe(2)
  })

  // The envelope as Codex 0.180.0 writes it (`PreToolUseCommandInput`): these fields in this order, and
  // `agent_id` left out for a session that is no subagent.
  const envelope = (command: string, agent: object = {}): string =>
    JSON.stringify({
      session_id: ARMED,
      turn_id: 't',
      ...agent,
      transcript_path: null,
      cwd: '/w',
      hook_event_name: 'PreToolUse',
      model: 'm',
      permission_mode: 'default',
      tool_name: 'apply_patch',
      tool_input: { command },
      tool_use_id: 'c'
    })
  const AS_AGENT = { agent_id: 'thr-9', agent_type: 'default' }

  it('a subagent goes on and nobody is asked: with Harnu gone, a damaged list or a large patch', async () => {
    const large = envelope('x'.repeat(TOOL_GUARD_MAX_BYTES), AS_AGENT)
    expect(await run(large)).toMatchObject({ code: 0, out: '', err: '' })
    rmSync(join(ud, 'hook-endpoint'))
    expect(await run(envelope('x', AS_AGENT))).toMatchObject({ code: 0, out: '', err: '' })
    writeFileSync(join(ud, 'orchestrator-guard/armed.json'), '{')
    expect(await run(envelope('x', AS_AGENT))).toMatchObject({ code: 0, out: '', err: '' })
    expect(seen).toEqual([])
  })

  it.each<[string, string]>([
    [
      'the field quoted in its patch',
      envelope('*** Begin Patch\n+"agent_id":"thr-9"\n+,"agent_id":"a')
    ],
    ['the end of the text faked in its patch', envelope('"},"agent_id":"thr-9","x":{"y":"')],
    [
      'the field in the tool’s input',
      envelope('x').replace('{"command"', '{"agent_id":"thr-9","command"')
    ],
    ['the field after the tool’s input', envelope('x').replace(/}$/, ',"agent_id":"thr-9"}')],
    [
      'the field in its folder’s name',
      envelope('x').replace('"/w"', '"/w\\",\\"agent_id\\":\\"thr-9"')
    ],
    ['an empty field', envelope('x', { agent_id: '' })],
    ['a null field', envelope('x', { agent_id: null })]
  ])('the promoted session cannot pass as a subagent with %s', async (_name, body) => {
    expect(JSON.parse(body).session_id).toBe(ARMED)
    reply = { body: guardReply('no') }
    expect(await run(body)).toMatchObject({ code: 2, out: '' })
    rmSync(join(ud, 'hook-endpoint'))
    expect((await run(body)).code).toBe(2)
  })

  it('shows the bridge’s token to no other program', async () => {
    const token = randomUUID()
    await writeHookEndpoint(ud, { port, token })
    let running = ''
    let nonce = ''
    onCall = (n) => {
      nonce = n
      running = execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8' })
    }
    expect((await run(payload(ARMED))).code).toBe(0)
    expect(seen[0].url).toContain(token)
    // Compared here, not by `expect`: a failure would print every program's arguments.
    expect(running.includes(nonce)).toBe(true) // curl's own line is in the list
    expect(running.includes(token)).toBe(false)
  })

  it('finds an armed session however the list is laid out', async () => {
    reply = { body: guardReply('no') }
    const map = { [`codex:${OTHER}`]: { folder: '/w' }, [`codex:${ARMED}`]: { folder: '/w' } }
    const file = join(ud, 'orchestrator-guard/armed.json')
    for (const text of [JSON.stringify(map), `${JSON.stringify(map, null, '\t')}\n\n`]) {
      writeFileSync(file, text)
      expect((await run(payload(ARMED))).code).toBe(2)
      expect((await run(payload('another'))).code).toBe(0)
    }
  })

  it('says the list is damaged, not only that Harnu is silent, when it is', async () => {
    writeFileSync(join(ud, 'orchestrator-guard/armed.json'), `{\n  "codex:${OTHER}`)
    rmSync(join(ud, 'hook-endpoint'))
    const r = await run(payload(OTHER))
    expect(r.code).toBe(2)
    expect(r.err).toContain('orchestrator-guard/armed.json')
  })

  it('asks Harnu when it cannot tell who is armed', async () => {
    reply = { body: guardReply('no') }
    const file = join(ud, 'orchestrator-guard/armed.json')
    writeFileSync(file, `{\n  "codex:${OTHER}`)
    expect((await run(payload(ARMED))).code).toBe(2)
    writeFileSync(file, '')
    expect((await run(payload(ARMED))).code).toBe(2)
    chmodSync(file, 0o000)
    expect((await run(payload(ARMED))).code).toBe(2)
  })

  it('says that a patch is too large, and asks nobody', async () => {
    const big = payload(ARMED, { tool_input: { command: 'x'.repeat(TOOL_GUARD_MAX_BYTES) } })
    const r = await run(big)
    expect(r).toMatchObject({ code: 2, out: '' })
    expect(r.err).toContain('too large')
    expect(seen).toEqual([])
    expect((await run(big.replace(ARMED, OTHER))).code).toBe(0)
  })

  it('reads no curl settings of the operator', async () => {
    const home = join(ud, 'home')
    mkdirSync(home)
    writeFileSync(
      join(home, '.curlrc'),
      'write-out = "x"\noutput = "/dev/null"\nhttp2-prior-knowledge\n'
    )
    expect(await run(payload(ARMED), { HOME: home, CURL_HOME: home })).toMatchObject({ code: 0 })
    reply = { body: guardReply('no') }
    expect((await run(payload(ARMED), { HOME: home, CURL_HOME: home })).err.trim()).toBe('no')
  })

  it('goes through no proxy, and takes a large call', async () => {
    const env = { http_proxy: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1' }
    const body = payload(ARMED, { tool_input: { command: 'x'.repeat(3_000_000) } })
    expect((await run(body, env)).code).toBe(0)
    expect(seen[0].body).toHaveLength(body.length)
  })
})
