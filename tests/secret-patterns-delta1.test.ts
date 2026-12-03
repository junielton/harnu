import { describe, it, expect } from 'vitest'
import { findSecret, redactSecrets, sanitizeQuoted } from '../src/main/mcp/secret-patterns'
import { lintSecrets } from '../src/main/mcp/memory-core'
import { SECRET_FIXTURES, body, ghToken, j, secretValueOf } from './helpers/secret-fixtures'

/**
 * Memory S-1b, delta 1: what an independent verifier found in the first pass. Every fixture is
 * assembled at run time (`./helpers/secret-fixtures.ts`).
 */

describe('D-1: every pattern runs in linear time', () => {
  // The worst near-matches: long runs a pattern can start in many times and fail late in. Before
  // delta 1 the URL scheme rule took ~27 s on 400 KB of `a-a-a-`; linear code takes milliseconds.
  const SIZE = 500_000
  const LIMIT_MS = 1_000
  const units = [
    'a-',
    'a.',
    'sk-',
    'a+',
    '1eyJ',
    '_eyJ',
    'eyJ',
    j('eyJ', body(12), '.'),
    '\\neyJ',
    'a://',
    'a://u:',
    'a://u:p',
    '://',
    j('-----BEGIN ', 'RSA PRIVATE', ' KEY-----'),
    'Bearer ',
    '1Bearer 9',
    'password ',
    '_password:',
    '1sk-ant-',
    '1sk-',
    '9ghp_',
    '1AKIA',
    '1xoxb-',
    '1pypi-a',
    'a@',
    '\u200Ca',
    // Delta 2, D-8: the code-reference exemption's worst cases.
    'x_secret=a.b',
    '1password=process.env.',
    '_password: config.value',
    '_secret=crypto.randomBytes',
    // Delta 3, D-9: chains of skipped references, each rescanned from its start.
    'x_secret=a.secret=',
    'x_secret: a.secret: ',
    'config.b_secret: ',
    'config.b_secret = '
  ]

  it.each(units)('%j repeated to 500 KB', (unit) => {
    const text = unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE)
    const t0 = performance.now()
    sanitizeQuoted(text)
    findSecret(text)
    const ms = performance.now() - t0
    expect(ms).toBeLessThan(LIMIT_MS)
  })
})

describe('D-2: a token after an escape, `_` or a digit, or before `_`, is still found', () => {
  const contexts: [string, (s: string) => string][] = [
    ['an escaped newline (pasted JSON)', (s) => `{"text":"line one\\n${s}\\nline two"}`],
    ['an escaped tab', (s) => `a\\t${s}`],
    ['an escaped carriage return', (s) => `a\\r${s}`],
    ['an underscore before', (s) => `prefix_${s}`],
    ['a digit before', (s) => `9${s}`],
    ['an underscore after', (s) => `${s}_x`]
  ]
  const cases = contexts.flatMap(([label, wrap]) =>
    SECRET_FIXTURES.map(([kind, secret]) => [
      label,
      kind,
      wrap(secret),
      secretValueOf(kind, secret)
    ])
  )

  it.each(cases)('%s · %s', (_label, kind, text, value) => {
    const out = redactSecrets(text)
    expect(out.text).not.toContain(value)
    expect(out.kinds).toContain(kind)
    expect(findSecret(text)).not.toBeNull()
    expect(lintSecrets(text).ok).toBe(false)
  })
})

describe('D-4: zero-width characters', () => {
  const t = ghToken()
  const split = (c: string): string => t.slice(0, 12) + c + t.slice(12)

  it.each(['\u200B', '\u2060', '\uFEFF'])(
    '%j is removed, and the token it split is masked',
    (c) => {
      const out = sanitizeQuoted(`use ${split(c)} now`)
      expect(out).toBe('use [redacted:github-token] now')
      expect(lintSecrets(`use ${split(c)} now`).ok).toBe(false)
    }
  )

  it.each(['\u200C', '\u200D', '\u200E', '\u200F'])(
    'a token split by %j is masked, and the lint refuses it',
    (c) => {
      const out = sanitizeQuoted(`use ${split(c)} now`)
      expect(out).toBe('use [redacted:github-token] now')
      expect(lintSecrets(`use ${split(c)} now`).ok).toBe(false)
    }
  )

  it('a key split twice by different zero-width characters is masked', () => {
    const key = SECRET_FIXTURES.find(([k]) => k === 'anthropic-key')![1]
    const text = key.slice(0, 5) + '\u200D' + key.slice(5, 20) + '\u200C' + key.slice(20)
    expect(sanitizeQuoted(text)).toBe('[redacted:anthropic-key]')
  })

  it('ordinary text that uses U+200C to U+200F does not change', () => {
    const texts = [
      'pair programming 👩\u200D💻 today',
      'family 👨\u200D👩\u200D👧 photo',
      'می\u200Cخواهم بروم',
      'left\u200Eright\u200Fdone',
      'ZWNJ\u200Cbetween words'
    ]
    for (const text of texts) {
      expect(sanitizeQuoted(text)).toBe(text)
      expect(lintSecrets(text)).toEqual({ ok: true })
    }
  })
})

describe('D-6: obvious placeholders in a URL are not secrets', () => {
  it.each([
    'scheme://user:password@host',
    'https://user:pass@example.com/repo.git',
    'git://user:token@host',
    'https://user:<token>@github.com/org/repo',
    'https://deploy:***@host/path',
    'https://deploy:xxx@host/path',
    'postgres://app:${DB_PASSWORD}@db:5432/app'
  ])('%s', (text) => {
    expect(redactSecrets(text)).toEqual({ text, kinds: [] })
    expect(lintSecrets(text)).toEqual({ ok: true })
  })

  it('a real-looking password next to a placeholder-like word is still masked', () => {
    const text = j('https://user:', 'password', '1234', '@host')
    expect(redactSecrets(text).text).toBe('https://user:[redacted:url-password]@host')
  })
})

describe('D-7: the bearer rule is pinned', () => {
  it('needs at least 20 characters: 19 with digits is left alone, 20 is masked', () => {
    const nineteen = j('Bearer ', body(18), '7')
    const twenty = j('Bearer ', body(19), '7')
    expect(redactSecrets(nineteen).text).toBe(nineteen)
    expect(lintSecrets(nineteen)).toEqual({ ok: true })
    expect(redactSecrets(twenty).text).toBe('Bearer [redacted:bearer-token]')
  })

  it('needs a digit: a long run of letters after Bearer is prose', () => {
    const letters = 'Bearer authenticationschemeheadersandmore'
    expect(redactSecrets(letters).text).toBe(letters)
    expect(lintSecrets(letters)).toEqual({ ok: true })
    const withDigit = 'Bearer authenticationschemeheadersandmor3'
    expect(redactSecrets(withDigit).text).toBe('Bearer [redacted:bearer-token]')
  })
})
