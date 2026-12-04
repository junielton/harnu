<script setup lang="ts">
/**
 * One pane inside a `[data-tab-pane]` wrapper, the way `TabPaneLayer.vue` renders a pane tab: `shown`
 * false is a tab its group does not show (`v-show`, so `display: none`).
 */
import HelperPane from '@renderer/components/HelperPane.vue'
import type { AnyHelperPane } from '@renderer/stores/helpers'

defineProps<{ pane: AnyHelperPane; worktreePath: string; shown: boolean }>()
</script>

<template>
  <div data-tab-pane v-show="shown">
    <HelperPane :pane="pane" :worktree-path="worktreePath" />
  </div>
</template>
