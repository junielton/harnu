<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createReusableTemplate } from '@vueuse/core'
import { ChevronRight, Columns2, EyeOff, GitBranch, Home } from '@lucide/vue'
import type { RowReorder } from '../composables/useRowReorder'
import { useHoverPreview } from '../composables/useHoverPreview'
import { checkoutLabel, railState, type RailState, type TreeFolder } from '../lib/sidebar-tree'
import { splitWorktreeGroup, worktreeGroupCursorId } from '../lib/worktree-group'
import { useSessionsStore, type Folder } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useSettingsStore } from '../stores/settings'
import { useTabsStore } from '../stores/tabs'
import { densityMetrics } from './sidebar-density'
import RepoGroupHeader from './RepoGroupHeader.vue'
import SidebarFolder from './SidebarFolder.vue'
import SidebarShelvedSection from './SidebarShelvedSection.vue'
import SidebarValueSlot from './SidebarValueSlot.vue'
import SidebarTrayCell from './SidebarTrayCell.vue'
import TagChip from './TagChip.vue'
import { useColourTagsStore } from '../stores/colour-tags'

/**
 * One folder of the sidebar tree (design.md §6 "Sidebar tree"): its header, the
 * checkout rows with their sessions, the idle-worktrees row and the Shelved
 * section, in that order. With Settings → Sidebar → Group worktrees under main
 * on, everything after `main` folds under one Worktrees row (design.md §6
 * "Worktrees group").
 */
const props = defineProps<{ tree: TreeFolder; reorder?: RowReorder }>()

const { t } = useI18n()
const sessions = useSessionsStore()
const settings = useSettingsStore()
const ui = useUiStore()
const tabs = useTabsStore()
const tags = useColourTagsStore()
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
const metrics = computed(() =>
  densityMetrics(sessions.sidebarDensity, settings.sidebarDeeperIndent)
)
const idleOpen = computed(() => sessions.isIdleWorktreesOpen(props.tree.key))
// The Worktrees group (Settings → Sidebar): null while the switch is off or the repo has nothing besides main.
const split = computed(() =>
  settings.sidebarGroupWorktrees ? splitWorktreeGroup(props.tree) : null
)
const groupOpen = computed(() => sessions.isWorktreeGroupOpen(props.tree.key))
// The idle rows are drawn once the idle list is open and, in a group, the group is open too.
const idleShown = computed(() => idleOpen.value && (!split.value || groupOpen.value))
const groupRail = computed(() =>
  split.value && settings.sidebarWorktreeRail ? sessions.worktreeGroupRail(props.tree) : undefined
)
// An idle worktree's row shows its count too, so its layout is read once its row is drawn: a closed idle list reads
// nothing (`tabs.load` reads a folder once).
watch(
  () => (idleShown.value ? props.tree.idle.map((f) => f.path) : []),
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

const listed = computed(() =>
  props.tree.checkouts.map((folder) => {
    const count = sessions.sidebarSessionRows(folder).rows.length
    return {
      folder,
      hasRows:
        count > 0 ||
        sessions.sidebarSessionRows(folder).workerCount > 0 ||
        sessions.terminalsForFolder(folder).length > 0,
      folded: sessions.isCheckoutFolded(folder.path),
      count,
      tabCount: tabs.tabCountOf(folder.path),
      rail: railState(sessions.folderRingLevel(folder.path))
    }
  })
)

const listedMain = computed(() =>
  listed.value.filter(({ folder }) => !split.value || split.value.main.includes(folder))
)
const listedRest = computed(() =>
  listed.value.filter(({ folder }) => split.value?.rest.includes(folder))
)

const [DefineCheckout, ReuseCheckout] = createReusableTemplate<{
  item: (typeof listed.value)[number]
}>()
// The idle-worktrees row and the Shelved section: the tail of the folder, or of the Worktrees group.
const [DefineTail, ReuseTail] = createReusableTemplate()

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
  ui.openFolderMenu({
    projectPath: path,
    tagKind: 'checkout',
    x: event.clientX,
    y: event.clientY
  })
}

