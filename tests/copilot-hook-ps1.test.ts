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
  let reply: { status: number; body: string; hang?: boolean } = { status: 200, body: '{}' }
  const seen: Array<{ url: string; body: Buffer }> = []

  beforeAll(async () => {
    dir = mkdtempSync(join(realTmpdir(), 'harnu copilot ps1-'))
    const plugin = join(dir, 'plugin')
    await writeCopilotPlugin(plugin)
    script = join(plugin, 'harnu-hook.ps1')
    server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        seen.push({ url: req.url ?? '', body: Buffer.concat(chunks) })
        if (reply.hang) return
        res.writeHead(reply.status, { 'content-type': 'application/json' })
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

  it('an observation event with Harnu gone exits 0 and prints nothing', async () => {
    const r = await run('agentStop', { HARNU_COPILOT_ENDPOINT: endpoint(`1 ${TOKEN}`) })
    expect(r).toMatchObject({ code: 0, stdout: '' })
  }, 30_000)
})
