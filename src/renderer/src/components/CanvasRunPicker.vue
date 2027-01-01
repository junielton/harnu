<script setup lang="ts">
// The model popover of the canvas properties panel (canvas links S-5, design.md §6 "Diagram
// pane → Model popover"), in the frame of the panel's popovers. Presentational: what the boxes
// share comes in, the press goes out, and the pane writes it. The options are the one list the
// roadmap board and the startup dialog offer.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import CanvasPanelPopover from './CanvasPanelPopover.vue'
import { LAUNCH_EFFORTS, LAUNCH_MODELS } from '../lib/launch-options'
import { shownModel } from '../../../shared/canvas-box-extras'
import type { RunField } from '../composables/useCanvasRun'

const props = defineProps<{
  /** What every selected box has; `undefined` with none, or when they differ. */
  model?: string
  effort?: string
  /** The Model button. */
  anchor: HTMLElement
}>()

const emit = defineEmits<{
  pick: [field: RunField, value: string | undefined]
  /** `refocus` is false for a press elsewhere, which keeps the focus it takes. */
  close: [refocus: boolean]
}>()

const { t } = useI18n()

const groups = computed(() => {
  // A model the list does not have is offered first, when every selected box has it.
  const own = props.model !== undefined && !LAUNCH_MODELS.includes(props.model)
  return [
    { field: 'model' as const, values: [...(own ? [props.model!] : []), ...LAUNCH_MODELS] },
    { field: 'effort' as const, values: LAUNCH_EFFORTS }
  ]
})

const isPressed = (field: RunField, value: string): boolean => props[field] === value

const root = ref<HTMLDivElement | null>(null)

/** The first pressed option, or the first one. */
function start(): [number, number] {
  for (const [row, group] of groups.value.entries()) {
    const at = group.values.findIndex((value) => isPressed(group.field, value))
    if (at >= 0) return [row, at]
  }
  return [0, 0]
}
const focused = ref<[number, number]>(start())

function focusAt(row: number, column: number): void {
  focused.value = [row, column]
  root.value?.querySelectorAll('[role="group"]')[row]?.querySelectorAll('button')[column]?.focus()
}

/** Within a group, and from one group to the other, stopping at the edges. */
function onKeydown(event: KeyboardEvent): void {
  if (!event.key.startsWith('Arrow')) return
  event.preventDefault()
  let [row, column] = focused.value
  if (event.key === 'ArrowLeft') column -= 1
  if (event.key === 'ArrowRight') column += 1
  if (event.key === 'ArrowUp') row -= 1
  if (event.key === 'ArrowDown') row += 1
  row = Math.max(0, Math.min(row, groups.value.length - 1))
  focusAt(row, Math.max(0, Math.min(column, groups.value[row].values.length - 1)))
}

function press(field: RunField, value: string, row: number, column: number): void {
  focused.value = [row, column]
  emit('pick', field, isPressed(field, value) ? undefined : value)
}

const PRESSED = 'bg-accent-soft text-accent'
const IDLE = 'text-text-3 hover:bg-surface-2 hover:text-text'
</script>

<template>
  <CanvasPanelPopover
    :anchor="anchor"
    tab="give-back"
    @close="(giveBack) => emit('close', giveBack)"
    @placed="focusAt(...start())"
  >
    <div
      ref="root"
      data-testid="canvas-run-picker"
      role="dialog"
      :aria-label="t('diagramPane.run.dialog')"
      class="flex min-h-0 w-[206px] flex-col gap-2 overflow-y-auto"
      @keydown="onKeydown"
    >
      <div v-for="(group, row) in groups" :key="group.field" class="flex flex-col gap-1">
        <span class="eyebrow text-text-4">{{ t(`diagramPane.run.${group.field}`) }}</span>
        <div
          role="group"
          :data-canvas-run-field="group.field"
          :aria-label="t(`diagramPane.run.${group.field}`)"
          class="flex flex-wrap gap-0.5"
        >
          <button
            v-for="(value, column) in group.values"
            :key="value"
            data-testid="canvas-run-option"
            type="button"
            :class="[
              'min-h-6 max-w-full rounded-sm px-1.5 text-left font-mono text-caption break-all transition-colors',
              isPressed(group.field, value) ? PRESSED : IDLE
            ]"
            :aria-pressed="isPressed(group.field, value)"
            :tabindex="focused[0] === row && focused[1] === column ? 0 : -1"
            @click="press(group.field, value, row, column)"
          >
            {{ shownModel(value) }}
          </button>
        </div>
      </div>
      <p class="text-caption text-text-3">{{ t('diagramPane.run.planned') }}</p>
    </div>
  </CanvasPanelPopover>
</template>
