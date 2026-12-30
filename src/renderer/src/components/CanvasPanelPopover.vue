<script setup lang="ts">
// The frame of a popover of the canvas properties panel (design.md §6 "Popover of the panel").
// It owns where the popover sits, what closes it and whether the keyboard goes back to the
// button that opened it; the content is the slot's. Mounted while the popover is open.
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { useNativeOverlay } from '../composables/useNativeOverlay'

const props = defineProps<{
  /** The button that opened it. */
  anchor: HTMLElement
}>()
const emit = defineEmits<{
  /** `giveBack`: the button takes the keyboard again. */
  close: [giveBack: boolean]
  /** It is in place and seen: a control inside it can now take the keyboard. */
  placed: []
}>()

/** Between the panel and the popover, and the least it keeps from the pane's own edge. */
const GAP = 8
const EDGE = 4

const el = ref<HTMLElement | null>(null)
const place = ref<{ top: number; left: number } | null>(null)

useNativeOverlay(`canvas-panel-popover-${useId()}`, el)

/** To the right of the panel, level with the button, and inside the pane. */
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
  place.value = {
    // The laid-out size: the popover opens scaled down (`.anim-fade-in-scale`).
    left: within(panel.right + GAP, view.left, view.right - box.offsetWidth),
    top: within(button.top, view.top, view.bottom - box.offsetHeight)
  }
}

/** The keyboard follows a press elsewhere by itself. */
let pressedAway = false
/** The pane, kept from the start: a button that is gone no longer leads to it. */
let pane: HTMLElement | null = null

function onPress(e: PointerEvent): void {
  const at = e.target as Node
  // A press on its own button is the button's: it closes it itself.
  if (el.value?.contains(at) || props.anchor.contains(at)) return
  pressedAway = true
  emit('close', false)
}

/** Caught at the window, so that an `Esc` closes the popover and nothing under it. */
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close', true)
  } else if (e.key === 'Tab') {
    // The keyboard goes to the button first, so the browser moves on from there.
    props.anchor.focus({ preventScroll: true })
    emit('close', false)
  }
}

onMounted(async () => {
  pane = props.anchor.closest<HTMLElement>('[data-canvas-viewport]')
  window.addEventListener('pointerdown', onPress, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', measure)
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
      class="anim-fade-in-scale fixed z-50 rounded border border-border bg-surface p-2 shadow-pop"
      :style="place ? { top: `${place.top}px`, left: `${place.left}px` } : { visibility: 'hidden' }"
      @pointerdown.stop
      @mousedown.stop
      @keydown.stop
    >
      <slot />
    </div>
  </Teleport>
</template>
