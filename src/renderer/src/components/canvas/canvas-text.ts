/**
 * PURE label wrapping for the canvas pane (canvas map S-1, `design.md` §6 "Label wrapping").
 * No DOM, no X6: the width of a string comes in as `measure`, so the rules are the same in a
 * unit test and in the window. `canvas-label.ts` is what draws the result.
 *
 * Wrapping is DRAWING ONLY. Nothing here, and nothing that calls it, writes the lines back into
 * a label, so a Save writes the label as typed.
 */

/** The shapes whose label wraps. An unknown kind draws as a box and wraps as one. */
export type WrapKind = 'box' | 'ellipse' | 'diamond'

/** Line height of a wrapped label, as a multiple of its font size. */
export const LABEL_LINE_HEIGHT = 1.4

/** How far in from each side a box's text stays, in world units. */
const BOX_PADDING = 12

/** The part of an ellipse's and a diamond's width and height their text may use, centred. */
const AREA_RATIO: Readonly<Record<Exclude<WrapKind, 'box'>, number>> = {
  ellipse: 0.7,
  diamond: 0.5
}

export interface TextArea {
  width: number
  height: number
  /** From the shape's left edge to the area's. */
  inset: number
}

/** The usable text area of a `width` × `height` node of this kind. */
export function textArea(kind: WrapKind, width: number, height: number): TextArea {
  if (kind === 'box') {
    return {
      width: Math.max(0, width - 2 * BOX_PADDING),
      height: Math.max(0, height - 2 * BOX_PADDING),
      inset: Math.min(BOX_PADDING, width / 2)
    }
  }
  const ratio = AREA_RATIO[kind]
  // Rounded to a hundredth: 0.7 × 200 is not exactly 140 in binary.
  const tidy = (n: number): number => Math.round(n * 100) / 100
  return {
    width: tidy(width * ratio),
    height: tidy(height * ratio),
    inset: tidy((width * (1 - ratio)) / 2)
  }
}

/**
 * Where a left- or right-aligned label is anchored: the edge of the text area, written as X6's
 * `refX` / `refX2` so it follows a resize on its own.
 */
export function areaEdgeRef(
  kind: WrapKind,
  side: 'left' | 'right'
): { refX: string; refX2?: number } {
  if (kind === 'box') {
    return side === 'left'
      ? { refX: '0%', refX2: BOX_PADDING }
      : { refX: '100%', refX2: -BOX_PADDING }
  }
  const edge = Math.round(((1 - AREA_RATIO[kind]) / 2) * 100)
  return { refX: `${side === 'left' ? edge : 100 - edge}%` }
}

/** How many lines of `fontSize` fit in `height`; never fewer than one. */
export function maxLinesFor(height: number, fontSize: number): number {
  return Math.max(1, Math.floor((height + 0.01) / (fontSize * LABEL_LINE_HEIGHT)))
}

export interface WrappedLabel {
  lines: string[]
  /** The label did not fit whole: the last line ends in an ellipsis. */
  truncated: boolean
}

const ELLIPSIS = '…'

/** What a reader calls characters, so an emoji or an accented letter is never split. */
function graphemes(text: string): string[] {
  return Array.from(new Intl.Segmenter().segment(text), (part) => part.segment)
}

/** One paragraph (no line breaks in it) as lines no wider than `width`, stopping past `limit`. */
function wrapParagraph(
  paragraph: string,
  width: number,
  limit: number,
  measure: (text: string) => number
): string[] {
  // Fits as it is: keep it exactly as written, spaces and all.
  if (measure(paragraph) <= width) return [paragraph]
  const lines: string[] = []
  let line = ''
  for (const word of paragraph.split(' ')) {
    if (lines.length > limit) return lines
    const candidate = line ? `${line} ${word}` : word
    if (measure(candidate) <= width) {
      line = candidate
      continue
    }
    if (line) lines.push(line.trimEnd())
    if (measure(word) <= width) {
      line = word
      continue
    }
    // A word wider than the area breaks, wherever the width runs out.
    line = ''
    for (const char of graphemes(word)) {
      if (line && measure(line + char) > width) {
        lines.push(line)
        if (lines.length > limit) return lines
        line = char
      } else {
        line += char
      }
    }
  }
  if (line.trimEnd() || lines.length === 0) lines.push(line.trimEnd())
  return lines
}

/** `line` cut until it and the ellipsis fit in `width`; the ellipsis alone if nothing does. */
function ellipsize(line: string, width: number, measure: (text: string) => number): string {
  const chars = graphemes(line)
  let kept = line.trimEnd()
  while (chars.length > 0 && measure(kept + ELLIPSIS) > width) {
    chars.pop()
    kept = chars.join('').trimEnd()
  }
  return kept + ELLIPSIS
}

/**
 * `label` as at most `maxLines` lines no wider than `width`. A line break already in the label
 * is kept, words wrap at spaces, and text that does not fit ends in an ellipsis.
 */
export function wrapLabel(
  label: string,
  width: number,
  maxLines: number,
  measure: (text: string) => number
): WrappedLabel {
  const all: string[] = []
  for (const paragraph of label.split(/\r\n|\r|\n/)) {
    all.push(...wrapParagraph(paragraph, width, maxLines - all.length, measure))
    if (all.length > maxLines) break
  }
  if (all.length <= maxLines) return { lines: all, truncated: false }
  const lines = all.slice(0, maxLines)
  lines[maxLines - 1] = ellipsize(lines[maxLines - 1], width, measure)
  return { lines, truncated: true }
}
