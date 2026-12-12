/**
 * T545 D3: a card names the client its session runs on (`provider`). Validated like `substrate`:
 * read leniently from disk, refused on a write when Harnu has no such client, and locked once a
 * session is bound.
 */
import { describe, expect, it } from 'vitest'
import { buildNewCardContent, parseCard, planCardSet } from '../src/main/roadmap-core'

const known = (p: string): boolean => p === 'claude' || p === 'copilot'

describe('a card names its client', () => {
  it('is written on a new card and read back', () => {
    const content = buildNewCardContent({
      slug: 'fix-login',
      title: 'Fix login',
      body: 'b',
      provider: 'copilot',
      provenance: { author: 'agent', at: '2026-12-10T00:00:00Z' }
    })
    expect(content).toContain('\nprovider: copilot\n')
    expect(parseCard(content, 'fix-login')?.provider).toBe('copilot')
  })

  it('a card with no provider reads none, as every card did', () => {
    const content = buildNewCardContent({
      slug: 'fix-login',
      title: 'Fix login',
      body: 'b',
      provenance: { author: 'agent', at: '2026-12-10T00:00:00Z' }
    })
    expect(content).not.toContain('provider:')
    expect(parseCard(content, 'fix-login')).not.toHaveProperty('provider')
  })

  it('a hand-written value that is not a client id degrades to none', () => {
    const content = '---\nid: x\ntitle: X\nstatus: backlog\nprovider: Not A Client!\n---\nbody\n'
    expect(parseCard(content, 'x')).not.toHaveProperty('provider')
  })
})

describe('update_card set: { provider }', () => {
  it('writes a client Harnu has', () => {
    const plan = planCardSet({
      set: { provider: 'copilot' },
      hasSession: false,
      isClosed: false,
      isKnownProvider: known
    })
    expect(plan).toMatchObject({ ok: true, updates: { provider: 'copilot' } })
  })

  it('refuses a client Harnu has not got: UNKNOWN_PROVIDER', () => {
    const plan = planCardSet({
      set: { provider: 'nope' },
      hasSession: false,
      isClosed: false,
      isKnownProvider: known
    })
    expect(plan).toEqual({ ok: false, code: 'UNKNOWN_PROVIDER', provider: 'nope' })
  })

  it('is locked once a session is bound, like substrate', () => {
    const plan = planCardSet({
      set: { provider: 'copilot' },
      hasSession: true,
      isClosed: false,
      isKnownProvider: known
    })
    expect(plan).toEqual({ ok: false, code: 'PROVIDER_LOCKED' })
  })
})
