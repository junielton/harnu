import { onBeforeUnmount, watch, type Ref, type WatchSource } from 'vue'
import { packColumns } from '../lib/pack-columns'

/**
 * Packs the items of a CSS grid into its columns (design.md §6 "Automations section"). CSS keeps
 * the column rule (how many, how wide, the gap); each item is then put in the first grid row of
 * its column and pushed down by `margin-top`. Only styles change, so the DOM keeps the list's
 * order for Tab and screen readers.
 *
 * It packs in the same frame as whatever moved an item, so no unpacked frame is painted: after the
 * DOM update when one of `sources` changes, and when an item's size changes. Packing changes no
 * item's size, so the observer never feeds itself.
 */
export function usePackedGrid(grid: Ref<HTMLElement | null>, sources: WatchSource[]): void {
  function pack(): void {
    const el = grid.value
    // Not laid out (not on screen): there is nothing to measure.
    if (!el?.clientWidth) return
    const items = [...el.children] as HTMLElement[]
    // Back to the plain grid first: a column it no longer has would add a track to the count.
    for (const { style } of items) style.gridColumnStart = style.gridRowStart = style.marginTop = ''
    const css = getComputedStyle(el)
    const boxes = packColumns(
      items.map((item) => item.offsetHeight),
      css.gridTemplateColumns.split(' ').length,
      parseFloat(css.columnGap) || 0
    )
    items.forEach(({ style }, i) => {
      style.gridColumnStart = String(boxes[i].column + 1)
      style.gridRowStart = '1'
      style.marginTop = `${boxes[i].top}px`
    })
  }

  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(pack) : null

  watch(
    [grid, ...sources],
    () => {
      observer?.disconnect()
      for (const item of grid.value?.children ?? []) observer?.observe(item)
      pack()
    },
    { flush: 'post' }
  )
  onBeforeUnmount(() => observer?.disconnect())
}
