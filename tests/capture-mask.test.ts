/**
 * The one mask on every copy (memory capture gaps S-1): `maskCapture` hides every listed shape and
 * leaves the listed lines alone. Every value here is made up and put together at run time.
 */
import { describe, expect, it } from 'vitest'
import { maskCapture } from '../src/main/mcp/prompt-mask-core'
import { LEFT_LINES, SHAPES } from './helpers/capture-shapes'
import { expectLinear } from './helpers/linear-time'

describe('maskCapture', () => {
  it('hides every listed shape', () => {
    const left: string[] = []
    for (const [name, text, secret] of SHAPES) {
      const once = maskCapture(text)
      // Half of a value is already too much.
      const half = secret.slice(0, Math.ceil(secret.length / 2))
      if (once.includes(half) || once.includes(secret.slice(-half.length)))
        left.push(`${name}: ${once}`)
      expect(maskCapture(once), `${name}: a second pass`).toBe(once)
    }
    expect(left).toEqual([])
  })

  it('leaves the listed lines', () => {
    const changed = LEFT_LINES.filter((line) => maskCapture(line) !== line)
    expect(changed.map((line) => `${line} → ${maskCapture(line)}`)).toEqual([])
    const page = LEFT_LINES.join('\n')
    expect(maskCapture(page)).toBe(page)
  })

  it('takes linear time on near-matches of the new shapes', () => {
    const near = [
      'A_KEY=',
      'A_KEY=a1',
      '_TOKEN=',
      'pass: ',
      'auth: a ',
      'token: ab ',
      'x-api-key: ',
      'cookie: a=',
      '"auth": "',
      'machine a login b ',
      'password ',
      '?sig=',
      '_authToken=',
      '123456789:',
      'SG.',
      'SG.aaaaaaaaaaaaaaaaaaaaaa.',
      'hf_',
      'https://hooks.slack.com/services/',
      'discord.com/api/webhooks/1/',
      'AccountKey='
    ]
    for (const unit of near)
      expectLinear(maskCapture, (size) => unit.repeat(Math.ceil(size / unit.length)), unit)
  }, 300_000)

  it('masks 5 MB of near-matches in under 2 s', () => {
    const units = ['pass: a ', 'A_KEY=a ', 'cookie: ', 'machine a password ', 'token: the ']
    for (const unit of units) {
      const text = unit.repeat(Math.ceil((5 * (1 << 20)) / unit.length))
      const started = performance.now()
      maskCapture(text)
      expect(performance.now() - started, unit).toBeLessThan(2_000)
    }
  }, 60_000)
})
