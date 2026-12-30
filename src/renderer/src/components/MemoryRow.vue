<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'

/**
 * One row of a memory proposal or page (design.md §6 — Memory pane, "The proposal row"): the head
 * line and, under it, whatever its tab puts there. A row that cannot be folded has no chevron and
 * shows its whole title unless its
 * tab clips it.
 */
withDefaults(
  defineProps<{
    title: string
    kind: string
    open?: boolean
    collapsible?: boolean
    /** One line for the title of a row that cannot be folded. A foldable row always has one. */
    clip?: boolean
    /** The chip of a row that says something needs a look. */
    tone?: 'warning'
  }>(),
  { open: false, collapsible: true, clip: false, tone: undefined }
)
defineEmits<{ toggle: [] }>()
defineSlots<{ default?: () => unknown; cells?: () => unknown }>()
</script>

<template>
  <li class="rounded-sm border border-border" style="padding: 7px 8px">
    <div class="flex items-center" style="gap: 8px">
      <component
        :is="collapsible ? 'button' : 'div'"
        :type="collapsible ? 'button' : undefined"
        data-act="toggle"
        class="flex min-w-0 flex-1 rounded-xs text-left"
        :class="collapsible || clip ? 'items-center' : 'items-start'"
        style="gap: 6px"
        :aria-expanded="collapsible ? open : undefined"
        :title="title"
        @click="collapsible && $emit('toggle')"
      >
        <ChevronRight
          v-if="collapsible"
          :size="12"
          :stroke-width="1.6"
          class="shrink-0 text-text-4 transition-transform"
          :class="{ 'rotate-90': open }"
        />
        <span
          class="min-w-0 flex-1 text-text"
          :class="collapsible || clip ? 'truncate' : '[overflow-wrap:anywhere]'"
          style="font-size: 12px"
          >{{ title }}</span
        >
        <span
          class="shrink-0 rounded-xs border px-1.5 py-px text-eyebrow"
          :class="
            tone === 'warning'
              ? 'border-warning-line bg-warning-soft text-warning'
              : 'border-border bg-surface text-text-3'
          "
          >{{ kind }}</span
        >
      </component>
      <span v-if="$slots.cells" class="flex shrink-0 items-center gap-1">
        <slot name="cells" />
      </span>
    </div>
    <div :style="{ paddingLeft: collapsible ? '18px' : '0' }">
      <slot />
    </div>
  </li>
</template>
