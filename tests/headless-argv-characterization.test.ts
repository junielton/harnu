import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkRealTmp } from './helpers/tmp'

/**
 * T545 B5 characterization: the exact argv of every headless `claude -p` run Harnu starts, pinned
 * byte for byte. Written BEFORE the six callers moved onto `claude-headless.ts`, and kept green
 * after, so the move is proven not to change one command line. A caller that changes its argv on
 * purpose updates the expectation here in the same change.
 *
 * The six callers: the Scheduler tick (`tickArgv`), the cleanup advisor (`opinionArgv`), the Your
 * move judge (`buildJudgeArgs`), the auto-namer (`buildHaikuArgs`), the `/usage` poll (`usage.ts`)
 * and the usage chat (`usage-history.ts`). The last two build their argv inside the spawn call, so
 * they are pinned through the spawn runner.
 *
 * The Harnu MCP verb lists are spliced in from their exported constants rather than spelled out:
 * the catalog grows with every new verb, and this test pins where the list goes, not what it holds
 * (`tests/scheduler-argv.test.ts` pins the contents).
 */

const h = vi.hoisted(() => ({
  runFile: vi.fn(),
  home: ''
}))

vi.mock('../src/main/spawn-runner', () => ({
  runFile: (...a: unknown[]) => {
    h.runFile(...a)
    return Object.assign(Promise.resolve({ stdout: 'answer', stderr: '' }), { kill: () => true })
  }
}))
vi.mock('../src/main/claude-cli', () => ({
  resolveClaudePath: vi.fn(async () => '/bin/claude'),
  resolveClaudeVersion: vi.fn(async () => null),
  claudeVersionSync: vi.fn(() => null)
}))
vi.mock('../src/main/appimage-env', () => ({
  sanitizeSpawnEnv: (e: NodeJS.ProcessEnv) => e
}))
vi.mock('../src/main/usage-cost', () => ({
  buildUsageCostSummary: vi.fn(async () => null)
}))
vi.mock('node:os', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:os')>()
  return { ...real, homedir: () => h.home || real.homedir() }
})
const ipc = vi.hoisted(() => new Map<string, (...a: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: {
    whenReady: () => Promise.resolve(),
    on: vi.fn(),
    removeListener: vi.fn(),
    getPath: () => h.home
  },
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => ipc.set(ch, fn) },
  BrowserWindow: class {}
}))

import {
  newWorker,
  tickArgv,
  OBSERVE_MCP_ALLOW,
  OBSERVE_MCP_DENY,
  type Worker
} from '../src/main/scheduler-core'
import { ALLOWED_TOOLS_RULES } from '../src/main/mcp/config-file'
import { opinionArgv } from '../src/main/gc/opinion-core'
import { buildJudgeArgs } from '../src/main/your-move/gate'
import { buildHaikuArgs } from '../src/main/haiku-autoname'
import { USAGE_CHAT_SYSTEM } from '../src/main/usage-history-chat'

const OBSERVE_DENY =
  'Edit,Write,NotebookEdit,Task,Agent,Bash,Monitor,EnterWorktree,ExitWorktree,CronCreate,CronDelete,Workflow,RemoteTrigger,PushNotification,SendMessage,ToolSearch'

function worker(over: Partial<Worker> = {}): Worker {
  return { ...newWorker('w1'), prompt: 'check the board', ...over }
}

describe('Scheduler tick (tickArgv)', () => {
  it('observe, no context', () => {
    expect(tickArgv(worker(), {})).toEqual([
      '-p',
      '--model',
      'haiku',
      '--effort',
      'low',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--no-session-persistence',
      '--output-format',
      'json',
      '--tools',
      'Read,Grep,Glob,Skill',
      '--allowedTools',
      'Read,Grep,Glob,Skill',
      '--disallowedTools',
      `${OBSERVE_DENY},WebFetch`,
      '--',
      'check the board'
    ])
  })

  it('observe with every context field, network on, carried result and a system prompt', () => {
    const argv = tickArgv(
      worker({
        model: 'sonnet',
        effort: 'high',
        allowNetwork: true,
        carryLastResult: true,
        systemPrompt: 'be terse'
      }),
      {
        companionPluginDir: '/c',
        pluginDir: '/p',
        mcpConfigPath: '/m.json',
        lastResult: 'all good',
        hookSettingsJson: '{"hooks":{}}'
      }
    )
    expect(argv).toEqual([
      '-p',
      '--model',
      'sonnet',
      '--effort',
      'high',
      '--plugin-dir',
      '/c',
      '--plugin-dir',
      '/p',
      '--strict-mcp-config',
      '--mcp-config',
      '/m.json',
      '--setting-sources',
      '',
      '--no-session-persistence',
      '--output-format',
      'json',
      '--tools',
      'Read,Grep,Glob,Skill,WebFetch',
      '--allowedTools',
      ['Read,Grep,Glob,Skill,WebFetch', ...OBSERVE_MCP_ALLOW].join(','),
      '--disallowedTools',
      [OBSERVE_DENY, ...OBSERVE_MCP_DENY].join(','),
      '--system-prompt',
      'be terse',
      '--settings',
      '{"hooks":{}}',
      '--',
      'Last run: all good\n\ncheck the board'
    ])
  })

  it('act with the control server up', () => {
    expect(tickArgv(worker({ mode: 'act' }), { mcpConfigPath: '/m.json' })).toEqual([
      '-p',
      '--model',
      'haiku',
      '--effort',
      'low',
      '--strict-mcp-config',
      '--mcp-config',
      '/m.json',
      '--setting-sources',
      '',
      '--no-session-persistence',
      '--output-format',
      'json',
      '--permission-mode',
      'bypassPermissions',
      '--allowedTools',
      ALLOWED_TOOLS_RULES.join(','),
      // Automations P5 S-12: an act run never gets the native SendMessage.
      '--disallowedTools',
      'SendMessage',
      '--',
      'check the board'
    ])
  })

  it('act without the control server, prompt that looks like a flag', () => {
    expect(tickArgv(worker({ mode: 'act', prompt: '--dangerously-skip-permissions' }), {})).toEqual(
      [
        '-p',
        '--model',
        'haiku',
        '--effort',
        'low',
        '--strict-mcp-config',
        '--setting-sources',
        '',
        '--no-session-persistence',
        '--output-format',
        'json',
        '--permission-mode',
        'bypassPermissions',
        '--disallowedTools',
        'SendMessage',
        '--',
        '--dangerously-skip-permissions'
      ]
    )
  })
})

