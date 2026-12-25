/**
 * Automations P8 S-7: what must happen before a press on a suggestion counts (design.md §6 "Bot detail"). Every part
 * of the open change must have been on the screen, and the press must be a new one, made after what is there now
 * came to be there. The screen is looked at a few times a second; nothing here knows what was read.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

const LOOK_MS = 200
/** A line counts after it was whole in view this long, without a break; a part does when all its lines did. */
const WHOLE_MS = 1000
/** So many lines count at a time: a view of thousands is not read at once. */
const AT_ONCE = 40
/** A press counts this long after the last change on the screen. */
const CALM_MS = 700
/** Under this zoom the text of a change is too small to read. */
const LEAST_ZOOM = 0.75

const inFront = (): boolean => document.visibilityState === 'visible' && document.hasFocus()
/** The width of the window does not change with the zoom, the width of its page does. */
const zoom = (): number => (window.innerWidth > 0 ? window.outerWidth / window.innerWidth : 1)

/** A line is whole in the view, with nothing over it. */
const inView = (r: DOMRect, change: Element): boolean =>
  [r.left + 1, (r.left + r.right) / 2, Math.max(r.right - 1, r.left + 1)].every((x) =>
    [r.top + 1, r.bottom - 1].every((y) => {
      const top = document.elementFromPoint(x, y)
      return top !== null && change.contains(top)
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
  const partsOf = (el: Element): HTMLElement[] => [
    ...el.querySelectorAll<HTMLElement>('[data-part]')
  ]
  /** The lines of a part as they are drawn now. Another width draws other lines, with other keys. */
  const linesOf = (part: Element, i: number, el: Element): { key: string; r: DOMRect }[] =>
    [...part.getClientRects()].map((r, k, all) => ({
      key: `${i} ${k}/${all.length} ${el.clientWidth}`,
      r
    }))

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
    const counting = new Set<string>()
    const done: number[] = []
    for (const [i, part] of partsOf(el).entries()) {
      if (seen.value.has(i)) continue
      if (counting.size === AT_ONCE || part.getBoundingClientRect().top > window.innerHeight) break
      const lines = linesOf(part, i, el)
      for (const { key, r } of lines) {
        if (counting.size === AT_ONCE) break
        if (seenLines.has(key) || !inView(r, el)) continue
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
    const el = change()
    const parts = el ? partsOf(el) : []
    const i = parts.findIndex((_, n) => !seen.value.has(n))
    if (!el || i < 0) return
    const lines = linesOf(parts[i], i, el)
    const next = lines.find(({ key }) => !seenLines.has(key))
    if (!next || lines.every(({ key, r }) => seenLines.has(key) || inView(r, el))) return
    // Right under what stays at the top of the view.
    const over = [...(list.value?.querySelectorAll('[data-over]') ?? [])]
      .map((o) => o.getBoundingClientRect().height)
      .reduce((a, b) => a + b, 0)
    parts[i].style.scrollMarginTop = `${over - (next.r.top - lines[0].r.top)}px`
    parts[i].scrollIntoView({ block: 'start' })
  }

  // Another change, or the same one with other words: it is read from its start, and nothing of it was seen.
  watch(
    face,
    async () => {
      seen.value = new Set()
      seenLines.clear()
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
