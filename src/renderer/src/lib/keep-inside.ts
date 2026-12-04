/**
 * Keep a view's popover inside its tab (tabs shell S-8). The views were drawn for the whole window; in a group as
 * narrow as 280px a panel anchored to a control near one edge reached past the group and was clipped by it.
 *
 * `v-keep-inside` caps the absolutely positioned popover's width at its tab's width less a margin, then moves it
 * sideways just enough to sit inside. The tab is the nearest `[data-tab-pane]`; a view mounted alone uses the window. A popover that shows
 * on hover through CSS is measured again when the pointer or the focus enters its anchor.
 */
import type { Directive } from 'vue'

/** The space kept between a popover and the edge of its tab. */
export const KEEP_INSIDE_MARGIN = 8

interface Span {
  left: number
  right: number
}

/** How far to move `box` sideways so it sits inside `bound` with `margin` on each side (it is never wider). */
export function shiftInside(box: Span, bound: Span, margin = KEEP_INSIDE_MARGIN): number {
  let shift = 0
  if (box.right > bound.right - margin) shift = bound.right - margin - box.right
  if (box.left + shift < bound.left + margin) shift = bound.left + margin - box.left
  return shift
}

function place(el: HTMLElement): void {
  const bound = (el.closest('[data-tab-pane]') as HTMLElement | null) ?? document.documentElement
  const b = bound.getBoundingClientRect()
  // No transition on the box itself: with reduced motion every property eases for 0.01ms, and a box measured inside
  // one reads where it was, not where it is going. A popover enters through its animation, which this leaves alone.
  el.style.transition = 'none'
  el.style.left = ''
  el.style.right = ''
  el.style.maxWidth = `${Math.max(0, b.width - 2 * KEEP_INSIDE_MARGIN)}px`
  const r = el.getBoundingClientRect()
  if (r.width === 0) return
  const shift = shiftInside(r, b)
  if (!shift) return
  // An absolute popover moves by its own offset: a transform would fight its entrance animation.
  el.style.left = `${el.offsetLeft + shift}px`
  el.style.right = 'auto'
}

/** Place now, and once more after the frame: opening a popover can move its anchor (a focused field grows). */
function placeSoon(el: HTMLElement): void {
  place(el)
  requestAnimationFrame(() => {
    if (el.isConnected) place(el)
  })
}

const anchors = new WeakMap<HTMLElement, { host: HTMLElement; again: () => void }>()

export const vKeepInside: Directive<HTMLElement> = {
  mounted(el) {
    placeSoon(el)
    const host = el.parentElement
    if (!host) return
    const again = (): void => place(el)
    host.addEventListener('pointerenter', again)
    host.addEventListener('focusin', again)
    anchors.set(el, { host, again })
  },
  updated(el) {
    placeSoon(el)
  },
  beforeUnmount(el) {
    const a = anchors.get(el)
    if (!a) return
    a.host.removeEventListener('pointerenter', a.again)
    a.host.removeEventListener('focusin', a.again)
    anchors.delete(el)
  }
}
