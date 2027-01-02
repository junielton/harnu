/**
 * T545 D4 (spec §5.14, RFC §5.13): Settings → Clients' capability matrix is built only from each
 * client's gates, so it cannot disagree with what the app does.
 */
import { describe, it, expect } from 'vitest'
import type { ClientInfo } from '../src/shared/agent-adapter'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'
import { COPILOT_MANIFEST_DEFAULTS } from '../src/main/providers/copilot/adapter'
import { ANTIGRAVITY_MANIFEST_DEFAULTS } from '../src/main/providers/antigravity/adapter'
import { CODEX_CLIENT_STATICS, CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { capabilityGates, type CapabilityGates } from '../src/shared/capability-gates'
import { CLIENT_FEATURES } from '../src/renderer/src/lib/client-choice'
import { matrixRows } from '../src/renderer/src/lib/client-matrix'

const info = (provider: string, manifest: ClientInfo['manifest']): ClientInfo => ({
  provider,
  displayName: provider,
  installCommand: null,
  resumeCommand: null,
  experimental: provider !== 'claude',
  enabled: true,
  enabledAfterRestart: true,
  installed: true,
  cliVersion: '1.0.0',
  manifest
})
const CLAUDE = info('claude', {
  ...structuredClone(CLAUDE_MANIFEST_DEFAULTS),
  cliVersion: '2.1.300'
})
const COPILOT = info('copilot', {
  ...structuredClone(COPILOT_MANIFEST_DEFAULTS),
  cliVersion: '1.0.124'
})

const column = (infos: ClientInfo[], provider: string) =>
  Object.fromEntries(
    matrixRows(infos).map((r) => {
      const c = r.cells.find((x) => x.provider === provider)!
      return [r.key, c.on ? 'on' : c.whenOff]
    })
  )

describe('matrixRows', () => {
  it('has one row per client feature, in order, and one cell per client', () => {
    const rows = matrixRows([CLAUDE, COPILOT])
    expect(rows.map((r) => r.key)).toEqual([...CLIENT_FEATURES])
    for (const r of rows) expect(r.cells.map((c) => c.provider)).toEqual(['claude', 'copilot'])
  })

  it('Claude is on everywhere but the Approval Inbox, which it asks in its own UI (T545 stp-18)', () => {
    const claude = column([CLAUDE], 'claude')
    expect(claude.approvalInbox).toBe('approvals-in-client')
    const { approvalInbox: _inbox, ...rest } = claude
    expect(Object.values(rest).every((v) => v === 'on')).toBe(true)
  })

  it('Copilot and Antigravity show Inbox approvals; Claude does not', () => {
    const AGY = info('antigravity', {
      ...structuredClone(ANTIGRAVITY_MANIFEST_DEFAULTS),
      cliVersion: '1.5.30'
    })
    const all = [CLAUDE, COPILOT, AGY]
    expect(column(all, 'claude').approvalInbox).toBe('approvals-in-client')
    expect(column(all, 'copilot').approvalInbox).toBe('on')
    expect(column(all, 'antigravity').approvalInbox).toBe('on')
  })

  it('a client whose sessions are held once its hook is trusted says so (T545 F6)', () => {
    const codex = info('codex', {
      ...structuredClone(CODEX_MANIFEST_DEFAULTS),
      cliVersion: '0.180.0'
    })
    expect(column([{ ...codex, hookNeedsTrust: true }], 'codex').orchestratorGuard).toBe(
      'until-trusted'
    )
    expect(CODEX_CLIENT_STATICS.hookNeedsTrust).toBe(true)
  })

  it("Copilot's column is what its gates say", () => {
    expect(column([COPILOT], 'copilot')).toEqual({
      approvalInbox: 'on',
      fork: 'hidden',
      resume: 'on',
      usagePanels: 'hidden',
      observeWorker: 'on',
      actWorker: 'refused',
      messageSession: 'on',
      orchestratorGuard: 'refused',
      environmentDoc: 'not-delivered',
      mcpVerbs: 'not-registered',
      activeElsewhere: 'on'
    })
  })

  describe('Codex (T545 F7)', () => {
    const manifest = { ...structuredClone(CODEX_MANIFEST_DEFAULTS), cliVersion: '0.180.0' }

    it('its column is what its manifest declares', () => {
      expect(column([info('codex', manifest)], 'codex')).toEqual({
        approvalInbox: 'on',
        fork: 'on',
        resume: 'on',
        usagePanels: 'on',
        observeWorker: 'refused',
        actWorker: 'refused',
        messageSession: 'on', // T545 F10
        orchestratorGuard: 'refused',
        environmentDoc: 'on',
        mcpVerbs: 'on',
        activeElsewhere: 'on'
      })
    })

    it('every cell is the gate its features read, whatever the manifest turns on later', () => {
      const later = [
        manifest,
        { ...manifest, toolCallGate: 'per-call' as const },
        { ...manifest, headless: true, receivesMessages: true },
        { ...manifest, fork: false, usage: 'none' as const, mcpRegistration: 'none' as const }
      ]
      for (const m of later) {
        const gates = capabilityGates(m)
        const cells = column([info('codex', m)], 'codex')
        for (const key of CLIENT_FEATURES) {
          const gate = gates[key as keyof CapabilityGates] as { on: boolean; whenOff?: string }
          expect(cells[key], key).toBe(gate.on ? 'on' : gate.whenOff)
        }
      }
    })
  })

  it('flipping one manifest flag flips exactly one cell', () => {
    const before = column([CLAUDE], 'claude')
    const forkless = info('claude', { ...CLAUDE.manifest!, fork: false })
    const after = column([forkless], 'claude')
    const changed = Object.keys(before).filter((k) => before[k] !== after[k])
    expect(changed).toEqual(['fork'])
  })

  it('a client whose manifest has not landed reads unknown, never a guess', () => {
    const pending = info('copilot', null)
    expect(Object.values(column([pending], 'copilot')).every((v) => v === 'unknown')).toBe(true)
  })
})
