/**
 * Automations P5 stp-16 — D-6, resolved 2026-12-13: a review request and a reply check two people.
 * `people` passes only when the one who acted (`facts.login`) and the PR's author (`facts.author`)
 * are both on its list; the operator's own login always passes the author half.
 */
import { describe, expect, it } from 'vitest'
import { evaluateConditions } from '../../src/main/automations/events-core'
import type { Condition } from '../../src/main/automations/types'

const team: Condition[] = [{ kind: 'people', logins: ['team-mate', 'other-mate'] }]

describe('D-6: a request or a reply checks two people', () => {
  it('a teammate acting on a stranger`s PR does not pass', () => {
    expect(
      evaluateConditions(team, { login: 'team-mate', author: 'stranger', viewer: 'me-dev' })
    ).toBe(false)
  })

  it('a teammate acting on your own PR passes without you on the list', () => {
    expect(
      evaluateConditions(team, { login: 'team-mate', author: 'Me-Dev', viewer: 'me-dev' })
    ).toBe(true)
  })

  it('a teammate acting on a teammate`s PR passes', () => {
    expect(
      evaluateConditions(team, { login: 'team-mate', author: 'other-mate', viewer: 'me-dev' })
    ).toBe(true)
  })

  it('a stranger acting on your own PR does not pass', () => {
    expect(
      evaluateConditions(team, { login: 'stranger', author: 'me-dev', viewer: 'me-dev' })
    ).toBe(false)
  })

  it('an author that could not be read does not pass', () => {
    expect(evaluateConditions(team, { login: 'team-mate', author: null, viewer: 'me-dev' })).toBe(
      false
    )
  })

  it('with the viewer unknown, the author must be on the list', () => {
    expect(evaluateConditions(team, { login: 'team-mate', author: 'me-dev' })).toBe(false)
    expect(evaluateConditions(team, { login: 'team-mate', author: 'other-mate' })).toBe(true)
  })

  it('every other kind (no author fact) checks the login alone, as before', () => {
    expect(evaluateConditions(team, { login: 'team-mate' })).toBe(true)
    expect(evaluateConditions(team, { login: 'stranger' })).toBe(false)
    expect(evaluateConditions(team, {})).toBe(false)
  })
})
