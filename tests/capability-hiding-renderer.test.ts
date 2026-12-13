/**
 * T545 D2: every renderer row of ADR-0028 §8's feature-to-capability table reads the row's gates.
 * One flag-off case per row (against an all-off manifest), and the default client unchanged.
 */
import { describe, expect, it } from 'vitest'
import type { ClientInfo } from '../src/shared/agent-adapter'
import {
  ALL_OFF_MANIFEST,
  DEFAULT_CLIENT_BEFORE_LOAD,
  capabilityGates
} from '../src/shared/capability-gates'
import { sessionActionVisible } from '../src/renderer/src/composables/useSessionActions'
import { dotFor, rowGlyph } from '../src/renderer/src/components/session-dot'
import { cloudPanelLook, isSpawnRefused } from '../src/renderer/src/lib/cloud-session'
import {
  footerExpectsTelemetry,
  footerSessionChips
} from '../src/renderer/src/components/footer-format'
import {
  agentsShown,
  previewShowsUsage,
  resumeCommandFor,
  sessionLimits,
  sessionToggleVisible,
  transcriptReadable
} from '../src/renderer/src/lib/session-limits'

const OFF = capabilityGates(ALL_OFF_MANIFEST)
const CLAUDE = capabilityGates(DEFAULT_CLIENT_BEFORE_LOAD)
/** The default client's gates with only `key` off: the case that proves a consumer reads that key. */
const only = (key: keyof typeof CLAUDE): typeof CLAUDE => ({
  ...CLAUDE,
  [key]: { on: false, whenOff: 'hide' }
})
const REAL = { synthetic: false, live: true, taskState: undefined, shellTerminal: false }
const t = (k: string, p?: Record<string, unknown>): string => (p ? `${k}(${JSON.stringify(p)})` : k)

const info = (resumeCommand: string | null): ClientInfo => ({
  provider: 'copilot',
  displayName: 'Copilot CLI',
  experimental: true,
  enabled: true,
  installed: true,
  cliVersion: '1',
  installCommand: null,
  resumeCommand,
  manifest: null
})

describe('session menu rows', () => {
  it('fork is hidden when the client cannot fork', () => {
    expect(sessionActionVisible('fork', { ...REAL, gates: OFF })).toBe(false)
    expect(sessionActionVisible('fork', { ...REAL, gates: CLAUDE })).toBe(true)
  })
  it('restart is hidden when the client cannot resume', () => {
    const ended = { ...REAL, live: false, taskState: 'completed' as const }
    expect(sessionActionVisible('restart', { ...ended, gates: OFF })).toBe(false)
    expect(sessionActionVisible('restart', { ...ended, gates: CLAUDE })).toBe(true)
  })
  it('the transcript actions are hidden when Harnu does not read its transcript', () => {
    for (const a of ['openToSide', 'copyTranscriptPath', 'copyContextDigest'] as const) {
      expect(sessionActionVisible(a, { ...REAL, gates: OFF }), a).toBe(false)
      expect(sessionActionVisible(a, { ...REAL, gates: CLAUDE }), a).toBe(true)
    }
    expect(transcriptReadable(OFF)).toBe(false)
  })
  it('delete is hidden when Harnu does not own the transcript file (it would only end in an error)', () => {
    expect(sessionActionVisible('delete', { ...REAL, gates: OFF })).toBe(false)
    expect(sessionActionVisible('delete', { ...REAL, gates: CLAUDE })).toBe(true)
  })
  it('copy resume command follows the client template, and is hidden without one', () => {
    expect(
      sessionActionVisible('copyResumeCommand', { ...REAL, gates: OFF, resumeCommand: null })
    ).toBe(false)
    expect(resumeCommandFor(info('copilot --resume {id}'), 'abc')).toBe('copilot --resume abc')
    expect(resumeCommandFor(info(null), 'abc')).toBeNull()
    expect(resumeCommandFor(undefined, 'abc')).toBeNull()
  })
  it('the default client keeps every action it had', () => {
    for (const a of [
      'fork',
      'openToSide',
      'copyId',
      'copyResumeCommand',
      'toggleArchived'
    ] as const)
      expect(
        sessionActionVisible(a, { ...REAL, gates: CLAUDE, resumeCommand: 'claude --resume x' }),
        a
      ).toBe(true)
  })
})

