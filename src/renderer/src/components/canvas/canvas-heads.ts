/**
 * The six heads an end of an arrow can have (`design.md` §6, "Arrow heads"), described once, as
 * data. The board's markers and the panel's button drawings are made from this table, and the
 * picture, the PNG and the SVG are copies of the board, so a head looks the same everywhere.
 *
 * A head is drawn with the end of its line at the origin and its body toward +x, that is, back
 * along the line.
 */

export const ARROW_HEADS = ['none', 'arrow', 'triangle', 'circle', 'diamond', 'bar'] as const
export type ArrowHead = (typeof ARROW_HEADS)[number]

/**
 * How a head takes the arrow's colour: `solid` is filled with it, `outline` is the paper inside a
 * line as wide as the arrow's, `stroke` is a line alone, 2 wide.
 */
type HeadPaint = 'solid' | 'outline' | 'stroke'

export interface HeadShape {
  tagName: 'path' | 'circle'
  geometry: Readonly<Record<string, string | number>>
  paint: HeadPaint
}

/** The head an unstyled arrow has always had: X6's own `block` marker. */
const ARROW_SIZE = { width: 8, height: 6 }
const BAR_WIDTH = 2

const path = (d: string, paint: HeadPaint): HeadShape => ({
  tagName: 'path',
  geometry: { d },
  paint
})

export const HEAD_SHAPES: Readonly<Record<Exclude<ArrowHead, 'none'>, HeadShape>> = {
  arrow: path(
    `M 0 0 L ${ARROW_SIZE.width} ${-ARROW_SIZE.height / 2} L ${ARROW_SIZE.width} ${ARROW_SIZE.height / 2} Z`,
    'solid'
  ),
  triangle: path('M 0 0 L 10 -4.5 L 10 4.5 Z', 'outline'),
  circle: { tagName: 'circle', geometry: { cx: 4, cy: 0, r: 4 }, paint: 'outline' },
  diamond: path('M 0 0 L 6 -4.5 L 12 0 L 6 4.5 Z', 'solid'),
  bar: path('M 4 -7 L 4 7', 'stroke')
}

export const isArrowHead = (value: unknown): value is ArrowHead =>
  (ARROW_HEADS as readonly unknown[]).includes(value)

/** The line a head is drawn at the end of, and the board's own colour behind it. */
export interface HeadLine {
  colour: string
  width: number
  paper: string
}

/** The attributes that paint `shape` on `line`. `solid` takes the colour from the marker itself. */
export function headPaint(shape: HeadShape, line: HeadLine): Record<string, string | number> {
  if (shape.paint === 'solid') return {}
  if (shape.paint === 'outline') {
    return { fill: line.paper, stroke: line.colour, 'stroke-width': line.width }
  }
  return { fill: 'none', stroke: line.colour, 'stroke-width': BAR_WIDTH }
}

/** The X6 marker that draws `head`, or `null` where the line reaches the shape bare. */
export function headMarker(head: ArrowHead, line: HeadLine): Record<string, unknown> | null {
  if (head === 'none') return null
  if (head === 'arrow') return { name: 'block', ...ARROW_SIZE }
  const shape = HEAD_SHAPES[head]
  // `refX: 0` keeps the tip on the end of the line: X6 moves a marker by half a thick line.
  return { tagName: shape.tagName, ...shape.geometry, ...headPaint(shape, line), refX: 0 }
}
