<script setup lang="ts">
/**
 * The 14-day bars (design.md §6 "Automations (takeover)" → "14-day bars"): one image with a
 * label, today last. Two sizes: 68 × 16 in a row, 109 × 32 in the detail's title block. A useful
 * day is drawn in the row's hue (`--fh`, set by the `.fh-<name>` class of an ancestor or of
 * `hue`), a failed day in `--color-red`, a day with nothing as a 2 px `--color-border-2` mark.
 *
 * Cheap on purpose (AC-12: the takeover opens 50 automations in under 50 ms): a row draws one per
 * project, so the sizes, widths and gaps live in the stylesheet and each bar binds only its kind
 * and, unless it is the 2 px mark, one `height`. `dayBars` is cached per `days` array, so a
 * project card that repeats an automation reuses its bars.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AutomationView } from '../../../../preload'
import type { FolderHue } from '../../lib/folder-hue'
import { dayBars, dayBarsLabel, type DayBarsSize, type Translate } from '../../lib/automations-view'

const props = withDefaults(
  defineProps<{
    days: AutomationView['days']
    size?: DayBarsSize
    /** The hue of the useful bars; without it, the nearest `.fh-*` ancestor's. */
    hue?: FolderHue
  }>(),
  { size: 'sm', hue: undefined }
)

const { t, locale } = useI18n()

const bars = computed(() =>
  dayBars(props.days, props.size).map((bar) => ({
    kind: bar.kind,
    style: bar.kind === 'none' ? undefined : `height:${bar.height}px`
  }))
)
const label = computed(() => dayBarsLabel(props.days, t as Translate, locale.value))
</script>

<template>
  <span
    role="img"
    :aria-label="label"
    data-dsqa-part="day-bars"
    :data-size="size"
    class="day-bars"
    :class="[`day-bars-${size}`, hue ? `fh-${hue}` : '']"
  >
    <i
      v-for="(bar, i) in bars"
      :key="i"
      data-dsqa-part="day-bar"
      :data-kind="bar.kind"
      :style="bar.style"
    />
  </span>
</template>

<!-- The two sizes of DAY_BARS_SIZE (lib/automations-view.ts); day-bars.test.ts pins both. -->
<style scoped>
.day-bars {
  display: flex;
  flex: none;
  align-items: flex-end;
}
.day-bars-sm {
  width: 68px;
  height: 16px;
  gap: 2px;
}
.day-bars-lg {
  width: 109px;
  height: 32px;
  gap: 3px;
}
.day-bars > i {
  display: block;
  flex: none;
  width: 3px;
  border-radius: 1px;
}
.day-bars-lg > i {
  width: 5px;
}
.day-bars > i[data-kind='useful'] {
  background: var(--fh, var(--color-text-4));
}
.day-bars > i[data-kind='failed'] {
  background: var(--color-red);
}
.day-bars > i[data-kind='none'] {
  height: 2px;
  background: var(--color-border-2);
}
</style>
