<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Columns2, EyeOff, GitBranch, Home } from '@lucide/vue'
import { useHoverPreview } from '../composables/useHoverPreview'
import { checkoutLabel, railState, type RailState, type TreeFolder } from '../lib/sidebar-tree'
import { useSessionsStore, type Folder } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useSettingsStore } from '../stores/settings'
import { useTabsStore } from '../stores/tabs'
import { densityMetrics } from './sidebar-density'
import RepoGroupHeader from './RepoGroupHeader.vue'
import SidebarFolder from './SidebarFolder.vue'
import SidebarShelvedSection from './SidebarShelvedSection.vue'
import SidebarValueSlot from './SidebarValueSlot.vue'

/**
 * One folder of the sidebar tree (design.md §6 "Sidebar tree"): its header, the
 * checkout rows with their sessions, the idle-worktrees row and the Shelved
 * section, in that order.
 */
const props = defineProps<{ tree: TreeFolder }>()

const { t } = useI18n()
const sessions = useSessionsStore()
const settings = useSettingsStore()
const ui = useUiStore()
const tabs = useTabsStore()
const hoverPreview = useHoverPreview()

// Tabs shell S-9 (R-8): each checkout row shows how many tabs its folder has open, also before the folder is opened,
// so the layout of every listed checkout is read once. A folder with no git has no checkout row: its header shows the
// count, so its own layout is read. Reading changes nothing; a read that fails leaves the count at zero, which shows
// nothing.
watch(
  () => (props.tree.git ? props.tree.checkouts : [props.tree.primary]).map((f) => f.path),
  (paths) => {
    for (const path of paths) {
      try {
        tabs.load(path).catch(() => {})
      } catch {
        // No layout reader (a test, a preload without it): no count.
      }
    }
  },
  { immediate: true }
)
// An idle worktree's row shows its count too, so its layout is read once its row is drawn: a closed idle list reads
// nothing (`tabs.load` reads a folder once).
watch(
  () => (sessions.isIdleWorktreesOpen(props.tree.key) ? props.tree.idle.map((f) => f.path) : []),
  (paths) => {
    for (const path of paths) {
      try {
        tabs.load(path).catch(() => {})
      } catch {
        // No layout reader: no count.
      }
    }
  },
  { immediate: true }
)

const metrics = computed(() =>
  densityMetrics(sessions.sidebarDensity, settings.sidebarDeeperIndent)
)
const idleOpen = computed(() => sessions.isIdleWorktreesOpen(props.tree.key))
const listed = computed(() =>
  props.tree.checkouts.map((folder) => {
    const count = sessions.sidebarSessionRows(folder).rows.length
    return {
      folder,
      hasRows: count > 0 || sessions.terminalsForFolder(folder).length > 0,
      folded: sessions.isCheckoutFolded(folder.path),
      count,
      tabCount: tabs.tabCountOf(folder.path),
      rail: railState(sessions.folderRingLevel(folder.path))
    }
  })
)

const railLabel: Record<RailState, string> = {
  working: 'sidebar.tree.railWorking',
  failed: 'sidebar.tree.railFailed',
  'needs-input': 'sidebar.tree.railNeedsInput'
}

/**
 * The name of a checkout row that shows a rail. The label replaces the row's
 * content, so it repeats the session count a folded row shows.
 */
function checkoutName(folder: Folder, rail: RailState, count: number | undefined): string {
  const label = t(railLabel[rail], { branch: checkoutLabel(folder) })
  return count ? t('sidebar.tree.railCount', { label, count }, count) : label
}

function isHidden(path: string): boolean {
  return sessions.manuallyHiddenPaths.has(path)
}

function focused(kind: 'group' | 'folder', id: string): 'true' | undefined {
  const cursor = sessions.keyboardCursor
  return cursor?.kind === kind && cursor.id === id ? 'true' : undefined
}

function openMenu(event: MouseEvent, path: string): void {
  ui.openFolderMenu({ projectPath: path, x: event.clientX, y: event.clientY })
}

function preview(event: MouseEvent, path: string): void {
  hoverPreview.enterFolder(path, (event.currentTarget as HTMLElement).getBoundingClientRect())
}
</script>

