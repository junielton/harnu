/**
 * T545 E10 (plan E10-1): Harnu's Antigravity hook for Windows, `harnu-hook.ps1`, the twin of the bash
 * script (`tests/antigravity-hook-script.test.ts`, whose contract this mirrors).
 *
 * The static checks always run. The real runs need PowerShell (`pwsh`, or Windows PowerShell): they
 * are skipped where neither is on PATH (a stock macOS), and run on the CI runners, which ship `pwsh`
 * (ubuntu-latest) and both (windows-latest). Every shell found runs the whole set, because `agy`'s
 * hook command names Windows PowerShell 5.1, which is not `pwsh`.
 *
 * `agy` fails OPEN on any hook error, so a gate Harnu cannot answer prints an explicit `deny` and
 * exits 0, inside the group's own timeout.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { hostname } from 'node:os'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import {
  ANTIGRAVITY_HOOK_EVENTS,
  ANTIGRAVITY_HOOK_PS1,
  ANTIGRAVITY_HOOK_SCRIPT,
  HARNU_ANTIGRAVITY_ENDPOINT_ENV,
  HARNU_LAST_RESORT_DENY,
  HARNU_UNREACHABLE_DENY,
  HOOK_CURL_MAX_TIME_S,
  HOOK_GROUP_TIMEOUT_S,
  HOOK_OBSERVE_MAX_TIME_S,
  HOOK_SESSION_START_MAX_TIME_S,
  writeAntigravityHookScript
} from '../src/main/providers/antigravity/hook-script'
import { harnuHookGroup } from '../src/main/providers/antigravity/hook-file'
import { ANTIGRAVITY_ROW_ENV } from '../src/main/providers/antigravity/adapter'
import { antigravityInjectReply } from '../src/main/providers/antigravity/hook-events'
import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'

const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e'
const ROW = 'synthetic-9b2f1c3e-0000-4000-8000-000000000001'
/** As in the bash script's test: bytes 0x36, 0x5c (the HMAC pads), 0x00 and 0xff. */
const KEY = '36'.repeat(8) + '5c'.repeat(8) + '00ff'.repeat(8)
const FIXTURE = readFileSync(
  join(__dirname, 'fixtures/antigravity/1.5.30/hooks/baseline.PreToolUse.json'),
  'utf8'
)
const mac = (key: string, nonce: string): string =>
  createHmac('sha256', Buffer.from(key, 'hex')).update(nonce).digest('hex')

/** Every PowerShell this machine has. */
function findPowerShells(): string[] {
  return ['powershell', 'pwsh'].filter(
    (exe) =>
      spawnSync(
        exe,
        ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
        { encoding: 'utf8' }
      ).status === 0
  )
}
const SHELLS = findPowerShells()

/** The reply bodies a script holds as single-quoted literals: what it compares and prints. */
const replyLiterals = (script: string): string[] =>
  [
    ...new Set(
      [...script.matchAll(/'(\{\}|\{"(?:decision|injectSteps)"[^'\n]*)'/g)].map((m) => m[1])
    )
  ].sort()

const code = (): string =>
  ANTIGRAVITY_HOOK_PS1.split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .join('\n')

