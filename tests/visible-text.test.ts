/** A character nobody can see is shown as an escape; text people write stays as it is (T545 F5). */
import { describe, expect, it } from 'vitest'
import { fromCrlf, hasHiddenChars, visibleText } from '../src/shared/visible-text'

describe('a character nobody can see', () => {
  it.each([
    ['a right-to-left override', '\u202e', '202E'],
    ['its end', '\u202c', '202C'],
    ['an isolate', '\u2066', '2066'],
    ['a right-to-left mark', '\u200f', '200F'],
    ['the Arabic letter mark', '\u061c', '61C'],
    ['a zero-width space', '\u200b', '200B'],
    ['a zero-width joiner in a word', '\u200d', '200D'],
    ['a word joiner', '\u2060', '2060'],
    ['a byte order mark', '\ufeff', 'FEFF'],
    ['a soft hyphen', '\u00ad', 'AD'],
    ['a combining grapheme joiner', '\u034f', '34F'],
    ['a variation selector with no emoji', '\ufe0f', 'FE0F'],
    ['a tag letter', '\u{e0061}', 'E0061'],
    ['a Hangul filler', '\u3164', '3164'],
    ['an empty braille cell', '\u2800', '2800'],
    ['a space that is not one', '\u00a0', 'A0'],
    ['a line separator', '\u2028', '2028'],
    ['an escape', '\u001b', '1B'],
    ['a backspace', '\b', '8'],
    ['a carriage return', '\r', 'D'],
    ['a C1 control', '\u0085', '85'],
    ['half a character', '\ud800', 'D800'],
    ['a private-use character', '\uec03', 'EC03'],
    ['one of the last plane', '\u{10fffd}', '10FFFD'],
    ['an unassigned character', '\u0e00', 'E00'],
    ['an object replacement', '\ufffc', 'FFFC'],
    ['an annotation mark, a format character and nothing else', '\ufff9', 'FFF9']
  ])('is shown: %s', (_, char, code) => {
    expect(hasHiddenChars(`a${char}b`)).toBe(true)
    expect(visibleText(`a${char}b`)).toBe(`a\\u{${code}}b`)
  })

  it('every one of them, wherever it is', () => {
    expect(visibleText('\u202e\u202ex\u200b')).toBe('\\u{202E}\\u{202E}x\\u{200B}')
  })
})

describe('what people write stays as it is', () => {
  it.each([
    ['plain text', 'sh -c \'rm -rf ./build\' && echo "$HOME"'],
    ['newlines and tabs', 'a\n\tb\n'],
    ['accents, also combining ones', 'Ångström, naïve café, cafe\u0301'],
    ['Arabic and Hebrew', 'مرحبا بالعالم שלום עולם'],
    ['a pointed Hebrew word and an Arabic verse sign', 'שָׁלוֹם \u06dd'],
    ['Hindi, Thai and Chinese', 'नमस्ते สวัสดี 你好,世界'],
    ['emoji', '👍 ❤️ 👩‍💻 👨‍👩‍👧 👍🏽 🏳️‍🌈 🇧🇷 1️⃣ 🏴󠁧󠁢󠁥󠁮󠁧󠁿'],
    ['an escape someone typed', 'printf "\\u{202E}"'],
    ['nothing', '']
  ])('%s', (_, text) => {
    expect(hasHiddenChars(text)).toBe(false)
    expect(visibleText(text)).toBe(text)
  })

  it('an emoji does not hide what stands beside it', () => {
    expect(visibleText('👩‍💻\u200d')).toBe('👩‍💻\\u{200D}')
  })
})

describe('a text whose every line ends in CRLF', () => {
  const HEAD = '@@ -1,3 +1,3 @@\n'
  const NO_NEWLINE = '\n\\ No newline at end of file\n'

  it.each([
    ['is read with plain newlines', 'a\r\nb\r\n', false, 'a\nb\n'],
    ['the last line may have no ending', 'a\r\nb', false, 'a\nb'],
    ['a carriage return of its own stays', 'a\rb\r\n', false, 'a\rb\n'],
    ['one more before the ending stays', 'a\r\r\n', false, 'a\r\n'],
    ['a diff has a header of its own', `${HEAD} a\r\n-b\r\n+c\r\n`, true, `${HEAD} a\n-b\n+c\n`],
    [
      'and a line for a missing last newline',
      `${HEAD} a\r\n-b${NO_NEWLINE}+b\r\n`,
      true,
      `${HEAD} a\n-b${NO_NEWLINE}+b\n`
    ]
  ])('%s', (_, text, diff, plain) => {
    expect(fromCrlf(text, diff)).toBe(plain)
  })

  it.each([
    ['plain newlines only', 'a\nb\n', false],
    ['no newline', 'a', false],
    ['both kinds', 'a\r\nb\n', false],
    ['a carriage return alone', 'a\rb', false],
    ['a header in a text that is no diff', `${HEAD}a\r\n`, false],
    ['a diff that changes only the endings', `${HEAD}-a\r\n+a\n`, true],
    ['a changed line that looks like a header', `${HEAD}-a\r\n+@@ -1 +1 @@\n`, true],
    ['a header after a carriage return', `${HEAD}-a\r@@ -1 +1 @@\n+a\r\n`, true],
    [
      'a last line that ends in a carriage return',
      `${HEAD} a\r\n-b${NO_NEWLINE}+b\r${NO_NEWLINE}`,
      true
    ]
  ])('is not one with %s', (_, text, diff) => {
    expect(fromCrlf(text, diff)).toBeNull()
  })
})

it('256 KiB takes no time to speak of', () => {
  const text = 'const señal = "👩‍💻"; // \u200b\n'.repeat(9_000)
  const from = performance.now()
  visibleText(text)
  expect(performance.now() - from).toBeLessThan(1_000)
})
