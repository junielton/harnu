<script setup lang="ts">
/**
 * The 14-day bars (design.md §6 "Automations (takeover)" → "14-day bars"): one image with a
 * label, today last. Two sizes: 68 × 16 in a row, 109 × 32 in the detail's title block. A useful
 * day is drawn in the row's hue (`--fh`, set by the `.fh-<name>` class of an ancestor or of
 * `hue`), a failed day in `--color-red`, a day with nothing as a 2 px `--color-border-2` mark.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationView } from '../../../../preload'
import type { FolderHue } from '../../lib/folder-hue'
import {
  DAY_BARS_SIZE,
  dayBars,
  dayBarsLabel,
  type DayBarsSize,
  type Translate
} from '../../lib/automations-view'

const props = withDefaults(
  defineProps<{
    days: AutomationView['days']
    size?: DayBarsSize
    /** The hue of the useful bars; without it, the nearest `.fh-*` ancestor's. */
    hue?: FolderHue
  }>(),
  { size: 'sm', hue: undefined }
)

const { t } = useI18n()

const box = computed(() => DAY_BARS_SIZE[props.size])
const bars = computed(() => dayBars(props.days, props.size))
const label = computed(() => dayBarsLabel(props.days, t as Translate))
</script>

<template>
  <span
    role="img"
    :aria-label="label"
    data-dsqa-part="day-bars"
    :data-size="size"
    class="flex flex-none items-end"
    :class="hue ? `fh-${hue}` : ''"
    :style="{ width: `${box.width}px`, height: `${box.height}px`, gap: `${box.gap}px` }"
  >
    <i
      v-for="(bar, i) in bars"
      :key="i"
      data-dsqa-part="day-bar"
      :data-kind="bar.kind"
      class="day-bar block flex-none"
      :class="{
        'bg-red': bar.kind === 'failed',
        'bg-border-2': bar.kind === 'none'
      }"
      :style="{ width: `${box.bar}px`, height: `${bar.height}px` }"
    />
  </span>
</template>

<style scoped>
.day-bar {
  border-radius: 1px;
}
.day-bar[data-kind='useful'] {
  background: var(--fh, var(--color-text-4));
}
</style>
