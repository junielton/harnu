<script setup lang="ts">
/**
 * The drag handle between a sidebar and the main area (design.md §6 "Resizable divider"), shared by both sidebars.
 * It reports the width the pointer asks for; the layout store clamps and persists it.
 *
 * It keeps the `col-resize` cursor on purpose: the browser store reads that cursor to freeze the native page views
 * for the length of the drag.
 */
import { onBeforeUnmount } from 'vue'

const props = defineProps<{
  /** The window edge the sidebar is docked on: a drag away from that edge widens it. */
  side: 'left' | 'right'
  /** The sidebar's width when the drag starts. */
  width: number
  label: string
}>()
const emit = defineEmits<{ resize: [width: number]; reset: [] }>()

let drag: { startX: number; startWidth: number } | null = null

function onMouseDown(ev: MouseEvent): void {
  ev.preventDefault()
  drag = { startX: ev.clientX, startWidth: props.width }
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', stopDrag)
}

function onMouseMove(ev: MouseEvent): void {
  if (!drag) return
  const deltaX = ev.clientX - drag.startX
  emit('resize', drag.startWidth + (props.side === 'left' ? deltaX : -deltaX))
}

function stopDrag(): void {
  drag = null
  document.removeEventListener('mousemove', onMouseMove)
  document.removeEventListener('mouseup', stopDrag)
}

onBeforeUnmount(stopDrag)
</script>

<template>
  <div
    class="flex shrink-0 cursor-col-resize items-center justify-center"
    data-float-divider
    role="separator"
    aria-orientation="vertical"
    :aria-label="label"
    @mousedown="onMouseDown"
    @dblclick="emit('reset')"
  >
    <div aria-hidden="true" />
  </div>
</template>
