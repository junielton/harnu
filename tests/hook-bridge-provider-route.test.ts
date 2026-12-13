/**
 * T545 D1: the hook bridge's provider route, `POST /agent/<provider>/<token>/<event>`. Same guards
 * as `/hook`; the provider's adapter normalizes the body and writes the reply. The session is keyed
 * by its address (`copilot:<uuid>`), and a gate a resolver leaves undecided, or one that fails,
 * answers `{}` so Copilot's own prompt asks: the bridge never fails open into an allow.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))

import { startHookServer, type BridgeEvent } from '../src/main/hook-bridge'
import type { HookSource } from '../src/main/hook-source'
import type { HookRequest, Resolver } from '../src/main/responder-dispatch'
import { parseApprovalBody } from '../src/main/approval-parse'
import {
  normalizeCopilotHook,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'
import {
  normalizeAntigravityHook,
  serializeAntigravityDecision
} from '../src/main/providers/antigravity/hook-events'

const agyHooks: Pick<HookSource, 'normalizeHook' | 'serializeDecision'> = {
  normalizeHook: normalizeAntigravityHook,
  serializeDecision: serializeAntigravityDecision
}

import { AGENT_REPLY_NONCE_HEADER, AGENT_REPLY_PROOF_HEADER } from '../src/shared/agent-reply-proof'

const TOKEN = 'route-test-token'
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

const copilotHooks: Pick<HookSource, 'normalizeHook' | 'serializeDecision'> = {
  normalizeHook: normalizeCopilotHook,
  serializeDecision: serializeCopilotDecision
}

function post(
  port: number,
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; text: string; reply?: string }> {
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
            ...(typeof proof === 'string' ? { reply: proof } : {})
          })
        })
      }
    )
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

let close: (() => Promise<void>) | null = null
afterEach(async () => {
  if (close) await close()
  close = null
})

async function server(opts: {
  mode?: 'off' | 'shadow' | 'active'
  resolvers?: Resolver[]
  enabled?: boolean
  /** T545 D7: the sessions launched with the message tool, by native id. */
  stamped?: string[]
}): Promise<{ port: number; events: BridgeEvent[]; requests: HookRequest[] }> {
  const events: BridgeEvent[] = []
  const requests: HookRequest[] = []
  const resolvers = (opts.resolvers ?? []).map((r) => ({
    ...r,
    resolve: (req: HookRequest, signal: AbortSignal) => {
      requests.push(req)
      return r.resolve(req, signal)
    }
  }))
  const s = await startHookServer((ev) => events.push(ev), TOKEN, {
    getMode: () => opts.mode ?? 'off',
    registry: { list: () => resolvers },
    agentHooks: (provider) =>
      opts.enabled === false
        ? null
        : provider === 'copilot'
          ? copilotHooks
          : provider === 'antigravity'
            ? agyHooks
            : null,
    ownAnswerAllowed: (provider, nativeId) =>
      provider === 'copilot' && (opts.stamped ?? []).includes(nativeId)
  })
  close = s.close
  return { port: s.port, events, requests }
}

const decide = (d: 'allow' | 'deny'): Resolver => ({
  id: 'test',
  priority: 1,
  resolve: () => ({ permissionDecision: d, reason: 'r', by: 'test' })
})

