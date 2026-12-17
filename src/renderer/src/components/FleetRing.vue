<script setup lang="ts">
import type { FleetListState } from '../lib/fleet-list'

withDefaults(defineProps<{ state: FleetListState | 'idle'; label?: string; size?: 12 }>(), {
  size: 12
})

// Quarter arcs on the track radius, 45 degrees either side of 9 and of 3 o'clock.
const LEFT_ARC = 'M 2.4645 9.5355 A 5 5 0 0 1 2.4645 2.4645'
const RIGHT_ARC = 'M 9.5355 2.4645 A 5 5 0 0 1 9.5355 9.5355'
</script>

<template>
  <span class="grid size-4 shrink-0 place-items-center">
    <!-- One SVG, one coordinate system: the layers cannot drift apart at any UI zoom. -->
    <svg
      class="fleet-ring"
      :class="`fleet-ring--${state}`"
      :width="size"
      :height="size"
      viewBox="0 0 12 12"
      fill="none"
      :role="label ? 'img' : undefined"
      :aria-label="label"
      :aria-hidden="label ? undefined : true"
    >
      <circle class="fleet-ring-track" cx="6" cy="6" r="5" stroke-width="2" />
      <g v-if="state === 'working' || state === 'stuck'" class="fleet-ring-arc" stroke-width="2">
        <path :d="LEFT_ARC" />
        <path v-if="state === 'stuck'" :d="RIGHT_ARC" />
      </g>
      <circle
        v-if="state !== 'idle'"
        class="fleet-ring-dot"
        cx="6"
        cy="6"
        :r="state === 'stuck' ? 1.5 : 2"
        :stroke-width="state === 'stuck' ? 1 : undefined"
      />
    </svg>
  </span>
</template>
