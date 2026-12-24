<script setup lang="ts">
/**
 * Automations phase 6, S-7 — a worker's progress path (design.md §6 "Worker card and progress
 * path", PRD §7.7). An ordered list; the current point carries `aria-current="step"`. The point's
 * folder colour comes from the `fh-*` class of an ancestor.
 */
import type { PathPoint } from '../lib/workers-view'

withDefaults(defineProps<{ points: PathPoint[]; size?: 'md' | 'lg' }>(), { size: 'md' })
</script>

<template>
  <ol class="path" :class="size" data-dsqa-part="path">
    <li
      v-for="point in points"
      :key="point.id"
      :class="point.mark"
      :data-mark="point.mark || undefined"
      :aria-current="
        point.mark === 'now' || point.mark === 'ask' || point.mark === 'err' ? 'step' : undefined
      "
    >
      <span class="nd" aria-hidden="true" />
      <span class="max-w-full truncate">{{ point.label }}</span>
      <span v-if="size === 'lg'" class="cap">{{ point.caption }}</span>
    </li>
  </ol>
</template>

<style scoped>
.path {
  display: flex;
  min-width: 0;
}
.path li {
  position: relative;
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  text-align: center;
  font-size: 11px;
  line-height: 16px;
  color: var(--color-text-4);
}
.nd {
  position: relative;
  z-index: 1;
  width: 10px;
  height: 10px;
  flex: none;
  border: 2px solid var(--color-border-2);
  border-radius: 999px;
  background: var(--color-sidebar);
  transition:
    background var(--dur-slow) var(--ease),
    border-color var(--dur-slow) var(--ease);
}
.path li + li::before {
  content: '';
  position: absolute;
  top: 4px;
  right: calc(50% + 5px);
  width: calc(100% - 10px);
  height: 2px;
  background: var(--color-border-2);
  transition: background var(--dur-slow) var(--ease);
}
.path li.ok::before,
.path li.now::before,
.path li.ask::before,
.path li.err::before {
  background: var(--fh);
}
.path li.ok {
  color: var(--color-text-2);
}
.path li.now,
.path li.ask,
.path li.err {
  color: var(--color-text);
  font-weight: 500;
}
.ok .nd {
  border-color: var(--fh);
  background: var(--fh);
}
.now .nd {
  border-color: var(--fh);
  background: color-mix(in srgb, var(--fh) 18%, var(--color-sidebar));
}
.ask .nd {
  border-color: var(--color-warning);
  background: var(--color-sidebar);
}
.err .nd {
  border-color: var(--color-red);
  background: var(--color-sidebar);
}
.path.lg li {
  gap: 8px;
  font-size: 12.5px;
  line-height: 18px;
}
.path.lg .nd {
  width: 14px;
  height: 14px;
}
.path.lg li + li::before {
  top: 6px;
  right: calc(50% + 7px);
  width: calc(100% - 14px);
}
.path.lg .cap {
  min-height: 16px;
  margin-top: -8px;
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  color: var(--color-text-3);
}
@media (prefers-reduced-motion: reduce) {
  .nd,
  .path li + li::before {
    transition: none;
  }
}
</style>
