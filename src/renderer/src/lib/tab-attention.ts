/**
 * What a tab list hides (design.md §6 "Too many tabs", spec tab-attention S-1). Pure.
 *
 * From the list's scroll and size and the place of each unseen tab that is not the active one: which of those tabs are
 * in view, and what each end of the list shows.
 */

export interface TabList {
  scrollLeft: number
  clientWidth: number
  scrollWidth: number
}

export interface TabBox {
  id: string
  /** From the start of the list's content. */
  left: number
  width: number
}

/** `none`: the list ends there. `more`: it scrolls further. `new`: an unseen tab is hidden there. */
export type ListEnd = 'none' | 'more' | 'new'

export interface TabAttention {
  inView: ReadonlySet<string>
  left: ListEnd
  right: ListEnd
}

/** A tab is in view when at least half of its width is inside the visible part of the list. */
export function isInView(list: TabList, box: TabBox): boolean {
  const from = Math.max(box.left, list.scrollLeft)
  const to = Math.min(box.left + box.width, list.scrollLeft + list.clientWidth)
  return box.width > 0 && to - from >= box.width / 2
}

/** `boxes` are the unseen tabs that are not the active one. A list with no width shows nothing. */
export function tabAttention(list: TabList, boxes: readonly TabBox[]): TabAttention {
  const inView = new Set<string>()
  if (list.clientWidth <= 0) return { inView, left: 'none', right: 'none' }
  let newLeft = false
  let newRight = false
  const middle = list.scrollLeft + list.clientWidth / 2
  for (const box of boxes) {
    if (isInView(list, box)) inView.add(box.id)
    else if (box.left + box.width / 2 < middle) newLeft = true
    else newRight = true
  }
  // 1px of tolerance: a fractional width leaves a list scrolled to its end a hair short of it.
  const scrollsLeft = list.scrollLeft > 1
  const scrollsRight = list.scrollLeft + list.clientWidth < list.scrollWidth - 1
  return {
    inView,
    left: !scrollsLeft ? 'none' : newLeft ? 'new' : 'more',
    right: !scrollsRight ? 'none' : newRight ? 'new' : 'more'
  }
}
