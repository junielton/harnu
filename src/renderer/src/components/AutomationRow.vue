<script lang="ts">
import { GitPullRequest, NotebookPen, Radar, Wrench } from '@lucide/vue'
import type { Subject } from '../lib/automations-view'

/** Each subject's icon (design.md "Automations section"), shared with `AutomationGroup.vue`. */
export const SUBJECT_ICON: Record<Subject, typeof GitPullRequest> = {
  prs: GitPullRequest,
  upkeep: Wrench,
  alerts: Radar,
  personal: NotebookPen
}
</script>

<script setup lang="ts">
/**
 * One automation row of a card (design.md §6 "Automations (takeover)" → "Row"): 48 high, the
 * whole row one button that opens the automation. Avatar 24 with the subject's icon · the name
 * (one line, ellipsis, the full name in its tooltip) over "{when} · {where}" · the 14-day bars ·
 * a 58 px right slot. An off row sits at 55%, everything except the word.
 */
import { computed } from 'vue'
import type { AutomationRowModel } from '../lib/automations-view'
import DayBars from './ui/DayBars.vue'

const props = defineProps<{ row: AutomationRowModel; caption: string }>()
defineEmits<{ open: [] }>()

const icon = computed(() => SUBJECT_ICON[props.row.automation.subject] ?? Wrench)
const tone = computed(() =>
  props.row.slot.kind === 'running' ? 'green' : props.row.slot.kind === 'paused' ? 'red' : null
)
</script>

<template>
  <button
    type="button"
    data-dsqa-part="automation-row"
    :data-off="row.off ? '' : undefined"
    :data-automation-id="row.automation.id"
    class="automation-row flex h-12 w-full min-w-0 items-center gap-2.5 px-3.5 text-left transition-colors hover:bg-surface/45"
    :class="`fh-${row.hue}`"
    @click="$emit('open')"
  >
    <span
      data-dsqa-part="avatar"
      aria-hidden="true"
      class="row-avatar flex size-6 flex-none items-center justify-center rounded-[var(--radius-sm)]"
      :class="{ 'opacity-55': row.off }"
    >
      <component :is="icon" :size="13" :stroke-width="1.7" />
    </span>
    <span class="flex min-w-0 flex-1 flex-col" :class="{ 'opacity-55': row.off }">
      <span
        data-dsqa-part="automation-name"
        class="truncate text-[12.5px] leading-[18px] font-medium text-text"
        :title="row.automation.name"
        >{{ row.automation.name }}</span
      >
      <span class="truncate text-[11px] leading-4 text-text-3" :title="caption">{{ caption }}</span>
    </span>
    <DayBars :days="row.automation.days" :class="{ 'opacity-55': row.off }" />
    <span
      data-dsqa-part="right-slot"
      :data-slot="row.slot.kind"
      :data-tone="tone ?? undefined"
      class="flex w-[58px] flex-none items-center justify-end gap-1.5 text-[11px] leading-4 whitespace-nowrap"
      :class="{
        'text-green': row.slot.kind === 'running',
        'text-red': row.slot.kind === 'paused',
        'text-text-4': row.slot.kind === 'off' || row.slot.kind === 'ago',
        'font-mono tabular-nums': row.slot.kind === 'ago'
      }"
    >
      <template v-if="row.slot.kind === 'running'">
        <span
          aria-hidden="true"
          class="anim-pulse-dot size-1.5 flex-none rounded-full bg-green"
        />{{ $t('automations.state.running') }}
      </template>
      <template v-else-if="row.slot.kind === 'paused'">
        <span aria-hidden="true" class="size-1.5 flex-none rounded-full bg-red" />{{
          $t('automations.state.paused')
        }}
      </template>
      <template v-else-if="row.slot.kind === 'off'">{{ $t('automations.state.off') }}</template>
      <template v-else-if="row.slot.kind === 'ago'">{{ row.slot.text }}</template>
    </span>
  </button>
</template>

<style scoped>
.automation-row + .automation-row {
  border-top: 1px solid var(--color-border);
}
.row-avatar {
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
}
</style>
