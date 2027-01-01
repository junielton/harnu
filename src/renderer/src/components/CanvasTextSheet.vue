<script setup lang="ts">
/**
 * The sheet of a box's text, over the board (design.md §6 "Diagram pane → The text sheet").
 * What it shows and what is being written are `useCanvasSheet`'s; where it stands is
 * `canvas-sheet-place.ts`'s.
 *
 * A part's text was written by a session or a person and is not trusted: it is drawn by
 * `MarkdownRenderer` with images as their alternative text, so that nothing is fetched.
 */
import { computed, inject, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, ref } from 'vue'
import MarkdownRenderer from './MarkdownRenderer.vue'
import CanvasTextField from './canvas/CanvasTextField.vue'
import { CANVAS_POPOVER_SAVE } from './canvas/canvas-popover'
import { placeSheet, sheetSize } from './canvas/canvas-sheet-place'
import type { SheetField, SheetView } from '../composables/useCanvasSheet'

const props = defineProps<{ view: SheetView; field: SheetField | null }>()
const emit = defineEmits<{
  fold: []
  edit: [at: number]
  write: []
  type: [value: string]
  /** `Ctrl` or `⌘` with `Enter`. */
  keep: []
  /** The keyboard left the sheet. */
  leave: []
}>()

const sheet = ref<HTMLElement | null>(null)
const height = ref(0)
const size = computed(() => sheetSize(props.view.area))
const place = computed(() => placeSheet(props.view.box, props.view.area, height.value))
const style = computed(() => {
  const { origin } = props.view
  return {
    left: `${origin.left + (place.value?.left ?? 0)}px`,
    top: `${origin.top + (place.value?.top ?? 0)}px`,
    width: `${size.value.width}px`,
    maxHeight: `${size.value.maxHeight}px`,
    // Kept in the page while its box is out of view, so that it keeps its scroll.
    visibility: place.value ? ('visible' as const) : ('hidden' as const)
  }
})

let observer: ResizeObserver | null = null
onMounted(() => {
  observer = new ResizeObserver(() => (height.value = sheet.value?.offsetHeight ?? 0))
  if (sheet.value) observer.observe(sheet.value)
})
onBeforeUnmount(() => observer?.disconnect())

/**
 * A part is drawn under what it says, not where it stands: removing one above it then leaves its
 * elements, and a selection made in them, alone.
 */
const keys = computed(() => {
  const seen = new Map<string, number>()
  return props.view.entries.map(({ part }) => {
    const said = `${part.by} ${part.body}`
    const nth = seen.get(said) ?? 0
    seen.set(said, nth + 1)
    return `${nth} ${said}`
  })
})

// ── The keyboard ──────────────────────────────────────────────────────────
// An undo, a redo, a session's write or a reload may take away what held it.
const writeEl = ref<HTMLButtonElement | null>(null)
const entries = (): Element[] => [
  ...(sheet.value?.querySelectorAll('[data-testid="canvas-text-entry"]') ?? [])
]
/** The entry that has the keyboard, -1 for a control outside them; `null`: nothing to give back. */
let held: number | null = null
onBeforeUpdate(() => {
  // The sheet may be drawn twice before it is told it was: what the first draw took is kept.
  if (held !== null) return
  const at = document.activeElement
  // A field leaves only when it is kept or discarded, and those say where the keyboard goes.
  held =
    at && at.tagName !== 'TEXTAREA' && sheet.value?.contains(at)
      ? entries().findIndex((entry) => entry.contains(at))
      : null
})
onUpdated(() => {
  const was = held
  held = null
  if (was === null || sheet.value?.contains(document.activeElement)) return
  const part = was < 0 ? null : entries()[was]?.querySelector<HTMLElement>('[data-canvas-part]')
  ;(part ?? writeEl.value)?.focus()
})

const save = inject(CANVAS_POPOVER_SAVE, null)
/** Keep the part first, so that the keyboard goes to it, and then save the board. */
function saveHere(): void {
  emit('keep')
  save?.()
}

/**
 * No key of the sheet acts on the board, except undo, redo and Save when no field is open
 * (`Esc` is taken before it gets here).
 */
