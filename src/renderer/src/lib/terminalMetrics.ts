/**
 * Shared terminal cell-measurement + font-loading helpers.
 *
 * `TerminalPane.vue` (main pane) and `HelperPane.vue` (split cells) both embed
 * an xterm grid and must size their PTY to the host element. They previously
 * carried byte-identical copies of this logic; this module is the single
 * source of truth so a fix to the measurement strategy (e.g. the cell-width
 * correction in `ed90503`) lands in both panes at once.
 */

import { TERMINAL_LINE_HEIGHT } from './terminal-line-height'

/** Family of the bundled Nerd Font; matches the `@font-face` in `fonts.css`. */
const TERMINAL_FONT_FAMILY = 'JetBrainsMono Nerd Font Mono'

/**
 * Width xterm 6 reserves for its overlay vertical scrollbar:
 * `verticalScrollbarSize = options.overviewRuler?.width || 14`. The official
 * FitAddon subtracts it; our manual sizing must too, or the grid's last columns
 * (a box's right border, the tail of wrapped lines) render under the scrollbar.
 * Pass the terminal's `overviewRuler.width` when it is set; the default matches
 * xterm's.
 */
export const XTERM_SCROLLBAR_WIDTH = 14

/**
 * Whole cells kept free at the right edge, beyond the scrollbar (BUG-234). Even
 * with the rendered letter-spacing accounted for, a sub-pixel disagreement between
 * our measurement and what xterm really draws would otherwise cost the last column
 * a fraction of its width; one spare cell makes the grid immune to it. The price is
 * one column whenever the fit is tight.
 */
export const SAFETY_GUTTER_CELLS = 1

/**
 * The cell size (CSS px) xterm's active renderer is actually painting with, or
 * null when it is not available. Read from the render service's dimensions — the
 * same private field xterm's own FitAddon uses — because the WebGL renderer
 * (BUG-267) has no `.xterm-rows` DOM to measure and snaps cells to whole device
 * pixels, so the DOM-derived width would size the grid wider than what is drawn.
 */
export function rendererCellSize(term: unknown): { width: number; height: number } | null {
  const cell = (
    term as {
      _core?: {
        _renderService?: {
          dimensions?: { css?: { cell?: { width?: number; height?: number } } }
        }
      }
    }
  )?._core?._renderService?.dimensions?.css?.cell
  if (!cell || !(cell.width && cell.width > 0) || !(cell.height && cell.height > 0)) return null
  return { width: cell.width, height: cell.height }
}

export interface CellDims {
  cols: number
  rows: number
}

/**
 * Resolve once the bundled terminal font is loaded so `measureCells` reads its
 * metrics, not the fallback's. Memoized — the load only needs to happen once
 * per renderer; later session switches reuse the resolved promise. Failures
 * (font missing, `document.fonts` unavailable) resolve rather than reject: we
 * fall back to whatever the system provides and proceed with mounting.
 */
let terminalFontReady: Promise<void> | null = null
export function ensureTerminalFontLoaded(): Promise<void> {
  if (terminalFontReady) return terminalFontReady
  terminalFontReady = (async () => {
    if (!('fonts' in document)) return
    try {
      const family = `"${TERMINAL_FONT_FAMILY}"`
      await Promise.all([
        document.fonts.load(`13px ${family}`),
        document.fonts.load(`bold 13px ${family}`)
      ])
    } catch {
      // Ignore — proceed with the system-resolved font.
    }
  })()
  return terminalFontReady
}

/**
 * Span-based cell measurement. Always reliable for cellW (immune to xterm's
 * DOM-renderer coalescing), but cellH from this method can over-estimate
 * row count vs xterm's real rendered row height. See `measureXtermCells`
 * for the hybrid that fixes row clipping.
 *
 * When `cellHOverride` is provided, that height is used in place of the
 * span-measured height — the call from `measureXtermCells` passes xterm's
 * actual `.xterm-rows > div` height there.
 *
 * `scrollbarWidth` is carved out of the usable width (see
 * `XTERM_SCROLLBAR_WIDTH`) so `cols` never extends under xterm's scrollbar.
 *
 * `SAFETY_GUTTER_CELLS` whole cells are also left free at the right edge.
 *
 * `letterSpacing` is the extra advance xterm's DOM renderer adds to every glyph
 * (see `measureXtermCells`); it widens the cell so `cols × advance` still fits.
 *
 * `charWidthOverride` replaces the span-measured advance (and `letterSpacing`)
 * outright — used with the WebGL renderer's real cell width.
 */
