import { describe, it, expect } from 'vitest'
import {
  findSecret,
  redactSecrets,
  sanitizeQuoted,
  stripControlChars
} from '../src/main/mcp/secret-patterns'
import { lintSecrets, validateEntry, parseMemoryPage } from '../src/main/mcp/memory-core'
import { SECRET_FIXTURES, body, j, secretValueOf as valueOf } from './helpers/secret-fixtures'
import { maskCapture } from '../src/main/mcp/prompt-mask-core'
import { PROMPT_INDEX_SCHEMA } from '../src/main/mcp/prompt-index-core'

/**
 * Memory S-1b (mission step "Redact secrets instead of dropping the digest"): the one pattern
 * list the memory write lint and the digest redaction share.
 * Every credential-shaped fixture is assembled at run time (`./helpers/secret-fixtures.ts`).
 */

describe('redactSecrets (AC-R3)', () => {
  it.each(SECRET_FIXTURES)('replaces a %s with its marker', (kind, secret) => {
    const text = `before ${secret} after`
    const out = redactSecrets(text)
    expect(out.text).toContain(`[redacted:${kind}]`)
    expect(out.text).not.toContain(valueOf(kind, secret))
    expect(out.text.startsWith('before ')).toBe(true)
    expect(out.kinds).toContain(kind)
  })

  it.each(SECRET_FIXTURES)('the write lint refuses a %s, naming the kind', (kind, secret) => {
    expect(findSecret(`x ${secret} y`)).toBe(kind)
    expect(lintSecrets(`x ${secret} y`)).toEqual({ ok: false, kind })
  })

  it('keeps the parts around a value that are not secret', () => {
    const url = j('https://', 'deploy', ':', 'S3cr', 'etValue', '@git.example.com/org/repo.git')
    expect(redactSecrets(url).text).toBe(
      'https://deploy:[redacted:url-password]@git.example.com/org/repo.git'
    )
    expect(redactSecrets(j('Authorization: Bearer ', body(30), '1')).text).toBe(
      'Authorization: Bearer [redacted:bearer-token]'
    )
    expect(redactSecrets(j('api_key = "', body(24), '"')).text).toBe(
      'api_key = "[redacted:credential-assignment]"'
    )
  })

  it('takes a private-key block with no END line to the end of the text', () => {
    const text = j('see:\n-----BEGIN ', 'OPENSSH PRIVATE', ' KEY-----\n', body(70), '\n', body(30))
    const out = redactSecrets(text)
    expect(out.text).toBe('see:\n[redacted:private-key-block]')
  })

  it('stops a private-key block at its END line', () => {
    const text = j(
      '-----BEGIN ',
      'PRIVATE',
      ' KEY-----\n',
      body(64),
      '\n-----END ',
      'PRIVATE',
      ' KEY-----\nand the text goes on'
    )
    expect(redactSecrets(text).text).toBe('[redacted:private-key-block]\nand the text goes on')
  })

  it('is idempotent, and its markers pass the write lint', () => {
    const all = SECRET_FIXTURES.map(([, s]) => s).join('\n')
    const once = redactSecrets(all).text
    expect(redactSecrets(once)).toEqual({ text: once, kinds: [] })
    expect(lintSecrets(once)).toEqual({ ok: true })
    for (const [, s] of SECRET_FIXTURES) expect(once).not.toContain(s)
  })
})

