<script setup lang="ts">
/** One 16px icon cell of a memory row's head line, named by its tooltip. */
withDefaults(defineProps<{ label: string; danger?: boolean }>(), { danger: false })
</script>

<template>
  <button
    type="button"
    class="flex size-4 items-center justify-center rounded-xs text-text-3 transition-colors"
    :class="danger ? 'hover:text-red' : 'hover:text-text'"
    :title="label"
    :aria-label="label"
  >
    <slot />
  </button>
</template>
