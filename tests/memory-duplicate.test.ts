/**
 * A character no screen draws stays only where the text needs it: the rule every global page, every
 * consolidation proposal and every edit of one goes through.
 */
import { describe, expect, it } from 'vitest'
import { comparedBody, normalizedTitle, stripHidden } from '../src/shared/memory-duplicate'
import { joiners, SENTENCE, SMUGGLED, UNSEEN_MARKS, WHOLE } from './helpers/hidden-text'
import { expectLinear } from './helpers/linear-time'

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

  it.each(UNSEEN_MARKS)('lets no joiner lean on the unseen mark %i', (mark) => {
    expect(points(stripHidden(`a${joiners(SENTENCE, mark)}`))).toBe(points('a'))
  })

  it('leaves nothing for a second pass to take', () => {
    const alphabet = [
      // Joiners, selectors and the other unseen ones.
      ...[0x200c, 0x200d, 0xfe0e, 0xfe0f, 0xfe00, 0xe0101, 0xe0041, 0x200b, 0x34f, 0x3164, 0x07],
      ...UNSEEN_MARKS,
      // Marks and letters of joining scripts, emoji parts, the rest.
      ...[0x64e, 0x94d, 0x17d2, 0x645, 0x915, 0x1780, 0x1820, 0x1f525, 0x2764, 0x2605, 0x1f3fd],
      ...[0x61, 0x31, 0x23, 0x20, 0x0a]
    ].map((code) => at(code))
    // A fixed seed, so a failure is the same one every run.
    let seed = 2463534242
    const below = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * n)
    }
    const again: string[] = []
    for (let i = 0; i < 5000; i++) {
      const text = Array.from({ length: 1 + below(14) }, () => alphabet[below(alphabet.length)])
      const once = stripHidden(text.join(''))
      if (stripHidden(once) !== once) again.push(points(text.join('')))
    }
    expect(again.slice(0, 3)).toEqual([])
  })

  it('never takes out what another character leans on to stay', () => {
    const anchor = /[\p{Emoji}\p{Extended_Pictographic}\p{Emoji_Modifier}]/u
    for (let code = 0; code < 0x110000; code++) {
      const c = String.fromCodePoint(code)
      if (anchor.test(c)) expect(stripHidden(c), code.toString(16)).toBe(c)
    }
  })

  it('reads a long run of them in linear time', () => {
    // A tag character is two code units and the joiner one: a third of the run each way.
    const run = (size: number): string =>
      `a${at(0xe0100).repeat(size / 4)}${at(0x200d).repeat(size / 2)}`
    expect(stripHidden(run(1 << 20))).toBe('a')
    expectLinear(stripHidden, run, 'hidden characters')
  }, 60_000)

  it('takes two pages that differ only by them for the same page', () => {
    const stray = `${at(0x200b)}${at(0xfe01)}${at(0x3164)}`
    expect(comparedBody(`Retry once.${stray}`)).toBe(comparedBody('Retry once.'))
    expect(normalizedTitle(`Retry${stray} once`)).toBe(normalizedTitle('Retry once'))
  })
})
