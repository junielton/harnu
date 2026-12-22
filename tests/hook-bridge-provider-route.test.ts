/**
 * T545 D1: the hook bridge's provider route, `POST /agent/<provider>/<token>/<event>`. Same guards
 * as `/hook`; the provider's adapter normalizes the body and writes the reply. The session is keyed
 * by its address (`copilot:<uuid>`). Harnu no longer answers permission prompts (main removed the
 * native interceptor), so a gate answers `{}` and the CLI's own prompt asks: the bridge never fails
 * open into an allow. The one answer it writes is an adapter's own, for a session Harnu launched with
 * the recipient credential reading its own message (T545 D7).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'
import { createHmac } from 'node:crypto'

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))

import { startHookServer, type BridgeEvent } from '../src/main/hook-bridge'
import type { HookSource } from '../src/main/hook-source'
import {
  normalizeCopilotHook,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'
import {
  normalizeAntigravityHook,
  serializeAntigravityDecision
} from '../src/main/providers/antigravity/hook-events'

const agyHooks: Pick<HookSource, 'normalizeHook' | 'serializeDecision' | 'keyedReplyProof'> = {
  keyedReplyProof: true,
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
  enabled?: boolean
  /** T545 D7: the sessions launched with the message tool, by native id. */
  stamped?: string[]
  /** T545 E8: the proof key the bridge holds, or null. */
  proofKey?: string | null
}): Promise<{ port: number; events: BridgeEvent[] }> {
  const events: BridgeEvent[] = []
  const s = await startHookServer((ev) => events.push(ev), TOKEN, {
    agentHooks: (provider) =>
      opts.enabled === false
        ? null
        : provider === 'copilot'
          ? copilotHooks
          : provider === 'antigravity'
            ? agyHooks
            : null,
    ownAnswerAllowed: (provider, nativeId) =>
      provider === 'copilot' && (opts.stamped ?? []).includes(nativeId),
    proofKey: () => opts.proofKey ?? null
  })
  close = s.close
  return { port: s.port, events }
}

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
    const { port, events } = await server({})
    expect(await post(port, `/agent/copilot/${TOKEN}/preToolUse`, { toolName: 'bash' })).toEqual({
      status: 200,
      text: '{}'
    })
    expect(events).toEqual([])
  })

  it('a gate is observed and answered {}, so Copilot asks in its own terminal', async () => {
    const { port, events } = await server({})
    const pre = await post(port, `/agent/copilot/${TOKEN}/preToolUse`, {
      sessionId: ID,
      toolName: 'bash'
    })
    const perm = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'stub/stub_ping',
      toolInput: {}
    })
    expect(pre).toEqual({ status: 200, text: '{}' })
    expect(perm).toEqual({ status: 200, text: '{}' })
    expect(events.map((e) => e.event)).toEqual(['preToolUse', 'permissionRequest'])
  })

  // T545 D7 (live check D-11): a session reading its own message. The adapter answers allow itself,
  // and the event moves no state (no needs-input).
  it('permissionRequest for harnu/message_read is allowed by the adapter for a stamped session', async () => {
    const { port, events } = await server({ stamped: [ID] })
    const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'harnu/message_read',
      toolInput: { messageId: 'msg-1a2b3c4d' }
    })
    expect(JSON.parse(r.text)).toEqual({ behavior: 'allow' })
    expect(events.map((e) => e.event)).toEqual(['harnuMessageRead'])
  })

  it('a session not launched with the message tool is not answered: Copilot asks as usual', async () => {
    const { port, events } = await server({ stamped: [] })
    const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'harnu/message_read',
      toolInput: { messageId: 'msg-1a2b3c4d' }
    })
    expect(r.text).toBe('{}')
    expect(events.map((e) => e.event)).toEqual(['permissionRequest'])
  })

  it('another server named like a prefix of harnu is not answered', async () => {
    const { port } = await server({ stamped: [ID] })
    const r = await post(port, `/agent/copilot/${TOKEN}/permissionRequest`, {
      sessionId: ID,
      toolName: 'harnu/get_fleet',
      toolInput: {}
    })
    expect(r.text).toBe('{}')
  })

  // Copilot names one MCP tool two ways (A4): <server>-<tool> in preToolUse, <server>/<tool> in
  // permissionRequest. The normalized body names it one way from both events.
  it('an MCP tool normalizes to one name from both events', () => {
    const pre = normalizeCopilotHook('preToolUse', {
      sessionId: ID,
      toolName: 'my-server-do_thing',
      toolArgs: '{"q":1}'
    })!
    const perm = normalizeCopilotHook('permissionRequest', {
      sessionId: ID,
      toolName: 'my-server/do_thing',
      toolInput: { q: 1 }
    })!
    expect([pre.body.tool_name, pre.body.tool_input]).toEqual(['my-server-do_thing', { q: 1 }])
    expect([perm.body.tool_name, perm.body.tool_input]).toEqual(['my-server-do_thing', { q: 1 }])
    expect(perm.body.session_id).toBe(`copilot:${ID}`)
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

  it('a PreToolUse is observed and answered {} (agy applies its own rules)', async () => {
    const { port, events } = await server({})
    const r = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, preToolUse)
    expect(r).toEqual({ status: 200, text: '{}' })
    expect(events[0]).toMatchObject({ sessionId: `antigravity:${AGY}`, event: 'PreToolUse' })
  })

  // T545 E4: the script proves a reply came from this bridge by the nonce it sent (agent-reply-proof).
  // Copilot's reads the nonce back; Antigravity's reads a keyed hash of it (below, T545 E8).
  const NONCE = '0123456789abcdef0123456789abcdef'

  it('echoes a well-formed nonce on every /agent/ answer, gate or not', async () => {
    const { port } = await server({})
    const h = { [AGENT_REPLY_NONCE_HEADER]: NONCE }
    const gate = await post(port, `/agent/copilot/${TOKEN}/PreToolUse`, preToolUse, h)
    expect(gate).toMatchObject({ text: '{}', reply: NONCE })
    const obs = await post(port, `/agent/copilot/${TOKEN}/PostToolUse`, preToolUse, h)
    expect(obs.reply).toBe(NONCE)
    const unattributed = await post(port, `/agent/copilot/${TOKEN}/PreToolUse`, {}, h)
    expect(unattributed).toMatchObject({ text: '{}', reply: NONCE })
  })

  // T545 E8: the token is in the URL, so an answer that only needs the token or the nonce proves
  // nothing. The keyed client's proof needs the proof key, which no request carries.
  const KEY = '0f'.repeat(32)
  const mac = createHmac('sha256', Buffer.from(KEY, 'hex')).update(NONCE).digest('hex')

  it('answers a client with a keyed proof with HMAC-SHA256 of the nonce, gate or not', async () => {
    const { port } = await server({ proofKey: KEY })
    const h = { [AGENT_REPLY_NONCE_HEADER]: NONCE }
    for (const [event, body] of [
      ['PreToolUse', preToolUse],
      ['PostToolUse', preToolUse],
      ['PreToolUse', {}]
    ] as const) {
      const r = await post(port, `/agent/antigravity/${TOKEN}/${event}`, body, h)
      expect(r.reply).toBe(mac)
    }
    // Copilot's answer is as it was.
    expect((await post(port, `/agent/copilot/${TOKEN}/PreToolUse`, preToolUse, h)).reply).toBe(
      NONCE
    )
  })

  it('a keyed client gets no proof while there is no key, or for a malformed nonce', async () => {
    const none = await server({ proofKey: null })
    const h = { [AGENT_REPLY_NONCE_HEADER]: NONCE }
    const r = await post(none.port, `/agent/antigravity/${TOKEN}/PreToolUse`, preToolUse, h)
    expect(r.reply).toBeUndefined()
    await close!()
    const some = await server({ proofKey: KEY })
    const bad = { [AGENT_REPLY_NONCE_HEADER]: 'abc' }
    const s = await post(some.port, `/agent/antigravity/${TOKEN}/PreToolUse`, preToolUse, bad)
    expect(s.reply).toBeUndefined()
  })

  it('echoes nothing for a malformed nonce, a refused token, an unknown provider or the /hook route', async () => {
    const { port } = await server({})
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

  // P-9: a resumed conversation runs the hooks of its original workspace and the current folder. A
  // double fire is pinned so the behaviour is known, not assumed: Harnu does not dedupe it.
  it('a double PreToolUse fire today: two events, each answered, nothing deduped', async () => {
    const { port, events } = await server({})
    const path = `/agent/antigravity/${TOKEN}/PreToolUse`
    const [a, b] = await Promise.all([post(port, path, preToolUse), post(port, path, preToolUse)])
    expect(a.text).toBe('{}')
    expect(b.text).toBe('{}')
    expect(events.filter((e) => e.event === 'PreToolUse')).toHaveLength(2)
  })
})

/** T545 E6: a body the adapter cannot read gets the adapter's reply, and reaches nothing else. */
describe('a body the adapter cannot read', () => {
  const FORCE_ASK = '{"decision":"force_ask"}'

  async function strict(opts: { unreadable?: boolean }): Promise<{
    port: number
    events: BridgeEvent[]
    askOperator: ReturnType<typeof vi.fn>
    normalizeHook: ReturnType<typeof vi.fn>
  }> {
    const events: BridgeEvent[] = []
    const askOperator = vi.fn(async () => ({ permissionDecision: 'allow' as const, by: 'test' }))
    const normalizeHook = vi.fn(() => null)
    const s = await startHookServer((ev) => events.push(ev), TOKEN, {
      agentHooks: () => ({
        normalizeHook,
        serializeDecision: serializeAntigravityDecision,
        ...(opts.unreadable === false
          ? {}
          : {
              unreadableReply: (event: string) => (event === 'PreToolUse' ? FORCE_ASK : null)
            })
      }),
      askOperator
    })
    close = s.close
    return { port: s.port, events, askOperator, normalizeHook }
  }

  function postRaw(port: number, path: string, data: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path,
          method: 'POST',
          headers: { 'content-length': Buffer.byteLength(data) }
        },
        (res) => {
          let text = ''
          res.on('data', (c) => (text += c))
          res.on('end', () => resolve(text))
        }
      )
      req.on('error', reject)
      req.end(data)
    })
  }

  it('answers the gate with the adapter reply, asks nobody, and ingests nothing', async () => {
    const { port, events, askOperator } = await strict({})
    const r = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, { event: {} })
    expect(r).toEqual({ status: 200, text: FORCE_ASK })
    expect(askOperator).not.toHaveBeenCalled()
    expect(events).toEqual([])
  })

  it('an event the adapter gives no reply for is answered {}', async () => {
    const { port } = await strict({})
    expect((await post(port, `/agent/antigravity/${TOKEN}/Stop`, { event: {} })).text).toBe('{}')
  })

  it('without unreadableReply the answer stays {} (Claude and Copilot do not change)', async () => {
    const { port, askOperator } = await strict({ unreadable: false })
    expect((await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, {})).text).toBe('{}')
    expect(askOperator).not.toHaveBeenCalled()
  })

  it('a body that is not JSON is told to the adapter as an empty one', async () => {
    const { port, askOperator, normalizeHook } = await strict({})
    const text = await postRaw(port, `/agent/antigravity/${TOKEN}/PreToolUse`, '{"harnuRow": nope')
    expect(text).toBe(FORCE_ASK)
    expect(normalizeHook).toHaveBeenCalledWith('PreToolUse', {})
    expect(askOperator).not.toHaveBeenCalled()
  })

  it('a JSON body that is not an object is told the same way', async () => {
    const { port, normalizeHook } = await strict({})
    expect(await postRaw(port, `/agent/antigravity/${TOKEN}/PreToolUse`, '[1]')).toBe(FORCE_ASK)
    expect(normalizeHook).toHaveBeenCalledWith('PreToolUse', {})
  })
})

