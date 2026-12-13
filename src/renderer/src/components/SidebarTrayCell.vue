<script setup lang="ts">
withDefaults(defineProps<{ span?: 1 | 2 }>(), { span: 1 })
</script>

<template>
  <span
    data-tray-cell
    :data-tray-span="span"
    class="flex h-4 shrink-0 items-center justify-center"
    :class="span === 2 ? 'w-9' : 'w-4'"
  >
    <slot />
  </span>
</template>
