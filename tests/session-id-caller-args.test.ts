/**
 * T545 F5: a caller whose credential proves which session it is. Every verb that takes a session id is
 * sorted here, so a new one cannot slip through unsorted.
 */
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import {
  CALLER_SESSION_OPS,
  OWNER_SESSION_OPS,
  withCallersOwnId
} from '../src/main/mcp/session-id-args'

const OWN = 'codex:0199a213-81a4-7800-8aa0-6f3d43d1a5c7'
const OTHER = '3f1c9a52-7d4e-4b8a-9c21-5e6a0b7d8f10'

/** `sessionId` is the session the call is about, or a filter. */
const ABOUT_ANOTHER = ['get_session', 'message_session', 'orchestrator_arm', 'orchestrator_disarm']
const FILTERS = ['list_terminals', 'browser_list']

const verbsWith = (field: string): string[] =>
  MCP_TOOLS.filter((t) => field in (t.inputSchema as unknown as z.ZodObject).shape)
    .map((t) => t.op)
    .sort()

describe('a proven caller’s own session id', () => {
  it('every verb with a session id is sorted: the caller’s own, or another session’s', () => {
    expect(verbsWith('sessionId')).toEqual([...CALLER_SESSION_OPS, ...ABOUT_ANOTHER].sort())
    expect(verbsWith('ownerSessionId')).toEqual([...OWNER_SESSION_OPS, ...FILTERS].sort())
    expect(verbsWith('fromSessionId')).toEqual(['message_session'])
  })

  it.each([...CALLER_SESSION_OPS])('%s: it is the credential’s, whatever the call names', (op) => {
    expect(withCallersOwnId(op, { folder: '/r', sessionId: OTHER }, OWN)).toEqual({
      folder: '/r',
      sessionId: OWN
    })
    expect(withCallersOwnId(op, { folder: '/r' }, OWN)).toEqual({ folder: '/r', sessionId: OWN })
  })

  it.each([...OWNER_SESSION_OPS])('%s: a pane it names an owner for is its own', (op) => {
    expect(withCallersOwnId(op, { ownerSessionId: OTHER }, OWN)).toEqual({ ownerSessionId: OWN })
    expect(withCallersOwnId(op, { folder: '/r' }, OWN)).toEqual({ folder: '/r' })
  })

  it('a message says who sent it, and still goes to the session it names', () => {
    expect(
      withCallersOwnId('message_session', { sessionId: OTHER, fromSessionId: OTHER }, OWN)
    ).toEqual({ sessionId: OTHER, fromSessionId: OWN })
  })

  it.each([...ABOUT_ANOTHER.filter((op) => op !== 'message_session'), ...FILTERS])(
    '%s: the session it asks about stays',
    (op) => {
      const args = { sessionId: OTHER, ownerSessionId: OTHER }
      expect(withCallersOwnId(op, args, OWN)).toEqual(args)
    }
  )
})
