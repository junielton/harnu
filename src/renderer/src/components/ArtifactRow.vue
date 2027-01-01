<script lang="ts">
import type { Component } from 'vue'
import { FileText, Globe, Image, ListChecks, Shapes } from '@lucide/vue'
import type { ArtifactKind } from '../../../shared/artifacts'

/**
 * The icon of each artifact kind: the row's and the preview's. It lives in a component, not in the list's logic:
 * the stores load that lazily, and must not pull the icons in with it.
 */
export const KIND_ICONS: Record<ArtifactKind, Component> = {
  doc: FileText,
  page: Globe,
  canvas: Shapes,
  walk: ListChecks,
  image: Image
}
</script>

<script setup lang="ts">
/**
 * One artifact in the Artifacts index (design.md §6 "Artifacts index"): the open button, the cell that says its
 * worktree is gone, and a slot where the age gives its place to the row menu's button. Every cell keeps its size,
 * so nothing moves between states.
 */
import { computed } from 'vue'
import { Archive, EllipsisVertical } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { IndexRow } from '../lib/artifacts-view'

const props = defineProps<{
  row: IndexRow
  /** The id of the open button: what the search field points at. */
  rowId: string
  /** The session's name, said on the row when the header does not say it. */
  who: string | null
  /** `who` is one of the app's own labels: shown whole, and the name gives way. */
  whoFixed: boolean
  /** Whose it is, for the accessible name. */
  from: string
  age: string | null
  highlighted: boolean
  menuOpen: boolean
}>()
const emit = defineEmits<{
  open: []
  highlight: []
  /** Ask for the row menu, at the pointer or under `button`. */
  menu: [button: HTMLElement, point: { x: number; y: number } | null]
}>()

const { t } = useI18n()

const shown = computed(() => !!(props.row.tab || props.row.shownIn))
const state = computed(() =>
  t(
    `artifactsIndex.state.${
      props.row.dot === 'new' ? (shown.value ? 'newOpen' : 'new') : shown.value ? 'open' : 'closed'
    }`
  )
)
const tip = computed(() =>
  t(`artifactsIndex.${shown.value ? 'showTab' : 'reopen'}`, { name: props.row.name })
)
const label = computed(() =>
  [tip.value, t('artifactsIndex.from', { name: props.from }), props.age, state.value]
    .filter(Boolean)
    .join(', ')
)

function onContext(e: MouseEvent): void {
  if (!props.row.menu) return
  e.preventDefault()
  const button = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-row-more]')!
  // A menu key reports no pointer: the menu then stands under the button.
  emit('menu', button, e.button === 2 ? { x: e.clientX, y: e.clientY } : null)
}
</script>

<template>
  <div
    class="group/row flex h-7 scroll-mt-6 items-center gap-1 rounded-sm pr-1"
    :class="highlighted || menuOpen ? 'bg-surface' : ''"
    data-artifact-row
    :data-key="row.key"
    @mouseenter="emit('highlight')"
    @focusin="emit('highlight')"
    @contextmenu="onContext"
  >
    <button
      :id="rowId"
      type="button"
      class="relative flex h-7 min-w-0 flex-1 items-center gap-2 rounded-sm pl-3 text-left focus-visible:-outline-offset-2!"
      :title="tip"
      :aria-label="label"
      data-row-open
      @click="emit('open')"
    >
      <span
        class="absolute top-[11px] left-[3px] h-1.5 w-1.5 rounded-full"
        :class="
          row.dot === 'new' ? 'bg-artifact-new' : row.dot === 'open' ? 'bg-artifact-open' : ''
        "
        :title="row.dot ? state : undefined"
        aria-hidden="true"
        data-dot
        :data-state="row.dot ?? 'none'"
      />
      <span class="grid h-4 w-4 shrink-0 place-items-center text-text-2">
        <component :is="KIND_ICONS[row.kind]" :size="12" :stroke-width="1.7" aria-hidden="true" />
      </span>
      <span
        class="min-w-0 truncate text-xs/[18px] text-text"
        :class="!who || whoFixed ? 'flex-1' : 'max-w-[calc(100%-80px)] shrink-0'"
        data-row-name
        >{{ row.name }}</span
      >
      <span
        v-if="who"
        class="ml-auto text-[11px]/4 text-text-2"
        :class="whoFixed ? 'shrink-0 whitespace-nowrap' : 'max-w-24 min-w-12 shrink truncate'"
        data-row-who
        >{{ who }}</span
      >
    </button>
    <span class="grid h-4 w-4 shrink-0 place-items-center text-text-2">
      <span
        v-if="row.removed"
        role="img"
        class="grid h-4 w-4 place-items-center"
        :title="$t('artifactsIndex.keptCopy')"
        :aria-label="$t('artifactsIndex.keptCopy')"
        data-row-kept
      >
        <Archive :size="12" :stroke-width="1.6" aria-hidden="true" />
      </span>
    </span>
    <span class="relative h-4 w-9 shrink-0" data-row-slot>
      <span
        class="absolute inset-0 text-right text-[11px]/4 whitespace-nowrap text-text-2 tabular-nums"
        :class="
          row.menu
            ? [
                'group-focus-within/row:opacity-0 group-hover/row:opacity-0',
                highlighted || menuOpen ? 'opacity-0' : ''
              ]
            : ''
        "
        data-row-age
        >{{ age }}</span
      >
      <span
        v-if="row.menu"
        class="absolute inset-0 flex justify-end group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100"
        :class="highlighted || menuOpen ? '' : 'pointer-events-none opacity-0'"
      >
        <button
          type="button"
          class="grid h-4 w-4 place-items-center rounded-xs text-text-2 hover:bg-surface-2 hover:text-text"
          :class="menuOpen ? 'bg-surface-2 text-text' : ''"
          :title="$t('artifactsIndex.more')"
          :aria-label="$t('artifactsIndex.more')"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          :aria-describedby="rowId"
          data-row-more
          @click="emit('menu', $event.currentTarget as HTMLElement, null)"
        >
          <EllipsisVertical :size="12" :stroke-width="1.8" aria-hidden="true" />
        </button>
      </span>
    </span>
  </div>
</template>
