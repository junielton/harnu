/**
 * T545 D8 (plan D-9, Review Focus 5): Harnu's Copilot hook for Windows, `harnu-hook.ps1`, the twin of
 * the bash script. The static checks always run. The real runs need PowerShell (`pwsh`, or Windows
 * PowerShell): they are skipped where neither is on PATH (a stock macOS), and run on the CI runners,
 * which ship `pwsh` (ubuntu-latest) and both (windows-latest). A gate fails closed: when Harnu cannot
 * answer, the script exits 2 (Copilot denies the call) well inside the hook's own timeout, and the
 * token never reaches stdout or stderr.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import {
  COPILOT_HOOK_EVENTS,
  COPILOT_HOOK_PS1,
  HOOK_CURL_MAX_TIME_S,
  copilotPluginFiles,
  writeCopilotPlugin
} from '../src/main/providers/copilot/hook-plugin'
import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'
import { serializeCopilotDecision } from '../src/main/providers/copilot/hook-events'
import type { HookDecision } from '../src/main/hook-source'

const TOKEN = '0f8fad5b-d9cb-469f-a165-70867728950e'

/** The PowerShell this machine has, or null. */
function findPowerShell(): string | null {
  for (const exe of ['pwsh', 'powershell']) {
    const r = spawnSync(
      exe,
      ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
      {
        encoding: 'utf8'
      }
    )
    if (r.status === 0) return exe
  }
  return null
}
const SHELL = findPowerShell()

describe('the plugin declares the PowerShell hook', () => {
  it('gives every declared event a powershell command beside the bash one', () => {
    const files = copilotPluginFiles('/data/plugin')
    const hooks = JSON.parse(files['hooks/hooks.json'].content).hooks as Record<
      string,
      Array<{ bash: string; powershell: string; timeoutSec: number }>
    >
    expect(Object.keys(hooks).sort()).toEqual([...COPILOT_HOOK_EVENTS].sort())
    for (const event of COPILOT_HOOK_EVENTS) {
      const [entry] = hooks[event]
      expect(entry.bash).toContain(`harnu-hook.sh' ${event}`)
      expect(entry.powershell).toBe(
        `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '${join('/data/plugin', 'harnu-hook.ps1')}' ${event}`
      )
    }
    expect(files['harnu-hook.ps1'].content).toBe(COPILOT_HOOK_PS1)
  })

  it('quotes a path with a space, a quote and a dollar sign as one literal', () => {
    const files = copilotPluginFiles("/Users/José O'Neil/$data/plugin")
    const entry = JSON.parse(files['hooks/hooks.json'].content).hooks.preToolUse[0]
    const path = join("/Users/José O'Neil/$data/plugin", 'harnu-hook.ps1').replace(/'/g, "''")
    expect(entry.powershell).toContain(`-File '${path}' preToolUse`)
  })

  // BUG-12: these hold on every machine, PowerShell or not, so a stock macOS still guards the twin.
  it('never goes through a proxy: HttpWebRequest with Proxy = null, never Invoke-WebRequest', () => {
    expect(COPILOT_HOOK_PS1).toContain('$req.Proxy = $null')
    const code = COPILOT_HOOK_PS1.split('\n').filter((l) => !l.trimStart().startsWith('#'))
    expect(code.join('\n')).not.toMatch(/Invoke-WebRequest|Invoke-RestMethod|WebClient/)
  })

  it("a gate sends a nonce and trusts only the bridge's proof and Harnu's shapes", () => {
    expect(COPILOT_HOOK_PS1).toContain(`$req.Headers.Add('${AGENT_REPLY_NONCE_HEADER}', $nonce)`)
    expect(COPILOT_HOOK_PS1).toContain(`$proof = $resp.Headers['${AGENT_REPLY_PROOF_HEADER}']`)
    expect(COPILOT_HOOK_PS1).toContain('if ($proof -cne $nonce) { Stop-Hook }')
    expect(COPILOT_HOOK_PS1).toContain('if (-not $known) { Stop-Hook }')
  })

  it("the ps1's shape patterns accept every reply Harnu writes and nothing else", () => {
    // The same .NET-compatible patterns, read out of the script and run here.
    const str = /\$str = '([^']*)'/.exec(COPILOT_HOOK_PS1)![1]
    const shapes = (event: string): RegExp[] => {
      const lines = COPILOT_HOOK_PS1.split('\n')
      const at = lines.findIndex((l) => l.startsWith("if ($HookEvent -ceq 'preToolUse')"))
      const pick = (from: number): string[] =>
        lines
          .slice(from, from + 3)
          .filter((l) => l.includes('$shapes +='))
          .map((l) =>
            l
              .replace(/^\s*\$shapes \+= /, '')
              .split(' + ')
              .map((part) => (part === '$str' ? str : part.replace(/^'|'$/g, '')))
              .join('')
          )
      const own = event === 'preToolUse' ? pick(at + 1) : pick(at + 3)
      return ['^\\{\\}\\z', ...own].map((p) => new RegExp(p.replace(/\\z$/, '$')))
    }
    const decisions: Array<HookDecision | null> = [
      null,
      { permissionDecision: 'allow' },
      { permissionDecision: 'allow', reason: 'ok' },
      { permissionDecision: 'deny' },
      { permissionDecision: 'deny', reason: 'a "quoted" } back\\slash \n José ✓ \u2028' }
    ]
    for (const [event, gate] of [
      ['preToolUse', 'PreToolUse'],
      ['permissionRequest', 'PermissionRequest']
    ] as const) {
      const known = (t: string): boolean => shapes(event).some((r) => r.test(t))
      for (const d of decisions) expect(known(serializeCopilotDecision(gate, d))).toBe(true)
      for (const bad of [
        '',
        '{garbage}',
        '<html></html>',
        '{"status":"ok"}',
        '{"behavior":"allow"}{"behavior":"deny","message":"x"}',
        '{"permissionDecision":"deny","permissionDecisionReason":"a"b"}',
        '{"behavior":"deny","message":"a\nb"}',
        '{"behavior":"deny"}'
      ])
        expect(known(bad)).toBe(false)
      const other = gate === 'PreToolUse' ? 'PermissionRequest' : 'PreToolUse'
      expect(known(serializeCopilotDecision(other, { permissionDecision: 'allow' }))).toBe(false)
    }
  })

  it('never writes the token to an output stream', () => {
    for (const line of COPILOT_HOOK_PS1.split('\n')) {
      if (/Write|Out|Error/.test(line)) expect(line).not.toMatch(/\$token/)
    }
  })
})

