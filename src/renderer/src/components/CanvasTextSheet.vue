<script setup lang="ts">
/**
 * The sheet of a box's text, over the board (design.md §6 "Diagram pane → The text sheet").
 * What it shows and what is being written are `useCanvasSheet`'s; where it stands is
 * `canvas-sheet-place.ts`'s.
 *
 * A part's text was written by a session or a person and is not trusted: it is drawn by
 * `MarkdownRenderer` with images as their alternative text, so that nothing is fetched.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import MarkdownRenderer from './MarkdownRenderer.vue'
import { placeSheet, sheetSize } from './canvas/canvas-sheet-place'
import type { SheetField, SheetView } from '../composables/useCanvasSheet'

/** The field grows with its text up to this. */
const FIELD_TALLEST = 300
/** From here on the field says how many characters are left. */
const SAY_LEFT = 200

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

const left = computed(() => (props.field ? props.field.max - props.field.value.length : SAY_LEFT))

// ── The field ─────────────────────────────────────────────────────────────
const fieldEl = ref<HTMLTextAreaElement[] | HTMLTextAreaElement | null>(null)
const theField = (): HTMLTextAreaElement | null =>
  (Array.isArray(fieldEl.value) ? fieldEl.value[0] : fieldEl.value) ?? null

function fit(el: HTMLTextAreaElement): void {
  el.style.height = 'auto'
  el.style.height = `${Math.min(FIELD_TALLEST, el.scrollHeight + 2)}px`
}

watch(
  () => (props.field ? (props.field.at ?? 'new') : null),
  async (at) => {
    if (at === null) return
    await nextTick()
    const el = theField()
    if (!el) return
    fit(el)
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  },
  { immediate: true }
)

function onInput(ev: Event): void {
  const el = ev.target as HTMLTextAreaElement
  fit(el)
  emit('type', el.value)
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
const FIELD =
  'w-full resize-none overflow-y-auto rounded-sm border border-border bg-bg px-2 py-1 font-mono text-caption text-text'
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
      class="-m-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-contain p-1"
    >
      <div
        v-for="(entry, index) in view.entries"
        :key="entry.at"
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
        <textarea
          v-if="field && field.at === entry.at"
          ref="fieldEl"
          data-testid="canvas-text-field"
          rows="1"
          :class="FIELD"
          :value="field.value"
          :maxlength="field.max"
          :aria-label="$t('diagramPane.text.part', { n: index + 1 })"
          @input="onInput"
          @keydown.ctrl.enter.prevent="emit('keep')"
          @keydown.meta.enter.prevent="emit('keep')"
        />
        <div
          v-else
          data-testid="canvas-text-part"
          :data-canvas-part="entry.at"
          role="group"
          tabindex="0"
          class="min-w-0 rounded-sm [overflow-wrap:anywhere]"
          :aria-label="$t('diagramPane.text.part', { n: index + 1 })"
          @dblclick="emit('edit', entry.at)"
          @keydown.enter.self.prevent="emit('edit', entry.at)"
        >
          <MarkdownRenderer class="canvas-sheet-prose" images-as-text :source="entry.part.body" />
        </div>
      </div>
      <textarea
        v-if="field && field.at === null"
        ref="fieldEl"
        data-testid="canvas-text-field"
        rows="1"
        class="shrink-0"
        :class="FIELD"
        :value="field.value"
        :maxlength="field.max"
        :aria-label="$t('diagramPane.text.part', { n: view.entries.length + 1 })"
        @input="onInput"
        @keydown.ctrl.enter.prevent="emit('keep')"
        @keydown.meta.enter.prevent="emit('keep')"
      />
      <p v-if="left < 200" data-testid="canvas-text-left" class="shrink-0 text-text-3">
        {{ $t('diagramPane.text.left', left) }}
      </p>
      <button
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
