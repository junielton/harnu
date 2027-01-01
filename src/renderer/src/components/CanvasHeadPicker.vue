<script setup lang="ts">
// The button of one end of an arrow in the properties panel's "Heads" group, and its popover of
// the six heads (design.md §6 "Properties panel → Heads"). Presentational: it reports the pick.
import { computed, ref } from 'vue'
import CanvasPanelPopover from './CanvasPanelPopover.vue'
import CanvasHeadGlyph from './CanvasHeadGlyph.vue'
import { ARROW_HEADS, isArrowHead, type ArrowHead } from './canvas/canvas-heads'

const props = defineProps<{
  end: 'startHead' | 'endHead'
  /** The head the selected arrows have at this end; anything else: they disagree. */
  value: unknown
}>()
const emit = defineEmits<{ pick: [head: ArrowHead] }>()

const side = computed(() => (props.end === 'startHead' ? 'start' : 'end'))
const current = computed(() => (isArrowHead(props.value) ? props.value : null))

const COLUMNS = 3
const button = ref<HTMLButtonElement | null>(null)
const open = ref(false)
const at = ref(0)
const options = ref<HTMLElement[]>([])

function show(): void {
  if (open.value) {
    open.value = false
    return
  }
  at.value = Math.max(0, current.value === null ? 0 : ARROW_HEADS.indexOf(current.value))
  open.value = true
}

function close(giveBack: boolean): void {
  open.value = false
  if (giveBack) button.value?.focus({ preventScroll: true })
}

function pick(head: ArrowHead): void {
  emit('pick', head)
  close(true)
}

function takeKeys(): void {
  options.value[at.value]?.focus({ preventScroll: true })
}

const STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: COLUMNS,
  ArrowUp: -COLUMNS
}

function onKey(e: KeyboardEvent): void {
  const step = STEPS[e.key]
  if (step === undefined) return
  e.preventDefault()
  at.value = (at.value + step + ARROW_HEADS.length) % ARROW_HEADS.length
  options.value[at.value]?.focus({ preventScroll: true })
}
</script>

<template>
  <button
    ref="button"
    type="button"
    :data-testid="`canvas-head-${side}`"
    :data-head="current ?? 'mixed'"
    :class="[
      'grid h-6 w-6 place-items-center rounded-sm transition-colors',
      open ? 'bg-surface-2 text-text' : 'text-text-3 hover:bg-surface-2 hover:text-text'
    ]"
    :title="$t(`diagramPane.style.head.${side}`)"
    :aria-label="$t(`diagramPane.style.head.${side}`)"
    aria-haspopup="true"
    :aria-expanded="open"
    @mousedown.stop
    @pointerdown.stop
    @click="show"
  >
    <CanvasHeadGlyph v-if="current !== null" :head="current" :side="side" />
  </button>
  <CanvasPanelPopover v-if="open && button" :anchor="button" @close="close" @placed="takeKeys">
    <div
      role="radiogroup"
      :aria-label="$t(`diagramPane.style.head.${side}`)"
      class="grid grid-cols-3 gap-0.5"
      @keydown="onKey"
    >
      <button
        v-for="(head, i) in ARROW_HEADS"
        :key="head"
        :ref="(el) => (options[i] = el as HTMLElement)"
        type="button"
        role="radio"
        :data-testid="`canvas-head-option-${head}`"
        :tabindex="i === at ? 0 : -1"
        :class="[
          'grid h-6 w-6 place-items-center rounded-sm transition-colors',
          head === current
            ? 'bg-accent-soft text-accent'
            : 'text-text-3 hover:bg-surface-2 hover:text-text'
        ]"
        :title="$t(`diagramPane.style.head.value.${head}`)"
        :aria-label="$t(`diagramPane.style.head.value.${head}`)"
        :aria-checked="head === current"
        @click="pick(head)"
      >
        <CanvasHeadGlyph :head="head" :side="side" />
      </button>
    </div>
  </CanvasPanelPopover>
</template>