function onKeydown(ev: KeyboardEvent): void {
  const toBoard = (ev.ctrlKey || ev.metaKey) && ['z', 'y', 's'].includes(ev.key.toLowerCase())
  if (toBoard && !props.field) return
  ev.stopPropagation()
}

function onFocusOut(ev: FocusEvent): void {
  const next = ev.relatedTarget
  if (next instanceof Node && !sheet.value?.contains(next)) emit('leave')
}

const BUTTON =
  'shrink-0 rounded-sm border border-border px-2 py-0.5 text-caption text-text-2 transition-colors'
const LIVE = 'hover:bg-surface-2 hover:text-text'
</script>

<template>
  <div
    ref="sheet"
    data-testid="canvas-text-sheet"
    data-canvas-sheet
    data-canvas-chrome
    role="dialog"
    tabindex="-1"
    :aria-label="view.name || $t('diagramPane.text.button')"
    class="anim-fade-in absolute z-20 flex flex-col gap-2 rounded border border-border bg-surface p-3 text-caption text-text shadow-pop"
    :style="style"
    @keydown="onKeydown"
    @focusout="onFocusOut"
  >
    <div class="flex shrink-0 items-center gap-2">
      <span class="min-w-0 flex-1 truncate font-semibold">{{ view.name }}</span>
      <button
        type="button"
        data-testid="canvas-text-fold"
        :class="[BUTTON, LIVE]"
        :title="$t('diagramPane.text.fold')"
        :aria-label="$t('diagramPane.text.fold')"
        @click="emit('fold')"
      >
        {{ $t('diagramPane.text.foldShort') }}
      </button>
    </div>
    <div
      data-canvas-sheet-scroll
      class="-m-1 flex min-h-0 flex-1 flex-col gap-2 overflow-auto overscroll-contain p-1"
    >
      <div
        v-for="(entry, index) in view.entries"
        :key="keys[index]"
        data-testid="canvas-text-entry"
        class="shrink-0"
      >
        <p
          v-if="entry.part.by === 'agent'"
          data-testid="canvas-text-agent"
          class="text-[10px] uppercase tracking-wide text-text-4"
        >
          {{ $t('diagramPane.text.agent') }}
        </p>
        <CanvasTextField
          v-if="field && field.at === entry.at"
          :field="field"
          :label="$t('diagramPane.text.part', { n: index + 1 })"
          @type="(value: string) => emit('type', value)"
          @keep="emit('keep')"
          @save="saveHere"
        />
        <div
          v-else
          data-testid="canvas-text-part"
          :data-canvas-part="entry.at"
          role="group"
          tabindex="0"
          class="min-w-0 select-text rounded-sm [overflow-wrap:anywhere]"
          :aria-label="$t('diagramPane.text.part', { n: index + 1 })"
          :title="view.editable ? $t('diagramPane.text.partHint') : undefined"
          :aria-description="view.editable ? $t('diagramPane.text.partKey') : undefined"
          @dblclick="emit('edit', entry.at)"
          @keydown.enter.self.prevent="emit('edit', entry.at)"
        >
          <MarkdownRenderer
            class="canvas-sheet-prose"
            images-as-text
            line-breaks
            :source="entry.part.body"
          />
        </div>
      </div>
      <CanvasTextField
        v-if="field && field.at === null"
        :field="field"
        :label="$t('diagramPane.text.part', { n: view.entries.length + 1 })"
        @type="(value: string) => emit('type', value)"
        @keep="emit('keep')"
        @save="saveHere"
      />
      <button
        ref="writeEl"
        type="button"
        data-testid="canvas-text-write"
        class="self-start"
        :class="[BUTTON, view.full ? 'cursor-default text-text-disabled' : LIVE]"
        :aria-disabled="view.full || undefined"
        :title="view.full ? $t('diagramPane.text.full') : $t('diagramPane.text.writeBelow')"
        @click="view.full || emit('write')"
      >
        {{ $t('diagramPane.text.writeBelow') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* The parts are read in the size of the panel, not in a document's. */
.canvas-sheet-prose.md-prose,
.canvas-sheet-prose.md-prose :deep(:is(h1, h2, h3, h4, h5, h6, code, pre, th, td)) {
  font-size: var(--text-caption);
}
</style>
