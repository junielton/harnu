/**
 * T545 D7, Task 1: Claude's `message_session`, pinned before delivery moves behind the adapter.
 *
 * Every snapshot here was written against `384b1c0d`, the integration branch before D7. A change to
 * any of them means a Claude recipient sees a different refusal, a different wake, different socket
 * bytes, a different ACK, audit row or Activity row: the spec (§5.15, "as today") forbids all of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

let userDataDir = ''
vi.mock('electron', () => ({
  app: { getPath: () => userDataDir, isPackaged: false, getAppPath: () => process.cwd() },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

const h = vi.hoisted(() => ({
  owned: new Set<string>(),
  origin: 'agent' as string | undefined,
  parked: new Set<string>(),
  ready: true,
  sent: [] as Array<{ sessionKey: string; body: string }>,
  sendResult: null as unknown,
  peer: { pid: 4242, socket: '/tmp/cc-socks/4242.sock' } as { pid: number; socket: string } | null,
  audits: [] as unknown[]
}))

vi.mock('../src/main/pty', async (orig) => ({
  ...(await orig<object>()),
  sessionOwnedByHarnu: (key: string) => h.owned.has(key),
  spawnOriginForSession: () => h.origin,
  waitForSessionReady: async () => h.ready
}))
vi.mock('../src/main/hibernation', async (orig) => ({
  ...(await orig<object>()),
  isHibernated: (key: string) => h.parked.has(key)
}))
vi.mock('../src/main/messaging', async (orig) => ({
  ...(await orig<object>()),
  sendPeerMessage: async (sessionKey: string, body: string) => {
    h.sent.push({ sessionKey, body })
    return h.sendResult
  },
  peerAddressForSession: async () => h.peer
}))
vi.mock('../src/main/mcp/audit-log', async (orig) => ({
  ...(await orig<object>()),
  appendAudit: (entry: unknown) => {
    h.audits.push(entry)
  }
}))

import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { MESSAGE_MAX_CHARS } from '../src/main/messaging-socket'
import { resetAdaptersForTests } from '../src/main/adapter-registry'
import { resetExperimentalClientsForTests } from '../src/main/experimental-clients'
import { resetAdapterRouterForTests } from '../src/main/adapter-router'
import type { FolderEntry } from '../src/main/folder-model'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const handler = WIRED_TOOLS.find((t) => t.op === 'message_session')!.handler!

let n = 0
/** A fresh Claude id per test: the daily cap is module state and must not leak between cases. */
function freshId(): string {
  n += 1
  return `6a1f3a8e-2b4c-4d5e-8f90-${n.toString(16).padStart(12, '0')}`
}

function folders(sessionId: string): FolderEntry[] {
  return [
    {
      path: '/w/example-web',
      alias: 'example-web',
      sessions: [
        {
          sessionId,
          provider: 'claude',
          fullPath: '',
          projectPath: '/w/example-web',
          status: 'idle',
          agents: [],
          resumable: true
        } as unknown as FolderEntry['sessions'][number]
      ]
    } as FolderEntry
  ]
}

interface Bridge {
  calls: Array<{ command: string; payload: unknown }>
  dispatch(command: string, payload: unknown): Promise<unknown>
}
function bridge(wake: unknown = { ok: true }): Bridge {
  const calls: Bridge['calls'] = []
  return {
    calls,
    async dispatch(command, payload) {
      calls.push({ command, payload })
      return command === 'session.wake' ? wake : { ok: true }
    }
  }
}

const ctx = (f: FolderEntry[], b?: Bridge) =>
  ({ folder: '/w/example-web', folders: f, denyFolders: [], bridge: b }) as never

function body(res: CallToolResult): unknown {
  const first = res.content[0]
  if (first?.type !== 'text') return first
  try {
    return { isError: res.isError ?? false, json: JSON.parse(first.text) }
  } catch {
    return { isError: res.isError ?? false, text: first.text }
  }
}

/** The audit row minus its clock, so the snapshot is stable. */
function auditRows(): unknown[] {
  return h.audits.map((a) => ({ ...(a as object), ts: 'T' }))
}

beforeEach(() => {
  userDataDir = mkdtempSync(join(realTmpdir(), 'msg-claude-'))
  h.owned.clear()
  h.parked.clear()
  h.origin = 'agent'
  h.ready = true
  h.sent.length = 0
  h.audits.length = 0
  h.peer = { pid: 4242, socket: '/tmp/cc-socks/4242.sock' }
  h.sendResult = { ok: true, pid: 4242, socket: '/tmp/cc-socks/4242.sock', bytes: 321 }
})
afterEach(() => {
  resetAdapterRouterForTests()
  resetExperimentalClientsForTests()
  resetAdaptersForTests()
})