describe('POST /agent/<provider>/<token>/<event>', () => {
  it('a provider whose client is off, or unknown: 404, nothing ingested', async () => {
    const { port, events } = await server({ enabled: false })
    expect(
      (await post(port, `/agent/copilot/${TOKEN}/sessionStart`, { sessionId: ID })).status
    ).toBe(404)
    expect((await post(port, `/agent/codex/${TOKEN}/sessionStart`, { sessionId: ID })).status).toBe(
      404
    )
    expect(events).toEqual([])
  })

  it('bad token: 403; non-loopback Host: 403', async () => {
    const { port } = await server({})
    expect((await post(port, `/agent/copilot/nope/sessionStart`, { sessionId: ID })).status).toBe(
      403
    )
    expect(
      (
        await post(
          port,
          `/agent/copilot/${TOKEN}/sessionStart`,
          { sessionId: ID },
          { host: 'evil.example' }
        )
      ).status
    ).toBe(403)
  })

  it('sessionStart is ingested under copilot:<id> and answers {}', async () => {
    const { port, events } = await server({})
    const r = await post(port, `/agent/copilot/${TOKEN}/sessionStart`, { sessionId: ID, cwd: '/w' })
    expect(r).toEqual({ status: 200, text: '{}' })
    expect(events).toEqual([
      expect.objectContaining({
        sessionId: `copilot:${ID}`,
        provider: 'copilot',
        nativeId: ID,
        event: 'sessionStart',
        payload: { cwd: '/w' }
      })
    ])
  })

  it('a body Harnu cannot attribute: 200 {} and nothing ingested', async () => {
    const { port, events } = await server({ mode: 'active', resolvers: [decide('deny')] })
    expect(await post(port, `/agent/copilot/${TOKEN}/preToolUse`, { toolName: 'bash' })).toEqual({
      status: 200,
      text: '{}'
    })
    expect(events).toEqual([])
  })

  it('preToolUse with the responder off answers {}', async () => {
    const { port, requests } = await server({ mode: 'off', resolvers: [decide('deny')] })
    const r = await post(port, `/agent/copilot/${TOKEN}/preToolUse`, {
      sessionId: ID,
      toolName: 'bash'
    })
    expect(r.text).toBe('{}')
    expect(requests).toEqual([])
  })

  it('preToolUse denied by a resolver answers in Copilot shape, with the normalized request', async () => {
    const { port, requests } = await server({ mode: 'active', resolvers: [decide('deny')] })
    const r = await post(port, `/agent/copilot/${TOKEN}/preToolUse`, {
      sessionId: ID,
      cwd: '/w',
      toolName: 'stub-stub_ping',
      toolArgs: { a: 1 }
    })
    expect(JSON.parse(r.text)).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: 'r'
    })
    expect(requests[0]).toMatchObject({
      sessionId: `copilot:${ID}`,
      event: 'PreToolUse',
      toolName: 'stub-stub_ping',
      toolInput: { a: 1 }
    })
  })

  it('permissionRequest allowed answers {"behavior":"allow"}', async () => {
    const { port } = await server({ mode: 'active', resolvers: [decide('allow')] })
    const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'stub/stub_ping',
      toolInput: {}
    })
    expect(JSON.parse(r.text)).toEqual({ behavior: 'allow' })
  })

  // T545 D7 (live check D-11): a session reading its own message. The adapter answers allow itself,
  // no resolver is asked (no Inbox row), and the event moves no state (no needs-input).
  it('permissionRequest for harnu/message_read is allowed by the adapter, with no resolver', async () => {
    const { port, requests, events } = await server({
      mode: 'active',
      resolvers: [decide('deny')],
      stamped: [ID]
    })
    const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'harnu/message_read',
      toolInput: { messageId: 'msg-1a2b3c4d' }
    })
    expect(JSON.parse(r.text)).toEqual({ behavior: 'allow' })
    expect(requests).toEqual([])
    expect(events.map((e) => e.event)).toEqual(['harnuMessageRead'])
  })

  // Review of #563: the adapter's own allow is for a session Harnu launched with the recipient
  // credential, and only while Harnu answers approvals at all.
  it.each(['off', 'shadow'] as const)(
    'in %s mode the read is not answered by Harnu, so Copilot asks as usual',
    async (mode) => {
      const { port, requests, events } = await server({
        mode,
        resolvers: [decide('allow')],
        stamped: [ID]
      })
      const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
        sessionId: ID,
        toolName: 'harnu/message_read',
        toolInput: { messageId: 'msg-1a2b3c4d' }
      })
      expect(r.text).not.toContain('"allow"')
      expect(events.map((e) => e.event)).toEqual(['permissionRequest'])
      if (mode === 'off') expect(requests).toEqual([])
    }
  )

  it('a session not launched with the message tool goes through the ordinary gate', async () => {
    const { port, requests, events } = await server({
      mode: 'active',
      resolvers: [decide('deny')],
      stamped: []
    })
    const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'harnu/message_read',
      toolInput: { messageId: 'msg-1a2b3c4d' }
    })
    expect(requests).toHaveLength(1)
    expect(JSON.parse(r.text)).not.toEqual({ behavior: 'allow' })
    expect(events.map((e) => e.event)).toEqual(['permissionRequest'])
  })

  it('another server named like a prefix of harnu is still asked', async () => {
    const { port, requests } = await server({ mode: 'active', resolvers: [decide('deny')] })
    await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'harnu/get_fleet',
      toolInput: {}
    })
    expect(requests).toHaveLength(1)
  })

  // Copilot names one MCP tool two ways (A4): <server>-<tool> in preToolUse, <server>/<tool> in
  // permissionRequest. The Inbox, and any rule keyed on the name, must see one name.
  it('an MCP tool reaches the resolvers under one name from both events', async () => {
    const { port, requests } = await server({ mode: 'active', resolvers: [decide('allow')] })
    await post(port, `/agent/copilot/${TOKEN}/preToolUse`, {
      sessionId: ID,
      toolName: 'my-server-do_thing',
      toolArgs: '{"q":1}'
    })
    await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'my-server/do_thing',
      toolInput: { q: 1 }
    })
    expect(requests.map((r) => [r.event, r.toolName, r.toolInput])).toEqual([
      ['PreToolUse', 'my-server-do_thing', { q: 1 }],
      ['PermissionRequest', 'my-server-do_thing', { q: 1 }]
    ])
  })

  it('shadow mode never decides', async () => {
    const { port } = await server({ mode: 'shadow', resolvers: [decide('deny')] })
    const r = await post(port, `/agent/copilot/${TOKEN}/preToolUse`, {
      sessionId: ID,
      toolName: 'bash'
    })
    expect(r.text).toBe('{}')
  })

  it('a resolver that throws: the gate answers {} (Copilot asks), never a 5xx', async () => {
    const boom: Resolver = {
      id: 'boom',
      priority: 1,
      resolve: () => {
        throw new Error('x')
      }
    }
    const { port } = await server({ mode: 'active', resolvers: [boom] })
    const r = await post(port, `/agent/copilot/${TOKEN}/preToolUse`, {
      sessionId: ID,
      toolName: 'bash'
    })
    expect(r).toEqual({ status: 200, text: '{}' })
  })

  it('the parked wire names copilot:<id> and the normalized tool name', () => {
    const n = normalizeCopilotHook('permissionRequest', {
      sessionId: ID,
      toolName: 'stub/stub_ping',
      toolInput: { x: 1 }
    })!
    const wire = parseApprovalBody(n.body, {
      requestId: 'r1',
      kind: 'permission_request',
      createdAtMs: 0,
      deadlineMs: 0
    })
    expect(wire.sessionId).toBe(`copilot:${ID}`)
    expect(wire.toolName).toBe('stub-stub_ping')
  })

  it('the Claude /hook route is unchanged', async () => {
    const { port, events } = await server({})
    const r = await post(port, `/hook/${TOKEN}/Stop/_`, { session_id: 'abc' })
    expect(r).toEqual({ status: 200, text: '{}' })
    expect(events[0]).toMatchObject({ sessionId: 'abc', event: 'Stop' })
    expect(events[0].provider).toBeUndefined()
  })
})