export function measureCells(
  el: HTMLElement,
  cellHOverride?: number,
  fontSize = 13,
  scrollbarWidth = XTERM_SCROLLBAR_WIDTH,
  letterSpacing = 0,
  charWidthOverride?: number
): CellDims {
  let charWidth = charWidthOverride
  let charHeight = cellHOverride
  // Both known (the cell a GPU renderer draws): the probe would force a layout for nothing.
  if (charWidth === undefined || charHeight === undefined) {
    const cs = getComputedStyle(document.documentElement)
    const fontFamily = cs.getPropertyValue('--font-mono').trim() || 'monospace'

    const measureSpan = document.createElement('span')
    measureSpan.style.cssText =
      `position:absolute;visibility:hidden;left:-9999px;top:-9999px;` +
      `font-family:${fontFamily};font-size:${fontSize}px;line-height:${TERMINAL_LINE_HEIGHT};` +
      `white-space:pre;letter-spacing:0;`
    measureSpan.textContent = 'M'.repeat(10)
    el.appendChild(measureSpan)
    const rect = measureSpan.getBoundingClientRect()
    charWidth ??= rect.width / 10 + letterSpacing
    charHeight ??= rect.height
    el.removeChild(measureSpan)
  }

  const elCs = getComputedStyle(el)
  const padX = parseFloat(elCs.paddingLeft) + parseFloat(elCs.paddingRight)
  const padY = parseFloat(elCs.paddingTop) + parseFloat(elCs.paddingBottom)

  const gutter = SAFETY_GUTTER_CELLS * Math.max(1, charWidth)
  const innerW = Math.max(0, el.clientWidth - padX - scrollbarWidth - gutter)
  const innerH = Math.max(0, el.clientHeight - padY)

  const cols = Math.max(2, Math.floor(innerW / Math.max(1, charWidth)))
  const rows = Math.max(1, Math.floor(innerH / Math.max(1, charHeight)))
  return { cols, rows }
}

/**
 * Hybrid measurement: span-based cellW + xterm-DOM cellH.
 *
 * Called after `term.open()` and the first `term.resize`, when xterm has
 * materialized its grid. Returns null when xterm hasn't rendered yet (use
 * the span-based `measureCells` for the initial estimate in that case).
 *
 * Why hybrid:
 *   - **Row HEIGHT** must come from xterm's actual rendered row, not the
 *     span. xterm applies extra glyph-baseline padding beyond
 *     `fontSize * lineHeight`, so the span underestimates row height,
 *     producing too many rows and clipping Claude's status line off-screen.
 *   - **Cell WIDTH** must NOT come from xterm DOM. xterm's DOM renderer
 *     coalesces adjacent cells sharing the same style into a single `<span>`,
 *     so its rect can span anywhere from 1 to `cols` characters. The reliable
 *     source is the span method (`measureCells`), which renders 10 known 'M's
 *     in the current `--font-mono` and divides. See CDP investigation
 *     2026-05-28.
 *   - **Letter-spacing** is the one width input that DOES come from xterm: the
 *     DOM renderer sets it on `.xterm-rows` (a single element, so coalescing
 *     doesn't apply) and every glyph advances `glyph + letter-spacing`. Ignoring
 *     it sized the grid by the bare glyph and let the last column overrun the
 *     host (BUG-234). Only a positive spacing widens the cell; a negative one
 *     keeps the span-sized grid.
 */
export function measureXtermCells(
  host: HTMLElement,
  fontSize = 13,
  scrollbarWidth = XTERM_SCROLLBAR_WIDTH,
  gpuTerm?: unknown
): CellDims | null {
  // GPU-rendered terminal (BUG-267): there is no DOM row to measure, so size the
  // grid from the cell the renderer really draws.
  if (gpuTerm) {
    const cell = rendererCellSize(gpuTerm)
    if (cell) return measureCells(host, cell.height, fontSize, scrollbarWidth, 0, cell.width)
  }
  const xtermRows = host.querySelector('.xterm-rows') as HTMLElement | null
  const xtermRow = xtermRows?.firstElementChild as HTMLElement | null
  if (!xtermRows || !xtermRow) return null
  const actualCharH = xtermRow.getBoundingClientRect().height
  if (!actualCharH) return null
  // `letter-spacing` computes to the keyword `normal` when unset → NaN → no extra advance.
  const spacing = parseFloat(getComputedStyle(xtermRows).letterSpacing)
  const letterSpacing = spacing > 0 ? spacing : 0
  return measureCells(host, actualCharH, fontSize, scrollbarWidth, letterSpacing)
}
