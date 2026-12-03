/**
 * Mission dropdown · where the layer sits (design.md §6 "Mission dropdown" → "Anchoring, size, scroll").
 *
 * Pure geometry, no DOM: the dropdown is a `position: fixed` layer teleported to `<body>`, so its place is
 * computed from its anchor's rectangle and the window's size. The anchor is the focused session's mission pill,
 * else that session's tab (tabs shell S-10: the pill lives in the tab, and a session in no mission draws none).
 * The numbers are the design's: 6px under the anchor's bottom edge, its left edge on the anchor's left edge,
 * flipped to the anchor's right edge when it would run past the window, and never closer than 8px to a window
 * edge, so it stays inside the window from any tab of any group. It is 600px wide, never wider than
 * `100vw - 16px`; its height runs to 16px above the window's bottom edge.
 */

/** The dropdown's width. */
export const DROPDOWN_WIDTH = 600
/** The gap between the anchor's bottom edge and the dropdown. */
export const DROPDOWN_GAP = 6
/** The tab strip's height (design.md §4 "Layout dimensions"): with no anchor the dropdown sits under the top strip. */
export const STRIP_HEIGHT = 30
/** Where the dropdown's top edge sits with no anchor on the page. */
export const DROPDOWN_DEFAULT_TOP = STRIP_HEIGHT + DROPDOWN_GAP
/** The closest the dropdown comes to a window edge. */
export const DROPDOWN_EDGE = 8
/** What the window keeps back under the dropdown. */
const DROPDOWN_BOTTOM_MARGIN = 16

/** The dropdown's width in a window: 600px, never wider than the window less its two edges. */
export function dropdownWidth(viewportWidth: number): number {
  return Math.max(0, Math.min(DROPDOWN_WIDTH, viewportWidth - 2 * DROPDOWN_EDGE))
}
/** Under this window height the footer stops being pinned and scrolls with the body. */
export const DROPDOWN_SHORT_WINDOW = 420

/** The part of the anchor's rectangle the placement reads. */
export interface DropdownAnchor {
  left: number
  right: number
  bottom: number
}

export interface DropdownPlacement {
  top: number
  left: number
  width: number
  maxHeight: number
}

/**
 * The dropdown's box for an anchor in a window (`viewport`). With no anchor — no session tab on the page — the
 * dropdown sits on the left margin, under the top strip.
 */
export function placeMissionDropdown(input: {
  anchor: DropdownAnchor | null
  viewport: { width: number; height: number }
}): DropdownPlacement {
  const { anchor, viewport } = input
  const width = dropdownWidth(viewport.width)
  const furthestLeft = Math.max(DROPDOWN_EDGE, viewport.width - DROPDOWN_EDGE - width)

  let left = anchor ? anchor.left : DROPDOWN_EDGE
  // Near the right of the window the dropdown hangs from the anchor's right edge instead.
  if (anchor && left + width > viewport.width - DROPDOWN_EDGE) left = anchor.right - width
  left = Math.min(Math.max(left, DROPDOWN_EDGE), furthestLeft)

  const top = anchor ? anchor.bottom + DROPDOWN_GAP : DROPDOWN_DEFAULT_TOP
  const maxHeight = Math.max(0, viewport.height - top - DROPDOWN_BOTTOM_MARGIN)
  return { top, left, width, maxHeight }
}
