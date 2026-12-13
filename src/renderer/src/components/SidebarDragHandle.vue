<script setup lang="ts">
import { ref } from 'vue'

defineProps<{ dragging: boolean }>()
defineEmits<{ start: [event: PointerEvent] }>()

const hovered = ref(false)
</script>

<template>
  <button
    type="button"
    tabindex="-1"
    data-reorder-handle
    :data-shown="hovered && !dragging ? '' : undefined"
    :title="$t('sidebar.reorder.handle')"
    :aria-label="$t('sidebar.reorder.handle')"
    class="absolute inset-y-0 left-0 z-[2] w-[30px] touch-none cursor-grab active:cursor-grabbing"
    @pointerenter="hovered = true"
    @pointerleave="hovered = false"
    @pointerdown.stop="$emit('start', $event)"
    @click.stop
  >
    <span
      data-reorder-handle-visual
      aria-hidden="true"
      class="pointer-events-none absolute inset-y-0 left-0 flex w-28 items-center pl-2.5 text-text-2"
    >
      <span data-reorder-grip class="block h-[15px] w-[35px] flex-none" />
    </span>
  </button>
</template>

<style scoped>
[data-reorder-handle-visual] {
  background: linear-gradient(
    to right,
    var(--color-surface-2) 28%,
    color-mix(in srgb, var(--color-surface-2) 70%, transparent) 55%,
    transparent 100%
  );
  transform: translateX(-100%);
  opacity: 0;
  transition:
    transform var(--dur-slower) var(--ease),
    opacity var(--dur-slower) var(--ease);
}

[data-shown] [data-reorder-handle-visual] {
  transform: translateX(0);
  opacity: 1;
}

[data-reorder-handle]:hover [data-reorder-handle-visual] {
  color: var(--color-text);
}

[data-reorder-grip] {
  background-image: radial-gradient(circle, currentColor 1.05px, transparent 1.45px);
  background-size: 5px 5px;
}

@media (prefers-reduced-motion: reduce) {
  [data-reorder-handle] [data-reorder-handle-visual] {
    transform: none;
    transition-property: opacity;
    /* The global reduced-motion reset also covers opacity. This affordance still fades. */
    transition-duration: var(--dur-fast) !important;
  }
}
</style>
