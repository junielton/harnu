<script setup lang="ts">
// One link of a canvas box, as a row of the links popover (canvas links S-3, design.md §6
// "Diagram pane → The links popover"): what it leads to, which a press opens, and "Remove".
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { linkLabel, type BoxLink } from '../../../shared/canvas-box-extras'
import { LINK_ICONS } from './canvas/canvas-link-icons'

const props = defineProps<{ link: BoxLink }>()
const emit = defineEmits<{ open: []; remove: [] }>()

const { t } = useI18n()
const name = computed(() => linkLabel(props.link))
</script>

<template>
  <div data-testid="canvas-link-row" class="flex h-6 shrink-0 items-center gap-1">
    <button
      data-testid="canvas-link-open"
      type="button"
      class="flex h-6 min-w-0 flex-1 items-center gap-1 rounded-sm px-1 text-left text-caption text-text-2 transition-colors hover:bg-surface-2 hover:text-text"
      :title="name"
      :aria-label="t('diagramPane.links.openOne', { name })"
      @click="emit('open')"
    >
      <component :is="LINK_ICONS[link.kind]" :size="14" class="shrink-0 text-text-3" />
      <span class="truncate">{{ name }}</span>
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
