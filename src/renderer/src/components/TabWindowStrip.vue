<script setup lang="ts">
/**
 * The window strip (tabs shell S-10, AC-38, design.md §6 "Tab strip" → "No strip on screen"). With the Topbar gone the
 * top tab strips carry the window's duties; when no strip is on screen (no folder, the Folder View, a full-area view,
 * the first start) this 30px strip keeps the window usable: the button that shows a hidden sidebar, and on macOS the
 * room for the window buttons and a drag area. Linux and Windows keep the system title bar, so there it only shows
 * while the sidebar is hidden (`App.vue` decides).
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { PanelLeftOpen } from 'lucide-vue-next'
import { useLayoutStore } from '../stores/layout'
import { useKeybindingsStore } from '../stores/keybindings'
import { isMac, macWindowControlsInset } from '../lib/platform'

const { t } = useI18n()
const layout = useLayoutStore()
const keybindings = useKeybindingsStore()

const hidden = computed(() => layout.sidebarCollapsed)
const room = computed(() => (hidden.value ? macWindowControlsInset : 0))
const title = computed(() => keybindings.withChord(t('sidebar.show'), 'view.toggleSidebar'))
</script>

<template>
  <div
    class="flex h-[30px] shrink-0 items-center border-b border-border bg-sidebar"
    data-dsqa-part="window-strip"
  >
    <span
      v-if="room > 0"
      class="app-drag shrink-0 self-stretch"
      :style="{ width: `${room}px` }"
      aria-hidden="true"
      data-strip-window-room
    />
    <button
      v-if="hidden"
      type="button"
      class="mx-1 grid size-[22px] shrink-0 place-items-center rounded-sm text-text-3 hover:bg-surface-2 hover:text-text"
      :title="title"
      :aria-label="$t('sidebar.show')"
      data-strip-show-sidebar
      @click="layout.toggleSidebar()"
    >
      <PanelLeftOpen :size="13" :stroke-width="1.75" />
    </button>
    <span
      class="min-w-0 flex-1 self-stretch"
      :class="isMac ? 'app-drag' : ''"
      aria-hidden="true"
      data-strip-drag
    />
  </div>
</template>
