/**
 * The packing rule of the Automations group cards (design.md §6 "Automations section"): each box,
 * in list order, goes to the column that is shortest so far, the leftmost on a tie, one `gap`
 * below the box above it. Pure; `composables/usePackedGrid.ts` draws the answer.
 */

/** Where one box goes: its column, from 0, and its distance from the top of the grid. */
export interface PackedBox {
  column: number
  top: number
}

export function packColumns(heights: readonly number[], columns: number, gap: number): PackedBox[] {
  /** Each column's top for its next box. */
  const next = Array<number>(Math.max(1, columns)).fill(0)
  return heights.map((height) => {
    const column = next.indexOf(Math.min(...next))
    const top = next[column]
    next[column] = top + height + gap
    return { column, top }
  })
}
