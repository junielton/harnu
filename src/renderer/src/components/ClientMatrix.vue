<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check } from '@lucide/vue'
import type { ClientInfo } from '../../../shared/agent-adapter'
import { matrixRows } from '../lib/client-matrix'

/**
 * What each client can do (T545 D4, design.md §6 Settings dialog → Clients): one row per feature,
 * one column per client. Every cell comes from the client's gates (`matrixRows`), never by hand.
 */
const props = defineProps<{ clients: ClientInfo[] }>()
const { t } = useI18n()
const rows = computed(() => matrixRows(props.clients))
</script>

<template>
  <table class="w-full border-collapse text-[11.5px]" data-test="client-matrix">
    <thead>
      <tr class="text-left text-[10.5px] font-medium text-text-4">
        <th class="pb-1.5 pr-2 text-left font-medium">{{ t('clients.matrix.feature') }}</th>
        <th
          v-for="c in clients"
          :key="c.provider"
          class="pb-1.5 pr-2 text-left font-medium"
          :data-col="c.provider"
        >
          {{ c.displayName }}
        </th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="row in rows" :key="row.key" :data-row="row.key">
        <td class="border-t border-border py-1.5 pr-2 text-text-2">
          {{ t(`clients.feature.${row.key}`) }}
        </td>
        <td
          v-for="cell in row.cells"
          :key="cell.provider"
          class="border-t border-border py-1.5 pr-2"
          :data-cell="cell.provider"
        >
          <span
            v-if="cell.on"
            class="inline-flex text-green"
            role="img"
            :aria-label="t('clients.matrix.on')"
            :title="t('clients.matrix.on')"
            ><Check :size="12" :stroke-width="2" aria-hidden="true"
          /></span>
          <span v-else class="text-text-3">{{ t(`clients.matrix.off.${cell.whenOff}`) }}</span>
        </td>
      </tr>
    </tbody>
  </table>
</template>
