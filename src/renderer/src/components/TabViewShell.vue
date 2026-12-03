<script setup lang="ts">
/**
 * A folder view drawn as a tab (tabs shell S-8, design.md §6 "Views as tabs"): the Roadmap board, the PR stack or a
 * Review. The view's own controls row (its icon and actions, teleported from the view as they were into the takeover
 * header) over the view. No title and no close: the tab carries both. The shell is the view's focus region, so F6,
 * a tab clicked and `pane.close` reach it like a side pane, and the view's own shortcuts act only while the keyboard
 * is inside it.
 */
import { provide, ref, useId } from 'vue'
import { useFocusRegion } from '../composables/useTerminalFocus'
import { closeTabOf } from '../lib/tab-sync'
import { VIEW_HEADER, VIEW_SCOPE, type ViewTabKind } from '../lib/view-tab-layout'

const props = defineProps<{
  kind: ViewTabKind
  folder: string
  tabId: string
}>()

// Two views can be on screen together (one per group): each gets its own landing zones.
const uid = `${props.kind}-${useId()}`
const iconId = `view-header-icon-${uid}`
const actionsId = `view-header-actions-${uid}`

const rootEl = ref<HTMLElement | null>(null)

provide(VIEW_HEADER, { icon: `#${iconId}`, actions: `#${actionsId}` })
provide(VIEW_SCOPE, { el: rootEl })

useFocusRegion(props.tabId, rootEl, {
  focus: () => {
    const el = rootEl.value
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
  },
  close: () => closeTabOf(props.folder, props.tabId)
})
</script>

<template>
  <div
    ref="rootEl"
    class="flex h-full w-full min-h-0 min-w-0 flex-col bg-bg outline-none"
    tabindex="-1"
    :data-focus-region="tabId"
    :data-view-tab="kind"
  >
    <header
      class="flex min-h-10 shrink-0 flex-wrap content-center items-center gap-x-2 gap-y-1 border-b border-border bg-surface px-3 py-[2px] text-text-2"
      data-view-tab-header
    >
      <span :id="iconId" class="contents" />
      <span :id="actionsId" class="contents" />
    </header>
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <slot />
    </div>
  </div>
</template>
