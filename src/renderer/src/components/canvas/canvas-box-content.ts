/**
 * PURE rules of a box's icon and subtitle written by hand (canvas shapes S-1, `design.md` §6
 * "Board look"): what a choice writes into `props`, the size a box grows to, and where its two
 * fields sit. No DOM, no X6: widths come in as `measure`, through `boxLayout`, so the answer is
 * the one the pane draws.
 */
import { hasBoxRow, leastRowWidth, rowFits } from '../../../../shared/canvas-box-extras'
import { FONT_PX } from './canvas-cells'
import { CANVAS_ICON_PATHS } from './canvas-icons'
import { mergeCanvasStyle, readCanvasStyle } from './canvas-style'
import {
  boxLayout,
  heightAboveRow,
  ICON_SIZE,
  LABEL_LINE_HEIGHT,
  SUB_FONT_SIZE,
  TALL_BOX,
  type BoxContent,
  type BoxLayout
} from './canvas-text'

type Props = Record<string, unknown>
export interface BoxSize {
  width: number
  height: number
}

/** The widest a session makes a box, with the icon beside the text and otherwise. */
const WIDEST_BESIDE = 316
const WIDEST = 280
/** How much taller than it was a box is ever tried; far past any label the file takes. */
const MOST_GROWTH = 20_000

const orNone = (props: Props): Props | undefined =>
  Object.keys(props).length > 0 ? props : undefined

/**
 * `props` with this icon, or with none. Adding writes no `align`. Removing takes a stored
 * `align: center` with it: without an icon that is the default, so the text does not move.
 */
export function withBoxIcon(props: Props | undefined, icon: string | null): Props | undefined {
  if (icon !== null) return { ...props, icon }
  if (props?.icon === undefined) return props
  const { icon: _old, ...rest } = props
  void _old
  const centred = readCanvasStyle(rest, 'box').align === 'center'
  return orNone((centred ? mergeCanvasStyle(rest, { align: null }) : rest) ?? {})
}

/**
 * `props` with this subtitle; one of spaces only is removed, a line break becomes a space. What
 * the file already says, an empty one included, is left as it is.
 */
export function withBoxSubtitle(props: Props | undefined, subtitle: string): Props | undefined {
  const line = singleLine(subtitle)
  if (line === singleLine(boxSubtitleOf(props))) return props
  if (line.trim() !== '') return { ...props, subtitle: line }
  if (props?.subtitle === undefined) return props
  const { subtitle: _old, ...rest } = props
  void _old
  return orNone(rest)
}

export function singleLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ')
}

/** Are the icon, the whole name and the whole subtitle inside a box of this size? */
function shows(box: BoxContent, cutSubtitleCounts: boolean): boolean {
  const layout = boxLayout(box)
  if (layout.name.cut) return false
  if (box.subtitle !== '' && (!layout.sub || (layout.sub.cut && !cutSubtitleCounts))) return false
  const nameHalf = (layout.name.lines.length * box.fontSize * LABEL_LINE_HEIGHT) / 2
  const subHalf = (SUB_FONT_SIZE * LABEL_LINE_HEIGHT) / 2
  // A hundredth of slack: the line heights are not exact in binary.
  const top = layout.name.y - nameHalf
  const bottom = layout.sub ? layout.sub.y + subHalf : layout.name.y + nameHalf
  const height = heightAboveRow(box)
  if (box.row !== undefined && (box.width < box.row || !rowFits(box.height))) return false
  if (top < -0.01 || bottom > height + 0.01) return false
  if (layout.name.lines.some((line) => box.measure(line) > layout.area.width + 0.01)) return false
  const { icon } = layout
  return (
    !icon ||
    (icon.x >= 0 && icon.y >= 0 && icon.x + ICON_SIZE <= box.width && icon.y + ICON_SIZE <= height)
  )
}

/**
 * The third step: the second search widened the box to the limit to find a height, so the width
 * goes back to the smallest one, from the box's own, at which that height still shows the same.
 * A subtitle the limit cuts would be cut more in a narrower box, so it keeps the limit.
 */
function narrowestWidth(
  content: Omit<BoxContent, 'width' | 'height'>,
  from: number,
  limit: BoxSize
): number {
  if (boxLayout({ ...content, ...limit }).sub?.cut) return limit.width
  for (let width = from; width < limit.width; width++) {
    if (shows({ ...content, width, height: limit.height }, false)) return width
  }
  return limit.width
}

/**
 * The size a box takes so that it shows everything: its own when it already does. Otherwise, in
 * whole units from its size rounded up, the first of (1) a wider box of the same height, up to
 * the limit a session's boxes have, then (2) that width and a taller one, where a cut subtitle
 * counts as shown, then (3) that height at the narrowest width that still shows the same.
 */
