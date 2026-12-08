import { beforeEach, describe, expect, it } from 'vitest'
import {
  allClaims,
  claimedAway,
  claimFor,
  claimOfKey,
  isClaimedKey,
  bindIdentity,
  forgetIdentity,
  replaceAll,
  replaceIdentityBindings,
  sidClaimedByOther
} from '../src/renderer/src/lib/identity-claims'

const acting = { key: 'synthetic-a', sid: 'real-a', cause: 'spawn', act: true } as const
const shadow = { key: 'synthetic-b', sid: 'real-b', cause: 'spawn', act: false } as const

describe('identity claims (CL)', () => {
  beforeEach(() => replaceAll([]))

  it('looks a claim up by transcript or by row key', () => {
    replaceAll([acting, shadow])
    expect(claimFor('real-a')).toEqual(acting)
    expect(claimOfKey('synthetic-b')).toEqual(shadow)
    expect(claimFor('nope')).toBeUndefined()
    expect(isClaimedKey('synthetic-a')).toBe(true)
    expect(isClaimedKey('synthetic-zzz')).toBe(false)
  })

  it('replaceAll is a full replacement, never a merge', () => {
    replaceAll([acting, shadow])
    replaceAll([shadow])
    expect(allClaims()).toEqual([shadow])
    replaceAll(null)
    expect(allClaims()).toEqual([])
  })

  it('drops a malformed entry and keeps the rest', () => {
    replaceAll([
      acting,
      { key: '', sid: 'x', cause: 'spawn', act: true },
      42,
      null,
      { ...shadow, cause: 'bogus' }
    ])
    expect(allClaims()).toEqual([acting])
  })

  it('keeps no reference to the pushed objects', () => {
    const pushed = { ...acting }
    replaceAll([pushed])
    pushed.sid = 'tampered'
    expect(claimOfKey('synthetic-a')?.sid).toBe('real-a')
  })

  it('a row with an acting claim for another transcript is claimed away', () => {
    replaceAll([acting, shadow])
    expect(claimedAway('synthetic-a', 'real-other')).toBe(true)
    expect(claimedAway('synthetic-a', 'real-a')).toBe(false) // its own transcript is fine
    expect(claimedAway('synthetic-b', 'real-other')).toBe(false) // a shadow claim never narrows
    expect(claimedAway('synthetic-none', 'real-other')).toBe(false)
  })

  it('a transcript that an acting claim names is not offered to another row', () => {
    replaceAll([acting, shadow])
    expect(sidClaimedByOther('real-a', 'synthetic-z')).toBe(true)
    expect(sidClaimedByOther('real-a', 'synthetic-a')).toBe(false)
    expect(sidClaimedByOther('real-b', 'synthetic-z')).toBe(false) // shadow: legacy as today
  })
})

describe('identity.bound bindings (T545 C4)', () => {
  beforeEach(() => {
    replaceAll([])
    replaceIdentityBindings([])
  })

  it('a binding reads as an acting spawn claim, ahead of the host claims', () => {
    replaceAll([{ key: 'synthetic-a', sid: 'real-x', cause: 'spawn', act: false }])
    bindIdentity('synthetic-a', 'real-a')
    const want = { key: 'synthetic-a', sid: 'real-a', cause: 'spawn', act: true, via: 'identity' }
    expect(claimOfKey('synthetic-a')).toEqual(want)
    expect(claimFor('real-a')).toEqual(want)
    expect(claimedAway('synthetic-a', 'real-other')).toBe(true)
    expect(claimedAway('synthetic-a', 'real-a')).toBe(false)
    expect(sidClaimedByOther('real-a', 'synthetic-b')).toBe(true)
    expect(sidClaimedByOther('real-a', 'synthetic-a')).toBe(false)
  })

  it('ignores a binding of a row to itself, and forgets a spent one', () => {
    bindIdentity('real-a', 'real-a')
    expect(isClaimedKey('real-a')).toBe(false)
    bindIdentity('synthetic-a', 'real-a')
    forgetIdentity('synthetic-a')
    expect(claimFor('real-a')).toBeUndefined()
  })

  it("replaceIdentityBindings takes main's list and drops malformed entries", () => {
    bindIdentity('synthetic-old', 'real-old')
    replaceIdentityBindings([
      { harnuSessionId: 'synthetic-a', nativeId: 'real-a' },
      { harnuSessionId: 7, nativeId: 'real-b' },
      null
    ])
    expect(isClaimedKey('synthetic-old')).toBe(false)
    expect(claimOfKey('synthetic-a')?.sid).toBe('real-a')
    expect(claimFor('real-b')).toBeUndefined()
  })

  it('a host /clear or /resume claim for a bound row releases the binding, acting or not', () => {
    for (const [cause, act] of [
      ['clear', false],
      ['resume', true]
    ] as const) {
      replaceAll([])
      bindIdentity('synthetic-a', 'real-a')
      replaceAll([{ key: 'synthetic-a', sid: 'real-next', cause, act }])
      expect(claimOfKey('synthetic-a')).toEqual({
        key: 'synthetic-a',
        sid: 'real-next',
        cause,
        act
      })
      expect(claimFor('real-a')).toBeUndefined()
      expect(claimedAway('synthetic-a', 'real-next')).toBe(false)
    }
  })

  it('a host spawn claim, or a claim naming the bound transcript, keeps the binding', () => {
    bindIdentity('synthetic-a', 'real-a')
    replaceAll([
      { key: 'synthetic-a', sid: 'real-x', cause: 'spawn', act: false },
      { key: 'synthetic-a', sid: 'real-a', cause: 'resume', act: true }
    ])
    expect(claimOfKey('synthetic-a')?.via).toBe('identity')
  })
})
