<script setup lang="ts">
// The icon popover of the canvas properties panel (canvas shapes S-1, design.md §6 "Diagram
// pane → Icon popover"). Presentational: the catalog comes in as data, the pick goes out, and
// the pane writes it. It places itself beside the panel, inside the pane, from its own size.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { CanvasIconElement } from './canvas/canvas-icons'
import { CanvasIconGlyph } from './canvas/canvas-icon-glyph'

/** Where the panel and the button that opened this are, in the pane's own pixels. */
export interface CanvasIconAnchor {
  panelLeft: number
  panelRight: number
  buttonTop: number
  paneWidth: number
  paneHeight: number
}

const props = defineProps<{
  icons: Readonly<Record<string, readonly CanvasIconElement[]>>
  /** The icon every selected box has, `null` for none; `undefined` when they differ. */
  current: string | null | undefined
  anchor: CanvasIconAnchor
}>()

const emit = defineEmits<{
  choose: [icon: string | null]
  /** `refocus` is false for a press elsewhere, which keeps the focus it takes. */
  close: [refocus: boolean]
}>()

const { t } = useI18n()

const COLUMNS = 6
/** Kept free between the popover and the pane's edges. */
const EDGE = 12
const GAP = 4

const root = ref<HTMLDivElement | null>(null)
const position = ref({ left: EDGE, top: EDGE })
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
  // Save stays the pane's; no other key reaches the board from here.
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') return
  event.stopPropagation()
  if (event.key.startsWith('Arrow')) {
    event.preventDefault()
    focusAt(move(event.key))
  } else if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    emit('close', true)
  }
}

function onOutsidePress(event: Event): void {
  const target = event.target as Element | null
  if (!target || root.value?.contains(target)) return
  // The button that opened it closes it itself.
  if (target.closest?.('[data-canvas-icon-opener]')) return
  emit('close', false)
}

function place(): void {
  const el = root.value
  if (!el) return
  const { panelLeft, panelRight, buttonTop, paneWidth, paneHeight } = props.anchor
  const beside = panelRight + GAP
  const fits = beside + el.offsetWidth + EDGE <= paneWidth
  const over = Math.min(panelLeft, paneWidth - EDGE - el.offsetWidth)
  position.value = {
    left: fits ? beside : Math.max(EDGE, over),
    top: Math.max(EDGE, Math.min(buttonTop, paneHeight - EDGE - el.offsetHeight))
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onOutsidePress, true)
  place()
  void nextTick(() => focusAt(start))
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', onOutsidePress, true))
// The pane changed size under an open popover.
watch(
  () => props.anchor,
  () => void nextTick(place)
)

function name(icon: string): string {
  return t(`diagramPane.icons.${icon}`)
}

const CHECKED = 'bg-accent-soft text-accent'
const IDLE = 'text-text-3 hover:bg-surface-2 hover:text-text'
</script>

<template>
  <div
    ref="root"
    data-testid="canvas-icon-picker"
    data-canvas-chrome
    role="radiogroup"
    :aria-label="t('diagramPane.content.iconList')"
    class="absolute z-20 w-[196px] overflow-y-auto rounded border border-border bg-surface p-2 shadow-pop"
    :style="{
      left: `${position.left}px`,
      top: `${position.top}px`,
      maxHeight: `${Math.max(0, anchor.paneHeight - 2 * EDGE)}px`
    }"
    @keydown="onKeydown"
    @paste.stop
    @wheel.stop
    @pointerdown.stop
    @mousedown.stop
    @dblclick.stop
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
</template>