export function grownBoxSize(
  content: Omit<BoxContent, 'width' | 'height'>,
  size: BoxSize
): BoxSize {
  if (shows({ ...content, ...size }, false)) return size
  const own = { width: Math.ceil(size.width), height: Math.ceil(size.height) }
  const beside = content.icon && heightAboveRow({ ...content, ...own }) < TALL_BOX
  const limit = beside ? WIDEST_BESIDE : WIDEST
  const widest = Math.max(limit, own.width, content.row ?? 0)
  for (let width = own.width; width <= widest; width++) {
    if (shows({ ...content, width, height: own.height }, false)) {
      return { width, height: own.height }
    }
  }
  for (let height = own.height; height <= own.height + MOST_GROWTH; height++) {
    const limit = { width: widest, height }
    if (shows({ ...content, ...limit }, true)) {
      return { width: narrowestWidth(content, own.width, limit), height }
    }
  }
  return size
}

// ── The two fields ───────────────────────────────────────────────────────────

export type BoxField = 'name' | 'sub'

/** A field in the pane's own pixels. */
export interface FieldRect {
  left: number
  top: number
  width: number
  height: number
  align: 'left' | 'center' | 'right'
}

export const FIELD_MIN = { width: 48, height: 20 } as const
/** A field's border and padding on one side, so its text starts where the drawn text does. */
const FIELD_PAD = 5
/** How far under a box too low for both lines the subtitle's field sits, on screen. */
const FIELD_BELOW = 4

const ALIGN = { start: 'left', middle: 'center', end: 'right' } as const

/**
 * Where a field goes over a box drawn with `layout`. `box` is the box on screen and `zoom` the
 * board's scale. `below` puts the subtitle's field under a box that has no line for it.
 */
export function fieldRect(
  field: BoxField,
  layout: BoxLayout,
  box: { left: number; top: number; height: number },
  zoom: number,
  fontSize: number,
  below: boolean
): FieldRect {
  const align = ALIGN[layout.anchor]
  const width = Math.max(FIELD_MIN.width, layout.area.width * zoom + 2 * FIELD_PAD)
  const start = box.left + layout.area.x * zoom
  const room = layout.area.width * zoom
  const left =
    align === 'left'
      ? start - FIELD_PAD
      : align === 'right'
        ? start + room + FIELD_PAD - width
        : start + room / 2 - width / 2
  const subLine = SUB_FONT_SIZE * LABEL_LINE_HEIGHT
  const nameLine = fontSize * LABEL_LINE_HEIGHT
  const lines = layout.name.lines.length
  const tall = field === 'sub' ? subLine : Math.max(1, lines) * nameLine
  const height = Math.max(FIELD_MIN.height, tall * zoom + 2)
  if (field === 'sub' && below) {
    return { left, top: box.top + box.height * zoom + FIELD_BELOW, width, height, align }
  }
  const middle =
    field === 'sub'
      ? (layout.sub?.y ?? layout.area.y + layout.area.height / 2)
      : lines === 0 && layout.sub
        ? layout.sub.y - (subLine + nameLine) / 2
        : layout.name.y
  const top = box.top + middle * zoom - height / 2
  // Zoomed out, the smallest field is taller than the name's lines: it grows upward, so the
  // subtitle under it stays in sight.
  const ceiling =
    field === 'name' && layout.sub
      ? box.top + (layout.sub.y - subLine / 2) * zoom - height
      : Infinity
  return { left, top: Math.min(top, ceiling), width, height, align }
}

// ── What a box holds ─────────────────────────────────────────────────────────

/** The icon a box draws; one this build does not know is not drawn. */
export function boxIconOf(props: Props | undefined): string | null {
  const icon = props?.icon
  return typeof icon === 'string' && Object.hasOwn(CANVAS_ICON_PATHS, icon) ? icon : null
}

export function boxSubtitleOf(props: Props | undefined): string {
  return typeof props?.subtitle === 'string' ? props.subtitle : ''
}

/** What `boxLayout` needs of a box, but its size. `measure` is for a font size and weight. */
export function boxContentOf(
  label: string,
  props: Props | undefined,
  measure: (fontSize: number, weight: number) => (text: string) => number
): Omit<BoxContent, 'width' | 'height'> {
  const style = readCanvasStyle(props, 'box')
  const fontSize = style.fontSize ? FONT_PX[style.fontSize] : FONT_PX.m
  const icon = boxIconOf(props) !== null
  const subtitle = boxSubtitleOf(props)
  return {
    label,
    fontSize,
    icon,
    subtitle,
    align: style.align as BoxContent['align'],
    // A plain box's name is drawn at weight 400, also above a row.
    measure: measure(fontSize, icon || subtitle !== '' ? 600 : 400),
    measureSub: measure(SUB_FONT_SIZE, 400),
    ...(hasBoxRow(props) ? { row: leastRowWidth(props, measure(SUB_FONT_SIZE, 400)) } : {})
  }
}