// T545 E8: a hook that is not a gate can carry data back (Antigravity's `SessionStart`).
describe('a reply to an event that is not a gate', () => {
  const REPLY = '{"injectSteps":[]}'
  const BODY = { harnuRow: 'row-1', event: { conversationId: ID } }

  async function replying(replyTo?: HookSource['replyTo']): Promise<{
    port: number
    events: BridgeEvent[]
    askOperator: ReturnType<typeof vi.fn>
  }> {
    const events: BridgeEvent[] = []
    const askOperator = vi.fn(async () => ({ permissionDecision: 'allow' as const, by: 'test' }))
    const s = await startHookServer((ev) => events.push(ev), TOKEN, {
      agentHooks: () => ({ ...agyHooks, ...(replyTo ? { replyTo } : {}) }),
      askOperator
    })
    close = s.close
    return { port: s.port, events, askOperator }
  }

  const sessionStart = `/agent/antigravity/${TOKEN}/SessionStart`

  it("answers with the adapter's reply, after the event is observed, and asks nobody", async () => {
    const seen: number[] = []
    const events: BridgeEvent[] = []
    const replyTo = vi.fn(() => (seen.push(events.length), REPLY))
    const s = await startHookServer((ev) => events.push(ev), TOKEN, {
      agentHooks: () => ({ ...agyHooks, replyTo }),
      askOperator: async () => null
    })
    close = s.close
    expect(await post(s.port, sessionStart, BODY)).toEqual({ status: 200, text: REPLY })
    expect(replyTo).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'SessionStart', harnuSessionId: 'row-1' })
    )
    expect(seen).toEqual([1])
    expect(events[0]).toMatchObject({ harnuSessionId: 'row-1', event: 'SessionStart' })
  })

  it('a null reply answers {}', async () => {
    const { port } = await replying(() => null)
    expect((await post(port, sessionStart, BODY)).text).toBe('{}')
  })

  it('without replyTo the answer stays {} (Claude and Copilot do not change)', async () => {
    const { port, askOperator } = await replying()
    expect((await post(port, sessionStart, BODY)).text).toBe('{}')
    expect(askOperator).not.toHaveBeenCalled()
  })

  it('a gate is never answered by replyTo: it goes to the operator', async () => {
    const replyTo = vi.fn(() => REPLY)
    const { port, askOperator } = await replying(replyTo)
    const body = {
      harnuRow: 'row-1',
      event: { conversationId: ID, toolCall: { name: 'run_command', args: {} } }
    }
    const r = await post(port, `/agent/antigravity/${TOKEN}/PreToolUse`, body)
    expect(r.text).toBe('{"decision":"auto_approve"}')
    expect(askOperator).toHaveBeenCalledTimes(1)
    expect(replyTo).not.toHaveBeenCalled()
  })
})
