<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef } from 'vue'
import { Ban } from '@lucide/vue'
import {
  DEFAULT_CUSTOM_COLOUR,
  isCustomColour,
  TAG_PALETTE,
  type TagColour,
  type TagKind
} from '../lib/tag-colours'
import { useColourTagsStore } from '../stores/colour-tags'
import ColorPicker from './ColorPicker.vue'
import TagChip from './TagChip.vue'

const props = defineProps<{
  kind: TagKind
  id: string
  menuIndex: number
  menu: HTMLElement | null
}>()
const emit = defineEmits<{ choose: []; focus: [] }>()
const tags = useColourTagsStore()
const current = computed(() => tags.get(props.kind, props.id))
const initial = ref<`#${string}`>()
let lastEdit: `#${string}` | undefined
const customButton = useTemplateRef('customButton')
const row = useTemplateRef('row')
const picker = useTemplateRef('picker')
const swatchClass =
  'grid size-6 shrink-0 cursor-pointer place-items-center rounded-sm border border-border-2 hover:bg-surface-2 aria-pressed:border-text-3 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent'

function choose(colour?: TagColour): void {
  closePicker(false)
  tags.set(props.kind, props.id, colour)
  emit('choose')
}

function remember(): void {
  if (lastEdit) tags.remember(lastEdit)
  lastEdit = undefined
}

function closePicker(restoreFocus = true): boolean {
  if (!initial.value) return false
  remember()
  initial.value = undefined
  if (restoreFocus) customButton.value?.focus()
  return true
}

function edit(hex: `#${string}`): void {
  lastEdit = hex
  tags.set(props.kind, props.id, hex)
}

function finish(hex: `#${string}`): void {
  edit(hex)
  closePicker()
}

function togglePicker(): void {
  if (closePicker()) return
  initial.value = isCustomColour(current.value) ? current.value : DEFAULT_CUSTOM_COLOUR
}

onBeforeUnmount(remember)

defineExpose({
  closePicker,
  contains: (target: EventTarget | null) => target instanceof Node && row.value?.contains(target),
  pickerContains: (target: EventTarget | null) => picker.value?.contains(target)
})
</script>

<template>
  <div
    ref="row"
    data-tag-options
    data-menu-item="tag"
    role="group"
    :aria-label="$t('colourTags.label')"
    class="flex items-center gap-2 px-2 py-1.5 text-[12px] text-text-2"
    @focusin="$emit('focus')"
  >
    <span>{{ $t('colourTags.label') }}</span>
    <div class="flex items-center gap-1">
      <button
        v-for="(colour, index) in TAG_PALETTE"
        :key="colour"
        type="button"
        :data-menu-index="index === 0 ? menuIndex : undefined"
        :class="swatchClass"
        :title="$t(`colourTags.${colour}`)"
        :aria-label="$t(`colourTags.${colour}`)"
        :aria-pressed="current === colour"
        @click="choose(colour)"
      >
        <TagChip :colour="colour" decorative />
      </button>
      <button
        ref="customButton"
        type="button"
        :class="swatchClass"
        :title="$t('colourTags.custom')"
        :aria-label="$t('colourTags.custom')"
        :aria-pressed="isCustomColour(current)"
        aria-haspopup="dialog"
        :aria-expanded="Boolean(initial)"
        @click="togglePicker"
      >
        <TagChip v-if="isCustomColour(current)" :colour="current" decorative />
        <span
          v-else
          class="size-3 rounded-full bg-[conic-gradient(var(--picker-hues))]"
          aria-hidden="true"
        />
      </button>
      <button
        type="button"
        :class="swatchClass"
        :title="$t('colourTags.none')"
        :aria-label="$t('colourTags.none')"
        :aria-pressed="!current"
        @click="choose()"
      >
        <Ban :size="12" class="text-text-3" aria-hidden="true" />
      </button>
    </div>
    <ColorPicker
      v-if="initial && customButton && menu"
      ref="picker"
      :initial="initial"
      :anchor="customButton"
      :beside="menu"
      :recent="tags.recent"
      @change="edit"
      @done="finish"
      @cancel="closePicker()"
    />
  </div>
</template>
