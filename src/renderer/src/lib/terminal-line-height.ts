/**
 * Line height of every xterm terminal, as a multiple of the font's line box (design.md §3
 * "Terminal line height", BUG-327). Feeds the xterm `lineHeight` option of session and helper
 * terminals and the span `measureCells` sizes the grid with: the two must agree, or the grid is
 * sized for rows of another height and the last row clips.
 */
export const TERMINAL_LINE_HEIGHT = 1
