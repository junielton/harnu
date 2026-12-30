<script setup lang="ts">
// The 16px drawing of one head on a short line (design.md §6 "Properties panel → Heads"), made
// from the same table as the board's markers. It points left for the start of an arrow.
import { computed } from 'vue'
import { HEAD_SHAPES, headPaint, type ArrowHead } from './canvas/canvas-heads'

const props = defineProps<{ head: ArrowHead; side: 'start' | 'end' }>()

const shape = computed(() => (props.head === 'none' ? null : HEAD_SHAPES[props.head]))
// The paper of an outlined head is the popover's surface, set by class below.
const paint = computed(() =>
  shape.value === null
    ? {}
    : headPaint(shape.value, { colour: 'currentColor', width: 1.5, paper: 'none' })
)
/** A head is drawn with the end of its line at the origin, its body toward +x. */
const at = computed(() =>
  props.side === 'start' ? 'translate(2 8)' : 'translate(14 8) scale(-1 1)'
)
</script>

<template>
  <svg class="block" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <g :transform="at">
      <line x1="0" y1="0" x2="12" y2="0" stroke="currentColor" stroke-width="1.5" />
      <component
        :is="shape.tagName"
        v-if="shape"
        fill="currentColor"
        v-bind="{ ...shape.geometry, ...paint }"
        :class="{ 'fill-surface': shape.paint === 'outline' }"
      />
    </g>
  </svg>
</template>
