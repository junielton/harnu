<script setup lang="ts">
// The icon popover of the canvas properties panel (canvas shapes S-1, design.md §6 "Diagram
// pane → Icon popover"), in the frame of the panel's popovers. Presentational: the catalog
// comes in as data, the pick goes out, and the pane writes it.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import CanvasPanelPopover from './CanvasPanelPopover.vue'
import type { CanvasIconElement } from './canvas/canvas-icons'
import { CanvasIconGlyph } from './canvas/canvas-icon-glyph'

const props = defineProps<{
  icons: Readonly<Record<string, readonly CanvasIconElement[]>>
  /** The icon every selected box has, `null` for none; `undefined` when they differ. */
  current: string | null | undefined
  /** The Icon button. */
  anchor: HTMLElement
}>()

const emit = defineEmits<{
  choose: [icon: string | null]
  /** `refocus` is false for a press elsewhere, which keeps the focus it takes. */
  close: [refocus: boolean]
}>()

const { t } = useI18n()

const COLUMNS = 6

const root = ref<HTMLDivElement | null>(null)
/** `null` is the "No icon" row, then the catalog in its order. */
const options = computed<(string | null)[]>(() => [null, ...Object.keys(props.icons)])
const start = Math.max(0, options.value.indexOf(props.current ?? null))
const focused = ref(start)

function buttons(): HTMLButtonElement[] {
  return [...(root.value?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])]
}

function focusAt(index: number): void {
  focused.value = index
  buttons()[index]?.focus()
}

/** By row and by column, stopping at the edges; "No icon" is a row of its own. */
function move(key: string): number {
  const at = focused.value
  const last = options.value.length - 1
  if (at === 0) return key === 'ArrowDown' ? 1 : 0
  const column = (at - 1) % COLUMNS
  if (key === 'ArrowLeft') return column === 0 ? at : at - 1
  if (key === 'ArrowRight') return column === COLUMNS - 1 || at === last ? at : at + 1
  if (key === 'ArrowUp') return at - COLUMNS < 1 ? 0 : at - COLUMNS
  return at + COLUMNS > last ? at : at + COLUMNS
}

function onKeydown(event: KeyboardEvent): void {
  if (!event.key.startsWith('Arrow')) return
  event.preventDefault()
  focusAt(move(event.key))
}

function name(icon: string): string {
  return t(`diagramPane.icons.${icon}`)
}

const CHECKED = 'bg-accent-soft text-accent'
const IDLE = 'text-text-3 hover:bg-surface-2 hover:text-text'
</script>

<template>
  <CanvasPanelPopover
    :anchor="anchor"
    tab="give-back"
    @close="(giveBack) => emit('close', giveBack)"
    @placed="focusAt(start)"
  >
    <div
      ref="root"
      data-testid="canvas-icon-picker"
      role="radiogroup"
      :aria-label="t('diagramPane.content.iconList')"
      class="min-h-0 w-[178px] overflow-y-auto"
      @keydown="onKeydown"
    >
      <button
        data-testid="canvas-icon-none"
        type="button"
        role="radio"
        :class="[
          'flex h-6 w-full items-center justify-center rounded-sm text-caption transition-colors',
          current === null ? CHECKED : IDLE
        ]"
        :title="t('diagramPane.content.noIcon')"
        :aria-label="t('diagramPane.content.noIcon')"
        :aria-checked="current === null"
        :tabindex="focused === 0 ? 0 : -1"
        @click="emit('choose', null)"
      >
        {{ t('diagramPane.content.noIcon') }}
      </button>
      <div class="mt-1 grid grid-cols-[repeat(6,28px)] gap-0.5">
        <button
          v-for="(icon, i) in options.slice(1) as string[]"
          :key="icon"
          :data-testid="`canvas-icon-${icon}`"
          type="button"
          role="radio"
          :class="[
            'grid h-7 w-7 place-items-center rounded-sm transition-colors',
            current === icon ? CHECKED : IDLE
          ]"
          :title="name(icon)"
          :aria-label="name(icon)"
          :aria-checked="current === icon"
          :tabindex="focused === i + 1 ? 0 : -1"
          @click="emit('choose', icon)"
        >
          <CanvasIconGlyph :elements="icons[icon]" :size="16" />
        </button>
      </div>
    </div>
  </CanvasPanelPopover>
</template>
