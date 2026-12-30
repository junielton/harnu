/**
 * The packing rule of the Automations group cards (design.md §6 "Automations section"): each
 * card, in list order, goes to the column that is shortest so far, the leftmost on a tie, one gap
 * below the card above it.
 */
import { describe, expect, it } from 'vitest'
import { packColumns } from '../../src/renderer/src/lib/pack-columns'

const GAP = 12
/** A group card with `rows` automation rows: 1px border, 44 header, 48 per row. */
const card = (rows: number): number => 2 + 44 + 48 * rows

describe('packColumns', () => {
  it('sends the 5th and 6th card under the two leftmost short columns, not under the tall one', () => {
    const heights = [2, 2, 4, 2, 2, 3].map(card)
    expect(packColumns(heights, 4, GAP)).toEqual([
      { column: 0, top: 0 },
      { column: 1, top: 0 },
      { column: 2, top: 0 },
      { column: 3, top: 0 },
      { column: 0, top: card(2) + GAP },
      { column: 1, top: card(2) + GAP }
    ])
  })

  it('takes the column that is shortest so far, wherever it is', () => {
    const boxes = packColumns([300, 100, 200, 50, 50], 3, GAP)
    expect(boxes.slice(3)).toEqual([
      { column: 1, top: 112 },
      { column: 1, top: 174 }
    ])
  })

  it('takes the leftmost of two equally short columns', () => {
    expect(packColumns([200, 100, 100, 10], 3, GAP)[3]).toEqual({ column: 1, top: 112 })
  })

  it('stacks every card in list order in one column, one gap apart', () => {
    expect(packColumns([100, 50, 80], 1, GAP)).toEqual([
      { column: 0, top: 0 },
      { column: 0, top: 112 },
      { column: 0, top: 174 }
    ])
  })

  it('reads a column count under 1 as one column', () => {
    expect(packColumns([100, 50], 0, GAP)).toEqual([
      { column: 0, top: 0 },
      { column: 0, top: 112 }
    ])
  })

  it('has nothing to place without cards', () => {
    expect(packColumns([], 4, GAP)).toEqual([])
  })
})
