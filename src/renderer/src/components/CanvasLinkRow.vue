<script setup lang="ts">
// One link of a canvas box, as a row of the links popover (canvas links S-3, design.md §6
// "Diagram pane → The links popover"): what it leads to, which a press opens, and "Remove". A card
// and a pull request also say how their work is going (S-4).
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { linkLabel, type BoxLink } from '../../../shared/canvas-box-extras'
import { LINK_ICONS } from './canvas/canvas-link-icons'
import { LINK_CROSS, LINK_STATE_DOTS, type ShownState } from './canvas/canvas-link-state'

const props = defineProps<{ link: BoxLink; state?: ShownState | null }>()
const emit = defineEmits<{ open: []; remove: [] }>()

const { t } = useI18n()
const name = computed(() => linkLabel(props.link))
</script>

<template>
  <div data-testid="canvas-link-row" class="flex min-h-6 shrink-0 items-center gap-1">
    <button
      data-testid="canvas-link-open"
      type="button"
      class="flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-sm px-1 text-left text-caption text-text-2 transition-colors hover:bg-surface-2 hover:text-text"
      :title="state ? `${name} · ${state.words}` : name"
      :aria-label="
        t('diagramPane.links.openOne', { name: state ? `${name} · ${state.words}` : name })
      "
      @click="emit('open')"
    >
      <span class="relative flex shrink-0">
        <component :is="LINK_ICONS[link.kind]" :size="14" class="text-text-3" />
        <span
          v-if="state"
          data-testid="canvas-link-dot"
          :data-state="state.state"
          aria-hidden="true"
          class="absolute bottom-0 right-0 size-1.5"
          :class="[
            LINK_STATE_DOTS[state.state].html,
            LINK_STATE_DOTS[state.state].cross ? '' : 'rounded-full ring-1 ring-surface'
          ]"
        >
          <!-- The same cross as on a chip: 1px wider than the span on each side, for its ground. -->
          <svg
            v-if="LINK_STATE_DOTS[state.state].cross"
            viewBox="-4 -4 8 8"
            fill="none"
            stroke-linecap="round"
            class="absolute -left-px -top-px size-2"
          >
            <path :d="LINK_CROSS.path" :stroke-width="LINK_CROSS.ground" class="stroke-surface" />
            <path :d="LINK_CROSS.path" :stroke-width="LINK_CROSS.line" stroke="currentColor" />
          </svg>
        </span>
      </span>
      <span data-testid="canvas-link-name" :class="state ? 'shrink-0' : 'min-w-0 truncate'">
        {{ name }}
      </span>
      <span
        v-if="state"
        data-testid="canvas-link-state"
        class="ml-auto min-w-0 text-right leading-tight text-text-3"
      >
        {{ state.words }}
      </span>
    </button>
    <button
      data-testid="canvas-link-remove"
      type="button"
      class="h-6 shrink-0 rounded-sm px-1 text-caption text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
      :title="t('diagramPane.links.removeOne', { name })"
      :aria-label="t('diagramPane.links.removeOne', { name })"
      @click="emit('remove')"
    >
      {{ t('diagramPane.links.remove') }}
    </button>
  </div>
</template>
