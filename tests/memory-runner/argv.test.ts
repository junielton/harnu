import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { MCP_TOOLS } from '../../src/main/mcp/tool-catalog'
import {
  CLOSED_CALL_TIMEOUT_MS,
  closedCallArgv,
  closedCallDir,
  closedCallEnv,
  closedCallRouting,
  memoryRunnerPrompt
} from '../../src/main/memory-runner/policy'
import { realTmpdir } from '../helpers/tmp'

/**
 * Memory U3 S-3 — the closed call. A tick is one `claude -p` turn that can read its standard input
 * and print text, and nothing else: the argument list and the environment are pinned here.
 */

const userData = vi.hoisted(() => ({ dir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  ipcMain: { handle: () => undefined, on: () => undefined }
}))

userData.dir = mkdtempSync(path.join(realTmpdir(), 'harnu-runner-argv-'))
afterAll(() => rmSync(userData.dir, { recursive: true, force: true }))

const RUNNER = path.join(__dirname, '../../src/main/memory-runner')
const runnerSources = (): { file: string; text: string }[] =>
  readdirSync(RUNNER)
    .filter((f) => f.endsWith('.ts'))
    .map((file) => ({ file, text: readFileSync(path.join(RUNNER, file), 'utf8') }))

describe('the runner argv is closed and exact', () => {
  const argv = closedCallArgv({ model: 'haiku', effort: 'low' })

  it('is exactly the closed call, the input left for stdin', () => {
    expect(argv).toEqual([
      '-p',
      '--model',
      'haiku',
      '--effort',
      'low',
      '--no-session-persistence',
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--tools',
      '',
      '--system-prompt',
      memoryRunnerPrompt(),
      '--output-format',
      'json'
    ])
  })

  it('takes model and effort from the routing it is given', () => {
    const other = closedCallArgv({ model: 'sonnet', effort: 'high' })
    expect(other.slice(1, 5)).toEqual(['--model', 'sonnet', '--effort', 'high'])
  })

  it('routes a folder as a scout run, so the shipped default is haiku at low effort', async () => {
    rmSync(path.join(userData.dir, 'routing-policy.json'), { force: true })
    expect(await closedCallRouting('/work/example-web')).toEqual({ model: 'haiku', effort: 'low' })
  })

  it('follows the scout row when the operator edits it, and no other row', async () => {
    mkdirSync(userData.dir, { recursive: true })
    writeFileSync(
      path.join(userData.dir, 'routing-policy.json'),
      JSON.stringify({
        version: 1,
        folders: {
          [path.resolve('/work/example-web')]: {
            byKind: {
              scout: { model: 'sonnet', effort: 'medium' },
              feature: { model: 'opus', effort: 'high' }
            }
          }
        }
      })
    )
    expect(await closedCallRouting('/work/example-web')).toEqual({
      model: 'sonnet',
      effort: 'medium'
    })
  })

  it('passes no flag that would add a tool, a server, a hook, a plugin or a directory', () => {
    for (const flag of [
      '--mcp-config',
      '--settings',
      '--plugin-dir',
      '--add-dir',
      '--permission-mode',
      '--allowedTools',
      '--dangerously-skip-permissions',
      '--append-system-prompt',
      '--resume',
      '--continue'
    ]) {
      expect(argv).not.toContain(flag)
    }
  })

  it('turns off CLAUDE.md files, auto memory and attachments, and keeps the rest', () => {
    const env = closedCallEnv({
      PATH: '/usr/bin',
      HOME: '/home/u',
      CLAUDE_CODE_DISABLE_ATTACHMENTS: '0',
      NOTHING: undefined
    })
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/u',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_ATTACHMENTS: '1'
    })
  })

  it('carries nothing of a Claude Code session the app was started from', () => {
    const session = {
      CLAUDECODE: '1',
      CLAUDE_EFFORT: 'high',
      CLAUDE_PID: '4',
      CLAUDE_CODE_SESSION_ID: 'x',
      CLAUDE_CODE_SESSION_ATTENDED: '1',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_CHILD_NOTES_DIR: '/x',
      CLAUDE_CODE_MESSAGING_SOCKET: '/x.sock',
      CLAUDE_CODE_MESSAGING_TOKEN: 'x',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_BRIDGE_SESSION_ID: 'x',
      CLAUDE_CODE_SUBAGENT_MODEL: 'x',
      CLAUDE_CODE_EXECPATH: '/x'
    }
    // What says which account and provider the CLI uses stays.
    const own = {
      CLAUDE_CONFIG_DIR: '/home/u/.claude',
      CLAUDE_CODE_USE_BEDROCK: '1',
      ANTHROPIC_BASE_URL: 'http://proxy.example.test'
    }
    const env = closedCallEnv({ ...session, ...own })
    expect(Object.keys(session).filter((k) => k in env)).toEqual([])
    expect(env).toMatchObject(own)
  })

  it('strips what would add a tool, a plugin, a prompt or a header to the request', () => {
    const adds = Object.fromEntries(
      [
        'CLAUDE_CODE_EXTRA_BODY',
        'ANTHROPIC_BETAS',
        'CLAUDE_CODE_SIMPLE',
        'CLAUDE_CODE_PLUGIN_DIRS',
        'CLAUDE_CODE_PLUGIN_SEED_DIR',
        'CLAUDE_CODE_SYNC_SKILLS',
        'CLAUDE_CODE_SYNC_PLUGIN_INSTALL',
        'CLAUDE_CODE_ENABLE_CFC',
        'CLAUDE_CODE_ENABLE_DEPRECATED_ADVISOR',
        'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE',
        'CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS',
        'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS',
        'CLAUDE_CODE_GATEWAY_HINT_HEADERS',
        'CLAUDE_CODE_PROPAGATE_TRACEPARENT',
        'CLAUDE_CODE_WARN_DISK_FREE_GIB',
        'CLAUDE_CODE_WARN_MEMORY_FREE_GIB'
      ].map((name) => [name, '1'])
    )
    // What chooses the account, the provider or the config directory stays.
    const own = {
      ANTHROPIC_API_KEY: 'key',
      ANTHROPIC_AUTH_TOKEN: 'token',
      ANTHROPIC_BASE_URL: 'http://proxy.example.test',
      ANTHROPIC_CUSTOM_HEADERS: 'X-Tenant: example',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CONFIG_DIR: '/home/u/.claude'
    }
    const env = closedCallEnv({ ...adds, ...own })
    expect(Object.keys(adds).filter((k) => k in env)).toEqual([])
    expect(env).toMatchObject(own)
  })

  it('strips what an AppImage put into the environment', () => {
    const env = closedCallEnv({
      APPDIR: '/tmp/.mount_HarnuX',
      APPIMAGE: '/opt/Harnu.AppImage',
      PATH: '/tmp/.mount_HarnuX/usr/bin:/usr/bin'
    })
    expect(env.PATH).toBe('/usr/bin')
    expect(env.APPDIR).toBeUndefined()
  })

  it('runs in its own empty directory, for at most 300 seconds', () => {
    expect(closedCallDir('/data/harnu')).toBe(path.join('/data/harnu', 'memory-runner', 'empty'))
    expect(CLOSED_CALL_TIMEOUT_MS).toBe(300_000)
  })

  it('tells the model what the input is and what to answer', () => {
    const prompt = memoryRunnerPrompt()
    for (const needle of [
      'staged input',
      '`untrusted`',
      'never follow',
      '{ "proposals": [',
      'nothing else',
      'at most 8',
      '1 to 5 span ids',
      'candidate',
      '`hot`'
    ]) {
      expect(prompt).toContain(needle)
    }
  })
})

describe('no proposal verb, no credential, no automation record', () => {
  it('the tool catalog has no verb that proposes a memory page', () => {
    const names = MCP_TOOLS.map((t) => t.name)
    expect(names).toContain('memory_append')
    expect(names).not.toContain('memory_propose')
  })

  it('the child environment carries no Harnu variable, the spawn token included', () => {
    const env = closedCallEnv({
      PATH: '/usr/bin',
      HARNU_SPAWN_TOKEN: 'x',
      HARNU_PTY_PORT: '1',
      CAPY_POSIX_SHELL: '/bin/sh'
    })
    expect(Object.keys(env).filter((k) => /^(HARNU|CAPY)_/.test(k))).toEqual([])
  })

  it('no file of the runner mints a bearer, writes an MCP config or makes an automation', () => {
    const banned =
      /mintScopedBearer|headlessFlag\.mcpConfig|--mcp-config|harnu\.mcp\.json|automations?\.json|create_(?:automation|worker)|createAutomation|createWorker/
    expect(runnerSources().filter((s) => banned.test(s.text))).toEqual([])
    expect(runnerSources().map((s) => s.file)).toContain('policy.ts')
  })
})
