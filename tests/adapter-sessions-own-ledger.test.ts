/**
 * T545 E5: which native ids count as Harnu's own for a client that lists only Harnu's own sessions
 * (`externalSessions: 'none'`). The router's binding is spent once the row migrates (pty.ts rekey),
 * so the fleet source also remembers every id bound in this run: a row Harnu launched stays listed
 * after its synthetic turned into it, and after its process ends, until Harnu restarts.
 */
import { describe, expect, it } from 'vitest'
import { createOwnSessionLedger, OWN_LEDGER_CAP } from '../src/main/adapter-sessions'

describe('the own-session ledger', () => {
  it('remembers the ids bound per provider, apart', () => {
    const l = createOwnSessionLedger()
    l.note('antigravity', 'a')
    l.note('copilot', 'b')
    expect([...l.ids('antigravity')]).toEqual(['a'])
    expect([...l.ids('copilot')]).toEqual(['b'])
    expect([...l.ids('other')]).toEqual([])
  })

  it('keeps at most the cap per provider, the oldest out first', () => {
    const l = createOwnSessionLedger(2)
    l.note('p', 'a')
    l.note('p', 'b')
    l.note('p', 'a') // seen again: now the newest
    l.note('p', 'c')
    expect([...l.ids('p')].sort()).toEqual(['a', 'c'])
  })

  it('caps at the router’s binding cap by default', () => {
    expect(OWN_LEDGER_CAP).toBe(4096)
  })

  it('hands out a copy', () => {
    const l = createOwnSessionLedger()
    l.note('p', 'a')
    const ids = l.ids('p') as Set<string>
    ids.add('x')
    expect([...l.ids('p')]).toEqual(['a'])
  })
})
