/**
 * The mask only adds. Whatever the mask before the MASK slice (`268527e89`) hid stays hidden, but
 * for the closed list below. The old answers are stored bits, not a copy of the old code.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { maskCapture } from '../src/main/mcp/prompt-mask-core'
import { OLD_HIDDEN, OLD_SET_SHA256 } from './helpers/capture-old-answers'
import { OLD_CASES, type Case } from './helpers/capture-old-set'

/** A setting beside a secret's word: the address of a provider, the name of a header. */
const SETTING = /_(?:HEADER|URL|COOKIE|SCOPE)$/
/** An address or a path, with no user before the host. */
const ADDRESS =
  /^(?:https?:\/\/[^\s@]*|\/[\w./-]*|[a-z0-9.-]+\.[a-z]+(?:\/[\w./-]*)?|localhost:\d+[\w./-]*)$/
/** Words of letters with what separates them. */
const WORDS = /^[A-Za-z]+(?:[ _.:,-]+[A-Za-z]+)*$/

/** A whole text that cannot hold a secret: the only forms the shell's reading excuses. */
const FROM_THE_SHELL = [
  /^\$\w+$/,
  /^\$\{\w+\}$/,
  /^%\w+%$/,
  /^\$\((?!echo|printf)[^()]*\)$/,
  /^`(?!echo|printf)(?:[^` ]+ [^`]*|\.{0,2}\/[^` ]*)`$/
]

/** The only reasons a value the old mask hid may be shown. */
const ALLOWED: Record<string, (c: Case) => boolean> = {
  'the shell reads it: a variable or a substitution outside single quotes': (c) =>
    !c.literal && FROM_THE_SHELL.some((form) => form.test(c.value)),
  'the %s of a format': (c) => c.value === '%s',
  'a number, true, false or null': (c) => /^(?:\d+|true|false|null)$/.test(c.value),
  'a short value, an address or plain words beside a setting': (c) =>
    !!c.name &&
    SETTING.test(c.name) &&
    (c.value.length < 16 || ADDRESS.test(c.value) || WORDS.test(c.value)),
  'the flag takes no value': (c) => c.text.includes('tool --password-stdin')
}

describe('the mask only adds to what the old one hid', () => {
  it('has the old answers of this very set', () => {
    const digest = createHash('sha256')
      .update(OLD_CASES.map((c) => c.text).join('\u0000'))
      .digest('hex')
    expect(digest).toBe(OLD_SET_SHA256)
    expect(OLD_HIDDEN).toHaveLength(OLD_CASES.length)
    expect(OLD_HIDDEN.split('1').length).toBeGreaterThan(1_500)
  })

  it('hides every value it hid, but for the closed list', () => {
    const lost = OLD_CASES.filter(
      (c, i) =>
        OLD_HIDDEN[i] === '1' &&
        maskCapture(c.text).includes(c.value) &&
        !Object.values(ALLOWED).some((allows) => allows(c))
    ).map((c) => c.text)
    expect({ count: lost.length, first: lost.slice(0, 12) }).toEqual({ count: 0, first: [] })
  })
})