describe('ordinary text is left alone (AC-R4)', () => {
  const negatives: [string, string][] = [
    ['a commit sha', 'fixed in 3f9c2a1b8e7d6c5b4a39281706f5e4d3c2b1a098 yesterday'],
    ['a short sha', 'see `d0a20eb3` for the fix'],
    ['a UUID', 'session 7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c ended'],
    ['a file path', 'edited src/main/mcp/secret-patterns.ts and tests/secret-patterns.test.ts'],
    [
      'a package integrity hash',
      '"integrity": "sha512-Zk3B5v1c2qWJbYV+9xQpE4n8sF7mGhT2uLrK6dA0oPzXyN1wC3eB5vR7tU9iO2pL4kJ6hG8fD0sA2zX4cV6bN8m=="'
    ],
    ['"Bearer token" in prose', 'Send a Bearer token in the Authorization header.'],
    ['"Bearer" before a placeholder', 'Authorize with `Bearer <token>` or Bearer authentication.'],
    ['a typed password field', 'interface Login { password: string; username: string }'],
    ['a URL with a port and no credentials', 'connect to postgres://localhost:5432/db first'],
    ['a plain https URL', 'docs at https://harnu.dev/docs/memory#digest'],
    ['an sk- word in prose', 'the sk-learn style of naming'],
    ['ordinary prose', 'We decided to use grep for v1; embeddings deferred to S5.'],
    // Delta 1, D-6: documentation placeholders for URL credentials.
    ['the URL credentials placeholder', 'a `scheme://user:password@host` URL'],
    ['a token placeholder in a clone URL', 'clone with https://user:token@host/org/repo.git'],
    ['an angle-bracket placeholder', 'https://me:<your-password>@example.com'],
    ['a masked password', 'https://me:***@example.com and https://me:xxx@example.com'],
    // Review: a password equal to its user is a local default, and a port is no password.
    ['a local default URL', 'DATABASE_URL=postgres://postgres:postgres@localhost:5432/app'],
    ['a default broker URL', 'amqp://guest:guest@rabbitmq:5672/ and mysql://root:root@db/app'],
    ['a port before a query holding an @', 'https://example.com:443?email=a@b.com'],
    ['a port before a fragment holding an @', 'https://example.com:8443/#me@host'],
    // Delta 2, D-8: code that reads a secret is not one.
    ['an environment accessor', 'const user_password: process.env.X'],
    ['a dotted config path', 'admin_secret: config.secretValue'],
    ['a request header path', 'const x_access_token = request.headers.authorization'],
    ['a call', 'const session_secret = crypto.randomBytes(32)']
  ]

  it.each(negatives)('%s', (_label, text) => {
    expect(redactSecrets(text)).toEqual({ text, kinds: [] })
    expect(findSecret(text)).toBeNull()
    expect(lintSecrets(text)).toEqual({ ok: true })
  })
})

describe('stripControlChars (AC-R6)', () => {
  it('removes C0 and C1 controls and bidi overrides, keeps newline and tab', () => {
    const c0 = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i))
      .filter((c) => c !== '\n' && c !== '\t')
      .join('')
    const c1 = Array.from({ length: 32 }, (_, i) => String.fromCharCode(0x80 + i)).join('')
    const bidi = '‪‫‬‭‮⁦⁧⁨⁩'
    const text = `a${c0}b${c1}c${bidi}d\u007Fe\n\tf`
    expect(stripControlChars(text)).toBe('abcde\n\tf')
  })

  it('removes the invisible tag characters, which can spell text nobody sees', () => {
    const tags = String.fromCodePoint(0xe0000, 0xe0001, 0xe0041, 0xe0078, 0xe007f)
    expect(stripControlChars(`a${tags}b 🙂 c`)).toBe('ab 🙂 c')
  })

  it('leaves ordinary Unicode alone', () => {
    const text = 'café — naïve 日本語 🙂 «quote»'
    expect(stripControlChars(text)).toBe(text)
  })

  it('sanitizeQuoted strips first, so a control char cannot hide a token from redaction', () => {
    const secret = j('gh', 'p_', body(36))
    const hidden = secret.slice(0, 10) + '\u0007' + secret.slice(10)
    const out = sanitizeQuoted(`token ${hidden} here‮`)
    expect(out).toBe('token [redacted:github-token] here')
  })
})

