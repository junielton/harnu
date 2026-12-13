/**
 * T545 stp-18: the Approval Inbox for Copilot and Antigravity gates. A provider `PreToolUse` gate is
 * held for the operator; Allow and Deny go back in each client's own shape (Copilot's
 * `permissionDecision`, Antigravity's D-5 `auto_approve` / `deny` with a reason). No answer in the
 * window, an error, or a session that ended answers `{}` so the client's own prompt asks: never an
 * allow the operator did not give. Claude Code's `/hook` stays as main left it: no decision.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))

import { startHookServer, type BridgeEvent } from '../src/main/hook-bridge'
import type { HookDecision, HookSource, NormalizedHook } from '../src/main/hook-source'
import {
  normalizeCopilotHook,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'
import {
  normalizeAntigravityHook,
  serializeAntigravityDecision
} from '../src/main/providers/antigravity/hook-events'
import {
  APPROVAL_WINDOW_MS,
  createApprovalInbox,
  type ApprovalInbox
} from '../src/main/provider-approvals-core'
import { holdsApprovals } from '../src/main/provider-approvals'
import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'
import { ALL_OFF_MANIFEST } from '../src/shared/capability-gates'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'

const TOKEN = 'approvals-test-token'
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const NONCE = 'a'.repeat(32)

const HOOKS: Record<string, Pick<HookSource, 'normalizeHook' | 'serializeDecision'>> = {
  copilot: { normalizeHook: normalizeCopilotHook, serializeDecision: serializeCopilotDecision },
  antigravity: {
    normalizeHook: normalizeAntigravityHook,
    serializeDecision: serializeAntigravityDecision
  }
}

function post(
  port: number,
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; text: string; proof?: string }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(data),
          ...headers
        }
      },
      (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => {
          const proof = res.headers[AGENT_REPLY_PROOF_HEADER]
          resolve({
            status: res.statusCode ?? 0,
            text,
            ...(typeof proof === 'string' ? { proof } : {})
          })
        })
      }
    )
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

const copilotGate = { sessionId: ID, toolName: 'bash', toolArgs: { command: 'rm -rf build' } }
const agyGate = { conversationId: ID, toolCall: { name: 'run_command', args: { command: 'ls' } } }

let close: (() => Promise<void>) | null = null
let inbox: ApprovalInbox
let sent: Array<{ channel: string; payload: unknown }>

beforeEach(() => {
  sent = []
  inbox = createApprovalInbox({
    send: (channel, payload) => sent.push({ channel, payload }),
    windowMs: 200
  })
})
afterEach(async () => {
  inbox.close()
  if (close) await close()
  close = null
})

async function server(
  askOperator?: (provider: string, n: NormalizedHook) => Promise<HookDecision | null>,
  stamped: string[] = []
): Promise<{ port: number; events: BridgeEvent[] }> {
  const events: BridgeEvent[] = []
  const s = await startHookServer((ev) => events.push(ev), TOKEN, {
    agentHooks: (provider) => HOOKS[provider] ?? null,
    ownAnswerAllowed: (provider, nativeId) => provider === 'copilot' && stamped.includes(nativeId),
    askOperator:
      askOperator ??
      (async (provider, n) => {
        // The same gate rule as the shell's askOperator: the call's approval gate only.
        if (n.gate !== (n.approvalGate ?? 'PreToolUse')) return null
        const a = await inbox.park(provider, n.body)
        return a ? { permissionDecision: a, by: 'approval-inbox' } : null
      })
  })
  close = s.close
  return { port: s.port, events }
}

/** Answer the next request that shows up in the inbox. */
async function answerNext(decision: 'allow' | 'deny'): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const [first] = inbox.list()
    if (first) {
      expect(inbox.respond(first.requestId, decision)).toBe(true)
      return first.requestId
    }
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('nothing was parked')
}

