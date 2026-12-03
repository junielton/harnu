<script setup lang="ts">
/**
 * Where a dragged tab will land (tabs shell S-11, design.md §6 "Tab drag"): a line between two tabs of a strip, or
 * the part of a group's body the tab will take (one half for an edge, all of it for the centre). Drawn above
 * everything, browser pages included (they are still pictures while a tab drags), and never in the pointer's way.
 * Mounted once per tab layout; the layout going away or being covered (a takeover, the Folder View) ends a drag in its
 * folder.
 */
import { computed, onBeforeUnmount, watch } from 'vue'
import { cancelTabDrag, tabDrag } from '../composables/useTabDrag'

const props = defineProps<{ folder: string; covered?: boolean }>()

const target = computed(() =>
  tabDrag.value && tabDrag.value.folder === props.folder ? tabDrag.value.target : null
)

const style = computed<Record<string, string> | null>(() => {
  const t = target.value
  if (!t) return null
  if (t.kind === 'strip') {
    return {
      left: `${t.line.x - 1}px`,
      top: `${t.line.top}px`,
      width: '2px',
      height: `${t.line.bottom - t.line.top}px`
    }
  }
  const a = t.area
  return {
    left: `${a.left}px`,
    top: `${a.top}px`,
    width: `${a.right - a.left}px`,
    height: `${a.bottom - a.top}px`
  }
})

watch(
  () => props.covered,
  (covered) => {
    if (covered) cancelTabDrag(props.folder)
  }
)
onBeforeUnmount(() => cancelTabDrag(props.folder))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="target && style"
      class="pointer-events-none fixed z-[60]"
      :class="
        target.kind === 'strip'
          ? 'bg-accent'
          : 'rounded-sm border border-accent-line bg-accent-soft'
      "
      :style="style"
      aria-hidden="true"
      data-tab-drop
      :data-kind="target.kind"
      :data-edge="target.kind === 'edge' ? target.edge : undefined"
      :data-group="target.groupId"
    />
  </Teleport>
</template>

<style>
/* While a tab drags, the pointer says so everywhere it goes (design.md §6 "Tab drag"). */
html.tab-dragging,
html.tab-dragging * {
  cursor: grabbing !important;
}
</style>