describe('the PowerShell twin, read as text', () => {
  it('never exits non-zero: agy would let the call run', () => {
    const exits = [...code().matchAll(/\bexit\b\s*([^\s}]*)/g)].map((m) => m[1])
    expect(exits.length).toBeGreaterThan(0)
    for (const status of exits) expect(status).toBe('0')
    expect(ANTIGRAVITY_HOOK_PS1).not.toContain('exit 1')
    expect(ANTIGRAVITY_HOOK_PS1).not.toContain('exit 2')
  })

  it('is plain ASCII: Windows PowerShell reads a file with no BOM as ANSI', () => {
    // eslint-disable-next-line no-control-regex
    expect(ANTIGRAVITY_HOOK_PS1).toMatch(/^[\x00-\x7f]*$/)
  })

  it('never writes the token or the proof key to an output stream', () => {
    for (const line of code().split('\n')) {
      if (/Write|Out|Error/.test(line)) expect(line).not.toMatch(/\$(token|key|keyBytes)\b/)
    }
  })

  it('keeps the key out of every cmdlet, pipeline, variable of the environment and process', () => {
    // Module logging records what a cmdlet or a pipeline is handed; a method call it does not.
    const lines = code()
      .split('\n')
      .filter((l) => /\$(key|keyBytes|keyLines)\b/.test(l))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      expect(line).not.toContain('|')
      expect(line).not.toMatch(/\b[A-Z][a-z]+-[A-Z][A-Za-z]+\b/)
      expect(line).not.toContain('$env:')
    }
    expect(code()).not.toMatch(/Start-Process|Invoke-Expression|\$env:\w+\s*=/)
  })

  it('starts no program at all, so none is looked up by a bare name', () => {
    const named = [...code().matchAll(/\b[A-Z][a-z]+-[A-Z][A-Za-z]+\b/g)].map((m) => m[0])
    // Its own three functions, and the one cmdlet of the last resort.
    expect([...new Set(named)].sort()).toEqual([
      'Stop-Hook',
      'Test-Name',
      'Write-Output',
      'Write-Reply'
    ])
    expect(code()).not.toMatch(/\.exe\b|Process\]::Start|(^|[;{(=|]\s*)&\s/m)
  })

  it('never goes through a proxy: HttpWebRequest with Proxy = null', () => {
    expect(code()).toContain('$req.Proxy = $null')
    expect(code()).not.toMatch(/Invoke-WebRequest|Invoke-RestMethod|WebClient/)
  })

  it('holds the same reply allow-list as the bash script', () => {
    const bash = replyLiterals(ANTIGRAVITY_HOOK_SCRIPT)
    expect(bash).toEqual(
      [
        '{}',
        '{"decision":"auto_approve"}',
        '{"decision":"force_ask"}',
        '{"decision":"deny","reason":"',
        '{"injectSteps":[{"systemMessage":{"systemMessage":"',
        HARNU_UNREACHABLE_DENY
      ].sort()
    )
    // PowerShell has one more, the short deny for when the script cannot work at all.
    expect(replyLiterals(ANTIGRAVITY_HOOK_PS1)).toEqual([...bash, HARNU_LAST_RESORT_DENY].sort())
    for (const tail of [`'"}'`, `'"}}]}'`]) {
      expect(ANTIGRAVITY_HOOK_SCRIPT).toContain(tail)
      expect(ANTIGRAVITY_HOOK_PS1).toContain(tail)
    }
  })

  /** The code with its strings gone, so that only the structure is left. */
  const skeleton = (): string =>
    code()
      .replace(/'(?:[^'\n]|'')*'/g, "''")
      .replace(/"(?:[^"`\n]|`.)*"/g, '""')

  // A parse error is a script that never runs, which agy reads as a failed hook: it lets the call
  // run. Only PowerShell can parse; this catches a lost or stray brace or parenthesis.
  it('opens and closes every brace and parenthesis in order', () => {
    const closes: Record<string, string> = { '}': '{', ')': '(', ']': '[' }
    const open: string[] = []
    for (const c of skeleton()) {
      if (c === '{' || c === '(' || c === '[') open.push(c)
      else if (c in closes) expect(open.pop()).toBe(closes[c])
    }
    expect(open).toEqual([])
  })

  // Delta 2: whatever throws, Constrained Language Mode included, something is still printed.
  it('has everything after param inside one try, whose last resort needs no .NET and exits 0', () => {
    const body = code()
      .split('\n')
      .filter((l) => l.trim() !== '')
    expect(body[0]).toBe("param([string]$HookEvent = '')")
    expect(body[1]).toBe('try {')
    const last = body.lastIndexOf('} catch {')
    // Nothing closes the outer try before its own catch.
    expect(body.slice(2, last).filter((l) => /^\S/.test(l))).toEqual([])
    const fallback = body.slice(last).join('\n')
    // Short enough that no console width can wrap it into two lines, which would not be JSON.
    expect(HARNU_LAST_RESORT_DENY.length).toBeLessThan(80)
    expect(JSON.parse(HARNU_LAST_RESORT_DENY)).toMatchObject({ decision: 'deny' })
    expect(fallback).toContain(`Write-Output '${HARNU_LAST_RESORT_DENY}'`)
    // Never `{}`: the self-check takes exactly that for healthy, and this is a script that did not work.
    expect(fallback).toContain("Write-Output '{ }'")
    expect(fallback).not.toContain("'{}'")
    // The cmdlet is reached on exactly one condition: nothing has been written yet.
    expect(fallback).toMatch(
      /if \(-not \$replied\) \{\s+\$ours = [^\n]*\s+if \(\$ours -and [^\n]*\{\s+Write-Output/
    )
    expect(fallback).toMatch(/\n {2}exit 0\n\}$/)
    // No type literal, so no .NET: Write-Reply and Stop-Hook are only tried, inside their own try.
    expect(fallback.replace(/'[^'\n]*'/g, "''")).not.toContain('[')
    // A reply once begun is never followed by another.
    expect(code()).toMatch(/\$script:replied = \$true\s+\$out\.Write\(/)
  })

  // "In an agy session Harnu did not start, it prints {}": also when the script cannot work, or the
  // operator's own sessions would have every call denied.
  it('denies, as a last resort, only in a session Harnu started', () => {
    const body = code()
    const fallback = body.slice(body.lastIndexOf('} catch {'))
    expect(fallback).toContain(
      `$ours = $env:${ANTIGRAVITY_ROW_ENV} -and $env:${HARNU_ANTIGRAVITY_ENDPOINT_ENV}`
    )
    expect(fallback).toMatch(/if \(\$ours -and @\([^\n]*-ccontains \$HookEvent\) \{/)
  })

  it('compares every reply, the proof and the event ordinally, and prints its own literal', () => {
    // -ceq and friends compare by culture: they skip U+200B, U+FEFF, U+00AD and NUL.
    expect(code()).not.toMatch(/-[ci]?(eq|ne) +['"$@(]/)
    expect(code().match(/-c(not)?contains/g)).toEqual(['-ccontains'])
    expect(code()).toContain(
      '[string]::Equals($proof, $expected, [System.StringComparison]::Ordinal)'
    )
    expect(code()).toContain('Write-Reply $answer')
    expect(code()).toContain('[string]::Equals($text, $answer, [System.StringComparison]::Ordinal)')
  })

  // Presence only: these say the two guards are there and come first, not that they work.
  it('checks the proof before it reads the body, and holds the body to the one deadline', () => {
    const at = (text: string): number => {
      const found = code().indexOf(text)
      expect(found, text).toBeGreaterThan(-1)
      return found
    }
    const proof = at('[string]::Equals($proof, $expected')
    expect(code().slice(proof, proof + 120)).toContain('{ Stop-Hook }')
    expect(proof).toBeLessThan(at('$resp.GetResponseStream()'))
    expect(at('if ($left -le 0) { Stop-Hook }')).toBeGreaterThan(at('while ($true) {'))
    at('if (-not $read.Wait($left)) { Stop-Hook }')
  })

  it('is run by the Windows CI job, where Windows PowerShell is', () => {
    const ci = readFileSync(join(__dirname, '../.github/workflows/ci.yml'), 'utf8')
    const step = ci.slice(ci.indexOf('- name: Agent-client tests on Windows'))
    expect(step.slice(0, step.indexOf('\n\n'))).toMatch(/^\s+tests\/antigravity-$/m)
    // Every case is named in the log: a fast real one (the healthy self-check) is otherwise not printed.
    expect(step.slice(0, step.indexOf('\n\n'))).toMatch(/^\s+--reporter=verbose$/m)
  })

  it.runIf(process.platform === 'win32')('finds Windows PowerShell on a Windows machine', () => {
    expect(SHELLS).toContain('powershell')
  })

  it('handles every declared event, with the bash limits and headers', () => {
    for (const event of ANTIGRAVITY_HOOK_EVENTS) expect(code()).toContain(`'${event}'`)
    expect(code()).toContain(`$max = ${HOOK_CURL_MAX_TIME_S}`)
    expect(code()).toContain(`$max = ${HOOK_SESSION_START_MAX_TIME_S}`)
    expect(code()).toContain(`$max = ${HOOK_OBSERVE_MAX_TIME_S}`)
    expect(code()).toContain(`'${AGENT_REPLY_NONCE_HEADER}'`)
    expect(code()).toContain(`'${AGENT_REPLY_PROOF_HEADER}'`)
    // The proof is the keyed hash, never the nonce sent back.
    expect(code()).toContain('HMACSHA256')
    expect(code()).not.toMatch(/\$proof\b[^\n]*\$nonce\b/)
  })
})

describe('writeAntigravityHookScript', () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-write-'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('writes the twin only on Windows, and returns both paths', async () => {
    const posix = await writeAntigravityHookScript(join(dir, 'posix'), 'darwin')
    expect(posix).toEqual({ sh: join(dir, 'posix', 'harnu-hook.sh'), ps1: null })
    expect(existsSync(join(dir, 'posix', 'harnu-hook.ps1'))).toBe(false)
    const win = await writeAntigravityHookScript(join(dir, 'win'), 'win32')
    expect(win).toEqual({
      sh: join(dir, 'win', 'harnu-hook.sh'),
      ps1: join(dir, 'win', 'harnu-hook.ps1')
    })
    expect(readFileSync(win.ps1!, 'utf8')).toBe(ANTIGRAVITY_HOOK_PS1)
    // Written again: a file already right is left alone.
    await writeAntigravityHookScript(join(dir, 'win'), 'win32')
    expect(readFileSync(win.ps1!, 'utf8')).toBe(ANTIGRAVITY_HOOK_PS1)
  })
})

type Proof = 'mac' | 'echo' | 'token' | 'none' | 'wrong'

describe.skipIf(SHELLS.length === 0)('the PowerShell hook, run for real', () => {
  let dir: string
  let script: string
  let server: Server
  let port = 0
  let reply: {
    status: number
    body: string
    hang?: boolean
    /** Send the headers and then the body a byte at a time, without ever ending it. */
    trickle?: boolean
    proof?: Proof
    key?: string
  } = { status: 200, body: '{}' }
  const seen: Array<{ url: string; body: Buffer; headers: string; nonce?: string }> = []
  const trickles: Array<ReturnType<typeof setInterval>> = []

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

  function answer(res: ServerResponse, nonce: string | undefined): void {
    const proof = nonce ? proofFor(nonce) : null
    res.writeHead(reply.status, {
      'content-type': 'application/json',
      ...(proof ? { [AGENT_REPLY_PROOF_HEADER]: proof } : {})
    })
    if (!reply.trickle) {
      res.end(reply.body)
      return
    }
    res.write(' ')
    trickles.push(setInterval(() => res.write(' '), 500))
  }

  beforeAll(async () => {
    // A space, an apostrophe and a letter outside ASCII, as a Windows user folder can have.
    dir = mkdtempSync(join(realTmpdir(), "harnu agy ps1 O'Neil Jos\u00e9-"))
    script = (await writeAntigravityHookScript(join(dir, 'script'), 'win32')).ps1!
    server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const nonce = req.headers[AGENT_REPLY_NONCE_HEADER] as string | undefined
        seen.push({
          url: req.url ?? '',
          body: Buffer.concat(chunks),
          headers: JSON.stringify(req.headers),
          nonce
        })
        if (reply.hang) return
        answer(res, nonce)
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    port = (server.address() as { port: number }).port
  })

  afterEach(() => {
    reply = { status: 200, body: '{}' }
    seen.length = 0
    for (const t of trickles.splice(0)) clearInterval(t)
    server.closeAllConnections()
  })

  afterAll(async () => {
    server?.closeAllConnections()
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
    rmSync(dir, { recursive: true, force: true })
  })

  interface Run {
    code: number | null
    stdout: string
    stderr: string
    ms: number
    stdinError: string | null
  }

  function collect(child: ReturnType<typeof spawn>, stdin: string | Buffer): Promise<Run> {
    return new Promise((resolve) => {
      const started = Date.now()
      let stdout = ''
      let stderr = ''
      let stdinError: string | null = null
      child.stdin!.on('error', (e: NodeJS.ErrnoException) => (stdinError = e.code ?? e.message))
      child.stdout!.setEncoding('utf8')
      child.stdout!.on('data', (c) => (stdout += c))
      child.stderr!.on('data', (c) => (stderr += c))
      child.on('close', (status) =>
        resolve({ code: status, stdout, stderr, ms: Date.now() - started, stdinError })
      )
      child.stdin!.end(stdin)
    })
  }

  let endpoints = 0
  /** An endpoint file with the proof key beside it, as the bridge writes them; `null` = no key. */
  function endpoint(content: string, key: string | null = KEY): string {
    const userData = mkdtempSync(join(dir, `user data ${endpoints++} `))
    const p = join(userData, 'hook-endpoint')
    writeFileSync(p, content)
    if (key !== null) writeFileSync(join(userData, 'hook-proof-key'), key, { mode: 0o600 })
    return p
  }

  const harnu = (endpointFile: string, row = ROW): Record<string, string> => ({
    [ANTIGRAVITY_ROW_ENV]: row,
    [HARNU_ANTIGRAVITY_ENDPOINT_ENV]: endpointFile
  })
  const live = (): Record<string, string> => harnu(endpoint(`${port} ${TOKEN}\n`))

  async function deadPort(): Promise<number> {
    const closed = createServer()
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r))
    const p = (closed.address() as { port: number }).port
    await new Promise<void>((r) => closed.close(() => r()))
    return p
  }

  function expectDeny(r: Run): void {
    expect(r.code).toBe(0)
    expect(r.stdout).toBe(HARNU_UNREACHABLE_DENY)
  }

  /** The variables of the test run, without any of Harnu's own. */
  const baseEnv = (): NodeJS.ProcessEnv => ({
    ...process.env,
    [ANTIGRAVITY_ROW_ENV]: '',
    [HARNU_ANTIGRAVITY_ENDPOINT_ENV]: ''
  })

  // With no PowerShell the cases still show, as skipped, rather than not at all.
  describe.each(SHELLS.length ? SHELLS : ['powershell'])('under %s', (shell) => {
    function run(
      event: string,
      env: Record<string, string>,
      stdin: string | Buffer = FIXTURE
    ): Promise<Run> {
      const args = ['-NoProfile', '-NonInteractive']
      if (process.platform === 'win32') args.push('-ExecutionPolicy', 'Bypass')
      return collect(
        spawn(shell, [...args, '-File', script, event], { env: { ...baseEnv(), ...env } }),
        stdin
      )
    }

    it('no Harnu variable: prints {} and makes no request', async () => {
      for (const env of [
        {},
        { [ANTIGRAVITY_ROW_ENV]: ROW },
        { [HARNU_ANTIGRAVITY_ENDPOINT_ENV]: '/nowhere' }
      ] as Array<Record<string, string>>) {
        expect(await run('PreToolUse', env)).toMatchObject({ code: 0, stdout: '{}', stderr: '' })
      }
      expect(seen).toEqual([])
    }, 60_000)

    it('an event that is not ours: prints {} and makes no request', async () => {
      expect(await run('../../x', live())).toMatchObject({ code: 0, stdout: '{}' })
      expect(seen).toEqual([])
    }, 30_000)

    it('a gate posts the wrapped event and prints the proven allow, nothing else', async () => {
      reply = { status: 200, body: '{"decision":"auto_approve"}' }
      const r = await run('PreToolUse', live())
      expect(r).toMatchObject({ code: 0, stdout: '{"decision":"auto_approve"}', stderr: '' })
      expect(seen).toHaveLength(1)
      expect(seen[0].url).toBe(`/agent/antigravity/${TOKEN}/PreToolUse`)
      expect(JSON.parse(seen[0].body.toString('utf8'))).toEqual({
        harnuRow: ROW,
        event: JSON.parse(FIXTURE)
      })
    }, 30_000)

    it('the event reaches the server as the same UTF-8 bytes', async () => {
      const event = Buffer.from('{"conversationId":"x","name":"na\u00efve.txt \u2713"}', 'utf8')
      await run('PreToolUse', live(), event)
      const expected = Buffer.concat([
        Buffer.from(`{"harnuRow":"${ROW}","event":`),
        event,
        Buffer.from('}')
      ])
      expect(seen[0].body.equals(expected)).toBe(true)
    }, 30_000)

    it('an empty stdin is posted as a null event', async () => {
      await run('Stop', live(), '')
      expect(JSON.parse(seen[0].body.toString('utf8'))).toEqual({ harnuRow: ROW, event: null })
    }, 30_000)

    it('reads all of a 1 MiB stdin before it exits, gate or not', async () => {
      const big = JSON.stringify({ conversationId: 'x', pad: 'a'.repeat(1 << 20) })
      for (const env of [{}, harnu('/nope')] as Array<Record<string, string>>) {
        const r = await run('PreToolUse', env, big)
        expect(r).toMatchObject({ code: 0, stdinError: null })
      }
    }, 60_000)

    it('a gate denies when the endpoint file is missing or malformed, with no request', async () => {
      expectDeny(await run('PreToolUse', harnu(join(dir, 'none'))))
      for (const bad of ['', 'abc def', `${port}`, `${port} to/ken`, `${port} $(touch x)`]) {
        expectDeny(await run('PreToolUse', harnu(endpoint(bad))))
      }
      expect(seen).toEqual([])
    }, 60_000)

    it('a row id outside [A-Za-z0-9-]: a gate denies, an observation prints {}', async () => {
      const ep = endpoint(`${port} ${TOKEN}`)
      for (const row of ['a"b', '$(touch pwned)', 'a b', '../x']) {
        expectDeny(await run('PreToolUse', harnu(ep, row)))
        expect(await run('Stop', harnu(ep, row))).toMatchObject({ code: 0, stdout: '{}' })
      }
      expect(seen).toEqual([])
    }, 90_000)

    it('a closed port: a gate denies inside the group timeout', async () => {
      const r = await run('PreToolUse', harnu(endpoint(`${await deadPort()} ${TOKEN}`)))
      expectDeny(r)
      expect(r.ms).toBeLessThan(12_000)
    }, 30_000)

    it.each([403, 404, 500])(
      'a %i: a gate denies, an observation event prints {}',
      async (status) => {
        reply = { status, body: '{"decision":"auto_approve"}' }
        expectDeny(await run('PreToolUse', live()))
        expect(await run('PostToolUse', live())).toMatchObject({ code: 0, stdout: '{}' })
      },
      60_000
    )

    it.each([
      ['{}', '{}'],
      ['{garbage}', '{garbage}'],
      ['an unrelated object', '{"status":"ok"}'],
      ['an HTML page', '<html><body>ok</body></html>']
    ])(
      'a stranger on the port answering %s with no proof: a gate denies',
      async (_what, body) => {
        reply = { status: 200, body, proof: 'none' }
        expectDeny(await run('PreToolUse', live()))
        expect(seen).toHaveLength(1)
      },
      30_000
    )

    it.each(['none', 'wrong', 'echo', 'token'] as const)(
      "a %s proof on Harnu's own allow: a gate denies",
      async (proof) => {
        reply = { status: 200, body: '{"decision":"auto_approve"}', proof }
        expectDeny(await run('PreToolUse', live()))
      },
      30_000
    )

    it('a proof made with another key: a gate denies', async () => {
      reply = { status: 200, body: '{"decision":"auto_approve"}', key: 'ab'.repeat(32) }
      expectDeny(await run('PreToolUse', live()))
    }, 30_000)

    it.each(['00', '36', '5c', 'ff', 'a7'])(
      'a key of 0x%s bytes hashes as Node does',
      async (b) => {
        reply = { status: 200, body: '{"decision":"auto_approve"}', key: b.repeat(32) }
        const env = harnu(endpoint(`${port} ${TOKEN}`, b.repeat(32)))
        expect(await run('PreToolUse', env)).toMatchObject({
          code: 0,
          stdout: '{"decision":"auto_approve"}'
        })
      },
      30_000
    )

    it.each([
      ['no key file', null],
      ['an empty key file', ''],
      ['a short key', 'ab'.repeat(16)],
      ['a long key', 'ab'.repeat(40)],
      ['a key that is not hex', 'zz'.repeat(32)],
      ['an upper-case key', 'AB'.repeat(32)],
      ['a key with shell text', '$(touch pwned)']
    ])(
      '%s: a gate denies and SessionStart prints {}, with no request',
      async (_n, key) => {
        reply = { status: 200, body: '{"decision":"auto_approve"}' }
        const env = harnu(endpoint(`${port} ${TOKEN}`, key))
        expectDeny(await run('PreToolUse', env))
        expect(await run('SessionStart', env)).toMatchObject({ code: 0, stdout: '{}' })
        expect(seen).toEqual([])
      },
      60_000
    )

    it('an observation event needs no key: it is still sent, with no nonce', async () => {
      const env = harnu(endpoint(`${port} ${TOKEN}`, null))
      expect(await run('Stop', env)).toMatchObject({ code: 0, stdout: '{}' })
      expect(seen).toHaveLength(1)
      expect(seen[0].nonce).toBeUndefined()
    }, 30_000)

    it('the key is in no request or output, and the token in no output', async () => {
      reply = { status: 200, body: '{"decision":"auto_approve"}' }
      const env = live()
      for (const event of ANTIGRAVITY_HOOK_EVENTS) {
        const r = await run(event, env)
        expect(r.code).toBe(0)
        expect(r.stdout + r.stderr).not.toContain(TOKEN)
        expect(r.stdout + r.stderr).not.toContain(KEY.slice(0, 16))
      }
      const sent = seen.map((x) => x.url + x.headers + x.body.toString('utf8')).join('\n')
      expect(sent).not.toContain(KEY.slice(0, 16))
    }, 90_000)

    it('every gate request carries a fresh 32-hex nonce, and no Expect header', async () => {
      await run('PreToolUse', live())
      await run('PreToolUse', live())
      expect(seen.map((x) => x.nonce)).toEqual([
        expect.stringMatching(/^[0-9a-f]{32}$/),
        expect.stringMatching(/^[0-9a-f]{32}$/)
      ])
      expect(seen[0].nonce).not.toBe(seen[1].nonce)
      for (const x of seen) expect(x.headers).not.toContain('"expect"')
    }, 30_000)

    it.each([
      ['an empty body', ''],
      ['a body of only whitespace', ' \n'],
      ['{garbage}', '{garbage}'],
      ['an unknown decision', '{"decision":"bogus"}'],
      ['another spelling of the allow', '{"decision":"AUTO_APPROVE"}'],
      ['a decision Harnu never writes', '{"decision":"allow"}'],
      ['force_ask with a reason', '{"decision":"force_ask","reason":"x"}'],
      ['an unrelated object', '{"status":"ok"}'],
      ['a JSON array', '["deny"]'],
      ['truncated JSON', '{"decision":"deny"'],
      ['a second object', '{"decision":"deny","reason":"x"}{"decision":"auto_approve"}'],
      ['a second key', '{"decision":"deny","reason":"x","extra":"y"}'],
      ['an unescaped quote', '{"decision":"deny","reason":"a"b"}'],
      ["SessionStart's reply", antigravityInjectReply('x')]
    ])(
      'a proven 200 with %s: a gate denies',
      async (_what, body) => {
        reply = { status: 200, body }
        expectDeny(await run('PreToolUse', live()))
      },
      30_000
    )

    it("Harnu's gate answers pass through with their proof, whitespace trimmed", async () => {
      for (const body of [
        '{}',
        '{"decision":"auto_approve"}',
        '{"decision":"force_ask"}',
        '{"decision":"deny","reason":"Denied in Harnu"}',
        ' {"decision":"auto_approve"}\n',
        ...['a "quoted" } reason', 'back\\slash and \\"', '"}{"x":"y', '', 'Jos\u00e9 \u2713'].map(
          (reason) => JSON.stringify({ decision: 'deny', reason })
        )
      ]) {
        reply = { status: 200, body }
        expect(await run('PreToolUse', live())).toMatchObject({ code: 0, stdout: body.trim() })
      }
    }, 90_000)

    it.each([
      ['160 000 characters of quotes and backslashes', 'a "b" \\ c\n'.repeat(16_000)],
      ["Harnu's real environment doc", readFileSync('docs/harnu-features.md', 'utf8')],
      ['letters outside ASCII', 'Jos\u00e9 \u2713 \u65e5\u672c\n'.repeat(2_000)],
      ['nothing', '']
    ])(
      'SessionStart prints exactly the proven reply for %s',
      async (_n, doc) => {
        const body = antigravityInjectReply(doc)
        reply = { status: 200, body }
        const r = await run('SessionStart', live())
        expect(r).toMatchObject({ code: 0, stderr: '' })
        expect(r.stdout === body).toBe(true)
        expect(r.ms).toBeLessThan(HOOK_GROUP_TIMEOUT_S * 1000)
      },
      30_000
    )

    it.each(['none', 'wrong', 'echo', 'token'] as const)(
      'SessionStart with a %s proof: {}',
      async (proof) => {
        reply = { status: 200, body: antigravityInjectReply('the doc'), proof }
        expect(await run('SessionStart', live())).toMatchObject({ code: 0, stdout: '{}' })
        expect(seen).toHaveLength(1)
      },
      30_000
    )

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
      ['another step kind', '{"injectSteps":[{"userMessage":"y"}]}'],
      ["a gate's answer", '{"decision":"auto_approve"}'],
      ['an empty body', ''],
      ['an HTML page', '<html><body>ok</body></html>']
    ])(
      'SessionStart with a proven %s: {}',
      async (_what, body) => {
        reply = { status: 200, body }
        expect(await run('SessionStart', live())).toMatchObject({ code: 0, stdout: '{}' })
      },
      30_000
    )

    it('SessionStart on a closed port, a missing endpoint file or a 500: {}', async () => {
      for (const ep of [endpoint(`${await deadPort()} ${TOKEN}`), join(dir, 'none')]) {
        expect(await run('SessionStart', harnu(ep))).toMatchObject({ code: 0, stdout: '{}' })
      }
      reply = { status: 500, body: antigravityInjectReply('x') }
      expect(await run('SessionStart', live())).toMatchObject({ code: 0, stdout: '{}' })
    }, 60_000)

    it.each(['PreInvocation', 'PostInvocation', 'PostToolUse', 'Stop'])(
      '%s prints {} whatever the reply, and still posts',
      async (event) => {
        reply = { status: 200, body: antigravityInjectReply('x') }
        expect(await run(event, live())).toMatchObject({ code: 0, stdout: '{}' })
        expect(seen.map((x) => x.url)).toEqual([`/agent/antigravity/${TOKEN}/${event}`])
      },
      30_000
    )

    it.each([
      ['never answers', { hang: true }],
      ['sends its body a byte at a time', { trickle: true }]
    ])(
      'a server that %s: a gate denies inside the group timeout',
      async (_what, how) => {
        reply = { status: 200, body: '', ...how }
        const r = await run('PreToolUse', live())
        expectDeny(r)
        expect(r.ms).toBeLessThan(12_000)
      },
      30_000
    )

    it('a server that never answers: an observation event gives up sooner', async () => {
      reply = { status: 200, body: '', hang: true }
      const r = await run('Stop', live())
      expect(r).toMatchObject({ code: 0, stdout: '{}' })
      expect(r.ms).toBeLessThan(8_000)
    }, 30_000)

    it('a configured proxy never sees a request: the token stays on loopback', async () => {
      const proxied: string[] = []
      const proxy = createServer((req, res) => {
        proxied.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)}`)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"decision":"auto_approve"}')
      })
      await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
      const at = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`
      try {
        const env = { ...live(), http_proxy: at, HTTP_PROXY: at, ALL_PROXY: at, all_proxy: at }
        reply = { status: 200, body: '{"decision":"auto_approve"}' }
        expect(await run('PreToolUse', env)).toMatchObject({
          code: 0,
          stdout: '{"decision":"auto_approve"}'
        })
        await run('PostToolUse', env)
        expect(proxied).toEqual([])
        expect(seen).toHaveLength(2)
      } finally {
        proxy.closeAllConnections()
        await new Promise<void>((r) => proxy.close(() => r()))
      }
    }, 60_000)

    // Delta 2: a culture comparison skips these; a JSON reader does not.
    const BODIES = [
      '{}',
      '{"decision":"auto_approve"}',
      '{"decision":"force_ask"}',
      '{"decision":"deny","reason":"x"}'
    ]
    it.each(['\u200b', '\ufeff', '\u00ad', '\0'])(
      'a gate denies an allowed body with %j around or inside it',
      async (mark) => {
        for (const body of BODIES) {
          for (const bad of [mark + body, body + mark, `{${mark}${body.slice(1)}`]) {
            reply = { status: 200, body: bad }
            expectDeny(await run('PreToolUse', live()))
          }
        }
      },
      120_000
    )

    // Inside a JSON string these are data, but a raw NUL or other control character is not JSON.
    it('a deny keeps a zero-width reason and refuses a raw control character in it', async () => {
      const fine = '{"decision":"deny","reason":"a\u200bb"}'
      reply = { status: 200, body: fine }
      expect(await run('PreToolUse', live())).toMatchObject({ code: 0, stdout: fine })
      for (const c of ['\0', '\n', '\t']) {
        reply = { status: 200, body: `{"decision":"deny","reason":"a${c}b"}` }
        expectDeny(await run('PreToolUse', live()))
      }
    }, 60_000)

    // AppLocker or App Control put a script in Constrained Language Mode, where the .NET calls throw.
    it.runIf(process.platform === 'win32')(
      'in Constrained Language Mode it still prints a deny for a gate, {} otherwise, and exits 0',
      async () => {
        const constrained = (event: string, harnuEnv = live()): Promise<Run> =>
          collect(
            spawn(
              shell,
              [
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy',
                'Bypass',
                '-Command',
                `$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'; & $env:HOOK_UNDER_TEST ${event}; exit $LASTEXITCODE`
              ],
              { env: { ...baseEnv(), ...harnuEnv, HOOK_UNDER_TEST: script } }
            ),
            FIXTURE
          )
        const gate = await constrained('PreToolUse')
        expect({ code: gate.code, stdout: gate.stdout.trim() }).toEqual({
          code: 0,
          stdout: HARNU_LAST_RESORT_DENY
        })
        const other = await constrained('PostToolUse')
        expect({ code: other.code, stdout: other.stdout.trim() }).toEqual({
          code: 0,
          stdout: '{ }'
        })
        // A session Harnu did not start is not denied. `{ }` is what tells Harnu's self-check, which
        // runs the same way, that the script did not really work.
        const theirs = await constrained('PreToolUse', {})
        expect({ code: theirs.code, stdout: theirs.stdout.trim() }).toEqual({
          code: 0,
          stdout: '{ }'
        })
        expect(seen).toEqual([])
      },
      60_000
    )

    // The command agy runs, through cmd.exe as written (vendor changelog 1.5.8): a path with a
    // space, an apostrophe and a letter outside ASCII still reaches the script.
    it.runIf(process.platform === 'win32' && shell === 'powershell')(
      "runs as Harnu's group writes it, through cmd.exe",
      async () => {
        reply = { status: 200, body: '{"decision":"auto_approve"}' }
        const group = harnuHookGroup(join(dir, 'script', 'harnu-hook.sh'), 'win32') as Record<
          string,
          Array<{ hooks: Array<{ command: string }> }>
        >
        const command = group.PreToolUse[0].hooks[0].command
        const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
          env: { ...baseEnv(), ...live() },
          windowsVerbatimArguments: true
        })
        expect(await collect(child, FIXTURE)).toMatchObject({
          code: 0,
          stdout: '{"decision":"auto_approve"}'
        })
      },
      30_000
    )

    // Delta 1: `cmd.exe` looks in the current folder before PATH. A project's own `powershell.cmd` or
    // `powershell.exe` must not be what answers, should `agy` start a hook in the workspace.
    it.runIf(process.platform === 'win32' && shell === 'powershell')(
      'runs Windows PowerShell from a folder that holds a powershell of its own',
      async () => {
        const planted = mkdtempSync(join(dir, 'planted '))
        const ran = join(planted, 'decoy-ran.txt')
        // %~dp0 is the .cmd's own folder, so no path is written through the console's code page.
        writeFileSync(
          join(planted, 'powershell.cmd'),
          '@echo ran> "%~dp0decoy-ran.txt"\r\n@echo {"decision":"allow"}\r\n'
        )
        const env = { ...baseEnv(), ...live() }
        delete env.NoDefaultCurrentDirectoryInExePath
        const inPlanted = (command: string, stdin: string): Promise<Run> =>
          collect(
            spawn('cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
              cwd: planted,
              env,
              windowsVerbatimArguments: true
            }),
            stdin
          )
        const group = harnuHookGroup(join(dir, 'script', 'harnu-hook.sh'), 'win32') as Record<
          string,
          Array<{ hooks: Array<{ command: string }> }>
        >
        const command = group.PreToolUse[0].hooks[0].command
        reply = { status: 200, body: '{"decision":"auto_approve"}' }
        const answered = { code: 0, stdout: '{"decision":"auto_approve"}' }

        // The control: a bare name does find the planted file, so the folder is a real trap.
        await inPlanted('powershell', '')
        expect(existsSync(ran)).toBe(true)
        rmSync(ran)
        expect(await inPlanted(command, FIXTURE)).toMatchObject(answered)
        expect(existsSync(ran)).toBe(false)

        // An .exe is found before a .cmd. hostname.exe stands in: it needs no language file of its own
        // name, and it prints this machine's name, which PowerShell reading nothing does not.
        copyFileSync(
          join(process.env.SystemRoot!, 'System32', 'HOSTNAME.EXE'),
          join(planted, 'powershell.exe')
        )
        expect((await inPlanted('powershell', '')).stdout.trim().toLowerCase()).toBe(
          hostname().toLowerCase()
        )
        expect(await inPlanted(command, FIXTURE)).toMatchObject(answered)
        expect(existsSync(ran)).toBe(false)
      },
      60_000
    )
  })
})
