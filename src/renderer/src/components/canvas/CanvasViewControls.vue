<script setup lang="ts">
import { Minus, Plus, Scan } from '@lucide/vue'

/**
 * Fit, zoom out, the zoom in percent and zoom in: the floating cluster of a canvas board
 * (design.md §6 "Diagram pane"). Absolute to the board's viewport, so it neither pans nor scales.
 */
defineProps<{
  zoomPct: number
  /** `data-testid` of the percent readout, so two kinds of board stay apart in a test. */
  readoutTestid: string
}>()
defineEmits<{ fit: []; zoomOut: []; zoomIn: [] }>()

const button =
  'grid h-[26px] w-[26px] place-items-center rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text'
</script>

<template>
  <div
    class="absolute left-3 top-3 inline-flex items-center gap-0.5 rounded border border-border bg-surface p-1 shadow-pop"
    @pointerdown.stop
    @mousedown.stop
  >
    <button
      :class="button"
      :title="$t('diagramPane.fit')"
      :aria-label="$t('diagramPane.fit')"
      @click="$emit('fit')"
    >
      <Scan :size="13" />
    </button>
    <button
      :class="button"
      :title="$t('diagramPane.zoomOut')"
      :aria-label="$t('diagramPane.zoomOut')"
      @click="$emit('zoomOut')"
    >
      <Minus :size="13" />
    </button>
    <span
      :data-testid="readoutTestid"
      class="grid h-[26px] min-w-[34px] place-items-center text-[11px] tabular-nums text-text-4"
    >
      {{ zoomPct }}%
    </span>
    <button
      :class="button"
      :title="$t('diagramPane.zoomIn')"
      :aria-label="$t('diagramPane.zoomIn')"
      @click="$emit('zoomIn')"
    >
      <Plus :size="13" />
    </button>
  </div>
</template>
