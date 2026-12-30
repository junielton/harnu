import { describe, it, expect } from 'vitest'
import { findSecret, redactSecrets } from '../src/main/mcp/secret-patterns'
import { lintSecrets } from '../src/main/mcp/memory-core'
import { j } from './helpers/secret-fixtures'

/**
 * Memory S-1b, delta 2 (D-8): `credential-assignment` found a keyword after `_` or a digit once
 * delta 1 widened the anchor, so `memory_append` refused ordinary code. A keyword matched only
 * through the wider anchor is not a secret when its value is an unquoted code reference; every
 * text the rule refused before this branch is still refused.
 */

/** The rule as it was on `origin/card/memory-u2-s1`, before this branch. */
const BASE_RULE =
  /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret|private[_-]?key)\b\s*[:=]\s*["']?[A-Za-z0-9/+_=.-]{12,}/i

describe('D-8: code that reads a secret is not one', () => {
  it.each([
    'const user_password: process.env.X',
    'admin_secret: config.secretValue',
    'const x_access_token = request.headers.authorization',
    'const session_secret = crypto.randomBytes(32)',
    'db_password = import.meta.env.VITE_DB_PASSWORD',
    '2secret: settings.auth.signingKey'
  ])('%s', (text) => {
    expect(redactSecrets(text)).toEqual({ text, kinds: [] })
    expect(findSecret(text)).toBeNull()
    expect(lintSecrets(text)).toEqual({ ok: true })
  })

  it.each([
    ['an unquoted literal', 'const user_password: hunter2000longenough'],
    ['a quoted dotted path', "admin_secret: 'config.secretValue'"],
    ['a double-quoted literal', 'x_access_token = "abcdEFGH12345678"'],
    ['a quoted call-like value', 'session_secret = "crypto.randomBytes"'],
    ['a dotted path with a digit', 'admin_secret: config.secret1Value'],
    ['a literal after a digit', 'db1_password=superSecretPassw0rd'],
    ['an escaped newline before', 'a\\npassword: hunter2000longenough']
  ])('%s is still masked and refused', (_label, text) => {
    expect(redactSecrets(text).kinds).toContain('credential-assignment')
    expect(lintSecrets(text)).toEqual({ ok: false, kind: 'credential-assignment' })
  })

  // Delta 3, D-9: a skipped code reference can itself hold a keyword and a second assignment.
  const LIT = j('Zq7', 'xLmP0', 'vTrW9k')
  it.each([
    `app_secret = config.password = "${LIT}"`,
    `app_secret = config.secret = ${LIT}`,
    `x_secret: config.password: ${LIT}`,
    `db_password = process.env.password = '${LIT}'`,
    `x_secret = settings.api_key = ${LIT}`
  ])('a chained assignment after a skipped reference is still masked: %s', (text) => {
    expect(BASE_RULE.test(text)).toBe(true)
    expect(lintSecrets(text)).toEqual({ ok: false, kind: 'credential-assignment' })
    const out = redactSecrets(text)
    expect(out.text).not.toContain(LIT)
    expect(out.kinds).toContain('credential-assignment')
  })

  // The capture mask keeps code wherever the keyword stands, and the write lint agrees with it: a
  // page the mask made is never refused (memory capture gaps S-1).
  it.each([
    'password: config.secretValue',
    'password = process.env.X_TOKEN',
    'secret: request.headers.authorization',
    'api_key = import.meta.env.KEY_VALUE',
    'client_secret: crypto.randomBytes(32)',
    'private_key: abc.def.ghi.jkl'
  ])('code that reads a secret is accepted at any keyword: %s', (text) => {
    expect(lintSecrets(text)).toEqual({ ok: true })
    expect(redactSecrets(text)).toEqual({ text, kinds: [] })
  })

  it('every literal the rule refused before this branch is still refused', () => {
    const keywords = [
      'password',
      'passwd',
      'secret',
      'api_key',
      'apikey',
      'access-token',
      'client_secret',
      'private_key'
    ]
    const before = ['', ' ', 'x ', '(', '"', '_', 'x_', '9', 'x9_', '\\n', '-', '.']
    const separators = [':', ': ', '=', ' = ', ':\t']
    const values = [
      'hunter2000longenough',
      "'config.secretValue'",
      '"crypto.randomBytes"',
      'config.secret1Value',
      'abcdefghijklmnop',
      // Delta 3, D-9: a value that is a reference holding a keyword, then a second assignment.
      `config.password = "${LIT}"`,
      `config.secret = ${LIT}`,
      `config.password: ${LIT}`,
      `process.env.password = '${LIT}'`,
      `settings.api_key = ${LIT}`,
      `settings.client_secret:${LIT}`,
      `a.b.access_token=${LIT}`
    ]
    let checked = 0
    for (const b of before)
      for (const k of keywords)
        for (const sep of separators)
          for (const v of values) {
            const text = `${b}${k}${sep}${v}`
            if (!BASE_RULE.test(text)) continue
            checked++
            expect(lintSecrets(text).ok, text).toBe(false)
            expect(redactSecrets(text).kinds, text).not.toEqual([])
          }
    expect(checked).toBeGreaterThan(1000)
  })
})
