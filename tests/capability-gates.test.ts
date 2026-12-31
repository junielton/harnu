/**
 * T545 C2: the feature-to-capability table of ADR-0028 §8, tested against the fake adapter.
 *
 * Each row of the table has a case that starts from Claude's manifest (every feature on), turns
 * that row's flag off in the fake adapter's manifest, and checks that the feature reads the
 * right-hand column of the table, and that no other feature moved. D2 implements the hiding;
 * this pins what every feature is told.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import type { CapabilityManifest } from '../src/shared/agent-adapter'
import {
  DEFAULT_CLIENT_BEFORE_LOAD,
  capabilityGates,
  withToolCallGate,
  type CapabilityGates,
  type Gate
} from '../src/shared/capability-gates'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { BARE_MANIFEST, createFakeAdapter } from './helpers/fake-adapter'

const CLAUDE: CapabilityManifest = { ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: '2.1.292' }

/** The gates the fake adapter's probe yields for Claude's manifest with `edit` applied. */
async function gatesWith(edit: (m: CapabilityManifest) => void): Promise<CapabilityGates> {
  const m = structuredClone(CLAUDE)
  edit(m)
  return capabilityGates(await createFakeAdapter(m).probe())
}

type GateKey = {
  [K in keyof CapabilityGates]: CapabilityGates[K] extends Gate ? K : never
}[keyof CapabilityGates]

/** Every gate other than `key` is exactly as it is for Claude. */
function othersUnchanged(gates: CapabilityGates, ...keys: Array<keyof CapabilityGates>): void {
  const base = capabilityGates(CLAUDE)
  for (const k of Object.keys(base) as Array<keyof CapabilityGates>) {
    if (keys.includes(k)) continue
    expect(gates[k], `${k} moved`).toEqual(base[k])
  }
}

describe("Claude's manifest turns every feature on but Inbox approvals", () => {
  it('every gate is on but the Approval Inbox, with the declared deadline, models and postures', () => {
    const g = capabilityGates(CLAUDE)
    for (const [k, v] of Object.entries(g)) {
      if (k === 'approvalInbox') continue
      if (v && typeof v === 'object' && 'on' in v) expect(v, k).toEqual({ on: true })
    }
    // T545 stp-18: Harnu never answers Claude's permission prompts; they are asked in Claude's UI.
    expect(g.approvalInbox).toEqual({ on: false, whenOff: 'approvals-in-client' })
    expect(g.noSignalDeadlineMs).toBe(30_000)
    expect(g.modelChoices).toBe('free-text')
    expect(g.postures).toEqual(['ask', 'accept-edits', 'auto', 'read-only', 'plan', 'bypass'])
  })
})

/** One row of the table: the flag turned off, the feature it gates, and the right-hand column. */
const ROWS: Array<{
  row: string
  off: (m: CapabilityManifest) => void
  gate: GateKey
  whenOff: Exclude<Gate, { on: true }>['whenOff']
  /** Gates keyed on the same field, which move with it. */
  alsoMoves?: GateKey[]
}> = [
  {
    row: 'Fork menu item, fork from a card',
    off: (m) => (m.fork = false),
    gate: 'fork',
    whenOff: 'hidden'
  },
  {
    row: 'Hibernation (park and wake), resume after restart',
    off: (m) => (m.resume = false),
    gate: 'resume',
    whenOff: 'never-parked'
  },
  {
    row: 'Task-state dot after a restart, before any live event',
    off: (m) => (m.transcriptTruth = false),
    gate: 'taskStateAfterRestart',
    whenOff: 'unknown'
  },
  {
    row: 'Approval Inbox',
    off: (m) => (m.answersApprovals = false),
    gate: 'approvalInbox',
    whenOff: 'approvals-in-client'
  },
  {
    row: 'observe Scheduler worker (no headless)',
    off: (m) => (m.headless = false),
    gate: 'observeWorker',
    whenOff: 'refused'
  },
  {
    row: 'observe Scheduler worker (no allowlist)',
    off: (m) => (m.toolRestriction = 'sandbox'),
    gate: 'observeWorker',
    whenOff: 'refused'
  },
  {
    row: 'observe Scheduler worker (allowlist not exact)',
    off: (m) => (m.toolRestrictionExact = false),
    gate: 'observeWorker',
    whenOff: 'refused'
  },
  {
    row: 'act Scheduler worker (provider is not Claude)',
    off: (m) => (m.provider = 'fake'),
    gate: 'actWorker',
    whenOff: 'refused',
    // The guard is enforced only for the default client too (T545 D2).
    alsoMoves: ['orchestratorGuard']
  },
  {
    row: '"Active elsewhere" zone',
    off: (m) => (m.externalSessions = 'none'),
    gate: 'activeElsewhere',
    whenOff: 'own-sessions-only'
  },
  {
    row: 'message_session, deliverMessage',
    off: (m) => (m.receivesMessages = false),
    gate: 'messageSession',
    whenOff: 'refused'
  },
  {
    row: "Harnu's environment doc in the session (none)",
    off: (m) => (m.instructionInjection = 'none'),
    gate: 'environmentDoc',
    whenOff: 'not-delivered'
  },
  {
    row: "Harnu's environment doc in the session (replace reads as none)",
    off: (m) => (m.instructionInjection = 'replace'),
    gate: 'environmentDoc',
    whenOff: 'not-delivered'
  },
  {
    row: "Harnu's MCP verbs inside the session",
    off: (m) => (m.mcpRegistration = 'none'),
    gate: 'mcpVerbs',
    whenOff: 'not-registered'
  },
  {
    row: 'Subagent children under a row',
    off: (m) => (m.subagents = 'none'),
    gate: 'subagentChildren',
    whenOff: 'no-children'
  },
  {
    row: 'Effort field in the launch form',
    off: (m) => (m.launch.effort = false),
    gate: 'effortField',
    whenOff: 'hidden'
  },
  {
    row: 'Tool allow and deny fields in the launch form',
    off: (m) => (m.toolRestriction = 'none'),
    gate: 'toolFields',
    whenOff: 'hidden',
    alsoMoves: ['observeWorker']
  },
  ...(
    [
      ['companion-mod', 'companionMod'],
      ['bundled-skills', 'bundledSkills'],
      ['mods-audit', 'modsAudit'],
      ['status-line', 'statusLine']
    ] as const
  ).map(([ext, gate]) => ({
    row: `${ext} extension`,
    off: (m: CapabilityManifest) => (m.extensions = m.extensions.filter((e) => e !== ext)),
    gate,
    whenOff: 'hidden' as const
  }))
]

