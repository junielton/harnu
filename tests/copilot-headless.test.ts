/**
 * T545 D6: Copilot CLI's headless run, for a Scheduler `observe` tick (spec §5.9, A4 checks 7 and 8).
 *
 * The argv is the configuration A4 proved exact: `--available-tools` lists every tool the model may
 * see, built-in and MCP, under `--yolo`. `--yolo` is safe only because of that list, so a plan the
 * adapter cannot spell as an exact list is refused, never run wider.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import type { TickPlan } from '../src/shared/agent-adapter'
import {
  copilotTickArgs,
  validateCopilotModel,
  COPILOT_TOOL_NAMES
} from '../src/main/providers/copilot/headless-args'
import {
  createCopilotAdapter,
  COPILOT_MANIFEST_DEFAULTS
} from '../src/main/providers/copilot/adapter'
import { COPILOT_DECLARED_FLAGS } from '../src/main/providers/copilot/contract/contract'
import { applyCopilotGates } from '../src/main/providers/copilot/probe'
import { OBSERVE_TICK_VERBS } from '../src/main/scheduler-core'

function plan(over: Partial<TickPlan> = {}): TickPlan {
  return {
    prompt: 'check the PRs',
    model: 'claude-haiku-4.5',
    effort: 'low',
    mode: 'observe',
    tools: ['read', 'grep', 'glob', 'skill'],
    ...over
  }
}

function valueOf(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag)
  return i === -1 ? undefined : argv[i + 1]
}

describe('copilotTickArgs', () => {
  it('runs in print mode, json out, no auto-update, under the exact observe allowlist', () => {
    const argv = copilotTickArgs(plan())
    expect(argv).toEqual([
      '--prompt=check the PRs',
      '--model',
      'claude-haiku-4.5',
      '--output-format',
      'json',
      '--no-ask-user',
      '--no-auto-update',
      '--disable-builtin-mcps',
      '--yolo',
      '--available-tools',
      'view,grep,glob,skill'
    ])
  })

  it('adds web_fetch only when the plan allows the network', () => {
    const argv = copilotTickArgs(plan({ tools: ['read', 'grep', 'glob', 'skill', 'web-fetch'] }))
    expect(valueOf(argv, '--available-tools')).toBe('view,grep,glob,skill,web_fetch')
  })

  it("lists Harnu's allowed verbs as <server>-<verb> and loads the config from a file", () => {
    const argv = copilotTickArgs(
      plan({
        mcp: { configPath: '/tmp/obs.json', server: 'harnu', allowVerbs: ['notify', 'get_fleet'] }
      })
    )
    expect(valueOf(argv, '--additional-mcp-config')).toBe('@/tmp/obs.json')
    expect(valueOf(argv, '--available-tools')).toBe(
      'view,grep,glob,skill,harnu-notify,harnu-get_fleet'
    )
  })

  it('lists every observe verb, and no other Harnu verb', () => {
    const argv = copilotTickArgs(
      plan({
        mcp: { configPath: '/tmp/obs.json', server: 'harnu', allowVerbs: OBSERVE_TICK_VERBS }
      })
    )
    const listed = valueOf(argv, '--available-tools')!
      .split(',')
      .filter((t) => t.startsWith('harnu-'))
    expect(listed).toEqual(OBSERVE_TICK_VERBS.map((v) => `harnu-${v}`))
    expect(listed).not.toContain('harnu-create_session')
  })

  it('a prompt that looks like a flag stays one argument', () => {
    const argv = copilotTickArgs(plan({ prompt: '--allow-all' }))
    expect(argv[0]).toBe('--prompt=--allow-all')
    expect(argv).not.toContain('--allow-all')
  })

  it('refuses what a Copilot tick cannot take, rather than run it wider or drop it', () => {
    expect(() => copilotTickArgs(plan({ mode: 'act', tools: [] }))).toThrow(/act/)
    expect(() => copilotTickArgs(plan({ systemPrompt: 'be terse' }))).toThrow(/system prompt/)
    expect(() => copilotTickArgs(plan({ skillsPluginDir: '/tmp/skills' }))).toThrow(/plugin/)
    expect(() => copilotTickArgs(plan({ companionPluginDir: '/tmp/c' }))).toThrow(/plugin/)
    expect(() => copilotTickArgs(plan({ tools: [] }))).toThrow(/allowlist/)
  })

  it("does not take Harnu's Claude hook settings (no Hook Bridge on a Copilot tick)", () => {
    expect(copilotTickArgs(plan({ hookSettingsJson: '{}' }))).toEqual(copilotTickArgs(plan()))
  })

  it('spells every neutral tool', () => {
    expect(COPILOT_TOOL_NAMES).toEqual({
      read: 'view',
      grep: 'grep',
      glob: 'glob',
      skill: 'skill',
      'web-fetch': 'web_fetch'
    })
  })

  it('uses only declared flags', () => {
    const declared = new Set(COPILOT_DECLARED_FLAGS.map((f) => f.flag))
    const argv = copilotTickArgs(
      plan({
        tools: ['read', 'web-fetch'],
        mcp: { configPath: '/x', server: 'harnu', allowVerbs: ['notify'] }
      })
    )
    for (const a of argv.filter((x) => x.startsWith('-')))
      expect(declared).toContain(a.split('=')[0])
  })

  it('every flag a tick passes switches headless off when it is gone', () => {
    const tickFlags = new Set(
      copilotTickArgs(plan({ mcp: { configPath: '/x', server: 'harnu', allowVerbs: ['notify'] } }))
        .filter((x) => x.startsWith('-'))
        .map((x) => x.split('=')[0])
    )
    for (const f of COPILOT_DECLARED_FLAGS.filter((d) => tickFlags.has(d.flag)))
      expect(f.gates ?? [], f.flag).toContain('headless')
    expect(applyCopilotGates(COPILOT_MANIFEST_DEFAULTS, ['headless']).headless).toBe(false)
  })
})

describe('validateCopilotModel', () => {
  it('takes auto and model ids', () => {
    for (const m of ['auto', 'claude-haiku-4.5', 'gpt-5.1', 'gemini-3-pro'])
      expect(validateCopilotModel(m), m).toEqual({ ok: true })
  })

  it("refuses Claude Code's aliases, which mean nothing to Copilot", () => {
    for (const m of ['haiku', 'sonnet', 'opus', 'opusplan', 'default']) {
      const r = validateCopilotModel(m)
      expect(r.ok, m).toBe(false)
    }
  })

  it('refuses a name that could be read as a flag, or is not shaped like an id', () => {
    for (const m of ['-x', '--yolo', 'GPT 5', '', 'a'.repeat(65), 'gpt/5']) {
      expect(validateCopilotModel(m).ok, m).toBe(false)
    }
  })
})

describe('the adapter', () => {
  const adapter = createCopilotAdapter({
    resolveCommand: async () => '/usr/local/bin/copilot',
    resolveVersion: async () => '1.0.124',
    automationHome: async () => '/ud/copilot/automation-home'
  })

  it("never passes the worker's effort: Copilot refuses to start when the model takes none (live 1.0.124)", () => {
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      expect(copilotTickArgs(plan({ effort }))).not.toContain('--reasoning-effort')
    }
  })

  it('declares a headless run', () => {
    expect(COPILOT_MANIFEST_DEFAULTS.headless).toBe(true)
  })

  it('runHeadless with a tick plan is copilotTickArgs, auto-update off, in a home where no folder is trusted', async () => {
    const p = plan()
    const spec = await adapter.runHeadless!({
      cwd: '/work/example-web',
      model: p.model,
      effort: p.effort,
      prompt: { at: 'end', text: p.prompt },
      tick: p
    })
    expect(spec).toEqual({
      command: '/usr/local/bin/copilot',
      args: copilotTickArgs(p),
      cwd: '/work/example-web',
      env: {
        COPILOT_AUTO_UPDATE: 'false',
        COPILOT_HOME: '/ud/copilot/automation-home',
        COPILOT_ALLOW_ALL: 'false'
      },
      secretEnv: []
    })
  })

  it('takes only a tick plan, never raw flags', async () => {
    await expect(
      adapter.runHeadless!({
        cwd: '/w',
        model: 'auto',
        prompt: { at: 'end', text: 'x' },
        flags: []
      })
    ).rejects.toThrow(/tick/)
  })

  it('says so when the CLI is missing', async () => {
    const none = createCopilotAdapter({
      resolveCommand: async () => null,
      resolveVersion: async () => null
    })
    await expect(
      none.runHeadless!({
        cwd: '/w',
        model: 'auto',
        prompt: { at: 'end', text: 'x' },
        tick: plan()
      })
    ).rejects.toThrow(/not installed/)
  })

  it('validates a model through validateModel', () => {
    expect(adapter.validateModel!('haiku').ok).toBe(false)
    expect(adapter.validateModel!('auto')).toEqual({ ok: true })
  })
})
