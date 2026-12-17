import { describe, it, expect } from 'vitest'
import { redactSecrets, stripControlChars, sanitizeQuoted } from '../src/main/mcp/secret-patterns'
import { lintSecrets } from '../src/main/mcp/memory-core'
import { j, body } from './helpers/secret-fixtures'

const TOKEN = j('gh', 'p_', body(36))
const ESC = '\u001B'

describe('terminal escape sequences do not hide a token', () => {
  it.each([
    ['a CSI colour code', `${ESC}[32m${TOKEN}${ESC}[0m`],
    ['an OSC title ended by BEL', `${ESC}]0;title\u0007${TOKEN}`],
    ['an OSC title ended by ST', `${ESC}]0;title${ESC}\\${TOKEN}`],
    ['a charset designation', `${ESC}(B${TOKEN}`],
    ['a two-character escape', `${ESC}M${TOKEN}`]
  ])('%s', (_label, text) => {
    expect(stripControlChars(text).startsWith(TOKEN)).toBe(true)
    expect(redactSecrets(stripControlChars(text)).kinds).toContain('github-token')
    expect(sanitizeQuoted(text)).not.toContain(TOKEN)
  })

  it('an unterminated OSC does not swallow the text after it', () => {
    expect(stripControlChars(`${ESC}]0;title ${TOKEN}`)).toContain(TOKEN)
  })
})

describe('a URL password stops at a quote', () => {
  it('JSON holding a local URL and an email is not a credential', () => {
    const text = '{"api":"http://localhost:3000","owner":"a@b.com"}'
    expect(redactSecrets(text)).toEqual({ text, kinds: [] })
    expect(lintSecrets(text)).toEqual({ ok: true })
  })

  it('a real URL password is still masked', () => {
    const text = 'postgres://admin:hunter2Longer@db.internal/app'
    expect(redactSecrets(text).kinds).toContain('url-password')
  })
})
