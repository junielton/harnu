<script setup lang="ts">
/**
 * The field of one part of a box's text, and the caption line under it (design.md §6 "Diagram
 * pane → Writing a part"). What is written is `useCanvasSheet`'s.
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { isMac } from '../../lib/platform'
import type { SheetField } from '../../composables/useCanvasSheet'

/** The field grows with its text up to this. */
const FIELD_TALLEST = 300
/** From here on the line says how many characters are left. */
const SAY_LEFT = 200

const props = defineProps<{ field: SheetField; label: string }>()
const emit = defineEmits<{
  type: [value: string]
  /** `Ctrl` or `⌘` with `Enter`. */
  keep: []
  /** `Ctrl` or `⌘` with `S`. */
  save: []
}>()

const { t } = useI18n()
const hint = computed(() => t('diagramPane.text.hint', { mod: isMac ? '⌘' : 'Ctrl' }))
const left = computed(() => props.field.max - props.field.value.length)

const el = ref<HTMLTextAreaElement | null>(null)

function fit(area: HTMLTextAreaElement): void {
  area.style.height = 'auto'
  area.style.height = `${Math.min(FIELD_TALLEST, area.scrollHeight + 2)}px`
}

const box = ref<HTMLElement | null>(null)
/** Scroll the sheet to the line under the field, when the field and the line fit it together. */
async function showLine(): Promise<void> {
  await nextTick()
  const here = box.value
  const scroller = here?.closest('[data-canvas-sheet-scroll]')
  if (!here || !scroller || here.offsetHeight > scroller.clientHeight) return
  const under = here.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom
  // Only the sheet's own scroll: `scrollIntoView` would move the pane as well.
  if (under > 0) scroller.scrollTop += under
}

/** Take the keyboard, with the caret after the last character. */
async function take(): Promise<void> {
  await nextTick()
  const area = el.value
  if (!area) return
  fit(area)
  area.focus()
  area.setSelectionRange(area.value.length, area.value.length)
  void showLine()
}
onMounted(take)
watch(() => props.field.visit, take)

function onInput(ev: Event): void {
  const area = ev.target as HTMLTextAreaElement
  fit(area)
  emit('type', area.value)
  void showLine()
}

function onKeydown(ev: KeyboardEvent): void {
  if (!(ev.ctrlKey || ev.metaKey) || ev.isComposing) return
  const key = ev.key.toLowerCase()
  if (key !== 'enter' && key !== 's') return
  ev.preventDefault()
  ev.stopPropagation()
  if (key === 's') emit('save')
  else emit('keep')
}
</script>

<template>
  <div ref="box" class="flex shrink-0 flex-col gap-1">
    <textarea
      ref="el"
      data-testid="canvas-text-field"
      rows="1"
      class="w-full resize-none overflow-y-auto rounded-sm border border-border bg-bg px-2 py-1 font-mono text-caption text-text"
      :value="field.value"
      :maxlength="field.max"
      :aria-label="label"
      @input="onInput"
      @keydown="onKeydown"
    />
    <!-- In a sheet too narrow for both, the count takes the line under the words. -->
    <p class="flex flex-wrap items-start gap-x-2 text-text-3">
      <span data-testid="canvas-text-hint" class="flex-1">{{ hint }}</span>
      <!-- The count's room is held before it shows, so nothing under the line ever moves. -->
      <span class="ml-auto grid shrink-0 justify-items-end tabular-nums">
        <span class="invisible col-start-1 row-start-1" aria-hidden="true">
          {{ $t('diagramPane.text.left', SAY_LEFT - 1) }}
        </span>
        <span v-if="left < SAY_LEFT" data-testid="canvas-text-left" class="col-start-1 row-start-1">
          {{ $t('diagramPane.text.left', left) }}
        </span>
      </span>
    </p>
  </div>
</template>