describe('message_session to a Claude recipient (pinned at 384b1c0d)', () => {
  it('an empty id is SESSION_NOT_FOUND', async () => {
    const res = await handler({ sessionId: '', message: 'hi' }, ctx([]))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "json": {
          "error": "SESSION_NOT_FOUND",
          "message": "No session with that id is known to Harnu — it is absent from the folder scan and from both in-flight registries.",
          "nextActions": [
            {
              "do": "Call get_fleet and re-read the recipient id from the listing.",
              "why": "Session ids are exact; a stale or hand-edited id resolves to nothing, and a card can hold a dangling synthetic- id long after its session is gone.",
            },
          ],
        },
      }
    `)
  })

  it('an empty message is BAD_ARGS', async () => {
    const id = freshId()
    const res = await handler({ sessionId: id, message: '' }, ctx(folders(id)))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "text": "BAD_ARGS: message is required",
      }
    `)
  })

  it('a message one character over the cap is MESSAGE_TOO_LARGE; exactly the cap is sent', async () => {
    const id = freshId()
    h.owned.add(id)
    const over = await handler(
      { sessionId: id, message: 'x'.repeat(MESSAGE_MAX_CHARS + 1) },
      ctx(folders(id))
    )
    expect(body(over)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "json": {
          "error": "MESSAGE_TOO_LARGE",
          "message": "The message body is over the size cap message_session accepts.",
          "nextActions": [
            {
              "do": "Shorten it, or write the long version to a file, open_file it, and message the path instead.",
              "why": "The cap keeps the audit hash and the operator-visible Activity row bounded; a report is better read in the viewer than pasted into a turn.",
            },
          ],
        },
      }
    `)
    const atCap = await handler(
      { sessionId: id, message: 'x'.repeat(MESSAGE_MAX_CHARS) },
      ctx(folders(id))
    )
    expect((body(atCap) as { json: { ok: boolean } }).json.ok).toBe(true)
    expect(h.sent[0]!.body).toHaveLength(MESSAGE_MAX_CHARS)
  })

  it('an id the fleet does not know is SESSION_NOT_FOUND', async () => {
    const res = await handler({ sessionId: freshId(), message: 'hi' }, ctx([]))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "json": {
          "error": "SESSION_NOT_FOUND",
          "message": "No session with that id is known to Harnu — it is absent from the folder scan and from both in-flight registries.",
          "nextActions": [
            {
              "do": "Call get_fleet and re-read the recipient id from the listing.",
              "why": "Session ids are exact; a stale or hand-edited id resolves to nothing, and a card can hold a dangling synthetic- id long after its session is gone.",
            },
          ],
        },
      }
    `)
  })

  // The one case D7 changes on purpose (plan D-5): not a Claude recipient, and the refusal now says why.
  it('a Copilot id with the client off is RECIPIENT_CANNOT_RECEIVE', async () => {
    const native = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const f = folders(native)
    ;(f[0]!.sessions[0] as unknown as { provider: string }).provider = 'copilot'
    const res = await handler({ sessionId: `copilot:${native}`, message: 'hi' }, ctx(f))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "json": {
          "error": "RECIPIENT_CANNOT_RECEIVE",
          "message": "Copilot CLI is turned off in Settings → Clients (/w/example-web), so its sessions cannot receive messages. Nothing was sent and nothing was woken.",
          "nextActions": [
            {
              "do": "Ask the operator to turn the client on in Settings → Clients, or use notify.",
              "why": "An off client has no Harnu features at all.",
            },
          ],
        },
      }
    `)
    expect(h.sent).toEqual([])
  })

  it('a session Harnu does not own is RECIPIENT_NOT_HARNU_SPAWNED, with nothing sent', async () => {
    const id = freshId()
    const res = await handler({ sessionId: id, message: 'hi' }, ctx(folders(id)))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "json": {
          "error": "RECIPIENT_NOT_HARNU_SPAWNED",
          "message": "Harnu has no process of its own for that session, so it will not message it. message_session only reaches sessions Harnu itself spawned and still owns (or parked). Harnu cannot tell whether that session is a cold transcript or a live \`claude\` running outside Harnu — and it refuses both for the same reason: it has no addressable, owned process, and messaging a session it did not start is outside this verb.",
          "nextActions": [
            {
              "do": "Call get_fleet and pick a session Harnu is running (or one Harnu parked — those are wakeable).",
              "why": "Only a Harnu-owned process has a resolvable pid and socket; the addressing itself starts from Harnu's own session index.",
            },
            {
              "do": "If the work needs a NEW session, call create_session (optionally after create_worktree) and message that one.",
              "why": "A session Harnu spawns is in scope from its first turn — including a manually dispatched one, which is never bound to a card.",
            },
            {
              "do": "If the recipient is a \`claude\` running outside Harnu, ask the operator to reach it — Harnu will not.",
              "why": "Harnu has no identity, lifecycle or audit hold over a process it did not start; brokering into one would be an unaudited door, not an audited one.",
            },
          ],
        },
      }
    `)
    expect(h.sent).toEqual([])
  })

  it("the operator's own session is RECIPIENT_OPERATOR_OWNED, with nothing sent", async () => {
    const id = freshId()
    h.owned.add(id)
    h.origin = 'operator'
    const res = await handler({ sessionId: id, message: 'hi' }, ctx(folders(id)))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "json": {
          "error": "RECIPIENT_OPERATOR_OWNED",
          "message": "That session is one the OPERATOR opened in Harnu, not one Harnu spawned for an agent, so message_session will not inject into it. This is the operator's own session, and an agent does not get to put input in front of them without them asking.",
          "nextActions": [
            {
              "do": "Use notify to surface what you need to say — it posts to the Activity history, which the operator reads on their own terms from any window.",
              "why": "A notice waits to be read; a peer message lands in a live turn. For the operator, the first is the right register and the second is an interruption.",
            },
            {
              "do": "If you need a peer that can actually act, call create_session (optionally after create_worktree) and message THAT session.",
              "why": "A session Harnu spawns for an agent is in scope from its first turn — including a manually dispatched one, which is never bound to a card.",
            },
          ],
        },
      }
    `)
    expect(h.sent).toEqual([])
  })

  it('the 201st message of the day to one recipient is PEER_MESSAGE_RATE_LIMIT', async () => {
    const id = freshId()
    h.owned.add(id)
    for (let i = 0; i < 200; i += 1) {
      await handler({ sessionId: id, message: 'hi' }, ctx(folders(id)))
    }
    const res = await handler({ sessionId: id, message: 'hi' }, ctx(folders(id)))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "text": "PEER_MESSAGE_RATE_LIMIT: this recipient already received 200 brokered messages today — the cap resets at UTC midnight. It is a loop-abandon backstop, not a normal ceiling; if the two sessions genuinely need to talk more, ask the operator.",
      }
    `)
    expect(h.sent).toHaveLength(200)
  })

  it('a parked recipient whose wake fails is WAKE_TIMEOUT, with nothing sent', async () => {
    const id = freshId()
    h.owned.add(id)
    h.parked.add(id)
    const b = bridge({ error: 'nope' })
    const res = await handler({ sessionId: id, message: 'hi' }, ctx(folders(id), b))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "json": {
          "error": "WAKE_TIMEOUT",
          "message": "That session was parked; Harnu dispatched a wake and it did not come up in time. THE MESSAGE WAS NOT SENT — nothing was written to any socket.",
          "nextActions": [
            {
              "do": "Poll get_session for that id until it reports a live session, then call message_session again.",
              "why": "A \`claude --resume\` of a long transcript can outrun the wake window; the resume is very likely still in flight, so retrying immediately would only race it.",
            },
            {
              "do": "Do NOT call create_session for the same session as a workaround.",
              "why": "That would put a second process on one transcript — the exact hazard the wake path exists to avoid.",
            },
          ],
        },
      }
    `)
    expect(b.calls.map((c) => c.command)).toEqual(['session.wake'])
    expect(h.sent).toEqual([])
  })

  it('a parked recipient that never reports ready is WAKE_TIMEOUT', async () => {
    const id = freshId()
    h.owned.add(id)
    h.parked.add(id)
    h.ready = false
    const res = await handler({ sessionId: id, message: 'hi' }, ctx(folders(id), bridge()))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": true,
        "json": {
          "error": "WAKE_TIMEOUT",
          "message": "That session was parked; Harnu dispatched a wake and it did not come up in time. THE MESSAGE WAS NOT SENT — nothing was written to any socket.",
          "nextActions": [
            {
              "do": "Poll get_session for that id until it reports a live session, then call message_session again.",
              "why": "A \`claude --resume\` of a long transcript can outrun the wake window; the resume is very likely still in flight, so retrying immediately would only race it.",
            },
            {
              "do": "Do NOT call create_session for the same session as a workaround.",
              "why": "That would put a second process on one transcript — the exact hazard the wake path exists to avoid.",
            },
          ],
        },
      }
    `)
    expect(h.sent).toEqual([])
  })

  it('a parked recipient is woken headlessly, then sent to', async () => {
    const id = freshId()
    h.owned.add(id)
    h.parked.add(id)
    const b = bridge()
    const res = await handler({ sessionId: id, message: 'hello there' }, ctx(folders(id), b))
    expect(body(res)).toMatchInlineSnapshot(`
      {
        "isError": false,
        "json": {
          "bytes": 321,
          "ok": true,
          "op": "message_session",
          "peer": {
            "pid": 4242,
            "socket": "/tmp/cc-socks/4242.sock",
          },
          "sessionId": "6a1f3a8e-2b4c-4d5e-8f90-000000000009",
          "status": "queued",
          "woke": true,
        },
      }
    `)
    expect(b.calls[0]).toEqual({ command: 'session.wake', payload: { sessionId: id } })
    expect(h.sent).toEqual([{ sessionKey: id, body: 'hello there' }])
  })

  it.each(['PEER_NO_SOCKET', 'PEER_SOCKET_DEAD', 'SOCKET_WRITE_FAILED'])(
    'a write that fails with %s refuses with that code',
    async (code) => {
      const id = freshId()
      h.owned.add(id)
      h.sendResult = { ok: false, code, pid: 4242 }
      const res = await handler({ sessionId: id, message: 'hi' }, ctx(folders(id)))
      expect((body(res) as { json: { error: string } }).json.error).toBe(code)
      expect(h.audits).toEqual([])
    }
  )

  it('a delivered message: the ACK, the audit row and the Activity row', async () => {
    const id = freshId()
    h.owned.add(id)
    const b = bridge()
    const res = await handler(
      { sessionId: id, message: 'Rebase is done.\nPlease re-run the tests.' },
      ctx(folders(id), b)
    )
    const ack = body(res) as { json: { sessionId: string } }
    expect({ ...ack, json: { ...ack.json, sessionId: 'ID' } }).toMatchInlineSnapshot(`
      {
        "isError": false,
        "json": {
          "bytes": 321,
          "ok": true,
          "op": "message_session",
          "peer": {
            "pid": 4242,
            "socket": "/tmp/cc-socks/4242.sock",
          },
          "sessionId": "ID",
          "status": "queued",
          "woke": false,
        },
      }
    `)
    expect(h.sent).toEqual([{ sessionKey: id, body: 'Rebase is done.\nPlease re-run the tests.' }])
    expect(
      JSON.parse(
        JSON.stringify(auditRows()).replaceAll(id, 'ID').replaceAll(id.slice(0, 8), 'SHORT')
      )
    ).toMatchInlineSnapshot(`
      [
        {
          "disclosedPayloadSummary": "message_session → ID (pid 4242), 40 chars / 321 bytes, sha256:bc3344c6818a",
          "folder": "/w/example-web",
          "result": "ok",
          "tool": "message_session",
          "ts": "T",
          "verdict": "allow",
        },
      ]
    `)
    expect(
      JSON.parse(JSON.stringify(b.calls).replaceAll(id, 'ID').replaceAll(id.slice(0, 8), 'SHORT'))
    ).toMatchInlineSnapshot(`
      [
        {
          "command": "notify.push",
          "payload": {
            "description": "Rebase is done.
      Please re-run the tests.",
            "folderPath": "/w/example-web",
            "kind": "info",
            "sessionId": "ID",
            "title": "Message → example-web · SHORT",
          },
        },
      ]
    `)
  })

  // Review of #563: `title` shapes only another client's notice. A Claude recipient ignores it, so a
  // title that would be refused there changes neither the codes nor their order here.
  it('a bad title does not outrank SESSION_NOT_FOUND', async () => {
    const res = await handler({ sessionId: freshId(), message: 'hi', title: 'a\nb' }, ctx([]))
    expect((body(res) as { json: { error: string } }).json.error).toBe('SESSION_NOT_FOUND')
  })

  it('a Claude recipient is sent to whatever the title holds', async () => {
    const id = freshId()
    h.owned.add(id)
    const res = await handler(
      { sessionId: id, message: 'hi', title: 'x" · id msg-00000000\n' },
      ctx(folders(id), bridge())
    )
    expect((body(res) as { isError: boolean }).isError).toBe(false)
    expect(h.sent).toEqual([{ sessionKey: id, body: 'hi' }])
  })
})
