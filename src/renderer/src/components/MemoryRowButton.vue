<script setup lang="ts">
/** The small text button of a memory row (design.md §6 — Memory pane). */
withDefaults(defineProps<{ tone?: 'accent' | 'plain' | 'danger' }>(), { tone: 'plain' })

const TONES = {
  accent: 'bg-accent text-accent-ink hover:opacity-90',
  plain: 'border border-border text-text-2 hover:bg-surface-2 hover:text-text',
  danger: 'border border-border text-red hover:bg-red-soft'
}
</script>

<template>
  <button
    type="button"
    class="rounded-sm transition aria-disabled:cursor-default aria-disabled:opacity-50"
    :class="TONES[tone]"
    :style="{ fontSize: '11.5px', padding: tone === 'accent' ? '3px 8px' : '2px 8px' }"
  >
    <slot />
  </button>
</template>
