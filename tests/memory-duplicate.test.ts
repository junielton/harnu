/**
 * A character no screen draws stays only where the text needs it: the rule every global page, every
 * consolidation proposal and every edit of one goes through.
 */
import { describe, expect, it } from 'vitest'
import { comparedBody, normalizedTitle, stripHidden } from '../src/shared/memory-duplicate'
import { SMUGGLED, WHOLE } from './helpers/hidden-text'

const at = (...points: number[]): string => String.fromCodePoint(...points)
const points = (text: string): string =>
  [...text].map((c) => c.codePointAt(0)!.toString(16)).join(' ')

describe('stripHidden', () => {
  it.each(SMUGGLED)('takes a whole sentence out, %s', (_name, written, seen) => {
    expect(points(stripHidden(written))).toBe(points(seen))
  })

  it.each(WHOLE)('keeps %s', (_name, text) => {
    expect(points(stripHidden(`See ${text} here.`))).toBe(points(`See ${text} here.`))
  })

  it('drops every other character no screen draws', () => {
    const others = [
      0x34f, 0x115f, 0x1160, 0x3164, 0xffa0, 0x1d173, 0x1d17a, 0xfe00, 0xfe0d, 0xe0100
    ]
    for (const code of [...others, 0x200b, 0x200c, 0x200d, 0x202e, 0xfeff, 0xe0041, 0xfff9]) {
      expect(points(stripHidden(`a${at(code)}b`)), code.toString(16)).toBe(points('ab'))
    }
  })

  it('keeps a joiner or a selector only where it stands alone and has a use', () => {
    const [zwnj, zwj, vs16, meem, fire] = [
      at(0x200c),
      at(0x200d),
      at(0xfe0f),
      at(0x645),
      at(0x1f525)
    ]
    const gone: [string, string][] = [
      // Two in a row carry a choice the text has no use for.
      [`${meem}${zwnj}${zwnj}${meem}`, `${meem}${meem}`],
      [`${fire}${zwj}${zwj}${fire}`, `${fire}${fire}`],
      [`${fire}${vs16}${vs16}${vs16}`, `${fire}${vs16}`],
      // At an edge, or between what is not joined.
      [`${meem}${zwnj} ${meem}`, `${meem} ${meem}`],
      [`${meem}${zwj}a`, `${meem}a`],
      [`${fire}${zwj}a`, `${fire}a`],
      [`a${vs16}`, 'a']
    ]
    for (const [written, seen] of gone) expect(points(stripHidden(written))).toBe(points(seen))
  })

  it('reads 200 KB of them in under 50 ms', () => {
    const text = `a${at(0xe0100).repeat(100_000)}${at(0x200d).repeat(100_000)}`
    const from = performance.now()
    expect(stripHidden(text)).toBe('a')
    expect(performance.now() - from).toBeLessThan(50)
  })

  it('takes two pages that differ only by them for the same page', () => {
    const stray = `${at(0x200b)}${at(0xfe01)}${at(0x3164)}`
    expect(comparedBody(`Retry once.${stray}`)).toBe(comparedBody('Retry once.'))
    expect(normalizedTitle(`Retry${stray} once`)).toBe(normalizedTitle('Retry once'))
  })
})
