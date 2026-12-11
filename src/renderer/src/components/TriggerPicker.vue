<script setup lang="ts">
/**
 * Automations P4 S-7 — the trigger list (design.md §6 "Trigger list"): what can start an
 * automation, opened over the dialog's form under "Add another".
 *
 * Phase 4 shows the **Time group only**: the Sessions, Missions and board, and Files / GitHub groups
 * are hidden, not disabled, until phase 5 brings event triggers (spec NG-2). It owns its own Esc
 * (`data-esc-owner`), so Esc closes the list first and the dialog only on the next press.
 */
import { nextTick, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { CalendarClock, Repeat } from '@lucide/vue'
import type { ClockTrigger } from '../lib/automations-view'

const emit = defineEmits<{ pick: [kind: ClockTrigger['kind']]; close: [] }>()

const { t } = useI18n()
const listRef = ref<HTMLElement | null>(null)

const ITEMS = [
  { kind: 'interval', label: 'automations.trigger.interval', icon: Repeat },
  { kind: 'times', label: 'automations.trigger.times', icon: CalendarClock }
] as const

onMounted(() => {
  void nextTick(() => listRef.value?.querySelector<HTMLElement>('button')?.focus())
})

function move(e: KeyboardEvent, step: number): void {
  const buttons = [...(listRef.value?.querySelectorAll<HTMLElement>('button') ?? [])]
  const i = buttons.indexOf(e.target as HTMLElement)
  buttons[(i + step + buttons.length) % buttons.length]?.focus()
}
</script>

<template>
  <div
    ref="listRef"
    data-dsqa-part="trigger-picker"
    data-esc-owner
    role="menu"
    :aria-label="t('automations.trigger.label')"
    class="anim-fade-in rounded border border-border bg-sidebar p-1 shadow-pop"
    @keydown.esc.stop.prevent="emit('close')"
    @keydown.down.prevent="move($event, 1)"
    @keydown.up.prevent="move($event, -1)"
  >
    <div
      class="px-2 pt-1 pb-0.5 text-[10.5px] leading-[14px] font-medium tracking-[0.07em] text-text-4 uppercase"
    >
      {{ t('automations.trigger.time') }}
    </div>
    <button
      v-for="item in ITEMS"
      :key="item.kind"
      type="button"
      role="menuitem"
      class="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[12.5px] text-text-2 transition-colors duration-(--dur-fast) ease-(--ease) hover:bg-surface-2 hover:text-text focus-visible:bg-surface-2 focus-visible:outline-none"
      @click="emit('pick', item.kind)"
    >
      <component
        :is="item.icon"
        :size="14"
        :stroke-width="1.7"
        class="flex-none text-text-3"
        aria-hidden="true"
      />
      {{ t(item.label) }}
    </button>
  </div>
</template>
