/**
 * The boot light (design.md §6 "Boot light"): what a terminal pane shows while its CLI session boots.
 * This module holds the boot record's type, the light's outline, the lines and words of the skeleton and the
 * height of its rows; `session-host.ts` owns every record and `BootLight.vue` draws.
 */

import { TERMINAL_INSET } from './terminal-inset'

/** One boot of one session. `id` tells two boots apart; `done` turns true once and stays. */
export interface SessionBoot {
  id: number
  done: boolean
  /** The height of one of the terminal's rows, in CSS pixels: an estimate until the terminal draws. */
  rowHeight: number
}

/** How long a boot lasts before the lines show, so a fast one never flashes them. */
export const BOOT_LINES_DELAY_MS = 150

/** When the layer goes if its fade never ends (a hidden group runs no transition): past the longest fade. */
export const BOOT_EXIT_FALLBACK_MS = 1200

/** Two edges, in CSS pixels from the island's left. */
export interface Span {
  left: number
  right: number
}

/** What the outline is drawn from, in CSS pixels from the island's top left corner. */
export interface BootShape {
  /** The island's box, border included. */
  width: number
  height: number
  /** The centre line of the strip's bottom rule. */
  rule: number
  /** The active tab, or null when the strip draws none. */
  tab: Span | null
  /** The part of the strip the tab list shows: a scrolled tab is cut by it. */
  view: Span
}

type Point = [number, number]

const RADIUS = 3

/** The point `radius` away from `from` towards `to`, never past the middle of that side. */
function towards(from: Point, to: Point): string {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1])
  const r = length === 0 ? 0 : Math.min(RADIUS, length / 2) / length
  return `${(from[0] + (to[0] - from[0]) * r).toFixed(2)} ${(from[1] + (to[1] - from[1]) * r).toFixed(2)}`
}

/** A closed path through `points` with every corner rounded. */
function rounded(points: Point[]): string {
  const sides = points.map((p, i) => {
    const before = points[(i + points.length - 1) % points.length]
    const after = points[(i + 1) % points.length]
    return `${i ? 'L' : 'M'}${towards(p, before)} Q${p[0]} ${p[1]} ${towards(p, after)}`
  })
  return `${sides.join(' ')} Z`
}

/**
 * The path the light runs along: the active tab and the terminal as one shape, open where the tab joins the
 * terminal. Its centre is 1px inside the island (a 2px stroke covers the border) and half a pixel inside the
 * tab's edges. A tab the strip does not show leaves the terminal alone, closed along the strip's rule. Empty
 * while there is no box to draw in.
 */
export function bootLightPath({ width, height, rule, tab, view }: BootShape): string {
  if (width <= 2 || height <= rule + 1) return ''
  const right = width - 1
  const bottom = height - 1
  const terminal: Point[] = [
    [right, rule],
    [right, bottom],
    [1, bottom]
  ]
  const from = tab ? Math.max(tab.left, view.left) : 0
  const to = tab ? Math.min(tab.right, view.right) : 0
  if (to - from <= 1) return rounded([[1, rule], ...terminal])

  // Against the island's left edge the tab's side is the island's: there is no rule left of it.
  const first = from < 3
  const xl = first ? 1 : from - 0.5
  const xr = to - 0.5
  const rest: Point[] = first
    ? []
    : [
        [1, rule],
        [xl, rule]
      ]
  return rounded([[xl, 1], [xr, 1], [xr, rule], ...terminal, ...rest])
}

/** How long the lines take to be written, however many there are. */
export const BOOT_LINES_WRITE_MS = 480

/** The lines' widths, one per row, in percent of the terminal inside its inset. 0 is an empty row. */
export const BOOT_LINE_WIDTHS = [
  58, 91, 84, 96, 43, 0, 77, 94, 88, 62, 97, 35, 0, 89, 71, 95, 82, 54, 0, 93, 68, 86, 97, 47
]

/** The words a line is broken into, in CSS pixels, taken in order down the pane. */
export const BOOT_WORD_WIDTHS = [63, 108, 45, 81, 135, 54, 90, 36, 117, 72, 99, 45, 144, 63, 81]

const WORD_GAP = 8

/** What is left of a row takes one more word only when it is wider than this. */
const WORD_MIN = 16

/** One line: its row, how wide (percent) and when it is written, in ms. */
export interface BootLine {
  row: number
  width: number
  delay: number
  duration: number
}

/** One bar of a line, in CSS pixels from the left of the terminal's inset. */
export interface BootWord {
  row: number
  x: number
  width: number
}

/** How many rows of `rowHeight` fit in a body this tall, under the terminal's top inset. */
export function bootLineCount(height: number, rowHeight: number): number {
  if (rowHeight <= 0) return 0
  // The tolerance keeps a row that fits exactly when the row is not a whole number of pixels.
  return Math.max(0, Math.floor((height - TERMINAL_INSET.top) / rowHeight + 1e-6))
}

/** The lines of `rows` rows, written one after the other at one speed, so a longer line takes longer. */
export function bootLines(rows: number): BootLine[] {
  const lines = Array.from({ length: rows }, (_, row) => ({
    row,
    width: BOOT_LINE_WIDTHS[row % BOOT_LINE_WIDTHS.length]
  })).filter((line) => line.width > 0)
  const total = lines.reduce((sum, line) => sum + line.width, 0)
  let written = 0
  return lines.map((line) => {
    const delay = (BOOT_LINES_WRITE_MS * written) / total
    written += line.width
    return { ...line, delay, duration: (BOOT_LINES_WRITE_MS * line.width) / total }
  })
}

/** The words of `lines` in a terminal `width` wide inside its inset. The last one of a line is cut at its end. */
export function bootWords(lines: BootLine[], width: number): BootWord[] {
  const words: BootWord[] = []
  for (const line of lines) {
    let x = 0
    let left = Math.round((width * line.width) / 100)
    while (left > WORD_MIN) {
      const word = Math.min(left, BOOT_WORD_WIDTHS[words.length % BOOT_WORD_WIDTHS.length])
      words.push({ row: line.row, x, width: word })
      x += word + WORD_GAP
      left -= word + WORD_GAP
    }
  }
  return words
}

/**
 * The height of a row before the terminal has a screen to read it from: the font's line box (1.32 times the
 * size for the bundled font, at the terminal's line height of 1) in whole device pixels, as xterm snaps it.
 */
export function estimateRowHeight(fontSize: number, pixelRatio: number): number {
  return Math.ceil(Math.round(fontSize * 1.32) * pixelRatio) / pixelRatio
}

/**
 * The height of a row as the terminal draws it, or null while it draws none: its screen is exactly as tall as
 * its rows, with the DOM and with the GPU renderer.
 */
export function drawnRowHeight(term: { element?: HTMLElement; rows: number }): number | null {
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen')
  const height = screen ? parseFloat(screen.style.height) : NaN
  return height > 0 && term.rows > 0 ? height / term.rows : null
}
