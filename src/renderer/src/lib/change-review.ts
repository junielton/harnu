/**
 * Automations P8 S-7: what must happen before a press on a suggestion counts (design.md §6 "Bot detail"). Every part
 * of the open change must have been on the screen, and the press must be a new one, made after what is there now
 * came to be there. The screen is looked at a few times a second; nothing here knows what was read.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

const LOOK_MS = 200
/** A part counts after it was whole in view this long, without a break. */
const WHOLE_MS = 1000
/** So many parts count at a time: a view of thousands of lines is not read at once. */
const AT_ONCE = 10
/** A press counts this long after the last change on the screen. */
const CALM_MS = 700
/** Under this zoom the text of a change is too small to read. */
const LEAST_ZOOM = 0.75

const inFront = (): boolean => document.visibilityState === 'visible' && document.hasFocus()
/** The width of the window does not change with the zoom, the width of its page does. */
const zoom = (): number => (window.innerWidth > 0 ? window.outerWidth / window.innerWidth : 1)

/** Every line of `el` is in the view, with nothing over it. */
function wholeInView(el: Element, change: Element): boolean {
  const lines = [...el.getClientRects()]
  return (
    lines.length > 0 &&
    lines.every((r) =>
      [r.left + 1, (r.left + r.right) / 2, Math.max(r.right - 1, r.left + 1)].every((x) =>
        [r.top + 1, r.bottom - 1].every((y) => {
          const top = document.elementFromPoint(x, y)
          return top !== null && change.contains(top)
        })
      )
    )
  )
}

export interface ChangeReview {
  /** The parts of the open change that were not on the screen yet. */
  left: Readonly<Ref<number>>
  /** The zoom is too small for anything to count. */
  tooSmall: Readonly<Ref<boolean>>
  /** Whether this click is a press of its own, made in view of what is there now. Ask once for each click. */
  isNewPress: (e: MouseEvent) => boolean
  /** Go to the first part that was not on the screen. */
  showNext: () => void
  /** Something on the screen changed: a press has to come after it. */
  changed: () => void
  /** For the list, in the capture phase: when a press began, and no repeated Enter. */
  onDown: (e: Event) => void
}

export function useChangeReview(
  /** The rows of the suggestions. */
  list: Ref<HTMLElement | undefined>,
  /** What the open change says; undefined when none is open. */
  face: Ref<string | undefined>,
  /** How many parts it has. */
  count: Ref<number>
): ChangeReview {
  const seen = ref<ReadonlySet<number>>(new Set())
  const tooSmall = ref(false)
  /** Since when each part is whole in view. */
  const since = new Map<number, number>()
  let changedAt = performance.now()
  let beganAt: number | undefined
  let lookedAt = 0
  let tops = new Map<Element, number>()

  const changed = (): void => {
    changedAt = performance.now()
  }
  const change = (): Element | null | undefined => list.value?.querySelector('[data-change]')
  const partsOf = (el: Element): Element[] => [...el.querySelectorAll('[data-part]')]

  /** A row that moved, or came, is under a pointer that was on another one. */
  function lookAtRows(): void {
    const now = new Map<Element, number>()
    for (const b of list.value?.querySelectorAll('[data-action]') ?? [])
      now.set(b, b.getBoundingClientRect().top)
    if ([...now].some(([b, top]) => Math.abs(top - (tops.get(b) ?? Infinity)) > 2)) changed()
    tops = now
  }

  function look(): void {
    const now = performance.now()
    lookAtRows()
    // After a pause nobody knows what was on the screen meanwhile.
    if (now - lookedAt > LOOK_MS * 3) since.clear()
    lookedAt = now
    const el = change()
    tooSmall.value = !!el && zoom() < LEAST_ZOOM
    if (!el || tooSmall.value || !inFront()) return since.clear()
    if (seen.value.size >= count.value) return
    const inView = new Set<number>()
    for (const [i, part] of partsOf(el).entries()) {
      if (seen.value.has(i)) continue
      if (inView.size === AT_ONCE || part.getBoundingClientRect().top > window.innerHeight) break
      if (wholeInView(part, el)) inView.add(i)
    }
    for (const i of since.keys()) if (!inView.has(i)) since.delete(i)
    for (const i of inView) if (!since.has(i)) since.set(i, now)
    const done = [...inView].filter((i) => now - since.get(i)! >= WHOLE_MS)
    if (done.length > 0) seen.value = new Set([...seen.value, ...done])
  }

  function showNext(): void {
    const el = change()
    const next = el && partsOf(el).find((_, i) => !seen.value.has(i))
    if (next && !wholeInView(next, el)) next.scrollIntoView({ block: 'start' })
    changed()
  }

  // Another change, or the same one with other words: it is read from its start, and nothing of it was seen.
  watch(
    face,
    async () => {
      seen.value = new Set()
      since.clear()
      changed()
      await nextTick()
      if (face.value !== undefined) showNext()
      look()
    },
    { flush: 'sync' }
  )

  let timer: ReturnType<typeof setInterval> | undefined
  onMounted(() => {
    look()
    timer = setInterval(look, LOOK_MS)
  })
  onBeforeUnmount(() => clearInterval(timer))

  return {
    left: computed(() => count.value - seen.value.size),
    tooSmall,
    isNewPress(e) {
      look()
      const began = beganAt ?? performance.now()
      beganAt = undefined
      return e.detail <= 1 && began - changedAt >= CALM_MS
    },
    showNext,
    changed,
    onDown(e) {
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Enter' && e.key !== ' ') return
        if (e.repeat) {
          if (e.key === 'Enter') e.preventDefault()
          return
        }
      }
      beganAt = performance.now()
    }
  }
}
