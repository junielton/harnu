<script setup lang="ts">
/**
 * The tab layout of the folder on screen (tabs shell S-5, design.md §6 "Tab groups", ADR 0027): a split tree whose
 * leaves are tab groups. Rendered recursively: the root call passes only the folder, each split renders its two sides
 * with a divider between them. A divider drags (never under 280px by 160px for any group) and resets with a double
 * click. A maximized group is drawn over the whole area while the others stay mounted under it, covered, so their
 * sessions stay on screen and keep their size. Each group is an island and the divider
 * is the `--float-gap` between two of them, counted as real space by every minimum and clamp.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useTabsStore } from '../stores/tabs'
import { resizeSplit, type LayoutNode } from '../lib/tab-layout'
import { clampDividerRatio, minSizeOf } from '../lib/tab-groups'
import { floatGapPx } from '../lib/float-gap'
import { giveKeyboardBack } from '../lib/code-editor/give-keyboard-back'
import TabGroup from './TabGroup.vue'
import TabPaneLayer from './TabPaneLayer.vue'
import TabDropOverlay from './TabDropOverlay.vue'

const props = defineProps<{
  folder: string
  /** The subtree to draw; left out, the whole layout. */
  node?: LayoutNode
  /** Something sits over the whole layout (a takeover, the Folder View). */
  covered?: boolean
}>()

const tabs = useTabsStore()
const divider = computed(() => floatGapPx())

const layout = computed(() => tabs.layoutOf(props.folder))
const isRoot = computed(() => props.node === undefined)
const current = computed<LayoutNode>(() => props.node ?? layout.value.root)
const maximizedId = computed(() => tabs.maximizedGroupOf(props.folder))

/**
 * Tabs shell S-7, AC-27: a layout that changes shape (an agent's last tab closed folds two groups back into one) draws
 * the groups that stay again in their new place, and an element moved in the page drops the keyboard: the keys the
 * operator types next would go nowhere. The element that held the keyboard inside the layout gets it back once the
 * layout is drawn again, unless something else took the keyboard meanwhile (a click, a key that moved it).
 */
const rootEl = ref<HTMLElement | null>(null)

function shapeOf(node: LayoutNode): string {
  return node.type === 'group'
    ? node.groupId
    : `${node.id}(${shapeOf(node.first)},${shapeOf(node.second)})`
}

/** Give `el` the keyboard back if it fell to the page body; a terminal re-attached late gets a few frames. */
function keepKeyboard(el: HTMLElement, framesLeft = 10): void {
  const now = document.activeElement
  if (now && now !== document.body) return
  if (el.isConnected) giveKeyboardBack(el)
  else if (framesLeft > 0) requestAnimationFrame(() => keepKeyboard(el, framesLeft - 1))
}

watch(
  () => (isRoot.value ? shapeOf(current.value) : ''),
  () => {
    const el = document.activeElement
    if (!(el instanceof HTMLElement) || !rootEl.value?.contains(el)) return
    void nextTick(() => keepKeyboard(el))
  },
  // Before the layout is drawn again: afterwards the element that held the keyboard no longer does.
  { flush: 'pre' }
)

/** While a divider is dragged its ratio is drawn here; the layout is written once, on release. */
const dragRatio = ref<number | null>(null)
const splitEl = ref<HTMLElement | null>(null)

const ratio = computed(() =>
  current.value.type === 'split' ? (dragRatio.value ?? current.value.ratio) : 1
)

/**
 * A side of a split never gets under the smallest box its own groups fit in, at any depth: an outer divider or a
 * smaller window shrinks a nested split's sides only down to their minimums, whatever its saved ratio. When even the
 * minimums do not fit, every group keeps its size and the layout scrolls.
 */
function sideStyle(share: number, node: LayoutNode): Record<string, string> {
  const min = minSizeOf(node, divider.value)
  return { flex: `${share} 1 0`, minWidth: `${min.width}px`, minHeight: `${min.height}px` }
}

function axisOf(node: LayoutNode): 'width' | 'height' {
  return node.type === 'split' && node.direction === 'column' ? 'height' : 'width'
}

/** The share the first side can take at `pos` px from the split's start, both sides kept at their minimum. */
function clampedAt(node: LayoutNode, raw: number, total: number): number {
  if (node.type !== 'split') return raw
  const axis = axisOf(node)
  return clampDividerRatio(
    raw,
    total,
    minSizeOf(node.first, divider.value)[axis],
    minSizeOf(node.second, divider.value)[axis]
  )
}

