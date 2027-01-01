<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { TriangleAlert } from '@lucide/vue'
import type { ChoiceLine } from '../../../shared/client-settings'

/** One sentence on a launch choice, a warning or a fact (design.md §6 — Claude Boot). */
defineProps<{ line: ChoiceLine; client: string }>()
const { t } = useI18n()
</script>

<template>
  <p
    :data-test="line.risk ? 'launch-risk' : 'launch-note'"
    class="flex items-start"
    :class="line.risk ? 'text-warning' : 'text-text-3'"
    style="gap: 6px; font-size: 11px; line-height: 1.5"
  >
    <TriangleAlert
      v-if="line.risk"
      :size="13"
      :stroke-width="1.7"
      class="shrink-0"
      style="margin-top: 1px"
    />
    <span>{{ t(line.key, { client }) }}</span>
  </p>
</template>
