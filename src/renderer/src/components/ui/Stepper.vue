<script setup lang="ts">
/**
 * A compact `−` / value / `+` control. The value cell has a fixed width, so the buttons stay where
 * they are whatever it reads. The caller owns the bounds and the wording.
 */
import { Minus, Plus } from '@lucide/vue'

defineProps<{
  value: string | number
  /** What the value is, for the group's accessible name. */
  label: string
  decreaseLabel: string
  increaseLabel: string
  canDecrease: boolean
  canIncrease: boolean
}>()
const emit = defineEmits<{ decrease: []; increase: [] }>()
</script>

<template>
  <span role="group" :aria-label="label" class="inline-flex shrink-0 items-center">
    <button
      type="button"
      data-stepper-decrease
      class="grid h-5 w-5 place-items-center rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text disabled:text-text-disabled disabled:hover:bg-transparent"
      :title="decreaseLabel"
      :aria-label="decreaseLabel"
      :disabled="!canDecrease"
      @click="emit('decrease')"
    >
      <Minus :size="12" :stroke-width="1.8" />
    </button>
    <span data-stepper-value class="w-9 text-center tabular-nums text-text" aria-live="polite">{{
      value
    }}</span>
    <button
      type="button"
      data-stepper-increase
      class="grid h-5 w-5 place-items-center rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text disabled:text-text-disabled disabled:hover:bg-transparent"
      :title="increaseLabel"
      :aria-label="increaseLabel"
      :disabled="!canIncrease"
      @click="emit('increase')"
    >
      <Plus :size="12" :stroke-width="1.8" />
    </button>
  </span>
</template>