function preview(event: MouseEvent, path: string): void {
  hoverPreview.enterFolder(path, (event.currentTarget as HTMLElement).getBoundingClientRect())
}
</script>

<template>
  <!-- One checkout: its row and its sessions. A folder draws it at the top level, or inside the Worktrees group. -->
  <DefineCheckout v-slot="{ item }">
    <!-- The group rail (design.md "Group rail") is painted on this box: the
         checkout row and its sessions. -->
    <div
      :data-folder-path="item.folder.path"
      data-checkout-group
      data-dsqa-part="checkout-group"
      :data-group-rail="item.rail"
    >
      <button
        type="button"
        data-checkout-row
        data-row-bar="checkout"
        data-dsqa-part="checkout-row"
        :data-checkout-path="item.folder.path"
        :data-sidebar-row="`folder:${item.folder.path}`"
        :data-focused="focused('folder', item.folder.path)"
        :aria-expanded="item.hasRows ? !item.folded : undefined"
        :aria-label="
          item.rail &&
          checkoutName(item.folder, item.rail, item.folded && item.count ? item.count : undefined)
        "
        class="sidebar-row relative group flex w-full items-center gap-2 pr-3 text-left text-text-4"
        :class="[item.hasRows && 'cursor-pointer', isHidden(item.folder.path) && 'opacity-50']"
        :style="{
          height: `${metrics.checkoutRowHeight}px`,
          paddingLeft: `${metrics.checkoutIndent}px`
        }"
        @click="item.hasRows && sessions.toggleCheckoutFold(item.folder.path)"
        @contextmenu.prevent="openMenu($event, item.folder.path)"
        @mouseenter="preview($event, item.folder.path)"
        @mouseleave="hoverPreview.leave()"
      >
        <component
          :is="isHidden(item.folder.path) ? EyeOff : item.folder.isMainWorktree ? Home : GitBranch"
          :size="13"
          :stroke-width="1.6"
          class="shrink-0"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1 truncate font-mono text-[11.5px] leading-[14px]">{{
          checkoutLabel(item.folder)
        }}</span>
        <!-- Tabs shell S-9: the folder's open tabs, nothing at zero. Between the label and the value slot, so
             only the label's room changes; the row's height is fixed. -->
        <span
          v-if="item.tabCount > 0"
          data-tab-count
          data-dsqa-part="tab-count"
          class="flex flex-none items-center gap-0.75 text-eyebrow leading-none text-text-4 tabular-nums"
          :title="$t('sidebar.tree.tabCount', item.tabCount, { named: { n: item.tabCount } })"
        >
          <Columns2 :size="11" :stroke-width="1.6" class="shrink-0" aria-hidden="true" />{{
            item.tabCount
          }}</span
        >
        <!-- The row gap is 8px. Keep the value slot in place and leave 4px after the tag. -->
        <SidebarTrayCell v-if="tags.get('checkout', item.folder.path)" data-row-tag class="-me-1">
          <TagChip :colour="tags.get('checkout', item.folder.path)!" />
        </SidebarTrayCell>
        <SidebarValueSlot
          :count="item.folded && item.count ? item.count : undefined"
          :open="item.hasRows ? !item.folded : undefined"
        />
      </button>
      <div
        v-if="item.hasRows"
        class="sidebar-disclosure"
        :data-open="!item.folded"
        :inert="item.folded"
      >
        <div class="sidebar-disclosure-content">
          <SidebarFolder :folder="item.folder" />
        </div>
      </div>
    </div>
  </DefineCheckout>

  <!-- The idle-worktrees row and the Shelved section: the end of the folder, or of the Worktrees group. -->
  <DefineTail>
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
              <Columns2 :size="11" :stroke-width="1.6" class="shrink-0" aria-hidden="true" />{{
                tabs.tabCountOf(folder.path)
              }}</span
            >
            <SidebarTrayCell v-if="tags.get('checkout', folder.path)" data-row-tag class="-me-1">
              <TagChip :colour="tags.get('checkout', folder.path)!" />
            </SidebarTrayCell>
            <SidebarValueSlot />
          </button>
        </div>
      </template>
    </template>
    <SidebarShelvedSection v-if="tree.group?.shelved?.length" :group="tree.group" />
  </DefineTail>

  <section
    :data-tree-folder="tree.key"
    :data-tree-paths="tree.paths.join('|')"
    :data-reorder-key="reorder ? tree.key : undefined"
    :class="reorder?.draggingKey.value === tree.key && 'opacity-35'"
  >
    <RepoGroupHeader :tree="tree" :reorder="reorder" />

    <div data-folder-content :data-open="tree.open" class="sidebar-disclosure" :inert="!tree.open">
      <div class="sidebar-disclosure-content">
        <div class="pt-0.5 pb-2">
          <SidebarFolder v-if="!tree.git" :folder="tree.primary" />
          <ReuseCheckout v-for="item in listedMain" :key="item.folder.path" :item="item" />
          <!-- Group worktrees under main: one disclosure row folds every other checkout, the idle row and
               Shelved. Its children keep the checkout indent. -->
          <div v-if="split" data-worktree-group :data-group-key="tree.key">
            <!-- The rail wraps this row alone: each checkout inside keeps its own. -->
            <div
              data-worktree-group-head
              data-checkout-group
              data-dsqa-part="worktree-group"
              :data-group-rail="groupRail"
            >
              <button
                type="button"
                data-worktree-group-row
                data-row-bar="checkout"
                data-dsqa-part="worktree-group-row"
                :data-sidebar-row="`group:${worktreeGroupCursorId(tree.key)}`"
                :data-focused="focused('group', worktreeGroupCursorId(tree.key))"
                :aria-expanded="groupOpen"
                :aria-label="
                  groupRail
                    ? t(railLabel[groupRail], { branch: t('sidebar.tree.worktreesGroup') })
                    : undefined
                "
                :title="$t('sidebar.tree.worktreesGroupTooltip', split.count)"
                class="sidebar-row relative group flex w-full cursor-pointer items-center gap-2 pr-3 text-left text-text-4"
                :style="{
                  height: `${metrics.checkoutRowHeight}px`,
                  paddingLeft: `${metrics.checkoutIndent}px`
                }"
                @click="sessions.toggleWorktreeGroup(tree.key)"
              >
                <!-- As wide as the checkout icon, so the chevron's centre is the house icon's centre and the
                     label starts at the `main` label's x. -->
                <span
                  class="flex shrink-0 items-center justify-center"
                  style="width: 13px; height: 13px"
                >
                  <ChevronRight
                    :size="12"
                    :stroke-width="1.8"
                    class="transition-transform"
                    aria-hidden="true"
                    :style="{
                      transform: groupOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                      transitionDuration: 'var(--dur)',
                      transitionTimingFunction: 'var(--ease)'
                    }"
                  />
                </span>
                <span data-worktree-group-label class="eyebrow">{{
                  $t('sidebar.tree.worktreesGroup')
                }}</span>
                <span class="eyebrow -ml-0.5" aria-hidden="true">·</span>
                <span
                  data-worktree-group-count
                  class="-ml-0.5 tabular-nums"
                  style="font-size: 10.5px"
                  >{{ split.count }}</span
                >
              </button>
            </div>
            <div
              data-worktree-group-body
              class="sidebar-disclosure"
              :data-open="groupOpen"
              :inert="!groupOpen"
            >
              <div class="sidebar-disclosure-content">
                <ReuseCheckout v-for="item in listedRest" :key="item.folder.path" :item="item" />
                <ReuseTail />
              </div>
            </div>
          </div>
          <ReuseTail v-else />
        </div>
      </div>
    </div>
  </section>
</template>
