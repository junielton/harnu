/**
 * T545 D7, Task 3: Claude's deliverMessage is the socket write `message_session` always made, body
 * inline and unchanged (plan D-12).
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const h = vi.hoisted(() => ({
  sent: [] as Array<{ key: string; body: string }>,
  result: { ok: true, pid: 7, socket: '/tmp/cc-socks/7.sock', bytes: 99 } as unknown
}))
vi.mock('../src/main/messaging', () => ({
  sendPeerMessage: async (key: string, body: string) => {
    h.sent.push({ key, body })
    return h.result
  }
}))

import { createClaudeAdapter } from '../src/main/providers/claude/adapter'
import type { MessageEnvelope } from '../src/shared/message-envelope'

const ENVELOPE: MessageEnvelope = {
  kind: 'peer',
  title: 'T',
  origin: 'an agent session',
  id: 'msg-00000001'
}
const KEY = '6a1f3a8e-2b4c-4d5e-8f90-123456789abc'

describe('Claude deliverMessage', () => {
  const adapter = createClaudeAdapter()

  it('passes the body to the peer socket unchanged and returns its receipt', async () => {
    h.sent.length = 0
    const body = 'line one\nline two \x1b[0m'
    const r = await adapter.deliverMessage!({ harnuSessionId: KEY }, ENVELOPE, body)
    expect(h.sent).toEqual([{ key: KEY, body }])
    expect(r).toEqual({
      outcome: 'delivered',
      receipt: { pid: 7, socket: '/tmp/cc-socks/7.sock', bytes: 99 }
    })
  })

  it.each(['PEER_NO_SOCKET', 'PEER_SOCKET_DEAD', 'SOCKET_WRITE_FAILED'])(
    'maps a %s write to refused with that code',
    async (code) => {
      h.result = { ok: false, code }
      const r = await adapter.deliverMessage!({ harnuSessionId: KEY }, ENVELOPE, 'b')
      expect(r).toEqual({ outcome: 'refused', reason: code })
      h.result = { ok: true, pid: 7, socket: '/tmp/cc-socks/7.sock', bytes: 99 }
    }
  )
})