function onDividerDown(ev: MouseEvent): void {
  const node = current.value
  const el = splitEl.value
  if (node.type !== 'split' || !el || ev.button !== 0) return
  ev.preventDefault()
  const row = node.direction === 'row'
  const box = el.getBoundingClientRect()
  // The two sides share the space left after subtracting the gap.
  const bar = (ev.currentTarget as HTMLElement).getBoundingClientRect()
  const total = row ? box.width - bar.width : box.height - bar.height
  if (total <= 0) return
  const start = row ? box.left : box.top
  // Where in the hit area it was grabbed: kept, so the divider follows the pointer 1:1 from the first move.
  const grab = row ? ev.clientX - bar.left : ev.clientY - bar.top
  const move = (e: MouseEvent): void => {
    const pos = (row ? e.clientX : e.clientY) - grab - start
    dragRatio.value = clampedAt(node, pos / total, total)
  }
  const up = (): void => {
    document.removeEventListener('mousemove', move)
    document.removeEventListener('mouseup', up)
    const next = dragRatio.value
    dragRatio.value = null
    if (next !== null) tabs.update(props.folder, (l) => resizeSplit(l, node.id, next))
  }
  document.addEventListener('mousemove', move)
  document.addEventListener('mouseup', up)
}

/** Double click: back to half and half, or as near as both sides' minimum allows. */
function onDividerReset(ev: MouseEvent): void {
  const node = current.value
  const el = splitEl.value
  if (node.type !== 'split' || !el) return
  const box = el.getBoundingClientRect()
  const bar = (ev.currentTarget as HTMLElement).getBoundingClientRect()
  const total = node.direction === 'row' ? box.width - bar.width : box.height - bar.height
  tabs.update(props.folder, (l) => resizeSplit(l, node.id, clampedAt(node, 0.5, total)))
}
</script>

<template>
  <!-- A split never animates its sizes: a divider follows the pointer 1:1 (design.md §6 "Resizable divider"). -->
  <div
    v-if="isRoot"
    ref="rootEl"
    class="scrollable relative flex min-h-0 min-w-0 flex-1 overflow-auto"
    :class="{ 'invisible pointer-events-none': covered }"
    :inert="covered || undefined"
    data-tab-layout
    :data-folder="folder"
  >
    <TabLayout :folder="folder" :node="current" :covered="covered" />
    <TabPaneLayer :folder="folder" :covered="covered" />
    <TabDropOverlay :folder="folder" :covered="covered" />
  </div>
  <TabGroup
    v-else-if="current.type === 'group'"
    :key="current.groupId"
    :folder="folder"
    :group-id="current.groupId"
    :covered="!!covered || (maximizedId !== null && maximizedId !== current.groupId)"
    :maximized="maximizedId === current.groupId"
    :class="maximizedId === current.groupId ? 'tab-group-max' : undefined"
  />
  <div
    v-else
    ref="splitEl"
    class="flex h-full min-h-0 w-full min-w-0"
    :class="current.direction === 'row' ? 'flex-row' : 'flex-col'"
    :data-split-id="current.id"
  >
    <div
      class="flex min-h-0 min-w-0 overflow-hidden transition-none"
      :style="sideStyle(ratio, current.first)"
    >
      <TabLayout :folder="folder" :node="current.first" :covered="covered" />
    </div>
    <div
      class="relative shrink-0"
      :class="current.direction === 'row' ? 'cursor-col-resize' : 'cursor-row-resize'"
      role="separator"
      :aria-orientation="current.direction === 'row' ? 'vertical' : 'horizontal'"
      :aria-valuenow="Math.round(ratio * 100)"
      aria-valuemin="0"
      aria-valuemax="100"
      data-split-divider
      @mousedown="onDividerDown"
      @dblclick="onDividerReset"
    >
      <!-- The hit area spans the gap and the adjacent borders. The inset leaves outer dividers
           clear at T junctions. -->
      <div
        data-split-hit
        class="absolute z-10"
        :class="current.direction === 'row' ? 'inset-y-[3px]' : 'inset-x-[3px]'"
      />
      <div data-split-grip aria-hidden="true" />
    </div>
    <div
      class="flex min-h-0 min-w-0 overflow-hidden transition-none"
      :style="sideStyle(1 - ratio, current.second)"
    >
      <TabLayout :folder="folder" :node="current.second" :covered="covered" />
    </div>
  </div>
</template>

<style scoped>
/* A maximized group is drawn over the whole layout; the groups under it keep their place and size. */
.tab-group-max {
  position: absolute;
  inset: 0;
  z-index: 20;
}
</style>
