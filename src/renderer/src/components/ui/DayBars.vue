<script lang="ts">
import type { Directive } from 'vue'
import type { AutomationView } from '../../../../preload'
import { dayBars, type DayBarsSize } from '../../lib/automations-view'

type Days = AutomationView['days']

/** A bar's kind as a class: `u` useful, `f` failed; a day with nothing has none. */
const KIND_CLASS = { useful: 'u', failed: 'f' } as const

const templates = new WeakMap<Days, Partial<Record<DayBarsSize, DocumentFragment>>>()

/**
 * The 14 `<i>` of one `days` array and size, built once and cloned after that: main's `days`
 * arrays are never mutated, and an automation in 4 projects draws the same array 4 times. Each bar
 * carries its kind and its height as classes from the stylesheet below, never a `style`: two
 * attributes a bar.
 */
function barsFragment(days: Days, size: DayBarsSize): DocumentFragment {
  let fragment = templates.get(days)?.[size]
  if (!fragment) {
    fragment = document.createDocumentFragment()
    for (const bar of dayBars(days, size)) {
      const i = document.createElement('i')
      i.setAttribute('data-dsqa-part', 'day-bar')
      if (bar.kind !== 'none') i.className = `${KIND_CLASS[bar.kind]} h-${Math.round(bar.height)}`
      fragment.appendChild(i)
    }
    templates.set(days, { ...templates.get(days), [size]: fragment })
  }
  return fragment.cloneNode(true) as DocumentFragment
}

export type BarsValue = { days: Days; size: DayBarsSize }

/**
 * Puts the bars in the host span, and again only when `days` or the size change. A row uses it on
 * its own span (`AutomationRow.vue`) rather than mounting this component: one component less per
 * row, which AC-12 needs.
 */
export const vBars: Directive<HTMLElement, BarsValue> = {
  mounted(el, { value }) {
    el.replaceChildren(barsFragment(value.days, value.size))
  },
  updated(el, { value, oldValue }) {
    if (oldValue && value.days === oldValue.days && value.size === oldValue.size) return
    el.replaceChildren(barsFragment(value.days, value.size))
  }
}
</script>

<script setup lang="ts">
/**
 * The 14-day bars (design.md §6 "Automations (takeover)" → "14-day bars"): one image with a
 * label, today last. Two sizes: 68 × 16 in a row, 109 × 32 in the detail's title block. A useful
 * day is drawn in the row's hue (`--fh`, set by the `.fh-<name>` class of an ancestor or of
 * `hue`), a failed day in `--color-red`, a day with nothing as a 2 px `--color-border-2` mark.
 *
 * Cheap on purpose (AC-12: the takeover opens 50 automations in under 50 ms). A row draws one per
 * project, so the bars are cloned from a cached template (`barsFragment`) instead of 14 Vue nodes,
 * and the sizes, widths, heights and colours all live in the stylesheet: no `style` attribute and
 * no scoped attribute per bar.
 */
import { computed } from 'vue'
import type { FolderHue } from '../../lib/folder-hue'
import { useI18n } from 'vue-i18n'
import { dayBarsLabel, type Translate } from '../../lib/automations-view'

const props = withDefaults(
  defineProps<{
    days: Days
    size?: DayBarsSize
    /** The hue of the useful bars; without it, the nearest `.fh-*` ancestor's. */
    hue?: FolderHue
  }>(),
  { size: 'sm', hue: undefined }
)

const { t, locale } = useI18n()

const bars = computed<BarsValue>(() => ({ days: props.days, size: props.size }))
const label = computed(() => dayBarsLabel(props.days, t as Translate, locale.value))
</script>

<template>
  <span
    v-bars="bars"
    role="img"
    :aria-label="label"
    data-dsqa-part="day-bars"
    :data-size="size"
    class="day-bars"
    :class="[`day-bars-${size}`, hue ? `fh-${hue}` : '']"
  />
</template>

<!-- The two sizes of DAY_BARS_SIZE (lib/automations-view.ts); day-bars.test.ts pins both. Not
     scoped: the bars are cloned, not rendered, and every rule sits under `.day-bars`. -->
<style>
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
  height: 2px;
  border-radius: 1px;
  background: var(--color-border-2);
}
.day-bars-lg > i {
  width: 5px;
}
.day-bars > i.u {
  background: var(--fh, var(--color-text-4));
}
.day-bars > i.f {
  background: var(--color-red);
}
.day-bars > i.h-6 {
  height: 6px;
}
.day-bars > i.h-7 {
  height: 7px;
}
.day-bars > i.h-8 {
  height: 8px;
}
.day-bars > i.h-9 {
  height: 9px;
}
.day-bars > i.h-10 {
  height: 10px;
}
.day-bars > i.h-11 {
  height: 11px;
}
.day-bars > i.h-12 {
  height: 12px;
}
.day-bars > i.h-13 {
  height: 13px;
}
.day-bars > i.h-14 {
  height: 14px;
}
.day-bars > i.h-15 {
  height: 15px;
}
.day-bars > i.h-16 {
  height: 16px;
}
.day-bars > i.h-17 {
  height: 17px;
}
.day-bars > i.h-18 {
  height: 18px;
}
.day-bars > i.h-19 {
  height: 19px;
}
.day-bars > i.h-20 {
  height: 20px;
}
.day-bars > i.h-21 {
  height: 21px;
}
.day-bars > i.h-22 {
  height: 22px;
}
.day-bars > i.h-23 {
  height: 23px;
}
.day-bars > i.h-24 {
  height: 24px;
}
.day-bars > i.h-25 {
  height: 25px;
}
.day-bars > i.h-26 {
  height: 26px;
}
.day-bars > i.h-27 {
  height: 27px;
}
.day-bars > i.h-28 {
  height: 28px;
}
.day-bars > i.h-29 {
  height: 29px;
}
.day-bars > i.h-30 {
  height: 30px;
}
.day-bars > i.h-31 {
  height: 31px;
}
.day-bars > i.h-32 {
  height: 32px;
}
</style>
