<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { BotOff, Columns2, Crown, EyeOff, PanelRight, Target } from 'lucide-vue-next'
import { useHoverPreview } from '../composables/useHoverPreview'
import { checkoutLabel, treeHeaderCursor, type TreeFolder } from '../lib/sidebar-tree'
import { useHelpersStore } from '../stores/helpers'
import { useSessionsStore, type Folder } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { densityMetrics } from './sidebar-density'
import SidebarValueSlot from './SidebarValueSlot.vue'

/**
 * The folder header of the sidebar tree (design.md §6 "Sidebar tree → Folder
 * header"): one per repo or standalone folder — state ring, name, the signals
 * of any of its checkouts, the Focus button and the shared value slot. A click
 * selects the folder's Folder View and opens it; only the chevron collapses.
 */
const props = defineProps<{ tree: TreeFolder }>()

const sessions = useSessionsStore()
const ui = useUiStore()
const helpers = useHelpersStore()
const tabs = useTabsStore()
const hoverPreview = useHoverPreview()

const metrics = computed(() => densityMetrics(sessions.sidebarDensity))
const members = computed(() => props.tree.group?.folders ?? [props.tree.primary])
const allHidden = computed(() =>
  props.tree.paths.every((path) => sessions.manuallyHiddenPaths.has(path))
)
const current = computed(() => props.tree.paths.includes(sessions.selectedFolderPath ?? ''))
const cursor = computed(() => treeHeaderCursor(props.tree))
const focused = computed(
  () =>
    sessions.keyboardCursor?.kind === cursor.value.kind &&
    sessions.keyboardCursor.id === cursor.value.id
)
const paneFolders = computed(() => members.value.filter((folder) => paneCount(folder) > 0))
const unseen = computed(() =>
  paneFolders.value.reduce((count, folder) => count + paneCount(folder), 0)
)
const blocked = computed(() =>
  members.value.filter((folder) => sessions.agentDeniedPaths.has(folder.path))
)
const orchestrators = computed(() =>
  members.value.filter((folder) => sessions.orchestratorDefaultPaths.has(folder.path))
)
/** Focused, the one folder drawn is always open: no collapse and no focus button. */
const solo = computed(() => sessions.sidebarFocus !== null)

/** A non-git folder has no checkout to count: it shows its sessions only while folded. */
const count = computed(() => {
  if (props.tree.git) return props.tree.checkoutCount
  return props.tree.open
    ? undefined
    : sessions.sidebarSessionRows(props.tree.primary).rows.length || undefined
})

/**
 * Tabs shell S-9 (R-8): a folder with no git has no checkout row, so its header shows how many tabs it has open. A
 * repo's count stays on each checkout row.
 */
const tabCount = computed(() => (props.tree.git ? 0 : tabs.tabCountOf(props.tree.primary.path)))

/** A non-git folder with nothing under it cannot fold; a repo always has checkouts. */
const foldable = computed(
  () => !solo.value && (props.tree.git || sessions.checkoutHasRows(props.tree.primary))
)

/** The hottest session of any checkout: needs input, then failed, then working. */
const ringStates = ['idle', 'working', 'errored', 'needs-input'] as const
const ring = computed(
  () =>
    ringStates[Math.max(0, ...members.value.map((folder) => sessions.folderRingLevel(folder.path)))]
)

const ringLabel = {
  idle: 'session.statusIdle',
  working: 'session.statusActive',
  errored: 'session.statusFailed',
  'needs-input': 'session.statusNeedsInput'
} as const

function paneCount(folder: Folder): number {
  return helpers.unseenAgentPaneCount(folder.path)
}

function signalLabel(label: string, folders: Folder[]): string {
  return props.tree.checkoutCount > 1
    ? `${label} · ${folders.map(checkoutLabel).join(', ')}`
    : label
}

function select(): void {
  if (!props.tree.open) sessions.toggleTreeFolder(props.tree.key)
  sessions.selectFolder(props.tree.primary.path)
}

/** The list is about to move under the pointer: the header's hover card goes with the click. */
async function focusFolder(event: MouseEvent): Promise<void> {
  const sidebar = (event.currentTarget as HTMLElement).closest('[data-sidebar]')
  hoverPreview.leave()
  ui.closePreview()
  sessions.enterFocus(props.tree.primary.path)
  // A key press clicks with no pointer detail: this button unmounts under the keyboard, so hand
  // focus to the back row that replaced it.
  if (event.detail !== 0) return
  await nextTick()
  sidebar?.querySelector<HTMLElement>('[data-focus-back]')?.focus()
}

function openMenu(event: MouseEvent): void {
  ui.openFolderMenu({
    projectPath: props.tree.primary.path,
    x: event.clientX,
    y: event.clientY,
    groupKey: props.tree.group?.key
  })
}

function preview(event: MouseEvent): void {
  hoverPreview.enterFolder(
    props.tree.primary.path,
    (event.currentTarget as HTMLElement).getBoundingClientRect()
  )
}
</script>

