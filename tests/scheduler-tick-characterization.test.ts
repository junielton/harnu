/**
 * T545 D6: every Claude tick command line, pinned before the tick moved behind the adapter.
 *
 * The snapshot was written by `tickArgv` as it stood on the integration branch before D6, then
 * committed on its own. After the move a Claude worker's tick goes `tickPlan` → the Claude
 * adapter's `runHeadless`, and every argv here must come out byte for byte the same (spec §5.9:
 * "No behaviour change for existing workers"). A snapshot change in this file is a behaviour
 * change for every Claude worker, never a refresh.
 */
import { describe, it, expect } from 'vitest'
import { tickArgv, type TickContext, type Worker } from '../src/main/scheduler-core'

function worker(over: Partial<Worker> = {}): Worker {
  return {
    id: 'w1',
    name: 'w',
    enabled: true,
    prompt: 'do the thing',
    folder: '/repo',
    everyMinutes: 5,
    runOnBoot: false,
    model: 'haiku',
    effort: 'low',
    mode: 'observe',
    timeoutSeconds: 300,
    carryLastResult: false,
    failureStreak: 0,
    ...over
  }
}

const FULL_CTX: TickContext = {
  companionPluginDir: '/tmp/companion',
  pluginDir: '/tmp/skills',
  mcpConfigPath: '/tmp/mcp.json',
  lastResult: 'all quiet',
  hookSettingsJson: '{"hooks":{"PreToolUse":[]}}'
}

const CONTEXTS: Record<string, TickContext> = {
  none: {},
  mcp: { mcpConfigPath: '/tmp/mcp.json' },
  hooks: { hookSettingsJson: '{"hooks":{"PreToolUse":[]}}' },
  plugins: { pluginDir: '/tmp/skills', companionPluginDir: '/tmp/companion' },
  full: FULL_CTX
}

const WORKERS: Record<string, Worker> = {
  observe: worker(),
  'observe-network': worker({ allowNetwork: true }),
  'observe-system-prompt': worker({ systemPrompt: 'be terse, /capy:mission' }),
  'observe-carry': worker({ carryLastResult: true }),
  'observe-legacy-mention': worker({ prompt: 'run /capy:mission now' }),
  'observe-dash-prompt': worker({ prompt: '--dangerously-skip-permissions' }),
  'observe-extra-read': worker({ extraReadCommands: ['Bash(git log:*)'] }),
  steward: worker({ mode: 'steward', category: 'steward', missionId: 'mnt-00000000' }),
  act: worker({ mode: 'act', model: 'opus', effort: 'high' }),
  'act-network-flag': worker({ mode: 'act', allowNetwork: true }),
  'act-system-prompt': worker({ mode: 'act', systemPrompt: 'you may write' }),
  'act-carry': worker({ mode: 'act', carryLastResult: true, model: 'sonnet', effort: 'medium' })
}

describe('every Claude tick argv, as before T545 D6', () => {
  for (const [wName, w] of Object.entries(WORKERS)) {
    for (const [cName, ctx] of Object.entries(CONTEXTS)) {
      it(`${wName} × ${cName}`, () => {
        expect(tickArgv(w, ctx)).toMatchSnapshot()
      })
    }
  }
})
