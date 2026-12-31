/**
 * T545 stp-18: which provider gates the shell parks. Only the call's approval gate (`PreToolUse`, or
 * `PermissionRequest` for a Copilot MCP tool) of a client that is on and whose manifest says `answersApprovals` with `toolCallGate: 'per-call'`; never Claude's, never a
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
  // The row a fresh launch shows under until its PTY is re-keyed.
  rowKeyOf: (address: string) => `row-of-${address}`,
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
import {
  normalizeCopilotHook,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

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
const pendingRows = (): unknown[] =>
  sent.filter((e) => e.ch === 'hook:approval:pending').map((e) => e.payload)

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

  it('leaves a non-MCP PermissionRequest to the client', async () => {
    expect(await askOperator('copilot', gate('copilot', 'PermissionRequest'))).toBeNull()
    expect(sent).toEqual([])
  })

  it('holds a Copilot MCP call once: preToolUse answers no decision, permissionRequest parks', async () => {
    // The real normalizer marks the MCP call; preToolUse `server-tool`, permissionRequest `server/tool`.
    const pre = normalizeCopilotHook('preToolUse', {
      sessionId: ID,
      toolName: 'stub-stub_ping',
      toolArgs: { q: 'hi' }
    })!
    const perm = normalizeCopilotHook('permissionRequest', {
      sessionId: ID,
      toolName: 'stub/stub_ping',
      toolInput: { q: 'hi' }
    })!
    expect(await askOperator('copilot', pre)).toBeNull()
    expect(sent).toEqual([])
    const answer = askOperator('copilot', perm)
    await vi.waitFor(() => expect(pendingRows()).toHaveLength(1))
    // The row the sidebar shows, not the address (review of #528); a re-hydration says the same.
    expect(pendingRows()[0]).toMatchObject({
      sessionId: expect.stringMatching(/^row-of-copilot:/)
    })
    expect(handlers.get('hook:approvals:list')?.({})).toMatchObject([
      { sessionId: expect.stringMatching(/^row-of-copilot:/) }
    ])
    const { requestId, toolName } = pendingRows()[0] as { requestId: string; toolName: string }
    expect(toolName).toBe('stub-stub_ping')
    respond({ requestId, decision: 'deny' })
    const decision = await answer
    expect(decision).toEqual({ permissionDecision: 'deny', by: 'approval-inbox' })
    expect(JSON.parse(serializeCopilotDecision('PermissionRequest', decision))).toEqual({
      behavior: 'deny',
      message: 'Denied in Harnu'
    })
    // One call, one row.
    expect(pendingRows()).toHaveLength(1)
  })

  it('a non-MCP Copilot tool still parks on preToolUse', async () => {
    const pre = normalizeCopilotHook('preToolUse', {
      sessionId: ID,
      toolName: 'bash',
      toolArgs: { command: 'ls' }
    })!
    const answer = askOperator('copilot', pre)
    await vi.waitFor(() => expect(pendingRows()).toHaveLength(1))
    const { requestId } = pendingRows()[0] as { requestId: string }
    respond({ requestId, decision: 'allow' })
    expect(await answer).toEqual({ permissionDecision: 'allow', by: 'approval-inbox' })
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
