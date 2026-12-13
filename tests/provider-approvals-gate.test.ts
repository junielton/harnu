/**
 * T545 stp-18: which provider gates the shell parks. Only a `PreToolUse` gate of a client that is on
 * and whose manifest says `answersApprovals` with `toolCallGate: 'per-call'`; never Claude's, never a
 * client that is off. The IPC answer goes back through `hook:respond`, validated first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CapabilityManifest } from '../src/shared/agent-adapter'
import { ALL_OFF_MANIFEST } from '../src/shared/capability-gates'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => unknown) => handlers.set(ch, fn),
    removeHandler: (ch: string) => handlers.delete(ch)
  }
}))

let enabled: string[] = []
let manifests: Record<string, CapabilityManifest | null> = {}
vi.mock('../src/main/adapter-registry', () => ({
  knownProviders: () => ['claude', ...enabled],
  clientInfos: () =>
    Object.entries(manifests).map(([provider, manifest]) => ({ provider, manifest })),
  probeManifest: async (p: string) => manifests[p] ?? Promise.reject(new Error('no probe'))
}))
let sinks: Array<(r: unknown) => void> = []
vi.mock('../src/main/adapter-router', () => ({
  addRouterSink: (fn: (r: unknown) => void) => {
    sinks.push(fn)
    return () => (sinks = sinks.filter((s) => s !== fn))
  }
}))

import {
  askOperator,
  closeProviderApprovals,
  registerProviderApprovals
} from '../src/main/provider-approvals'
import type { NormalizedHook } from '../src/main/hook-source'

const PER_CALL: CapabilityManifest = {
  ...ALL_OFF_MANIFEST,
  answersApprovals: true,
  toolCallGate: 'per-call'
}
const sent: Array<{ ch: string; payload: unknown }> = []
const win = {
  isDestroyed: () => false,
  webContents: { send: (ch: string, payload: unknown) => sent.push({ ch, payload }) }
}

const gate = (provider: string, g: NormalizedHook['gate'] = 'PreToolUse'): NormalizedHook => ({
  sessionId: 'x',
  event: 'preToolUse',
  gate: g,
  body: { session_id: `${provider}:x`, tool_name: 'bash', tool_input: { command: 'ls' } }
})

const respond = (payload: unknown): unknown => handlers.get('hook:respond')?.({}, payload)

beforeEach(() => {
  closeProviderApprovals()
  handlers.clear()
  sinks = []
  sent.length = 0
  enabled = ['copilot', 'antigravity']
  manifests = { claude: PER_CALL, copilot: PER_CALL, antigravity: PER_CALL }
  registerProviderApprovals(() => win as never)
})

describe('askOperator', () => {
  it('parks a Copilot PreToolUse and answers the operator Allow', async () => {
    const answer = askOperator('copilot', gate('copilot'))
    await vi.waitFor(() => expect(sent.some((e) => e.ch === 'hook:approval:pending')).toBe(true))
    const { requestId } = sent[0].payload as { requestId: string }
    expect(respond({ requestId, decision: 'allow' })).toEqual({ ok: true })
    expect(await answer).toEqual({ permissionDecision: 'allow', by: 'approval-inbox' })
    // A second click on the settled request answers nothing.
    expect(respond({ requestId, decision: 'deny' })).toEqual({ ok: false })
  })

  it('never parks a Claude gate, even with a per-call manifest', async () => {
    expect(await askOperator('claude', gate('claude'))).toBeNull()
    expect(sent).toEqual([])
  })

  it('never parks a gate of a client that is off', async () => {
    enabled = ['antigravity']
    expect(await askOperator('copilot', gate('copilot'))).toBeNull()
    expect(sent).toEqual([])
  })

  it('never parks when the manifest does not answer approvals per call', async () => {
    manifests.antigravity = { ...PER_CALL, toolCallGate: 'none' }
    expect(await askOperator('antigravity', gate('antigravity'))).toBeNull()
    manifests.copilot = { ...PER_CALL, answersApprovals: false }
    expect(await askOperator('copilot', gate('copilot'))).toBeNull()
    expect(sent).toEqual([])
  })

  it('leaves PermissionRequest to the client', async () => {
    expect(await askOperator('copilot', gate('copilot', 'PermissionRequest'))).toBeNull()
    expect(sent).toEqual([])
  })

  it('a session.ended cancels its request with no decision', async () => {
    const answer = askOperator('copilot', gate('copilot'))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    for (const s of sinks) s({ address: 'copilot:x', event: { type: 'session.ended' } })
    expect(await answer).toBeNull()
    expect(sent.at(-1)).toMatchObject({
      ch: 'hook:approval:resolved',
      payload: { by: 'cancelled' }
    })
  })

  it('validates hook:respond before it touches the map', () => {
    expect(respond({ requestId: '', decision: 'allow' })).toEqual({ ok: false })
    expect(respond({ requestId: 'r', decision: 'maybe' })).toEqual({ ok: false })
    expect(respond(null)).toEqual({ ok: false })
  })

  it('teardown settles a parked gate with no decision', async () => {
    const answer = askOperator('copilot', gate('copilot'))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    closeProviderApprovals()
    expect(await answer).toBeNull()
  })
})
