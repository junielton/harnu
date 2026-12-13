/**
 * Automations P5 S-12 (R-7): the `run` role. Each Make changes run connects on a credential of its own,
 * naming the automation, the project and the run's session id, and holding every verb an act tick
 * held on the shared config, so what a run may do does not change.
 */
import { describe, expect, it } from 'vitest'
import {
  SCOPED_VERBS,
  mintScopedBearer,
  scopeCallRefusal,
  scopeKey,
  verifyScopedBearer,
  type Scope
} from '../src/main/mcp/scope'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'

const SECRET = 'server-secret'
const RUN: Scope = {
  role: 'run',
  automationId: 'auto-1',
  folder: '/work/repo',
  sessionId: '33333333-3333-4333-8333-333333333333'
}

describe('the run role', () => {
  it('mints a bearer that proves the run, and only with the right secret', () => {
    const bearer = mintScopedBearer(SECRET, RUN)
    expect(bearer.startsWith('scp_')).toBe(true)
    expect(bearer).not.toContain(SECRET)
    expect(verifyScopedBearer(SECRET, bearer)).toEqual(RUN)
    expect(verifyScopedBearer('another', bearer)).toBeNull()
  })

  it('refuses a run bearer that names no automation or a session id that is not a uuid', () => {
    const noAuto = mintScopedBearer(SECRET, { ...RUN, automationId: '' } as Scope)
    expect(verifyScopedBearer(SECRET, noAuto)).toBeNull()
    const badSid = mintScopedBearer(SECRET, { ...RUN, sessionId: 'nope' } as Scope)
    expect(verifyScopedBearer(SECRET, badSid)).toBeNull()
  })

  it('holds every catalog verb', () => {
    expect([...SCOPED_VERBS.run].sort()).toEqual(MCP_TOOLS.map((t) => t.op).sort())
  })

  it('runs a call with the arguments it was given, another folder included', () => {
    const args = { folder: '/work/other', sessionId: 'x', missionId: 'mnt-12345678' }
    expect(scopeCallRefusal({ op: 'create_session', args, scope: RUN, lookups: {} })).toEqual({
      ok: true,
      args
    })
  })

  it('is keyed by its run', () => {
    expect(scopeKey(RUN)).toBe(`scoped:run:${RUN.sessionId}`)
  })
})
