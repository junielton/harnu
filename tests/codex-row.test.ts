/**
 * T545 F7: what a Codex row offers, from Codex's own manifest through the gates every screen reads. A
 * capability that a later unit turns on shows without a change to a screen.
 */
import { describe, expect, it, vi } from 'vitest'
import { capabilityGates } from '../src/shared/capability-gates'
import { CODEX_MANIFEST_DEFAULTS } from '../src/main/providers/codex/adapter'
import { CODEX_CLIENT_STATICS } from '../src/main/providers/codex/adapter'
import { sessionActionVisible } from '../src/renderer/src/composables/useSessionActions'
import { dotFor } from '../src/renderer/src/components/session-dot'
import {
  agentsShown,
  resumeCommandFor,
  sessionToggleVisible
} from '../src/renderer/src/lib/session-limits'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const CODEX = capabilityGates({ ...CODEX_MANIFEST_DEFAULTS, cliVersion: '0.180.0' })
const ROW = { synthetic: false, live: true, taskState: undefined, shellTerminal: false }

describe('a Codex row', () => {
  it('offers a fork, which F5 built', () => {
    expect(sessionActionVisible('fork', { ...ROW, gates: CODEX })).toBe(true)
  })

  it('opens again once it ended', () => {
    const ended = { ...ROW, live: false, taskState: 'completed' as const }
    expect(sessionActionVisible('restart', { ...ended, gates: CODEX })).toBe(true)
  })

  // The manifest alone offers none. Promote comes per session, once that session's hook is trusted (F6).
  it('offers no Promote to orchestrator from the manifest', () => {
    expect(sessionToggleVisible('orchestrator', CODEX, true)).toBe(false)
    const guarded = { ...CODEX, orchestratorGuard: { ...CODEX.orchestratorGuard, on: true } }
    expect(sessionToggleVisible('orchestrator', guarded, true)).toBe(true)
  })

  it('offers no Remote control, a launch flag of Claude', () => {
    expect(sessionToggleVisible('remoteControl', CODEX, true)).toBe(false)
  })

  it('shows no subagents', () => {
    expect(agentsShown(['a'], CODEX)).toEqual([])
  })

  it('offers nothing that needs a transcript Harnu reads', () => {
    for (const a of ['openToSide', 'copyTranscriptPath', 'copyContextDigest', 'delete'] as const)
      expect(sessionActionVisible(a, { ...ROW, gates: CODEX }), a).toBe(false)
  })

  it('reads unknown after a restart, until Harnu hears from it', () => {
    for (const activity of ['idle', 'working', 'stuck'] as const)
      expect(dotFor(undefined, 'idle', activity, undefined, undefined, CODEX)).toBe('unknown')
    expect(dotFor('working', 'idle', 'idle', undefined, undefined, CODEX)).not.toBe('unknown')
    expect(dotFor('idle', 'idle', 'idle', undefined, undefined, CODEX)).toBe('idle')
  })

  it('names how to resume it in a plain terminal', () => {
    expect(resumeCommandFor(CODEX_CLIENT_STATICS as never, 'abc')).toBe('codex resume abc')
  })
})
