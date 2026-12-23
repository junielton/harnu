import { describe, expect, it } from 'vitest'
import { maxLinesFor, textArea, wrapLabel } from '../src/renderer/src/components/canvas/canvas-text'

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
