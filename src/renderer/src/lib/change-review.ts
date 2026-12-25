/**
 * Automations P8 S-7: what must happen before a press on a suggestion counts (design.md §6 "Bot detail"). Every part
 * of the open change must have been on the screen, and the press must be a new one, made after what is there now
 * came to be there. The screen is looked at a few times a second; nothing here knows what was read.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

const LOOK_MS = 200
/** A line counts after it was whole in view this long, without a break; a part does when all its lines did. */
const WHOLE_MS = 1000
/** So many lines count at a time: a view of thousands is not read at once. */
const AT_ONCE = 40
/** A press counts this long after the last change on the screen. */
const CALM_MS = 700
/** Under this zoom the text of a change is too small to read. */
const LEAST_ZOOM = 0.75
/** The window rounds its width: at exactly 75% it says 0.7499. */
const ZOOM_SLACK = 0.005

const inFront = (): boolean => document.visibilityState === 'visible' && document.hasFocus()
/** The width of the window does not change with the zoom, the width of its page does. */
const zoom = (): number => (window.innerWidth > 0 ? window.outerWidth / window.innerWidth : 1)

/** A line is whole in the view, with nothing over it. */
const inView = (r: DOMRect, box: Element): boolean =>
  [r.left + 1, (r.left + r.right) / 2, Math.max(r.right - 1, r.left + 1)].every((x) =>
    [r.top + 1, r.bottom - 1].every((y) => {
      const top = document.elementFromPoint(x, y)
      return top !== null && box.contains(top)
    })
  )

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
  /** Lines of the parts that are not seen yet: since when each is in view, and those that were long enough. */
  const since = new Map<string, number>()
  const seenLines = new Set<string>()
  let changedAt = performance.now()
  let beganAt: number | undefined
  let lookedAt = 0
  let tops = new Map<Element, number>()

  const changed = (): void => {
    changedAt = performance.now()
  }
  const change = (): Element | null | undefined => list.value?.querySelector('[data-change]')
  /** What is changed, in the row that stays on top, and then the change itself. */
  const partsOf = (): HTMLElement[] => [
    ...(list.value?.querySelectorAll<HTMLElement>('[data-part]') ?? [])
  ]
  const boxOf = (part: Element): Element => part.closest('[data-target], [data-change]') ?? part
  /** The lines of a part as they are drawn now. Another width draws other lines, with other keys. */
  const linesOf = (part: Element, i: number): { key: string; r: DOMRect }[] => {
    const all = [...part.getClientRects()]
    // An empty box at the end of the line before is no line, and going to the part does not go to it.
    const drawn = all.filter((r) => r.width > 0)
    return (drawn.length > 0 ? drawn : all).map((r, k, { length }) => ({
      key: `${i} ${k}/${length} ${boxOf(part).clientWidth}`,
      r
    }))
  }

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
    tooSmall.value = !!el && zoom() < LEAST_ZOOM - ZOOM_SLACK
    if (!el || tooSmall.value || !inFront()) return since.clear()
    if (seen.value.size >= count.value) return
    const counting = new Set<string>()
    const done: number[] = []
    for (const [i, part] of partsOf().entries()) {
      if (seen.value.has(i)) continue
      if (counting.size === AT_ONCE || part.getBoundingClientRect().top > window.innerHeight) break
      const lines = linesOf(part, i)
      const box = boxOf(part)
      for (const { key, r } of lines) {
        if (counting.size === AT_ONCE) break
        if (seenLines.has(key) || !inView(r, box)) continue
        counting.add(key)
        if (!since.has(key)) since.set(key, now)
        if (now - since.get(key)! >= WHOLE_MS) seenLines.add(key)
      }
      if (lines.length > 0 && lines.every(({ key }) => seenLines.has(key))) done.push(i)
    }
    for (const key of since.keys()) if (!counting.has(key)) since.delete(key)
    if (done.length > 0) seen.value = new Set([...seen.value, ...done])
  }

  function showNext(): void {
    changed()
    const parts = partsOf()
    /** The first line of these parts that was not seen, when it has to be gone to. */
    const nextIn = (
      box: Element | null | undefined
    ): { part: HTMLElement; down: number } | null => {
      const i = parts.findIndex((p, n) => boxOf(p) === box && !seen.value.has(n))
      if (!box || i < 0) return null
      const lines = linesOf(parts[i], i)
      const next = lines.find(({ key }) => !seenLines.has(key))
      if (!next || lines.every(({ key, r }) => seenLines.has(key) || inView(r, box))) return null
      return { part: parts[i], down: next.r.top - lines[0].r.top }
    }
    // A long name scrolls on its own, so that it never fills the view.
    const target = list.value?.querySelector('[data-target]')
    const name = nextIn(target)
    if (target && name) target.scrollTop = name.down
    const next = nextIn(change())
    if (!next) return
    // Right under what stays at the top of the view.
    const over = list.value?.querySelector('[data-over]')?.getBoundingClientRect().height ?? 0
    next.part.style.scrollMarginTop = `${over - next.down}px`
    next.part.scrollIntoView({ block: 'start' })
  }

  // Another change, or the same one with other words: nothing of it was seen.
  watch(
    face,
    () => {
      seen.value = new Set()
      seenLines.clear()
      since.clear()
      changed()
    },
    { flush: 'sync' }
  )
  // It is read from its start, which is there once it is drawn.
  watch(
    face,
    () => {
      if (face.value !== undefined) showNext()
      look()
    },
    { flush: 'post' }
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
