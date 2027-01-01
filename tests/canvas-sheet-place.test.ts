import { describe, it, expect } from 'vitest'
import { placeSheet, sheetSize } from '../src/renderer/src/components/canvas/canvas-sheet-place'

/** Where a box's text sheet stands (links S-2): everything in the board area's own pixels. */

const pane = { width: 1000, height: 700 }
const box = { left: 100, top: 100, width: 200, height: 80 }

describe('sheetSize', () => {
  it('is 360 wide and at most 420 high, less 24 in a smaller area', () => {
    expect(sheetSize(pane)).toEqual({ width: 360, maxHeight: 420 })
    expect(sheetSize({ width: 300, height: 200 })).toEqual({ width: 276, maxHeight: 176 })
  })
})

describe('placeSheet', () => {
  it("stands 4px under its box, on the box's left edge", () => {
    expect(placeSheet(box, pane, 200)).toEqual({ left: 100, top: 184 })
  })

  it('goes above when there is no room under', () => {
    expect(placeSheet({ ...box, top: 500 }, pane, 300)).toEqual({ left: 100, top: 196 })
  })

  it('stays 12px inside, over its box when it must', () => {
    expect(placeSheet({ ...box, left: 900 }, pane, 200)).toEqual({ left: 628, top: 184 })
    expect(placeSheet({ ...box, left: -50 }, pane, 200)).toEqual({ left: 12, top: 184 })
    // No room under or above: it ends 12px from the bottom.
    expect(placeSheet({ ...box, top: 300 }, pane, 420)).toEqual({ left: 100, top: 268 })
    expect(placeSheet({ ...box, top: -30 }, pane, 200)).toEqual({ left: 100, top: 54 })
  })

  it('is not shown while its box is out of view', () => {
    for (const at of [{ left: 1001 }, { left: -201 }, { top: 701 }, { top: -81 }]) {
      expect(placeSheet({ ...box, ...at }, pane, 200)).toBeNull()
    }
  })
})