describe('cleanup advisor (opinionArgv)', () => {
  it('pins the narrowed observe argv, prompt on stdin', () => {
    expect(opinionArgv({ model: 'haiku', effort: 'low' })).toEqual([
      '-p',
      '--model',
      'haiku',
      '--effort',
      'low',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--no-session-persistence',
      '--output-format',
      'json',
      '--disallowedTools',
      `${OBSERVE_DENY},Bash,WebFetch,WebSearch,Read(~/.claude/**),Grep(~/.claude/**),Glob(~/.claude/**)`,
      '--tools',
      'Read,Grep,Glob'
    ])
  })

  it('with extra data folders', () => {
    const argv = opinionArgv({ model: 'sonnet', effort: 'medium', dataDirs: ['/cfg'] })
    expect(argv.slice(0, 5)).toEqual(['-p', '--model', 'sonnet', '--effort', 'medium'])
    expect(argv.at(-4)).toBe('--disallowedTools')
    expect(argv.at(-3)).toBe(
      `${OBSERVE_DENY},Bash,WebFetch,WebSearch,Read(~/.claude/**),Grep(~/.claude/**),Glob(~/.claude/**),Read(//cfg/**),Grep(//cfg/**),Glob(//cfg/**)`
    )
    expect(argv.slice(-2)).toEqual(['--tools', 'Read,Grep,Glob'])
  })
})

describe('Your move judge (buildJudgeArgs)', () => {
  it('pins the isolated invocation', () => {
    expect(buildJudgeArgs('/tmp/gate-v1.md')).toEqual([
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
      '--system-prompt-file',
      '/tmp/gate-v1.md',
      '--output-format',
      'json'
    ])
  })
})

describe('auto-namer (buildHaikuArgs)', () => {
  it('without a system prompt', () => {
    expect(buildHaikuArgs('PROMPT')).toEqual(['-p', 'PROMPT', '--model', 'haiku'])
  })
  it('with a system prompt', () => {
    expect(buildHaikuArgs('PROMPT', 'SYS')).toEqual([
      '-p',
      'PROMPT',
      '--model',
      'haiku',
      '--append-system-prompt',
      'SYS'
    ])
  })
  it('an empty system prompt adds nothing', () => {
    expect(buildHaikuArgs('PROMPT', '')).toEqual(['-p', 'PROMPT', '--model', 'haiku'])
  })
})

describe('spawned in place', () => {
  beforeEach(() => {
    h.runFile.mockClear()
    ipc.clear()
    h.home = mkRealTmp('harnu-b5-')
    vi.resetModules()
  })

  it('/usage poll (usage.ts)', async () => {
    const mod = await import('../src/main/usage')
    mod.registerUsageHandlers(() => null)
    await ipc.get('usage:refresh')!()
    expect(h.runFile).toHaveBeenCalledTimes(1)
    expect(h.runFile.mock.calls[0][0]).toBe('/bin/claude')
    expect(h.runFile.mock.calls[0][1]).toEqual(['-p', '/usage', '--model', 'haiku'])
    mod.closeUsagePoller()
  })

  it('usage chat (usage-history.ts)', async () => {
    const mod = await import('../src/main/usage-history')
    mod.registerUsageHistoryHandlers()
    const res = (await ipc.get('usageHistory:chat')!(null, { question: 'how much?' })) as {
      ok: boolean
    }
    expect(res.ok).toBe(true)
    expect(h.runFile).toHaveBeenCalledTimes(1)
    const [bin, argv] = h.runFile.mock.calls[0] as [string, string[]]
    expect(bin).toBe('/bin/claude')
    expect(argv).toHaveLength(6)
    expect(argv[0]).toBe('-p')
    expect(argv[1]).toContain('how much?')
    expect(argv.slice(2)).toEqual(['--model', 'haiku', '--append-system-prompt', USAGE_CHAT_SYSTEM])
  })
})