describe('the row glyph', () => {
  const store = (gates: typeof OFF) => ({
    isArchived: () => false,
    activityOf: () => 'idle' as const,
    nowTick: 0,
    gatesOf: () => gates
  })
  const row = { sessionId: 's', resumable: false, status: 'idle' } as never
  it("a client row Copilot lists as not resumable yet reads unknown, not Claude's cloud", () => {
    expect(rowGlyph(row, store(OFF) as never)).toBe('unknown')
  })
  it('a Claude row without a local transcript keeps the cloud', () => {
    expect(rowGlyph(row, store(CLAUDE) as never)).toBe('cloud')
  })
})

describe('the nothing-to-resume panel', () => {
  it("does not call another client's unprompted session a cloud session", () => {
    expect(cloudPanelLook(OFF)).toEqual({
      icon: 'dashed',
      fallbackTitleKey: 'cloudSession.titleNothingYet'
    })
  })
  it('a Claude stub keeps the cloud', () => {
    expect(cloudPanelLook(CLAUDE)).toEqual({
      icon: 'cloud',
      fallbackTitleKey: 'cloudSession.title'
    })
  })
  it('the stub is still not spawned (the client cannot resume it either)', () => {
    expect(isSpawnRefused({ resumable: false })).toBe(true)
  })
})

describe('the task-state dot', () => {
  it('reads unknown, not idle, when the client has no transcript truth and nothing live arrived', () => {
    expect(dotFor(undefined, 'idle', 'idle', undefined, undefined, OFF)).toBe('unknown')
    expect(dotFor(undefined, 'idle', 'working', undefined, undefined, OFF)).toBe('unknown')
  })
  it('follows a live state once one arrived', () => {
    expect(dotFor('working', 'idle', 'working', undefined, undefined, OFF)).toBe('working')
    expect(dotFor('idle', 'idle', 'idle', undefined, undefined, OFF)).toBe('idle')
  })
  it('the default client is unchanged', () => {
    expect(dotFor(undefined, 'idle', 'idle', undefined, undefined, CLAUDE)).toBe('idle')
    expect(dotFor(undefined, 'idle', 'idle')).toBe('idle')
  })
})

describe('subagents', () => {
  const agents = [{ agentId: 'a1' }] as never[]
  it('shows no children when the client has none', () => {
    expect(agentsShown(agents, OFF)).toEqual([])
    expect(agentsShown(agents, CLAUDE)).toBe(agents)
  })
})

describe('the footer', () => {
  const tele = { modelName: 'm', contextPercent: 40, costUsd: 1.5, effortLevel: 'high' } as never
  it('holds no cost or context chip when the client reports no usage', () => {
    const keys = footerSessionChips(tele, { gitBranch: 'main' }, OFF).map((c) => c.key)
    expect(keys).not.toContain('cost')
    expect(keys).not.toContain('context')
    expect(keys).toContain('branch')
  })
  it('the default client keeps them', () => {
    const keys = footerSessionChips(tele, { gitBranch: 'main' }, CLAUDE).map((c) => c.key)
    expect(keys).toEqual(expect.arrayContaining(['model', 'context', 'cost', 'effort', 'branch']))
  })
  it('waits for no status line from a client that has none (no "no data yet" reason, no fallback)', () => {
    expect(footerExpectsTelemetry(OFF)).toBe(false)
    expect(footerExpectsTelemetry(CLAUDE)).toBe(true)
    expect(footerExpectsTelemetry(undefined)).toBe(true)
  })
})

