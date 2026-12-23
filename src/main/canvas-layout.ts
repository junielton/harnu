/**
 * Harnu sizes and places the nodes of a board (canvas map S-3,
 * `docs/specs/2026-12-22-canvas-map/spec.md`), so a session never works out a coordinate.
 *
 * Pure: no file, no window, no Electron, no dependency.
 */

// ── sizes ───────────────────────────────────────────────────────────────────

/** `style.fontSize` in px (the pane's own table, `canvas-cells.ts`); 12 by default. */
const FONT_PX: Readonly<Record<string, number>> = { s: 11, m: 12, l: 15, xl: 20 }
const CHAR_WIDTH = 0.62
const LINE_HEIGHT = 1.4
const WRAP_WIDTH = 232
/** Arrow pills and box subtitles are drawn at 11px. */
const SMALL_FONT = 11
const SUBTITLE_HEIGHT = 15.4
/** From this height the pane draws a box's icon above its text. */
const ICON_ABOVE_HEIGHT = 120

/** Up to an even px; the rounding first keeps float error from adding two. */
const even = (n: number): number => Math.ceil(Math.round(n * 1000) / 2000) * 2
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** The length of each line: the label's own breaks, then word wrap at `max` characters. */
function lineLengths(label: string, max: number): number[] {
  return label.split('\n').flatMap((line) => {
    if (line.length <= max) return [line.length]
    const out: number[] = []
    let length = 0
    for (const word of line.split(' ')) {
      if (length > 0 && length + 1 + word.length <= max) {
        length += 1 + word.length
        continue
      }
      if (length > 0) out.push(length)
      length = word.length
      while (length > max) {
        out.push(max)
        length -= max
      }
    }
    if (length > 0) out.push(length)
    return out
  })
}

export interface NodeSizeInput {
  shape: string
  label?: string
  subtitle?: string
  icon?: boolean
  /** `style.fontSize`: `s`, `m`, `l` or `xl`. */
  fontSize?: string
  /** What the caller gave; only a dimension left out is computed. */
  width?: number
  height?: number
  /** Used by the shapes with no text to measure (image, card). */
  defaultSize: { width: number; height: number }
}

export function nodeSize(input: NodeSizeInput): { width: number; height: number } {
  const font = FONT_PX[input.fontSize ?? 'm'] ?? FONT_PX.m
  const { shape, width, height } = input
  const given = (w: number, h: number): { width: number; height: number } => ({
    width: width ?? even(w),
    height: height ?? even(h)
  })

  const wraps = shape === 'box' || shape === 'ellipse' || shape === 'diamond'
  if (!wraps && shape !== 'text') {
    return { width: width ?? input.defaultSize.width, height: height ?? input.defaultSize.height }
  }
  const max = wraps ? Math.floor(WRAP_WIDTH / (CHAR_WIDTH * font)) : Infinity
  const lines = lineLengths(input.label ?? '', max)
  const textWidth = Math.max(0, ...lines) * CHAR_WIDTH * font
  const textHeight = Math.max(1, lines.length) * LINE_HEIGHT * font

  if (shape === 'text') return given(textWidth + 8, textHeight + 8)
  if (shape === 'ellipse') {
    return given(Math.max(132, textWidth / 0.7), Math.max(64, textHeight / 0.7))
  }
  if (shape === 'diamond') {
    return given(Math.max(132, textWidth / 0.5), Math.max(80, textHeight / 0.5))
  }

  const subtitled = input.subtitle !== undefined && input.subtitle !== ''
  const wide = Math.max(textWidth, (input.subtitle?.length ?? 0) * CHAR_WIDTH * SMALL_FONT)
  const plain = Math.max(52, textHeight + 28 + (subtitled ? SUBTITLE_HEIGHT : 0))
  const above = input.icon === true && (height ?? plain) >= ICON_ABOVE_HEIGHT
  const beside = input.icon === true && !above
  return given(
    beside ? clamp(wide + 84, 132, 316) : clamp(wide + 48, 132, 280),
    above ? plain + 32 : plain
  )
}
