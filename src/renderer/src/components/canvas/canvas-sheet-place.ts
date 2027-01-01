/**
 * PURE place of a box's text sheet over the board (links S-2, `design.md` §6 "The text sheet").
 * Everything is in the pixels of the board area of the pane: no DOM, no X6.
 */

const WIDTH = 360
const TALLEST = 420
/** The space the sheet keeps from the edges of the area. */
const INSET = 12
/** The space between the sheet and its box. */
const GAP = 4

interface Size {
  width: number
  height: number
}
export interface AreaRect extends Size {
  left: number
  top: number
}

/** The sheet's width, and how high it may get before it scrolls. */
export function sheetSize(area: Size): { width: number; maxHeight: number } {
  return {
    width: Math.max(0, Math.min(WIDTH, area.width - 2 * INSET)),
    maxHeight: Math.max(0, Math.min(TALLEST, area.height - 2 * INSET))
  }
}

const inside = (at: number, size: number, room: number): number =>
  Math.max(INSET, Math.min(at, room - INSET - size))

/**
 * Where a sheet `height` high goes for a box drawn at `box`: under it, or above it when there is
 * no room under, and then moved inside the area, which may cover the box. `null` while the box is
 * out of view.
 */
export function placeSheet(
  box: AreaRect,
  area: Size,
  height: number
): { left: number; top: number } | null {
  const out =
    box.left > area.width ||
    box.top > area.height ||
    box.left + box.width < 0 ||
    box.top + box.height < 0
  if (out) return null
  const under = box.top + box.height + GAP
  const above = box.top - GAP - height
  const top = under + height <= area.height - INSET || above < INSET ? under : above
  return {
    left: inside(box.left, sheetSize(area).width, area.width),
    top: inside(top, height, area.height)
  }
}