<template>
  <section :data-tree-folder="tree.key" :data-tree-paths="tree.paths.join('|')">
    <RepoGroupHeader :tree="tree" />

    <div data-folder-content :data-open="tree.open" class="sidebar-disclosure" :inert="!tree.open">
      <div class="sidebar-disclosure-content">
        <div class="pt-0.5 pb-2">
          <SidebarFolder v-if="!tree.git" :folder="tree.primary" />
          <!-- The group rail (design.md "Group rail") is painted on this box: the
               checkout row and its sessions. -->
          <div
            v-for="{ folder, hasRows, folded, count, tabCount, rail } in listed"
            :key="folder.path"
            :data-folder-path="folder.path"
            data-checkout-group
            data-dsqa-part="checkout-group"
            :data-group-rail="rail"
          >
            <button
              type="button"
              data-checkout-row
              data-row-bar="checkout"
              data-dsqa-part="checkout-row"
              :data-checkout-path="folder.path"
              :data-sidebar-row="`folder:${folder.path}`"
              :data-focused="focused('folder', folder.path)"
              :aria-expanded="hasRows ? !folded : undefined"
              :aria-label="rail && checkoutName(folder, rail, folded && count ? count : undefined)"
              class="sidebar-row relative group flex w-full items-center gap-2 pr-3 text-left text-text-4"
              :class="[hasRows && 'cursor-pointer', isHidden(folder.path) && 'opacity-50']"
              :style="{
                height: `${metrics.checkoutRowHeight}px`,
                paddingLeft: `${metrics.checkoutIndent}px`
              }"
              @click="hasRows && sessions.toggleCheckoutFold(folder.path)"
              @contextmenu.prevent="openMenu($event, folder.path)"
              @mouseenter="preview($event, folder.path)"
              @mouseleave="hoverPreview.leave()"
            >
              <component
                :is="isHidden(folder.path) ? EyeOff : folder.isMainWorktree ? Home : GitBranch"
                :size="13"
                :stroke-width="1.6"
                class="shrink-0"
                aria-hidden="true"
              />
              <span class="min-w-0 flex-1 truncate font-mono text-[11.5px] leading-[14px]">{{
                checkoutLabel(folder)
              }}</span>
              <!-- Tabs shell S-9: the folder's open tabs, nothing at zero. Between the label and the value slot, so
                   only the label's room changes; the row's height is fixed. -->
              <span
                v-if="tabCount > 0"
                data-tab-count
                data-dsqa-part="tab-count"
                class="flex flex-none items-center gap-0.75 text-eyebrow leading-none text-text-4 tabular-nums"
                :title="$t('sidebar.tree.tabCount', tabCount, { named: { n: tabCount } })"
              >
                <Columns2 :size="11" :stroke-width="1.6" class="shrink-0" aria-hidden="true" />{{
                  tabCount
                }}</span
              >
              <SidebarValueSlot
                :count="folded && count ? count : undefined"
                :open="hasRows ? !folded : undefined"
              />
            </button>
            <div v-if="hasRows" class="sidebar-disclosure" :data-open="!folded" :inert="folded">
              <div class="sidebar-disclosure-content">
                <SidebarFolder :folder="folder" />
              </div>
            </div>
          </div>
          <template v-if="tree.idle.length">
            <button
              type="button"
              data-idle-row
              data-row-bar="checkout"
              data-dsqa-part="idle-row"
              :data-sidebar-row="`group:idle:${tree.key}`"
              :data-focused="focused('group', `idle:${tree.key}`)"
              :aria-expanded="idleOpen"
              class="sidebar-row relative group flex w-full cursor-pointer items-center gap-2 pr-3 text-left text-text-4 opacity-85"
              :style="{
                height: `${metrics.checkoutRowHeight}px`,
                paddingLeft: `${metrics.checkoutIndent}px`
              }"
              @click="sessions.toggleIdleWorktrees(tree.key)"
            >
              <GitBranch :size="13" :stroke-width="1.6" class="shrink-0" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate text-[11.5px] leading-[14px]">{{
                $t('sidebar.tree.idleWorktrees', tree.idle.length)
              }}</span>
              <SidebarValueSlot :open="idleOpen" />
            </button>
            <template v-if="idleOpen">
              <div
                v-for="(folder, index) in tree.idle"
                :key="folder.path"
                :data-folder-path="folder.path"
              >
                <button
                  type="button"
                  data-idle-worktree
                  data-row-bar="checkout"
                  :data-sidebar-row="`folder:${folder.path}`"
                  :data-focused="focused('folder', folder.path)"
                  :data-guide-last="index === tree.idle.length - 1 || undefined"
                  class="sidebar-row group relative flex w-full cursor-pointer items-center gap-2 pr-3 text-left text-text-4"
                  :class="isHidden(folder.path) && 'opacity-50'"
                  :style="{
                    height: `${metrics.checkoutRowHeight}px`,
                    paddingLeft: `${metrics.checkoutIndent}px`
                  }"
                  @click="sessions.selectFolder(folder.path)"
                  @contextmenu.prevent="openMenu($event, folder.path)"
                  @mouseenter="preview($event, folder.path)"
                  @mouseleave="hoverPreview.leave()"
                >
                  <span class="w-[13px] shrink-0" aria-hidden="true" />
                  <span class="min-w-0 flex-1 truncate font-mono text-[11.5px] leading-[14px]">{{
                    checkoutLabel(folder)
                  }}</span>
                  <!-- Tabs shell S-9: the same count as a checkout row, in the same place. -->
                  <span
                    v-if="tabs.tabCountOf(folder.path) > 0"
                    data-tab-count
                    data-dsqa-part="tab-count"
                    class="flex flex-none items-center gap-0.75 text-eyebrow leading-none text-text-4 tabular-nums"
                    :title="
                      $t('sidebar.tree.tabCount', tabs.tabCountOf(folder.path), {
                        named: { n: tabs.tabCountOf(folder.path) }
                      })
                    "
                  >
                    <Columns2
                      :size="11"
                      :stroke-width="1.6"
                      class="shrink-0"
                      aria-hidden="true"
                    />{{ tabs.tabCountOf(folder.path) }}</span
                  >
                  <SidebarValueSlot />
                </button>
              </div>
            </template>
          </template>
          <SidebarShelvedSection v-if="tree.group?.shelved?.length" :group="tree.group" />
        </div>
      </div>
    </div>
  </section>
</template>
