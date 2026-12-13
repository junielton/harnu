<script setup lang="ts">
import type { FleetListState } from '../lib/fleet-list'

withDefaults(defineProps<{ state: FleetListState | 'idle'; label?: string; size?: 12 }>(), {
  size: 12
})

const geometry = {
  12: { '--ring-size': '12px', '--ring-dot': '4px', '--ring-stroke': '2px' }
} as const
</script>

<template>
  <span class="grid size-4 shrink-0 place-items-center">
    <span
      class="fleet-ring"
      :class="`fleet-ring--${state}`"
      :style="geometry[size]"
      :role="label ? 'img' : undefined"
      :aria-label="label"
      :aria-hidden="label ? undefined : true"
    >
      <span class="fleet-ring-track" />
      <span v-if="state === 'working' || state === 'stuck'" class="fleet-ring-arc" />
      <span v-if="state !== 'idle'" class="fleet-ring-dot" />
    </span>
  </span>
</template>
