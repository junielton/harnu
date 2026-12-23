import { describe, expect, it } from 'vitest'
import {
  maxLinesFor,
  boxLayout,
  textArea,
  wrapLabel
} from '../src/renderer/src/components/canvas/canvas-text'

/** Every character is 10 wide, so a width reads as a character count. */
const measure = (s: string): number => Array.from(s).length * 10

describe('textArea (canvas map S-1)', () => {
  it('a box keeps 12px clear on each side', () => {
    expect(textArea('box', 200, 100)).toEqual({ width: 176, height: 76, inset: 12 })
  })

  it('an ellipse uses 70% of its width and height, centred', () => {
    expect(textArea('ellipse', 200, 100)).toEqual({ width: 140, height: 70, inset: 30 })
  })

  it('a diamond uses 50% of its width and height, centred', () => {
    expect(textArea('diamond', 200, 100)).toEqual({ width: 100, height: 50, inset: 50 })
  })

  it('never goes negative on a shape smaller than its margins', () => {
    expect(textArea('box', 20, 16)).toEqual({ width: 0, height: 0, inset: 10 })
  })
})

describe('maxLinesFor', () => {
  it('fits whole lines of 1.4 × the font size', () => {
    expect(maxLinesFor(76, 12)).toBe(4)
    expect(maxLinesFor(33.6, 12)).toBe(2)
    expect(maxLinesFor(33, 12)).toBe(1)
  })

  it('always allows one line', () => {
    expect(maxLinesFor(0, 20)).toBe(1)
  })
})

describe('wrapLabel', () => {
  const wrap = (label: string, chars: number, lines = 9): ReturnType<typeof wrapLabel> =>
    wrapLabel(label, chars * 10, lines, measure)

  it('leaves a label that fits exactly as written, spaces and all', () => {
    expect(wrap('  two  spaces ', 20)).toEqual({ lines: ['  two  spaces '], truncated: false })
  })

  it('wraps at spaces', () => {
    expect(wrap('one two three four', 9)).toEqual({
      lines: ['one two', 'three', 'four'],
      truncated: false
    })
  })

  it('keeps a line break already in the label, and a blank line between two', () => {
    expect(wrap('one\ntwo', 9).lines).toEqual(['one', 'two'])
    expect(wrap('one\r\n\ntwo', 9).lines).toEqual(['one', '', 'two'])
  })

  it('breaks a word wider than the area', () => {
    expect(wrap('hi abcdefghij ok', 4).lines).toEqual(['hi', 'abcd', 'efgh', 'ij', 'ok'])
  })

  it('never splits an emoji in half', () => {
    expect(wrap('👨‍👩‍👧👨‍👩‍👧', 5).lines).toEqual(['👨‍👩‍👧', '👨‍👩‍👧'])
  })

  it('ends text that does not fit in an ellipsis that still fits', () => {
    const out = wrap('one two three four', 9, 2)
    expect(out).toEqual({ lines: ['one two', 'three…'], truncated: true })
  })

  it('trims the last line until the ellipsis fits', () => {
    expect(wrap('abcdefghij', 4, 1)).toEqual({ lines: ['abc…'], truncated: true })
    expect(wrap('one two three', 7, 1)).toEqual({ lines: ['one tw…'], truncated: true })
  })

  it('draws the ellipsis alone when not even one character fits beside it', () => {
    expect(wrap('abc', 0, 1)).toEqual({ lines: ['…'], truncated: true })
  })

  it('an empty label has no lines to cut', () => {
    expect(wrap('', 4)).toEqual({ lines: [''], truncated: false })
  })
})

// Canvas map S-2: a box with an icon or a subtitle (`design.md` §6 "Board look").
describe('a box with an icon or a subtitle', () => {
  const measure = (text: string): number => text.length * 6
  const layout = (
    width: number,
    height: number,
    content: Partial<Parameters<typeof boxLayout>[0]> = {}
  ): ReturnType<typeof boxLayout> =>
    boxLayout({
      width,
      height,
      label: 'Code',
      fontSize: 12,
      icon: false,
      subtitle: '',
      align: undefined,
      measure,
      measureSub: measure,
      ...content
    })

  it('puts a side icon 12px in and centred, the text 12px after it, left-aligned', () => {
    const r = layout(220, 72, { icon: true, subtitle: 'changes the app' })
    expect(r.icon).toEqual({ x: 12, y: 24 })
    expect(r.anchor).toBe('start')
    expect(r.name).toMatchObject({ lines: ['Code'], x: 48 })
    expect(r.sub).toMatchObject({ text: 'changes the app', x: 48 })
    // The two lines are centred on the box together: 16.8 + 15.4 around 36.
    expect(r.name.y).toBeCloseTo(36 - 32.2 / 2 + 8.4, 5)
    expect(r.sub!.y).toBeCloseTo(36 + 32.2 / 2 - 7.7, 5)
    expect(r.truncated).toBe(false)
  })

  it('puts the icon on top from 120px up, with the text centred from 46px', () => {
    const r = layout(170, 136, { icon: true, subtitle: 'approved by you' })
    expect(r.icon).toEqual({ x: 73, y: 14 })
    expect(r.anchor).toBe('middle')
    expect(r.name.x).toBe(85)
    expect(r.name.y - 8.4).toBeGreaterThanOrEqual(46)
    expect(layout(170, 119, { icon: true }).icon!.x).toBe(12)
  })

  it('follows align', () => {
    expect(layout(220, 72, { icon: true, align: 'right' })).toMatchObject({
      anchor: 'end',
      name: { x: 208 }
    })
  })

  it('takes lines from the name first, and drops the subtitle when one line is all that fits', () => {
    const long = { label: 'one two three four five six seven eight', subtitle: 'sub' }
    const roomy = layout(96, 80, long)
    expect(roomy.name.lines).toHaveLength(2)
    expect(roomy.sub).not.toBeNull()
    expect(roomy.truncated).toBe(true)

    const tight = layout(96, 52, long)
    expect(tight.name.lines).toHaveLength(1)
    expect(tight.sub).toBeNull()
    expect(tight.truncated).toBe(true)
  })

  it('cuts a long subtitle on its one line', () => {
    const r = layout(96, 80, { subtitle: 'a subtitle far too long for this box' })
    expect(r.sub!.text.endsWith('…')).toBe(true)
    expect(measure(r.sub!.text)).toBeLessThanOrEqual(72)
    expect(r.truncated).toBe(true)
  })
})
