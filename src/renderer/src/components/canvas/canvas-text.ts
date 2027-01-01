/**
 * PURE label wrapping for the canvas pane (canvas map S-1, `design.md` §6 "Label wrapping").
 * No DOM, no X6: the width of a string comes in as `measure`, so the rules are the same in a
 * unit test and in the window. `canvas-label.ts` is what draws the result.
 *
 * Wrapping is DRAWING ONLY. Nothing here, and nothing that calls it, writes the lines back into
 * a label, so a Save writes the label as typed.
 */
import { PILL_PADDING } from '../../../../main/canvas-layout'
import { ROW_HEIGHT, rowFits } from '../../../../shared/canvas-box-extras'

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

/** `words` as they show in `room`: whole, cut with "…", or nothing when not even "…" fits. */
export function cutToRoom(words: string, room: number, measure: (text: string) => number): string {
  if (measure(words) <= room) return words
  return measure(ELLIPSIS) <= room ? ellipsize(words, room, measure) : ''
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

// ── An arrow label's pill (canvas map S-2) ────────────────────────────────────

export const PILL_FONT_SIZE = 11
export const PILL_HEIGHT = 24
export { PILL_PADDING }

/** A fully round pill around a text `textWidth` wide, centred on 0,0. */
export function pillPath(textWidth: number): string {
  const r = PILL_HEIGHT / 2
  const half = Math.max(r, Math.round(textWidth + PILL_PADDING) / 2)
  const x = half - r
  return `M ${-x} ${-r} H ${x} A ${r} ${r} 0 0 1 ${x} ${r} H ${-x} A ${r} ${r} 0 0 1 ${-x} ${-r} Z`
}

// ── A frame's name (canvas map S-2) ───────────────────────────────────────────

/** A frame's name: its size and weight, its left edge, and where its centre sits. */
export const FRAME_NAME_SIZE = 11
export const FRAME_NAME_X = 14
export const FRAME_NAME_Y = 10
/** What a frame's width loses to the room either side of its name. */
export const FRAME_NAME_INSET = 2 * FRAME_NAME_X

// ── A box with an icon or a subtitle (canvas map S-2) ─────────────────────────

/** The subtitle's size; its line height is the label's. */
export const SUB_FONT_SIZE = 11
export const ICON_SIZE = 24
/** From this height the icon sits on top of the text instead of beside it. */
export const TALL_BOX = 120
/** A side icon's distance from the left edge, and the text's from the icon. */
const ICON_GAP = 12
/** A top icon's distance from the top edge, and where the text area starts below it. */
const ICON_TOP = 14
const TEXT_BELOW_ICON = 46

export type BoxAlign = 'left' | 'center' | 'right'

/** What a part of a box with an icon or a subtitle needs to place itself. */
export interface BoxPart {
  part: 'name' | 'sub' | 'icon'
  icon: boolean
  subtitle: string
  align?: BoxAlign
  /** The box has a row at its bottom. */
  row?: boolean
}

export interface BoxContent {
  width: number
  height: number
  label: string
  fontSize: number
  icon: boolean
  /** `''` for none. */
  subtitle: string
  /** The node's `align`, when the file sets one. */
  align: BoxAlign | undefined
  /** The least width of the box's row; absent on a box with no row. */
  row?: number
  measure: (text: string) => number
  measureSub: (text: string) => number
}

export interface BoxLayout {
  anchor: 'start' | 'middle' | 'end'
  /** The room the name and the subtitle share. */
  area: { x: number; y: number; width: number; height: number }
  /** `y` is the centre of the block of lines; `cut` says it ends in an ellipsis. */
  name: { lines: string[]; x: number; y: number; cut: boolean }
  /** `null` without a subtitle, or when the name needs the only line. */
  sub: { text: string; x: number; y: number; cut: boolean } | null
  /** The icon's top-left corner. */
  icon: { x: number; y: number } | null
  /** The name or the subtitle is cut or not drawn, so the tooltip carries both. */
  truncated: boolean
}

/** What a box of this height has for its icon, name and subtitle: its row takes the rest. */
export function heightAboveRow(box: { height: number; row?: number }): number {
  return box.row === undefined || !rowFits(box.height) ? box.height : box.height - ROW_HEIGHT
}

/**
 * Where a box's icon, name and subtitle go. The name and the subtitle are centred together in
 * the text area; when it is short the name loses lines first, and when only one line fits, the
 * name keeps it.
 */
export function boxLayout(box: BoxContent): BoxLayout {
  const { width, label, fontSize, subtitle } = box
  const height = heightAboveRow(box)
  const beside = box.icon && height < TALL_BOX
  const left = beside ? ICON_GAP + ICON_SIZE + ICON_GAP : BOX_PADDING
  const top = box.icon && !beside ? TEXT_BELOW_ICON : BOX_PADDING
  const areaWidth = Math.max(0, width - left - BOX_PADDING)
  const areaHeight = Math.max(0, height - top - BOX_PADDING)

  // `center` is the default and so never in the file: beside an icon the default is left.
  const align: BoxAlign = box.align ?? (beside ? 'left' : 'center')
  const x = align === 'left' ? left : align === 'right' ? left + areaWidth : left + areaWidth / 2

  const nameLine = fontSize * LABEL_LINE_HEIGHT
  const subLine = SUB_FONT_SIZE * LABEL_LINE_HEIGHT
  const hasSub = subtitle !== ''
  const drawSub = hasSub && (label === '' || areaHeight + 0.01 >= nameLine + subLine)
  const name =
    label === ''
      ? { lines: [], truncated: false }
      : wrapLabel(
          label,
          areaWidth,
          maxLinesFor(areaHeight - (drawSub ? subLine : 0), fontSize),
          box.measure
        )
  // A subtitle is one line: its own breaks become spaces.
  const oneLine = subtitle.replace(/\s*[\r\n]+\s*/g, ' ')
  const sub = drawSub ? wrapLabel(oneLine, areaWidth, 1, box.measureSub) : null

  const nameHeight = name.lines.length * nameLine
  const start = top + (areaHeight - nameHeight - (sub ? subLine : 0)) / 2
  return {
    anchor: align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle',
    area: { x: left, y: top, width: areaWidth, height: areaHeight },
    name: { lines: name.lines, x, y: start + nameHeight / 2, cut: name.truncated },
    sub: sub
      ? { text: sub.lines[0], x, y: start + nameHeight + subLine / 2, cut: sub.truncated }
      : null,
    icon: !box.icon
      ? null
      : beside
        ? { x: ICON_GAP, y: (height - ICON_SIZE) / 2 }
        : { x: (width - ICON_SIZE) / 2, y: ICON_TOP },
    truncated: name.truncated || (hasSub && (sub === null || sub.truncated))
  }
}