describe('the write path still refuses, never redacts (AC-R5)', () => {
  it.each(SECRET_FIXTURES)(
    'validateEntry refuses a %s, naming the kind and not the value',
    (kind, secret) => {
      const parsed = parseMemoryPage('decisions')
      if (!parsed.ok) throw new Error('decisions page must parse')
      const r = validateEntry(parsed.value, `We chose this. ${secret}`)
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.detail).toContain(kind)
        expect(r.detail).not.toContain(valueOf(kind, secret))
      }
    }
  )
})

/** [kind, text, the value that must vanish]: the fixed formats S-1 adds to the shared list. */
const NEW_FORMATS: [string, string, string][] = (() => {
  const telegram = j('12345', '6789', ':AA', body(33, 'Hk3xQ_w'))
  const sendgrid = j('SG', '.', body(22, 'aB3dE'), '.', body(43, 'cD4fG'))
  const huggingface = j('hf', '_', body(34, 'aBcDe'))
  const slack = body(24, 'Xy7zW')
  const discord = body(68, 'Qw3_eR')
  const azure = j(body(86, 'Ab3/+'), '==')
  return [
    ['telegram-bot-token', telegram, telegram.slice(10)],
    [
      'telegram-bot-token',
      j('https://api.telegram.org/bot', telegram, '/getMe'),
      telegram.slice(10)
    ],
    ['sendgrid-key', sendgrid, sendgrid.slice(3)],
    ['huggingface-token', huggingface, huggingface.slice(3)],
    ['slack-webhook', j('https://hooks.slack', '.com/services/T00000000/B00000000/', slack), slack],
    [
      'discord-webhook',
      j('https://discord', '.com/api/webhooks/123456789012345678/', discord),
      discord
    ],
    ['azure-account-key', j('AccountName=demo;Account', 'Key=', azure, ';x=1'), azure]
  ]
})()

describe('the fixed formats of memory capture gaps S-1 (AC-4)', () => {
  it('new formats refuse a write', () => {
    const page = parseMemoryPage('decisions')
    if (!page.ok) throw new Error('decisions page must parse')
    for (const [kind, text, secret] of NEW_FORMATS) {
      expect(findSecret(`x ${text} y`), text).toBe(kind)
      expect(lintSecrets(`x ${text} y`), kind).toEqual({ ok: false, kind })
      expect(validateEntry(page.value, `We chose this. ${text}`).ok, kind).toBe(false)
      const out = redactSecrets(`x ${text} y`).text
      expect(out, kind).toContain(`[redacted:${kind}]`)
      expect(out, kind).not.toContain(secret.slice(0, 12))
      expect(lintSecrets(out), kind).toEqual({ ok: true })
      expect(redactSecrets(out).text, kind).toBe(out)
    }

    // One pass hides what two would: the second key stands right against the first.
    const first = j('sk', '-ant-', body(24, 'Zq7'))
    const second = j('gh', 'p_', body(36))
    const pair = `${second}${first}${second}`
    const once = redactSecrets(pair).text
    expect(redactSecrets(once)).toEqual({ text: once, kinds: [] })
    expect(findSecret(once)).toBeNull()
    expect(maskCapture(maskCapture(pair))).toBe(maskCapture(pair))
    // A key of a fixed length hides the start of the next until it is gone itself.
    const glued = redactSecrets(`${j('np', 'm_', body(36, 'Zq'))}${first}`).text
    expect(glued).toBe('[redacted:npm-token][redacted:anthropic-key]')

    // 5 MB of near-matches of the shared list and the wide mask together.
    const near =
      'password= sk-abc ghp_abc1ef eyJabcdef. ://a:b SG.ab hf_ab 123456789:AA AccountKey=a '
    const text = near.repeat(Math.ceil((5 * (1 << 20)) / near.length))
    // The best of three, as `expectLinear` does: a busy machine slows one run, not the work.
    const took = [0, 1, 2].map(() => {
      const started = performance.now()
      maskCapture(text)
      return performance.now() - started
    })
    expect(Math.min(...took)).toBeLessThan(2_000)

    expect(PROMPT_INDEX_SCHEMA).toBeGreaterThanOrEqual(5)
  }, 60_000)
})
