/**
 * The boot light (design.md §6 "Boot light"): what a terminal pane shows while its CLI session boots.
 * This module holds the boot record's type, the light's outline and the lines under the chevron;
 * `session-host.ts` owns every record and `BootLight.vue` draws.
 */

import { TERMINAL_INSET } from './terminal-inset'

/** One boot of one session. `id` tells two boots apart; `done` turns true once and stays. */
export interface SessionBoot {
  id: number
  done: boolean
}

/** How long a boot lasts before the chevron and the lines show, so a fast one never flashes them. */
export const BOOT_MARK_DELAY_MS = 150

/** When the layer goes if its fade never ends (a hidden group runs no transition). */
export const BOOT_EXIT_FALLBACK_MS = 600

/** The chevron's outline on a 24 unit grid: every corner has the same 1.2 radius, the inner one included. */
export const CHEVRON_PATH =
  'M9.8485 5.1515 L15.8485 11.1515 A1.2 1.2 0 0 1 15.8485 12.8485 L9.8485 18.8485 A1.2 1.2 0 0 1 8.1515 17.1515 L12.4545 12.8485 A1.2 1.2 0 0 0 12.4545 11.1515 L8.1515 6.8485 A1.2 1.2 0 0 1 9.8485 5.1515 Z'

/** The part of that grid the chevron takes. */
export const CHEVRON_VIEWBOX = '6 3 12 18'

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

/** The lines' row, in CSS pixels. */
export const BOOT_LINE_ROW_PX = 20

/** How long the lines take to be written, however many there are. */
export const BOOT_LINES_WRITE_MS = 480

/** The smallest body that has lines: under it there is no room to keep them clear of the chevron. */
const BOOT_LINES_MIN = { width: 320, height: 260 }

/** The bars' widths, one per row, in percent of the terminal inside its inset. 0 is an empty row. */
export const BOOT_LINE_WIDTHS = [
  34, 0, 38, 0, 25, 14, 0, 62, 29, 0, 16, 11, 0, 27, 0, 48, 53, 0, 20, 13
]

/** One bar: where it is, how wide (percent) and when it is written, in ms. */
export interface BootLine {
  row: number
  width: number
  delay: number
  duration: number
}

/** How many rows of lines a body of this size has: none when it is too small. */
export function bootLineCount(width: number, height: number): number {
  if (width < BOOT_LINES_MIN.width || height < BOOT_LINES_MIN.height) return 0
  return Math.floor((height - TERMINAL_INSET.top) / BOOT_LINE_ROW_PX)
}

/** The bars of `rows` rows, written one after the other at one speed, so a longer bar takes longer. */
export function bootLines(rows: number): BootLine[] {
  const bars = Array.from({ length: rows }, (_, row) => ({
    row,
    width: BOOT_LINE_WIDTHS[row % BOOT_LINE_WIDTHS.length]
  })).filter((bar) => bar.width > 0)
  const total = bars.reduce((sum, bar) => sum + bar.width, 0)
  let written = 0
  return bars.map((bar) => {
    const delay = (BOOT_LINES_WRITE_MS * written) / total
    written += bar.width
    return { ...bar, delay, duration: (BOOT_LINES_WRITE_MS * bar.width) / total }
  })
}
