import { nextTick, onScopeDispose, ref, watch, type Ref } from 'vue'

const DRAG_THRESHOLD_PX = 4

interface RowReorderOptions {
  keys: () => readonly string[]
  list: () => HTMLElement | null
  bounds: () => HTMLElement | null
  /** Remove any caller-specific attributes from the lifted copy. */
  prepareCopy?: (copy: HTMLElement) => void
  onReorder: (order: string[], moved: string, position: number) => void
}

export interface RowReorder {
  draggingKey: Readonly<Ref<string | null>>
  onKeydown: (event: KeyboardEvent, key: string) => void
  start: (event: PointerEvent, key: string, header: HTMLElement) => void
}

/**
 * Reorders keyed rows inside a list. Each direct child marks the bounds of its
 * whole row (including any expanded contents) with `data-reorder-key`.
 */
export function useRowReorder(options: RowReorderOptions): RowReorder {
  const draggingKey = ref<string | null>(null)
  let cancelDrag: (() => void) | undefined
  let refreshDrag: (() => void) | undefined

  function move(keys: readonly string[], from: number, to: number): void {
    if (from < 0 || to < 0 || to >= keys.length || from === to) return
    const order = [...keys]
    const [key] = order.splice(from, 1)
    order.splice(to, 0, key)
    options.onReorder(order, key, to)
  }

  function onKeydown(event: KeyboardEvent, key: string): void {
    if (
      !event.altKey ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.isComposing ||
      (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
    ) {
      return
    }
    const keys = options.keys()
    const from = keys.indexOf(key)
    if (keys.length < 2 || from < 0 || cancelDrag) return

    event.preventDefault()
    event.stopPropagation()
    const to = from + (event.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= keys.length) return
    const focused = event.currentTarget as HTMLElement
    move(keys, from, to)
    // Moving a DOM node can drop focus even though its Vue key is unchanged.
    void nextTick(() => {
      if (!focused.isConnected) return
      focused.focus({ preventScroll: true })
      focused.scrollIntoView({ block: 'nearest' })
    })
  }

  function start(event: PointerEvent, key: string, header: HTMLElement): void {
    if (event.button !== 0 || !event.isPrimary || cancelDrag) return
    const list = options.list()
    const bounds = options.bounds()
    const keys = new Set(options.keys())
    if (!list || !bounds || keys.size < 2 || !keys.has(key)) return

    const sections = new Map(
      Array.from(list.querySelectorAll<HTMLElement>(':scope > [data-reorder-key]'), (el) => [
        el.dataset.reorderKey,
        el
      ])
    )
    if (sections.size !== keys.size) return

    event.preventDefault()
    const pointerId = event.pointerId
    // Capture on the list, which stays mounted when rows change order.
    list.setPointerCapture(pointerId)

    const rect = header.getBoundingClientRect()
    const style = getComputedStyle(header)
    const offsetY = event.clientY - rect.top
    const copy = header.cloneNode(true) as HTMLElement
    copy.querySelector('[data-reorder-handle]')?.remove()
    options.prepareCopy?.(copy)
    copy.removeAttribute('id')
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'))

    const ghost = document.createElement('div')
    ghost.dataset.reorderGhost = ''
    ghost.className =
      'fixed z-[71] pointer-events-none rounded-none border-0 bg-surface opacity-95 shadow-pop'
    ghost.inert = true
    ghost.setAttribute('aria-hidden', 'true')
    copy.classList.add('bg-transparent!')
    ghost.append(copy)

    const line = document.createElement('div')
    line.dataset.reorderLine = ''
    line.className =
      'fixed z-[70] pointer-events-none h-0.5 rounded-none border-0 bg-accent shadow-[0_0_0_2px_color-mix(in_srgb,var(--color-accent)_20%,transparent)]'
    line.setAttribute('aria-hidden', 'true')

    const listeners = new AbortController()
    const opts = { signal: listeners.signal }
    let y = event.clientY
    let target: { keys: readonly string[]; from: number; to: number } | undefined

    const draw = (): void => {
      const current = options.keys()
      if (current.length !== keys.size || current.some((id) => !keys.has(id))) {
        finish(false)
        return
      }
      if (draggingKey.value === null) return

      const side = bounds.getBoundingClientRect()
      for (const el of [ghost, line]) {
        el.style.left = `${side.left}px`
        el.style.width = `${side.width}px`
      }
      ghost.style.top = `${y - offsetY}px`
      copy.style.paddingLeft = `${parseFloat(style.paddingLeft) + rect.left - side.left}px`
      copy.style.paddingRight = `${parseFloat(style.paddingRight) + side.right - rect.right}px`

      // Section edges stay in document order even when their headers are sticky.
      const edges = current.map((id) => sections.get(id)!.getBoundingClientRect())
      const gaps = [...edges.map((edge) => edge.top), edges[edges.length - 1].bottom]
      const gap = gaps.reduce(
        (nearest, top, index) =>
          Math.abs(top - y) < Math.abs(gaps[nearest] - y) ? index : nearest,
        0
      )
      const listRect = list.getBoundingClientRect()
      line.hidden = gaps[gap] < listRect.top || gaps[gap] > listRect.bottom
      line.style.top = `${gaps[gap] - 1}px`
      const from = current.indexOf(key)
      target = { keys: current, from, to: gap > from ? gap - 1 : gap }
    }

    function finish(commit: boolean): void {
      listeners.abort()
      if (list?.hasPointerCapture(pointerId)) list.releasePointerCapture(pointerId)
      ghost.remove()
      line.remove()
      delete document.body.dataset.reordering
      draggingKey.value = null
      cancelDrag = undefined
      refreshDrag = undefined
      if (commit && target) move(target.keys, target.from, target.to)
      target = undefined
    }

    cancelDrag = () => finish(false)
    refreshDrag = draw
    list.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId !== pointerId) return
        if (draggingKey.value === null) {
          const distance = Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY)
          if (distance < DRAG_THRESHOLD_PX) return
          document.body.append(line, ghost)
          document.body.dataset.reordering = ''
          draggingKey.value = key
        }
        y = e.clientY
        draw()
      },
      opts
    )
    list.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== pointerId) return
        y = e.clientY
        draw()
        finish(true)
      },
      opts
    )
    function cancelPointer(e: PointerEvent): void {
      if (e.pointerId === pointerId) finish(false)
    }
    list.addEventListener('pointercancel', cancelPointer, opts)
    list.addEventListener('lostpointercapture', cancelPointer, opts)
    list.addEventListener('scroll', draw, opts)
    window.addEventListener('resize', draw, opts)
    window.addEventListener('blur', cancelDrag, opts)
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return
        if (draggingKey.value !== null) {
          e.preventDefault()
          e.stopImmediatePropagation()
        }
        finish(false)
      },
      { ...opts, capture: true }
    )
  }

  watch(options.keys, () => refreshDrag?.(), { flush: 'post' })
  onScopeDispose(() => cancelDrag?.())

  return { draggingKey, onKeydown, start }
}
