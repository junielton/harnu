<script setup lang="ts">
/**
 * One row of Needs you (design.md §6 "Needs you rows"): an amber dot, what waits, then where. The
 * whole row is one button, and what the parent puts on it (label, data attributes, click) falls
 * through to it.
 */
defineProps<{
  text: string
  /** The second line; nothing when empty. */
  sub?: string
  /** A data attribute for the text, for whoever finds the row by it. */
  textAttr?: string
}>()
</script>

<template>
  <button
    type="button"
    class="flex w-full items-start border-b border-border text-left transition hover:bg-surface-2"
    style="gap: 10px; padding: 10px 16px"
  >
    <span
      class="shrink-0 rounded-full bg-warning"
      style="width: 7px; height: 7px; margin-top: 5px"
    />
    <span class="flex min-w-0 flex-1 flex-col" style="gap: 2px">
      <span
        v-bind="textAttr ? { [textAttr]: '' } : {}"
        class="w-full whitespace-pre-wrap text-text [overflow-wrap:anywhere]"
        style="font-size: 12.5px; line-height: 1.4"
        >{{ text }}</span
      >
      <span
        v-if="sub"
        class="max-w-full line-clamp-2 text-text-4"
        style="font-size: 11px; line-height: 1.4"
        >{{ sub }}</span
      >
    </span>
  </button>
</template>