describe('the limits line of the preview', () => {
  it('names what the client gives up', () => {
    expect(sessionLimits(OFF, t, 'copilot')).toEqual([
      'sessionLimits.approvalsInClient',
      'sessionLimits.noEnvironmentDoc',
      'sessionLimits.noMcpVerbs'
    ])
  })
  it('is empty for the default client', () => {
    expect(sessionLimits(CLAUDE, t)).toEqual([])
  })
})

describe('the session menu toggles', () => {
  it('Promote to orchestrator is hidden when the client cannot gate tool calls', () => {
    expect(sessionToggleVisible('orchestrator', OFF, false)).toBe(false)
    expect(sessionToggleVisible('orchestrator', CLAUDE, false)).toBe(true)
  })
  it('Remote control is hidden for a row that launches through another client adapter', () => {
    expect(sessionToggleVisible('remoteControl', CLAUDE, true)).toBe(false)
    expect(sessionToggleVisible('remoteControl', CLAUDE, false)).toBe(true)
  })
})

describe('one gate off at a time (the table row each consumer reads)', () => {
  it('fork', () => {
    expect(sessionActionVisible('fork', { ...REAL, gates: only('fork') })).toBe(false)
  })
  it('resume', () => {
    const ended = { ...REAL, live: false, taskState: 'completed' as const }
    expect(sessionActionVisible('restart', { ...ended, gates: only('resume') })).toBe(false)
  })
  it('taskStateAfterRestart', () => {
    expect(
      dotFor(undefined, 'idle', 'idle', undefined, undefined, only('taskStateAfterRestart'))
    ).toBe('unknown')
  })
  it('approvalInbox', () => {
    expect(sessionLimits(only('approvalInbox'), t, 'copilot')).toEqual([
      'sessionLimits.approvalsInClient'
    ])
  })
  it('environmentDoc', () => {
    expect(sessionLimits(only('environmentDoc'), t)).toEqual(['sessionLimits.noEnvironmentDoc'])
  })
  // T545 stp-18: Claude's approvals are asked in Claude's own UI, so its gate is off, yet its preview
  // lists nothing new; a Copilot or Antigravity row with the gate off (or its client disabled) does.
  it("a Claude session's preview limits stay as they were", () => {
    expect(CLAUDE.approvalInbox.on).toBe(false)
    expect(sessionLimits(CLAUDE, t)).toEqual([])
    expect(sessionLimits(CLAUDE, t, 'claude')).toEqual([])
  })
  it('a Copilot or Antigravity row with the gate off, or its client disabled, says so', () => {
    expect(sessionLimits(CLAUDE, t, 'copilot')).toEqual(['sessionLimits.approvalsInClient'])
    expect(sessionLimits(CLAUDE, t, 'antigravity')).toEqual(['sessionLimits.approvalsInClient'])
    expect(sessionLimits(OFF, t, 'copilot')).toContain('sessionLimits.approvalsInClient')
    expect(sessionLimits({ ...CLAUDE, approvalInbox: { on: true } }, t, 'copilot')).toEqual([])
  })
  it('mcpVerbs', () => {
    expect(sessionLimits(only('mcpVerbs'), t)).toEqual(['sessionLimits.noMcpVerbs'])
  })
  it('subagentChildren', () => {
    expect(agentsShown([{ agentId: 'a1' }], only('subagentChildren'))).toEqual([])
  })
  it('usagePanels: no cost or context chip in the footer, and no cost line in the preview', () => {
    const tele = { modelName: 'm', contextPercent: 40, costUsd: 1.5 } as never
    const keys = footerSessionChips(tele, {}, only('usagePanels')).map((c) => c.key)
    expect(keys).not.toContain('cost')
    expect(keys).not.toContain('context')
    expect(previewShowsUsage(tele, only('usagePanels'))).toBe(false)
    expect(previewShowsUsage(tele, CLAUDE)).toBe(true)
    expect(previewShowsUsage(undefined, CLAUDE)).toBe(false)
  })
  it('statusLine', () => {
    expect(footerExpectsTelemetry(only('statusLine'))).toBe(false)
  })
})
