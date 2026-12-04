<script setup lang="ts">
/**
 * The window strip (tabs shell S-10, AC-38, G-3, design.md §6 "Tab strip" → "No strip on screen"). With the Topbar
 * gone the top tab strips carry the window's duties; when no tab strip is on screen this 30px strip, with no tabs,
 * keeps the window usable: the button that shows a hidden sidebar, and on macOS the room for the window buttons and a
 * drag area. Above the Folder View (a folder with nothing open, or its view held over its tabs) it also carries the
 * strips' `+` and dots, the same menus, acting on that folder: what they open goes to the folder's active group, and
 * its tabs come on screen. With no folder, or under a full-area view, it has only the window's duties. Linux and
 * Windows keep the system title bar, so there it shows without a folder only while the sidebar is hidden (`App.vue`
 * decides).
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Ellipsis, PanelLeftOpen, Plus } from 'lucide-vue-next'
import TabStripMenu from './TabStripMenu.vue'
import { useLayoutStore } from '../stores/layout'
import { useKeybindingsStore } from '../stores/keybindings'
import { useTabsStore } from '../stores/tabs'
import { useStripMenus } from '../composables/useStripMenus'
import { STRIP_MENU_ICONS } from '../lib/strip-menu-icons'
import type { StripMenuItemId } from '../lib/strip-menus'
import { isMac, macWindowControlsInset } from '../lib/platform'

const props = defineProps<{
  /** The folder on screen with no tab strip (its Folder View): the strip's `+` and dots act on it. */
  folder?: string
}>()

const { t } = useI18n()
const layout = useLayoutStore()
const keybindings = useKeybindingsStore()
const tabs = useTabsStore()
const stripMenus = useStripMenus()

const hidden = computed(() => layout.sidebarCollapsed)
const room = computed(() => (hidden.value ? macWindowControlsInset : 0))
const title = computed(() => keybindings.withChord(t('sidebar.show'), 'view.toggleSidebar'))

/**
 * A row of `+` or the dots, run on the folder's active group like a strip's. Anything but New session (a dialog the
 * operator may cancel) also ends a hold on the Folder View, so the tab it opens comes on screen.
 */
function onMenuSelect(id: StripMenuItemId, shift: boolean): void {
  const folder = props.folder
  if (!folder) return
  if (id !== 'new-session') tabs.releaseFolderView(folder)
  stripMenus.run(folder, tabs.layoutOf(folder).activeGroupId, id, { shift })
}
</script>

<template>
  <div
    class="flex h-[30px] shrink-0 items-center gap-0.5 border-b border-border bg-sidebar text-[12px]"
    :class="folder ? 'pr-1' : ''"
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
    <span v-if="folder" class="ml-1 flex shrink-0">
      <TabStripMenu
        kind="new"
        :label="$t('tabs.newMenu.label')"
        :icon="Plus"
        :icons="STRIP_MENU_ICONS"
        @select="onMenuSelect"
      />
    </span>
    <span
      class="min-w-0 flex-1 self-stretch"
      :class="isMac ? 'app-drag' : ''"
      aria-hidden="true"
      data-strip-drag
    />
    <TabStripMenu
      v-if="folder"
      kind="views"
      :label="$t('tabs.viewsMenu.label')"
      :icon="Ellipsis"
      :icons="STRIP_MENU_ICONS"
      :folder="folder"
      @select="onMenuSelect"
    />
  </div>
</template>