describe('provider route: the operator answers a gate', () => {
  it('Copilot Allow answers permissionDecision allow, with the E4 proof echoed', async () => {
    const { port } = await server()
    const reply = post(port, `/agent/copilot/${TOKEN}/preToolUse`, copilotGate, {
      [AGENT_REPLY_NONCE_HEADER]: NONCE
    })
    await answerNext('allow')
    expect(await reply).toEqual({
      status: 200,
      text: JSON.stringify({ permissionDecision: 'allow' }),
      proof: NONCE
    })
  })

  it('Copilot Deny answers deny with a reason', async () => {
    const { port } = await server()
    const reply = post(port, `/agent/copilot/${TOKEN}/preToolUse`, copilotGate)
    await answerNext('deny')
    expect(JSON.parse((await reply).text)).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: 'Denied in Harnu'
    })
  })

  it('Antigravity Allow answers auto_approve and Deny answers deny with a reason (D-5)', async () => {
    const { port } = await server()
    const allowed = post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, agyGate)
    await answerNext('allow')
    expect(JSON.parse((await allowed).text)).toEqual({ decision: 'auto_approve' })
    const denied = post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, agyGate)
    await answerNext('deny')
    expect(JSON.parse((await denied).text)).toEqual({ decision: 'deny', reason: 'Denied in Harnu' })
  })

  it('the parked row carries the client, folder, tool and its input', async () => {
    const { port } = await server()
    const reply = post(port, `/agent/copilot/${TOKEN}/preToolUse`, { ...copilotGate, cwd: '/w/a' })
    await vi.waitFor(() => expect(inbox.list()).toHaveLength(1))
    expect(inbox.list()[0]).toMatchObject({
      sessionId: `copilot:${ID}`,
      provider: 'copilot',
      cwd: '/w/a',
      toolName: 'bash',
      toolInput: { command: 'rm -rf build' },
      summary: 'bash(rm -rf build)'
    })
    expect(sent[0]?.channel).toBe('hook:approval:pending')
    await answerNext('allow')
    await reply
  })
})

describe('provider route: a Copilot MCP call asks once, at permissionRequest', () => {
  const mcpPre = { sessionId: ID, toolName: 'stub-stub_ping', toolArgs: { q: 'hi' } }
  const mcpPerm = { sessionId: ID, toolName: 'stub/stub_ping', toolInput: { q: 'hi' } }

  it('preToolUse answers {} at once and parks nothing', async () => {
    const { port } = await server()
    const r = await post(port, `/agent/copilot/${TOKEN}/preToolUse`, mcpPre)
    expect(r.text).toBe('{}')
    expect(sent).toEqual([])
  })

  it('preToolUse then permissionRequest: one row, Allow answers behavior allow', async () => {
    const { port } = await server()
    expect((await post(port, `/agent/copilot/${TOKEN}/preToolUse`, mcpPre)).text).toBe('{}')
    const reply = post(port, `/agent/copilot/${TOKEN}/permissionRequest`, mcpPerm, {
      [AGENT_REPLY_NONCE_HEADER]: NONCE
    })
    await answerNext('allow')
    expect(await reply).toEqual({
      status: 200,
      text: JSON.stringify({ behavior: 'allow' }),
      proof: NONCE
    })
    expect(sent.filter((e) => e.channel === 'hook:approval:pending')).toHaveLength(1)
  })

  it('permissionRequest Deny answers behavior deny with a message', async () => {
    const { port } = await server()
    const reply = post(port, `/agent/copilot/${TOKEN}/permissionRequest`, mcpPerm)
    await answerNext('deny')
    expect(JSON.parse((await reply).text)).toEqual({
      behavior: 'deny',
      message: 'Denied in Harnu'
    })
  })

  it('permissionRequest with no answer in time answers {}', async () => {
    const { port } = await server()
    expect((await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, mcpPerm)).text).toBe('{}')
    expect(inbox.list()).toEqual([])
  })

  it('a non-MCP permissionRequest (after a preToolUse timeout) is left to the client', async () => {
    const { port } = await server()
    const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'bash',
      toolInput: { command: 'ls' }
    })
    expect(r.text).toBe('{}')
    expect(sent).toEqual([])
  })
})

