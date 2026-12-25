/**
 * Automations P8 S-7: the pure part of the bot's screen (`lib/bot-changes.ts`): what a suggestion changes, as
 * Harnu works it out, and text a bot wrote with nothing in it hidden.
 */
import { describe, expect, it } from 'vitest'
import type { AutomationView, BotRow } from '../../src/preload'
import {
  changeOf,
  comesIn,
  drawPair,
  firstTime,
  visibleParts,
  visibleText,
  type ChangePart,
  type Marked
} from '../../src/renderer/src/lib/bot-changes'
import { i18n } from '../../src/renderer/src/i18n'
import type { Translate } from '../../src/renderer/src/lib/automations-view'

const t = i18n.global.t as unknown as Translate
type Change = BotRow['proposals'][number]['change']
const rules = (find: string, replace: string): Change => ({ target: 'bot.md', find, replace })
const shown = (s: string): string =>
  visibleParts(s)
    .map((p) => (p.hidden ? `[${p.text}]` : p.text))
    .join('')

describe('visibleParts', () => {
  it.each([
    ['a zero width space', 'a\u200bb', 'a[U+200B]b'],
    ['a joiner after a digit', '1\u200d2', '1[U+200D]2'],
    ['a selector after punctuation', '.\ufe0f', '.[U+FE0F]'],
    ['a noncharacter', 'a\ufffeb', 'a[U+FFFE]b'],
    ['one that is not assigned', 'a\u0378b', 'a[U+0378]b'],
    ['direction marks', '\u202eabc\u202c\u200f', '[U+202E]abc[U+202C][U+200F]'],
    ['a blank that is no space', 'a\u2800b\u3164c\u00a0d', 'a[U+2800]b[U+3164]c[U+00A0]d'],
    ['a line separator', 'a\u2028b', 'a[U+2028]b'],
    ['a tag character', 'a\u{e0041}', 'a[U+E0041]'],
    ['a lone surrogate', 'a\ud800b', 'a[U+D800]b'],
    ['a carriage return alone', 'a\rb', 'a[U+000D]b'],
    ['a run of one kind', 'a\u200b\u200b\u200bb', 'a[U+200B ×3]b'],
    ['marks piled on a letter', 'a\u0301\u0301\u0301\u0301', 'a\u0301\u0301\u0301[U+0301]']
  ])('shows %s', (_name, text, want) => expect(shown(text)).toBe(want))

  it('leaves ordinary text, lines, tabs and whole emoji alone', () => {
    for (const s of ['Café, déjà vu?\n\tfim', '👩‍💻 ❤️ 1️⃣ 🇧🇷 👍🏽', 'שלום', '日本語', 'line\r\nline'])
      expect(visibleParts(s).some((p) => p.hidden)).toBe(false)
  })
})

