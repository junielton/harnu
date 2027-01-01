<script setup lang="ts">
// The frame of a popover of the canvas properties panel (design.md §6 "Popover of the panel").
// It owns where the popover sits, what closes it, whether the keyboard goes back to the button
// that opened it and which keys leave it; the content is the slot's. Mounted while open.
import { inject, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { useNativeOverlay } from '../composables/useNativeOverlay'
import { CANVAS_POPOVER_SAVE } from './canvas/canvas-popover'

const props = withDefaults(
  defineProps<{
    /** The button that opened it, or the board when no button did: it takes the focus back. */
    anchor: HTMLElement
    /** `Tab`: the focus moves on from the button, stays on it as after `Esc`, or goes round the
     *  popover's own controls. */
    tab?: 'move-on' | 'give-back' | 'cycle'
    /** Opened from the board: the popover goes under this place on screen, not beside a panel. */
    under?: () => { left: number; bottom: number } | null
  }>(),
  { tab: 'move-on', under: undefined }
)
const emit = defineEmits<{
  /** `giveBack`: the button takes the keyboard again. */
  close: [giveBack: boolean]
  /** It is in place and seen: a control inside it can now take the keyboard. */
  placed: []
}>()

/** Between the panel and the popover, between a box and the popover under it, and the least it
 *  keeps from the pane's own edges. */
const GAP = 8
const UNDER_GAP = 4
const EDGE = 12

const save = inject(CANVAS_POPOVER_SAVE, undefined)

const el = ref<HTMLElement | null>(null)
const place = ref<{ top: number; left: number } | null>(null)

useNativeOverlay(`canvas-panel-popover-${useId()}`, el)

/** To the right of the panel, level with the button, or under the box it was opened from; inside
 *  the pane, scrolling past it. */
function measure(): void {
  const box = el.value
  if (!box) return
  const button = props.anchor.getBoundingClientRect()
  const panel = props.anchor.closest('[data-canvas-panel]')?.getBoundingClientRect() ?? button
  const view = props.anchor.closest('[data-canvas-viewport]')?.getBoundingClientRect() ?? {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight
  }
  const within = (at: number, from: number, to: number): number =>
    Math.max(from + EDGE, Math.min(at, to - EDGE))
  // Set here, not bound: the height below is read with it in force.
  box.style.maxHeight = `${Math.max(0, view.bottom - view.top - 2 * EDGE)}px`
  const under = props.under?.()
  const at = under
    ? { left: under.left, top: under.bottom + UNDER_GAP }
    : { left: panel.right + GAP, top: button.top }
  place.value = {
    // The laid-out size: the popover opens scaled down (`.anim-fade-in-scale`).
    left: within(at.left, view.left, view.right - box.offsetWidth),
    top: within(at.top, view.top, view.bottom - box.offsetHeight)
  }
}

/** The keyboard follows a press elsewhere by itself. */
let pressedAway = false
/** The pane, kept from the start: a button that is gone no longer leads to it. */
let pane: HTMLElement | null = null

function onPress(e: PointerEvent): void {
  const at = e.target as Node
  // A press on its own button is the button's: it closes it itself. The board is no button.
  if (el.value?.contains(at) || (!props.under && props.anchor.contains(at))) return
  pressedAway = true
  emit('close', false)
}

/** Caught at the window, so that an `Esc` closes the popover and nothing under it. */
function onKey(e: KeyboardEvent): void {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    // The popover is outside the pane, whose own keys do not hear it.
    e.preventDefault()
    e.stopPropagation()
    save?.()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close', true)
  } else if (e.key === 'Tab') {
    if (props.tab === 'cycle') {
      e.preventDefault()
      e.stopPropagation()
      goRound(e.shiftKey ? -1 : 1)
      return
    }
    if (props.tab === 'give-back') {
      e.preventDefault()
      emit('close', true)
      return
    }
    // The keyboard goes to the button first, so the browser moves on from there.
    props.anchor.focus({ preventScroll: true })
    emit('close', false)
  }
}

/** The focus to the next control of the popover, and from the last to the first. */
function goRound(step: 1 | -1): void {
  const stops = [
    ...(el.value?.querySelectorAll<HTMLElement>('button:not([tabindex="-1"]), input') ?? [])
  ]
  const at = stops.indexOf(document.activeElement as HTMLElement)
  const next =
    at < 0 ? (step === 1 ? 0 : stops.length - 1) : (at + step + stops.length) % stops.length
  stops[next]?.focus()
}

/** A pane that changes size moves the panel after it, and a popover that changes size must stay
 *  inside it: place again on the next frame. */
let resized: ResizeObserver | null = null

onMounted(async () => {
  pane = props.anchor.closest<HTMLElement>('[data-canvas-viewport]')
  window.addEventListener('pointerdown', onPress, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', measure)
  if (typeof ResizeObserver !== 'undefined') {
    resized = new ResizeObserver(() => requestAnimationFrame(measure))
    if (pane) resized.observe(pane)
    if (el.value) resized.observe(el.value)
  }
  await nextTick()
  measure()
  // A hidden control takes no focus: wait until the place is in the DOM.
  await nextTick()
  emit('placed')
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onPress, true)
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('resize', measure)
  resized?.disconnect()
  // Taken down while it held the keyboard, as when a session writes the board: give it to
  // the button, or to the pane when the button went too.
  if (pressedAway || !el.value?.contains(document.activeElement)) return
  const anchor = props.anchor
  void nextTick(() => (anchor.isConnected ? anchor : pane)?.focus({ preventScroll: true }))
})
</script>

<template>
  <Teleport to="body">
    <div
      ref="el"
      data-testid="canvas-panel-popover"
      data-canvas-chrome
      class="anim-fade-in-scale fixed z-50 flex flex-col rounded border border-border bg-surface p-2 shadow-pop"
      :style="place ? { top: `${place.top}px`, left: `${place.left}px` } : { visibility: 'hidden' }"
      @pointerdown.stop
      @mousedown.stop
      @keydown.stop
    >
      <slot />
    </div>
  </Teleport>
</template>
