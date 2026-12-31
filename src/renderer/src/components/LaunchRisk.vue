<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { TriangleAlert } from '@lucide/vue'

/** One sentence on a launch choice that takes the client's limits away (design.md §6 — Claude Boot). */
defineProps<{ riskKey: string; client: string }>()
const { t } = useI18n()
</script>

<template>
  <p
    data-test="launch-risk"
    class="flex items-start text-warning"
    style="gap: 6px; font-size: 11px; line-height: 1.5"
  >
    <TriangleAlert :size="13" :stroke-width="1.7" class="shrink-0" style="margin-top: 1px" />
    <span>{{ t(riskKey, { client }) }}</span>
  </p>
</template>
