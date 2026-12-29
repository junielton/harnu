<script setup lang="ts">
/**
 * The right sidebar's shell (design.md §6 "Right sidebar"): one island docked on the right edge of the window, at the
 * width the layout store holds. It draws nothing of its own; what goes in it is the slot. `App.vue` owns when it is
 * shown, and its divider.
 */
import { useLayoutStore } from '../stores/layout'

const layout = useLayoutStore()
</script>

<template>
  <aside
    data-column="right-sidebar"
    data-island="right-sidebar"
    class="flex min-h-0 shrink-0 flex-col overflow-hidden bg-sidebar"
    :style="{ width: layout.rightSidebarWidth + 'px' }"
    :aria-label="$t('rightSidebar.label')"
  >
    <slot />
  </aside>
</template>
