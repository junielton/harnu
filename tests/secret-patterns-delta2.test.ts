import { describe, it, expect } from 'vitest'
import { findSecret, redactSecrets } from '../src/main/mcp/secret-patterns'
import { lintSecrets } from '../src/main/mcp/memory-core'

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

  it('every text the rule refused before this branch is still refused', () => {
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
      'process.env.X_TOKEN',
      'config.secretValue',
      'request.headers.authorization',
      'crypto.randomBytes(32)',
      'import.meta.env.KEY_VALUE',
      'hunter2000longenough',
      "'config.secretValue'",
      '"crypto.randomBytes"',
      'config.secret1Value',
      'abc.def.ghi.jkl',
      'abcdefghijklmnop'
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