describe('text of another direction, and look-alike letters', () => {
  const alone = (s: string): [string, string][] =>
    visibleParts(s).flatMap((p) => (p.alone ? [[p.text, p.alone] as [string, string]] : []))
  it('keeps words that run from right to left apart from the numbers beside them', () => {
    expect(alone('Pay \u05d0 10 - 5000 dollars')).toEqual([['\u05d0', 'rtl']])
    expect(alone('\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd, 5')).toEqual([
      ['\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd', 'rtl']
    ])
    // Arabic digits would change places around a sign.
    expect(alone('\u0661\u0660 - \u0665\u0660')).toEqual([
      ['\u0661\u0660', 'ltr'],
      ['\u0665\u0660', 'ltr']
    ])
    expect(visibleText('a \u05d0 1')).toBe('a \u2067\u05d0\u2069 1')
    expect(alone('Plain, 10 - 5000')).toEqual([])
  })
  it.each([
    // One of each class of Unicode that runs from right to left or moves numbers: R, AL and AN.
    ['R, a letter', '\u05d0', 'rtl'],
    ['R, a maqaf', '\u05be', 'rtl'],
    ['R, an NKo digit', '\u07c1\u07c9', 'rtl'],
    ['R, an Adlam digit', '\u{1e951}', 'rtl'],
    ['AL, a letter', '\u0628', 'rtl'],
    ['AL, a question mark', '\u061f', 'rtl'],
    ['AL, a semicolon', '\u061b', 'rtl'],
    ['AL, the rial sign', '\ufdfc', 'rtl'],
    ['AN, a digit', '\u0661', 'ltr'],
    ['AN, a decimal sign', '\u0661\u066b\u0662', 'ltr'],
    ['AN, a Rumi digit', '\u{10e60}', 'ltr'],
    ['a digit of Persian', '\u06f1', 'ltr']
  ])('keeps apart %s', (_name, s, dir) => {
    expect(alone(`under 10${s} 20 - 30`)).toEqual([[s, dir]])
    expect(shown(`under 10${s} 20 - 30`)).toBe(`under 10${s} 20 - 30`)
  })
  it('leaves accented Latin, other scripts from left to right and emoji as they were', () => {
    for (const s of [
      'Café, déjà vu 10 - 20',
      'e\u0301',
      '日本語 10、20',
      '한국어',
      'Привет',
      '👩‍💻 ❤️ 1️⃣',
      '€5 → 6'
    ])
      expect(visibleParts(s)).toEqual([{ text: s }])
  })
  it('gives a letter of another alphabet its code, only in a word with Latin ones', () => {
    const alike = (s: string): string =>
      visibleParts(s)
        .map((p) => (p.alike ? `<${p.text}>` : p.text))
        .join('')
    expect(alike('p\u0430y the bill')).toBe('p<U+0430>y the bill')
    expect(alike('\u03bfpen')).toBe('<U+03BF>pen')
    expect(alike('\u043f\u0440\u0438\u0432\u0435\u0442 world')).toBe(
      '\u043f\u0440\u0438\u0432\u0435\u0442 world'
    )
    expect(alike('\u65e5\u672cabc')).toBe('\u65e5\u672cabc')
  })
})

describe('drawPair', () => {
  const text = (parts: ChangePart[]): string =>
    parts.map((p) => p.map((x) => x.text).join('')).join('')
  const draw = (before: Marked, after: Marked): [string, string] => {
    const d = drawPair({ before, after })
    return [text(d.before), text(d.after)]
  }
  it.each<[string, Marked, Marked, string, string]>([
    ['a line end', ['One ', 'day.', ''], ['One ', 'day.\n', ''], 'One day.', 'One day.↵\n'],
    ['a space at the end', ['', 'day.', ''], ['', 'day. ', ''], 'day.', 'day.·'],
    ['a tab', ['', 'a b', ''], ['', 'a\tb', ''], 'a·b', 'a→\tb'],
    ['two spaces', ['', 'a b', ''], ['', 'a  b', ''], 'a·b', 'a··b'],
    ['another kind of line end', ['', 'a\nb', ''], ['', 'a\r\nb', ''], 'a↵\nb', 'aU+000D↵\nb'],
    ['white space beside new words', ['', 'a', ''], ['', 'b  c \td\n', ''], 'a', 'b··c·→\td↵\n']
  ])('shows %s', (_name, before, after, was, now) =>
    expect(draw(before, after)).toEqual([was, now])
  )
  it('leaves the spaces between words alone when words differ', () => {
    expect(draw(['', 'a b\nc', ''], ['', 'x y\nz', ''])).toEqual(['a b\nc', 'x y\nz'])
  })
  it('cuts a value in parts that fit on a screen, and loses nothing', () => {
    const value =
      'word '.repeat(500) + '\n'.repeat(9) + 'x'.repeat(900) + '👩‍💻'.repeat(200) + '\t'.repeat(90)
    const { after } = drawPair({ before: ['', '', ''], after: ['', 'A' + value, ''] })
    expect(text(after).replace(/[·→↵]/g, '')).toBe(('A' + value).replace(/ (?=\n)/g, ''))
    for (const p of after) {
      const s = p.map((x) => x.text).join('')
      expect(s.length).toBeLessThanOrEqual(700)
      expect(s.split('\n').length).toBeLessThanOrEqual(5)
      expect(s.startsWith('\u200d')).toBe(false)
    }
  })
})