<template>
  <div
    data-folder-head
    data-row-bar="header"
    data-dsqa-part="folder-header"
    :data-folder-path="tree.git ? undefined : tree.primary.path"
    :data-sidebar-row="`${cursor.kind}:${cursor.id}`"
    :data-focused="focused ? 'true' : undefined"
    :data-current="current || undefined"
    class="sidebar-tree-head sidebar-row group sticky top-[var(--sidebar-tree-back-height,0px)] z-[3] flex w-full items-center gap-2 bg-sidebar pr-3"
    :style="{ height: `${metrics.folderRowHeight}px` }"
    @click="select"
    @contextmenu.prevent="openMenu"
    @mouseenter="preview"
    @mouseleave="hoverPreview.leave()"
  >
    <button
      type="button"
      data-folder-select
      class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch pl-3 text-left text-[12.5px] font-medium text-text"
      :class="allHidden && 'opacity-50'"
      :aria-current="current ? 'page' : undefined"
    >
      <EyeOff v-if="allHidden" :size="16" :stroke-width="1.6" class="shrink-0 text-text-4" />
      <span
        v-else
        class="fleet-ring"
        :class="`fleet-ring--${ring}`"
        role="img"
        :aria-label="$t(ringLabel[ring])"
      >
        <span class="fleet-ring-track" />
        <span v-if="ring === 'working'" class="fleet-ring-arc" />
        <span v-if="ring !== 'idle'" class="fleet-ring-dot" />
      </span>
      <span class="flex min-w-0 flex-1 items-baseline gap-2">
        <span class="truncate">{{ tree.label }}</span>
        <span v-if="tree.parentHint" class="truncate text-[10.5px] text-text-4"
          >· {{ tree.parentHint }}</span
        >
      </span>
      <!-- Tabs shell S-9: first of the signals, inside the name's button, so it never sits under the Focus button
           nor in the value slot; the name truncates and nothing else moves. -->
      <span
        v-if="tabCount > 0"
        data-tab-count
        data-dsqa-part="tab-count"
        class="flex flex-none items-center gap-0.75 text-eyebrow leading-none font-normal text-text-4 tabular-nums"
        :title="$t('sidebar.tree.tabCount', tabCount, { named: { n: tabCount } })"
      >
        <Columns2 :size="11" :stroke-width="1.6" class="shrink-0" aria-hidden="true" />{{
          tabCount
        }}</span
      >
      <span
        v-if="unseen"
        data-signal="agent-panes"
        class="flex shrink-0 items-center gap-[3px] rounded-full border border-accent-line bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent tabular-nums"
        :title="signalLabel($t('sidebar.agentPaneBadge', { n: unseen }), paneFolders)"
        :aria-label="signalLabel($t('sidebar.agentPaneBadge', { n: unseen }), paneFolders)"
      >
        <PanelRight :size="11" :stroke-width="1.6" aria-hidden="true" />
        {{ unseen }}
      </span>
      <span
        v-if="blocked.length"
        data-signal="agent-blocked"
        class="shrink-0 text-text-4"
        :title="signalLabel($t('sidebar.agentBlockedBadge'), blocked)"
        :aria-label="signalLabel($t('sidebar.agentBlockedBadge'), blocked)"
        ><BotOff :size="11" :stroke-width="1.6" aria-hidden="true"
      /></span>
      <span
        v-if="orchestrators.length"
        data-signal="orchestrator-default"
        class="shrink-0 text-accent"
        :title="signalLabel($t('sidebar.orchestratorDefaultIndicator'), orchestrators)"
        :aria-label="signalLabel($t('sidebar.orchestratorDefaultIndicator'), orchestrators)"
        ><Crown :size="11" :stroke-width="1.6" aria-hidden="true"
      /></span>
    </button>
    <!-- Invisible at rest, never absent: the reveal is opacity only, so nothing shifts. -->
    <button
      v-if="!solo && !allHidden"
      type="button"
      data-focus-button
      data-dsqa-part="focus-button"
      class="pointer-events-none grid size-4 shrink-0 cursor-pointer place-items-center rounded-[var(--float-radius)] text-text-3 opacity-0 transition-[opacity,color] duration-(--dur-fast) ease-(--ease) group-hover:pointer-events-auto group-hover:opacity-100 hover:text-text focus-visible:pointer-events-auto focus-visible:text-text focus-visible:opacity-100"
      :title="$t('sidebar.focus.enter')"
      :aria-label="$t('sidebar.focus.enterNamed', { name: tree.label })"
      @click.stop="focusFolder"
      @keydown.enter.stop
      @keydown.space.stop
    >
      <Target :size="13" :stroke-width="1.6" aria-hidden="true" />
    </button>
    <SidebarValueSlot
      :count="count"
      :open="foldable ? tree.open : undefined"
      :label="
        $t(tree.open ? 'sidebar.tree.foldFolder' : 'sidebar.tree.openFolder', { name: tree.label })
      "
      :class="allHidden && 'opacity-50'"
      @toggle="sessions.toggleTreeFolder(tree.key)"
    />
  </div>
</template>