describe.skipIf(SHELL === null)('the PowerShell hook, run for real', () => {
  let dir: string
  let script: string
  let server: Server
  let port = 0
  let reply: {
    status: number
    body: string
    hang?: boolean
    proof?: 'echo' | 'none' | 'wrong'
  } = { status: 200, body: '{}' }
  const seen: Array<{ url: string; body: Buffer; nonce?: string }> = []

  beforeAll(async () => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu copilot ps1-'))
    const plugin = join(dir, 'plugin')
    await writeCopilotPlugin(plugin)
    script = join(plugin, 'harnu-hook.ps1')
    server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const nonce = req.headers[AGENT_REPLY_NONCE_HEADER] as string | undefined
        seen.push({ url: req.url ?? '', body: Buffer.concat(chunks), nonce })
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
    server?.closeAllConnections()
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
    rmSync(dir, { recursive: true, force: true })
  })

  afterEach(() => {
    reply = { status: 200, body: '{}' }
    seen.length = 0
  })

  function endpoint(content: string): string {
    const p = join(dir, `endpoint-${Math.random()}`)
    writeFileSync(p, content)
    return p
  }

  function run(
    event: string,
    env: Record<string, string>,
    stdin: string | Buffer = '{"sessionId":"x"}'
  ): Promise<{
    code: number | null
    stdout: string
    stderr: string
    ms: number
    stdinError: string | null
  }> {
    return new Promise((resolve) => {
      const started = Date.now()
      const args = ['-NoProfile', '-NonInteractive']
      if (process.platform === 'win32') args.push('-ExecutionPolicy', 'Bypass')
      const child = spawn(SHELL as string, [...args, '-File', script, event], {
        env: { ...process.env, HARNU_COPILOT_ENDPOINT: '', ...env }
      })
      let stdout = ''
      let stderr = ''
      let stdinError: string | null = null
      child.stdin.on('error', (e: NodeJS.ErrnoException) => (stdinError = e.code ?? e.message))
      child.stdout.on('data', (c) => (stdout += c))
      child.stderr.on('data', (c) => (stderr += c))
      child.on('close', (code) =>
        resolve({ code, stdout, stderr, ms: Date.now() - started, stdinError })
      )
      child.stdin.end(stdin)
    })
  }

  const live = (): Record<string, string> => ({
    HARNU_COPILOT_ENDPOINT: endpoint(`${port} ${TOKEN}\n`)
  })

  it('a gate forwards the event bytes unchanged and prints the reply', async () => {
    reply = {
      status: 200,
      body: '{"permissionDecision":"deny","permissionDecisionReason":"Denied in Harnu"}'
    }
    const body = Buffer.from('{"sessionId":"x","toolArgs":"José ✓ \\"quoted\\""}', 'utf8')
    const r = await run('preToolUse', live(), body)
    expect(r.code).toBe(0)
    expect(r.stdout).toBe(reply.body)
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe(`/agent/copilot/${TOKEN}/preToolUse`)
    expect(seen[0].body.equals(body)).toBe(true)
  }, 30_000)

  it('no endpoint variable: exits 0, prints nothing, asks nothing', async () => {
    const r = await run('preToolUse', {})
    expect(r).toMatchObject({ code: 0, stdout: '' })
    expect(seen).toEqual([])
  }, 30_000)

  it('an unknown event: exits 0 and asks nothing', async () => {
    const r = await run('notAnEvent', live())
    expect(r).toMatchObject({ code: 0, stdout: '' })
    expect(seen).toEqual([])
  }, 30_000)

  it('reads all of a 1 MiB stdin before it exits', async () => {
    const big = JSON.stringify({ sessionId: 'x', toolArgs: 'a'.repeat(1 << 20) })
    const r = await run('notAnEvent', live(), big)
    expect(r.stdinError).toBeNull()
  }, 30_000)

  const failures: Array<[string, () => Record<string, string>, () => void]> = [
    [
      'an endpoint file that does not exist',
      () => ({ HARNU_COPILOT_ENDPOINT: join(dir, 'none') }),
      () => {}
    ],
    ['a malformed endpoint line', () => ({ HARNU_COPILOT_ENDPOINT: endpoint('x y') }), () => {}],
    [
      'a token with a character outside [A-Za-z0-9-]',
      () => ({ HARNU_COPILOT_ENDPOINT: endpoint(`${port} a/b`) }),
      () => {}
    ],
    ['a closed port', () => ({ HARNU_COPILOT_ENDPOINT: endpoint(`1 ${TOKEN}`) }), () => {}],
    ['a 403', live, () => (reply = { status: 403, body: '' })],
    ['a bridge that never answers', live, () => (reply = { status: 200, body: '{}', hang: true })]
  ]

  it.each(failures)(
    'a gate with %s exits 2 inside the hook timeout and never shows the token',
    async (_n, env, setup) => {
      setup()
      const r = await run('permissionRequest', env())
      expect(r.code).toBe(2)
      expect(r.ms).toBeLessThan((HOOK_CURL_MAX_TIME_S + 8) * 1000)
      expect(r.stderr).toContain('Harnu could not answer this approval')
      expect(r.stdout + r.stderr).not.toContain(TOKEN)
    },
    40_000
  )

  // BUG-12: a stranger's 200 on a reused port, or a proven body that is not Harnu's, denies.
  const STRANGE: Array<[string, string, 'none' | 'echo' | 'wrong']> = [
    ['{} with no proof', '{}', 'none'],
    ['{garbage} with no proof', '{garbage}', 'none'],
    ['HTML with no proof', '<html><body>ok</body></html>', 'none'],
    ['an empty body with no proof', '', 'none'],
    ["Harnu's allow with a wrong proof", '{"behavior":"allow"}', 'wrong'],
    ['a proven {garbage}', '{garbage}', 'echo'],
    ['a proven HTML page', '<html></html>', 'echo'],
    ['a proven empty body', '', 'echo'],
    ['a proven second object', '{"behavior":"allow"}{"behavior":"deny","message":"x"}', 'echo']
  ]

  it.each(STRANGE)(
    'permissionRequest answered with %s: exits 2',
    async (_what, body, proof) => {
      reply = { status: 200, body, proof }
      const r = await run('permissionRequest', live())
      expect(r).toMatchObject({ code: 2, stdout: '' })
      expect(seen[0].nonce).toMatch(/^[0-9a-f]{32}$/)
    },
    30_000
  )

  it('every reply Harnu writes passes unchanged with its proof', async () => {
    for (const [event, gate] of [
      ['preToolUse', 'PreToolUse'],
      ['permissionRequest', 'PermissionRequest']
    ] as const) {
      for (const d of [
        null,
        { permissionDecision: 'allow' as const },
        { permissionDecision: 'deny' as const, reason: 'a "quoted" } José ✓' }
      ]) {
        const body = serializeCopilotDecision(gate, d)
        reply = { status: 200, body: ` ${body}\n` }
        expect(await run(event, live())).toMatchObject({ code: 0, stdout: body })
      }
    }
  }, 60_000)

  it('a configured proxy never sees a request: the token stays on loopback', async () => {
    const proxied: string[] = []
    const proxy = createServer((req, res) => {
      proxied.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"behavior":"allow"}')
    })
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
    const at = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`
    try {
      const env = { ...live(), http_proxy: at, HTTP_PROXY: at, ALL_PROXY: at, all_proxy: at }
      reply = { status: 200, body: '{"behavior":"allow"}' }
      expect(await run('permissionRequest', env)).toMatchObject({
        code: 0,
        stdout: '{"behavior":"allow"}'
      })
      await run('agentStop', env)
      expect(proxied.join('\n')).not.toContain(TOKEN)
      expect(proxied).toEqual([])
      expect(seen).toHaveLength(2)
    } finally {
      proxy.closeAllConnections()
      await new Promise<void>((r) => proxy.close(() => r()))
    }
  }, 60_000)

  it('an observation event with Harnu gone exits 0 and prints nothing', async () => {
    const r = await run('agentStop', { HARNU_COPILOT_ENDPOINT: endpoint(`1 ${TOKEN}`) })
    expect(r).toMatchObject({ code: 0, stdout: '' })
  }, 30_000)
})
