<script setup lang="ts">
/** A row's text, written by a model: only ever interpolated, never markdown or HTML. */
defineProps<{ text: string }>()
</script>

<template>
  <p
    data-testid="memory-row-body"
    class="whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]"
    style="font-size: 11.5px; line-height: 1.5; margin-top: 6px"
    v-text="text"
  />
</template>