/** T545 E4: Antigravity on the same route, with the row id its script wraps each body with. */
describe('POST /agent/antigravity/<token>/<event>', () => {
  const AGY = '16c52828-cdf5-4d3b-a5a2-6135902006f7'
  const ROW = 'synthetic-9b2f1c3e-0000-4000-8000-000000000001'
  const preToolUse = {
    harnuRow: ROW,
    event: {
      conversationId: AGY,
      hookEventName: 'PreToolUse',
      cwd: '/w',
      toolCall: { id: 'c1', name: 'run_command', args: { CommandLine: 'touch done.txt' } }
    }
  }

  it('the first hook carries the row id, so the router can bind the row', async () => {
    const { port, events } = await server({})
    const r = await post(port, `/agent/antigravity/${TOKEN}/SessionStart`, {
      harnuRow: ROW,
      event: { conversationId: AGY, hookEventName: 'SessionStart', cwd: '/w' }
    })
    expect(r).toEqual({ status: 200, text: '{}' })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      sessionId: `antigravity:${AGY}`,
      provider: 'antigravity',
      nativeId: AGY,
      harnuSessionId: ROW,
      event: 'SessionStart'
    })
  })

  it('an Inbox Allow answers auto_approve, with the tool in Claude names', async () => {
    const { port, requests } = await server({ mode: 'active', resolvers: [decide('allow')] })
    const r = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, preToolUse)
    expect(JSON.parse(r.text)).toEqual({ decision: 'auto_approve' })
    expect(requests[0]).toMatchObject({
      sessionId: `antigravity:${AGY}`,
      event: 'PreToolUse',
      toolName: 'run_command',
      toolInput: { CommandLine: 'touch done.txt' }
    })
  })

  it('a Deny answers deny with its reason', async () => {
    const { port } = await server({ mode: 'active', resolvers: [decide('deny')] })
    const r = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, preToolUse)
    expect(JSON.parse(r.text)).toEqual({ decision: 'deny', reason: 'r' })
  })

  // T545 E4: the script proves a reply came from this bridge by the nonce it sent (agent-reply-proof).
  const NONCE = '0123456789abcdef0123456789abcdef'

  it('echoes a well-formed nonce on every /agent/ answer, gate or not', async () => {
    const { port } = await server({ mode: 'active', resolvers: [decide('allow')] })
    const h = { [AGENT_REPLY_NONCE_HEADER]: NONCE }
    const gate = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, preToolUse, h)
    expect(gate).toMatchObject({ text: '{"decision":"auto_approve"}', reply: NONCE })
    const obs = await post(port, `/agent/antigravity/${TOKEN}/PostToolUse`, preToolUse, h)
    expect(obs.reply).toBe(NONCE)
    const unattributed = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, {}, h)
    expect(unattributed).toMatchObject({ text: '{}', reply: NONCE })
  })

  it('echoes nothing for a malformed nonce, a refused token, an unknown provider or the /hook route', async () => {
    const { port } = await server({ mode: 'active', resolvers: [decide('allow')] })
    for (const bad of ['abc', NONCE.toUpperCase(), `${NONCE}0`, 'g'.repeat(32)]) {
      const r = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, preToolUse, {
        [AGENT_REPLY_NONCE_HEADER]: bad
      })
      expect(r.reply).toBeUndefined()
    }
    const h = { [AGENT_REPLY_NONCE_HEADER]: NONCE }
    expect(
      await post(port, `/agent/antigravity/wrong-token/PreToolUse`, preToolUse, h)
    ).toMatchObject({
      status: 403
    })
    expect(
      (await post(port, `/agent/antigravity/wrong-token/PreToolUse`, preToolUse, h)).reply
    ).toBeUndefined()
    expect(
      (await post(port, `/agent/nope/${TOKEN}/PreToolUse`, preToolUse, h)).reply
    ).toBeUndefined()
    expect((await post(port, `/hook/${TOKEN}/PreToolUse`, {}, h)).reply).toBeUndefined()
  })

  // P-9: a resumed conversation runs the hooks of its original workspace and the current folder. The
  // live check saw one fire per call for Harnu's global group, but a double fire is pinned here so the
  // behaviour is known, not assumed: Harnu does not dedupe it. Each fire is its own request, asked
  // of the resolvers (the Inbox) and answered on its own; agy gets the same decision twice.
  it('a double PreToolUse fire today: two requests, each asked and answered, nothing deduped', async () => {
    let n = 0
    const counting: Resolver = {
      id: 'count',
      priority: 1,
      resolve: () => {
        n += 1
        return { permissionDecision: 'allow', reason: `answer ${n}`, by: 'count' }
      }
    }
    const { port, requests, events } = await server({ mode: 'active', resolvers: [counting] })
    const path = `/agent/antigravity/${TOKEN}/PreToolUse`
    const [a, b] = await Promise.all([post(port, path, preToolUse), post(port, path, preToolUse)])
    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({ sessionId: `antigravity:${AGY}`, toolName: 'run_command' })
    expect(requests[1]).toMatchObject({ sessionId: `antigravity:${AGY}`, toolName: 'run_command' })
    expect(JSON.parse(a.text)).toEqual({ decision: 'auto_approve' })
    expect(JSON.parse(b.text)).toEqual({ decision: 'auto_approve' })
    expect(events.filter((e) => e.event === 'PreToolUse')).toHaveLength(2)
  })

  it('no resolver decides: {} (agy applies its own rules)', async () => {
    const { port } = await server({ mode: 'active', resolvers: [] })
    const r = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, preToolUse)
    expect(r.text).toBe('{}')
  })
})