describe('provider route: no answer, or any error, lets the client ask', () => {
  it('a timeout answers {} and the row leaves Needs you as timed out', async () => {
    const { port } = await server()
    const r = await post(port, `/agent/copilot/${TOKEN}/preToolUse`, copilotGate)
    expect(r.text).toBe('{}')
    expect(inbox.list()).toEqual([])
    const resolved = sent.find((e) => e.channel === 'hook:approval:resolved')
    expect(resolved?.payload).toMatchObject({ by: 'timeout' })
  })

  it('a click after the timeout answers nothing', async () => {
    const { port } = await server()
    await post(port, `/agent/copilot/${TOKEN}/preToolUse`, copilotGate)
    const pending = sent.find((e) => e.channel === 'hook:approval:pending')
    const id = (pending?.payload as { requestId: string }).requestId
    expect(inbox.respond(id, 'allow')).toBe(false)
  })

  it('a throwing or rejecting askOperator answers {}', async () => {
    const { port } = await server(() => {
      throw new Error('boom')
    })
    expect((await post(port, `/agent/copilot/${TOKEN}/preToolUse`, copilotGate)).text).toBe('{}')
    await close?.()
    const s2 = await server(async () => Promise.reject(new Error('later boom')))
    expect((await post(s2.port, `/agent/copilot/${TOKEN}/preToolUse`, copilotGate)).text).toBe('{}')
  })

  it('a session that ends under its request answers {} as cancelled', async () => {
    const { port } = await server()
    const reply = post(port, `/agent/copilot/${TOKEN}/preToolUse`, copilotGate)
    await vi.waitFor(() => expect(inbox.list()).toHaveLength(1))
    expect(inbox.cancelFor(`copilot:${ID}`)).toBe(1)
    expect((await reply).text).toBe('{}')
    expect(sent.at(-1)?.payload).toMatchObject({ by: 'cancelled' })
  })

  it('a non-gate event is never parked', async () => {
    const ask = vi.fn(async () => ({ permissionDecision: 'allow' as const, by: 'x' }))
    const { port } = await server(ask)
    expect((await post(port, `/agent/copilot/${TOKEN}/sessionStart`, { sessionId: ID })).text).toBe(
      '{}'
    )
    expect(ask).not.toHaveBeenCalled()
  })

  it('D7: the adapter own answer still wins, without asking the operator', async () => {
    const ask = vi.fn(async () => null)
    const { port } = await server(ask, [ID])
    const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'harnu/message_read',
      toolInput: {}
    })
    expect(JSON.parse(r.text)).toEqual({ behavior: 'allow' })
    expect(ask).not.toHaveBeenCalled()
  })
})

describe("Claude Code's /hook answers no decision", () => {
  it('a PreToolUse on /hook answers {} and never reaches the inbox', async () => {
    const ask = vi.fn(async () => ({ permissionDecision: 'allow' as const, by: 'x' }))
    const { port } = await server(ask)
    const r = await post(port, `/hook/${TOKEN}/PreToolUse/Bash`, {
      session_id: 'c0ffee00-0000-4000-8000-000000000000',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf build' }
    })
    expect(r).toEqual({ status: 200, text: '{}' })
    expect(ask).not.toHaveBeenCalled()
    expect(inbox.list()).toEqual([])
  })
})

describe('which manifests hold approvals', () => {
  it('per-call and answersApprovals: held; Claude and an all-off client: not held', () => {
    expect(
      holdsApprovals({ ...ALL_OFF_MANIFEST, answersApprovals: true, toolCallGate: 'per-call' })
    ).toBe(true)
    expect(
      holdsApprovals({ ...ALL_OFF_MANIFEST, answersApprovals: true, toolCallGate: 'rules' })
    ).toBe(false)
    expect(
      holdsApprovals({ ...ALL_OFF_MANIFEST, answersApprovals: false, toolCallGate: 'per-call' })
    ).toBe(false)
    expect(holdsApprovals({ ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: null })).toBe(false)
    expect(holdsApprovals(null)).toBe(false)
  })

  it('keeps the shared 3.5 s Inbox window', () => {
    expect(APPROVAL_WINDOW_MS).toBe(3500)
  })
})
