<script setup lang="ts">
import { Check, Cloud, Moon, WifiOff } from '@lucide/vue'
import type { RowGlyph } from './session-dot'

withDefaults(
  defineProps<{
    glyph: RowGlyph | 'restoring'
    slotSize?: 6 | 12 | 13
    /** Tabs supply their own tooltip. */
    showHint?: boolean
    /** Preserve the distinct DOM hook on an unmanaged terminal row. */
    unknownTestId?: string
  }>(),
  { slotSize: 12, showHint: true, unknownTestId: 'session-dot-unknown' }
)
</script>

<template>
  <span
    class="flex shrink-0 items-center justify-center"
    :class="slotSize === 12 ? 'size-3' : slotSize === 13 ? 'size-[13px]' : 'size-1.5'"
  >
    <Cloud
      v-if="glyph === 'cloud'"
      :size="11"
      :stroke-width="1.6"
      class="shrink-0 text-text-4"
      :aria-label="$t('session.statusCloud')"
    />
    <!-- hibernated (T119): parked to reclaim memory. Precedes the dot chain —
           a parked session has no task-state, because nothing is running. Muted, never
           red: the operator did nothing wrong and nothing was lost. -->
    <Moon
      v-else-if="glyph === 'parked'"
      :size="11"
      :stroke-width="1.6"
      class="shrink-0 text-text-4"
      :aria-label="$t('session.statusHibernated')"
    />
    <span
      v-else-if="glyph === 'working'"
      class="anim-pulse-dot size-1.5 shrink-0 rounded-full bg-green"
      :aria-label="$t('session.statusActive')"
    />
    <span
      v-else-if="glyph === 'needs-input'"
      class="anim-attention-dot size-1.5 shrink-0 rounded-full bg-warning"
      :aria-label="$t('session.statusNeedsInput')"
    />
    <span
      v-else-if="glyph === 'failed'"
      class="size-1.5 shrink-0 rounded-full bg-red"
      :aria-label="$t('session.statusFailed')"
    />
    <span
      v-else-if="glyph === 'stuck'"
      class="size-1.5 shrink-0 rounded-full border border-red"
      :aria-label="$t('session.statusStuck')"
      :title="showHint ? $t('session.statusStuckHint') : undefined"
    />
    <!-- T545 C5: no signal (the event channel missed M) and unknown (the adapter cannot
           know). Never the idle dot, never a confident state (design.md §6). -->
    <WifiOff
      v-else-if="glyph === 'no-signal'"
      data-test="session-dot-no-signal"
      :size="11"
      :stroke-width="1.6"
      class="shrink-0 text-text-3"
      :aria-label="$t('session.statusNoSignal')"
      :title="showHint ? $t('session.statusNoSignalHint') : undefined"
    />
    <span
      v-else-if="glyph === 'unknown'"
      :data-test="unknownTestId"
      class="size-1.5 shrink-0 rounded-full border border-dashed border-text-3"
      :aria-label="$t('session.statusUnknown')"
      :title="showHint ? $t('session.statusUnknownHint') : undefined"
    />
    <Check
      v-else-if="glyph === 'completed'"
      :size="11"
      :stroke-width="1.8"
      class="shrink-0 text-text-4"
      :aria-label="$t('session.statusCompleted')"
    />
    <span
      v-else-if="glyph === 'archived'"
      class="size-1.5 shrink-0 rounded-full border border-text-4 opacity-55"
      :aria-label="$t('session.statusArchived')"
    />
    <span
      v-else-if="glyph === 'restoring'"
      class="anim-shimmer-dot size-1.5 shrink-0 rounded-full bg-text-3"
      :aria-label="$t('sidebar.shelved.restoring')"
    />
    <span
      v-else
      class="size-1.5 shrink-0 rounded-full bg-text-4"
      :aria-label="$t('session.statusIdle')"
    />
  </span>
</template>
