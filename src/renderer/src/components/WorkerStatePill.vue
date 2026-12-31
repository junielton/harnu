<script setup lang="ts">
/**
 * Automations phase 6, S-7 — a worker's state: always the word, with its colour and mark
 * (design.md §6 "Automations (takeover)" → "State vocabulary"). On the card and the detail.
 */
import { Check, Moon } from '@lucide/vue'
import { STATE_KEY, type CardState } from '../lib/workers-view'

defineProps<{ state: CardState }>()

const BOX: Record<CardState, string> = {
  working: 'border-green-line bg-green-soft text-green',
  'needs-you': 'border-warning-line bg-warning-soft text-warning',
  stopped: 'border-red-line bg-red-soft text-red',
  asleep: 'border-border text-text-3',
  finished: 'border-border text-text-3'
}
const DOT: Partial<Record<CardState, string>> = {
  working: 'anim-pulse-halo bg-green',
  'needs-you': 'anim-attention-blink bg-warning',
  stopped: 'bg-red'
}
</script>

<template>
  <span
    data-dsqa-part="state-pill"
    :data-state="state"
    class="inline-flex h-5 flex-none items-center gap-1.5 rounded-full border px-2 text-[11px] leading-4 whitespace-nowrap transition-colors duration-[var(--dur-slow)] motion-reduce:transition-none"
    :class="BOX[state]"
  >
    <span
      v-if="DOT[state]"
      aria-hidden="true"
      class="size-1.5 flex-none rounded-full"
      :class="DOT[state]"
    />
    <Moon v-else-if="state === 'asleep'" :size="11" :stroke-width="1.7" aria-hidden="true" />
    <Check v-else :size="11" :stroke-width="2" aria-hidden="true" />
    {{ $t(STATE_KEY[state]) }}
  </span>
</template>