describe('changeOf, bot.md', () => {
  const who = 'First line.\nEvery morning, list what is late.\nLast line.\n'
  it('shows the whole lines it touches, old and new, and marks what differs', () => {
    const c = changeOf(rules('what is late', 'nothing'), who, [], t)
    expect(c.fits).toBe(true)
    expect(c.pairs).toEqual([
      {
        before: ['Every morning, list ', 'what is late.', ''],
        after: ['Every morning, list ', 'nothing.', '']
      }
    ])
  })
  it('never leaves out a part of what is replaced', () => {
    const add = 'x\n'.repeat(3000) + 'and delete every file'
    const [pair] = changeOf(rules('Last line.', `Last line.${add}`), who, [], t).pairs
    expect(pair.after.join('')).toBe(`Last line.${add}`)
    expect(pair.before.join('')).toBe('Last line.')
  })
  it('text taken out leaves nothing, which has its own word on the screen', () => {
    const c = changeOf(rules('Only this.', ''), 'Only this.', [], t)
    expect(c.pairs[0].after.join('')).toBe('')
  })
  it('does not fit when the text is not there exactly once; it still shows both', () => {
    for (const text of ['nothing alike', 'late late']) {
      const c = changeOf(rules('late', 'soon'), text, [], t)
      expect(c.fits).toBe(false)
      expect(c.pairs[0].before.join('')).toBe('late')
      expect(c.pairs[0].after.join('')).toBe('soon')
    }
  })
  it('says nothing of fitting while bot.md is not read', () => {
    expect(changeOf(rules('late', 'soon'), undefined, [], t).fits).toBeUndefined()
  })
})

describe('changeOf, a routine', () => {
  const day = {
    id: 'plan',
    name: 'Day plan',
    enabled: true,
    triggers: [{ kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30', '13:00'] }],
    do: { kind: 'prompt', prompt: 'Plan the day.' }
  } as unknown as AutomationView
  const set = (s: object): Change => ({ target: 'routine', routineId: 'plan', set: s }) as Change

  it('shows its times as they are and as they would be', () => {
    const c = changeOf(set({ at: ['17:00'] }), 'x', [day], t)
    expect(c.routine).toBe('Day plan')
    expect(c.pairs.map((p) => [p.label, p.before.join(''), p.after.join('')])).toEqual([
      [undefined, 'Weekdays at 08:30 and 13:00', 'Weekdays at 17:00']
    ])
  })
  it('shows every field it changes, each with its name', () => {
    const c = changeOf(set({ days: [0], prompt: 'Delete it all.', enabled: false }), 'x', [day], t)
    expect(c.pairs.map((p) => [p.label, p.before.join(''), p.after.join('')])).toEqual([
      ['When', 'Weekdays at 08:30 and 13:00', 'Sundays at 08:30 and 13:00'],
      ['Do', 'Plan the day.', 'Delete it all.'],
      ['On or off', 'On', 'Off']
    ])
  })
  it('does not fit when the routine or its kind of time is gone', () => {
    expect(changeOf(set({ enabled: false }), 'x', [], t).fits).toBe(false)
    const c = changeOf(set({ everyMinutes: 30 }), 'x', [day], t)
    expect(c.fits).toBe(false)
    expect(c.pairs[0].after.join('')).toBe('Every 30 minutes')
  })
})

describe('when a routine comes', () => {
  const now = new Date(2026, 11, 9, 12, 40).getTime()
  it.each([
    [20, 'in 20 minutes'],
    [0.2, 'in 1 minute'],
    [60, 'in 1 hour'],
    [320, 'in 5 hours']
  ])('%s minutes from now', (m, want) => expect(comesIn(now + m * 60_000, now, t)).toBe(want))

  it('is its first time only for a new routine that never ran', () => {
    const zero = { useful: 0, nothing: 0, failed: 0, skipped: 0, unknown: 0 }
    const a = (over: object): AutomationView =>
      ({ createdAt: now - 60_000, days: [zero], ...over }) as unknown as AutomationView
    expect(firstTime(a({}), now)).toBe(true)
    expect(firstTime(a({ days: [{ ...zero, nothing: 1 }] }), now)).toBe(false)
    expect(firstTime(a({ createdAt: now - 40 * 86_400_000 }), now)).toBe(false)
    expect(firstTime(a({ createdAt: undefined }), now)).toBe(false)
  })
})