describe('one case per row: the flag off gives the right-hand column, and nothing else moves', () => {
  for (const r of ROWS) {
    it(r.row, async () => {
      const g = await gatesWith(r.off)
      expect(g[r.gate]).toEqual({ on: false, whenOff: r.whenOff })
      othersUnchanged(g, r.gate, ...(r.alsoMoves ?? []))
    })
  }

  it('orchestrator_arm and the guard: refused with no tool-call gate, offered with rules or per-call', async () => {
    const none = await gatesWith((m) => (m.toolCallGate = 'none'))
    expect(none.orchestratorGuard).toEqual({ on: false, whenOff: 'refused' })
    othersUnchanged(none, 'orchestratorGuard')
    expect((await gatesWith((m) => (m.toolCallGate = 'rules'))).orchestratorGuard).toEqual({
      on: true
    })
  })

  it('the guard is offered only where Harnu enforces it: a per-call client without the guard hook reads refused', async () => {
    const other = await gatesWith((m) => {
      m.provider = 'copilot'
      m.toolCallGate = 'per-call'
    })
    expect(other.orchestratorGuard).toEqual({ on: false, whenOff: 'refused' })
  })

  it('Codex offers the guard only for a session whose hook is trusted (T545 F6)', () => {
    // On in the manifest it would be on for every session, trusted or not, and arming would not ask.
    expect(CODEX_MANIFEST_DEFAULTS.toolCallGate).toBe('none')
    const gates = capabilityGates({ ...CODEX_MANIFEST_DEFAULTS, cliVersion: '0.180.0' })
    expect(gates.orchestratorGuard).toEqual({ on: false, whenOff: 'refused' })
    expect(withToolCallGate(gates).orchestratorGuard).toEqual({ on: true })
  })

  it('usage panels and history: hidden with no usage; live keeps the panels and hides history', async () => {
    const none = await gatesWith((m) => (m.usage = 'none'))
    expect(none.usagePanels).toEqual({ on: false, whenOff: 'hidden' })
    expect(none.usageHistory).toEqual({ on: false, whenOff: 'hidden' })
    othersUnchanged(none, 'usagePanels', 'usageHistory')

    const live = await gatesWith((m) => (m.usage = 'live'))
    expect(live.usagePanels).toEqual({ on: true })
    expect(live.usageHistory).toEqual({ on: false, whenOff: 'hidden' })
    othersUnchanged(live, 'usageHistory')
  })

  it('"Active elsewhere": a server-only scope still shows external sessions', async () => {
    expect((await gatesWith((m) => (m.externalSessions = 'own-server'))).activeElsewhere).toEqual({
      on: true
    })
  })

  it('"No signal" deadline: always declared, and read from the manifest', async () => {
    const g = await gatesWith((m) => (m.liveness.firstEventMs = 10_000))
    expect(g.noSignalDeadlineMs).toBe(10_000)
    othersUnchanged(g, 'noSignalDeadlineMs')
  })

  it('model field: the adapter’s list replaces free text', async () => {
    const g = await gatesWith((m) => (m.launch.models = ['m-1', 'm-2']))
    expect(g.modelChoices).toEqual(['m-1', 'm-2'])
    othersUnchanged(g, 'modelChoices')
  })

  it('permission posture field: postures the adapter does not list are hidden', async () => {
    const g = await gatesWith((m) => (m.launch.postures = ['ask', 'plan']))
    expect(g.postures).toEqual(['ask', 'plan'])
    othersUnchanged(g, 'postures')
  })

  it.todo(
    'Config tab: reads the adapter’s config descriptor (RFC §5.13), which the ADR-0028 §9 manifest does not carry yet'
  )
})

describe('a provider with every flag off', () => {
  it('turns every feature off, and never shows a confident wrong answer', async () => {
    const g = capabilityGates(await createFakeAdapter(BARE_MANIFEST).probe())
    const off = Object.entries(g).filter(([, v]) => v && typeof v === 'object' && 'on' in v)
    expect(off.length).toBeGreaterThan(0)
    for (const [k, v] of off) expect((v as Gate).on, k).toBe(false)
    expect(g.taskStateAfterRestart).toEqual({ on: false, whenOff: 'unknown' })
  })
})

describe('DEFAULT_CLIENT_BEFORE_LOAD', () => {
  it("matches Claude's real manifest on every field but the version ones, so the pre-load gates never drift", () => {
    const pick = (m: Omit<CapabilityManifest, 'cliVersion'>): Record<string, unknown> => {
      const { testedRange: _r, withinTestedRange: _w, ...rest } = m as Record<string, unknown>
      delete rest.cliVersion
      return rest
    }
    expect(pick(DEFAULT_CLIENT_BEFORE_LOAD)).toEqual(pick(CLAUDE_MANIFEST_DEFAULTS))
  })
})
