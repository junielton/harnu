<script setup lang="ts">
import FleetRing from './FleetRing.vue'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { BotOff, Columns2, Crown, EyeOff, PanelRight } from '@lucide/vue'
import type { RowReorder } from '../composables/useRowReorder'
import { useHoverPreview } from '../composables/useHoverPreview'
import { unseenAgentTabList, type UnseenAgentTab } from '../lib/pane-tab-sync'
import { checkoutLabel, treeHeaderCursor, type TreeFolder } from '../lib/sidebar-tree'
import { sessionTitle } from '../lib/session-label'
import { paneTabText } from '../lib/tab-view'
import { headerTitle } from '../lib/browser-pane'
import { useBrowserStore } from '../stores/browser'
import { useSessionsStore, type Folder } from '../stores/sessions'
import { useColourTagsStore } from '../stores/colour-tags'
import { isCustomColour } from '../lib/tag-colours'
import TagChip from './TagChip.vue'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import AgentPaneBadgePopover, { type AgentPaneRow } from './AgentPaneBadgePopover.vue'
import { densityMetrics } from './sidebar-density'
import SidebarDragHandle from './SidebarDragHandle.vue'
import SidebarRowTray, { type TrayItem } from './SidebarRowTray.vue'
import SidebarValueSlot from './SidebarValueSlot.vue'

/**
 * The folder header of the sidebar tree (design.md §6 "Sidebar tree → Folder
 * header"): one per repo or standalone folder — state ring, name, the signals
 * of any of its checkouts and the shared value slot. A click
 * selects the folder's Folder View and opens it; only the chevron collapses.
 */
const props = defineProps<{ tree: TreeFolder; reorder?: RowReorder }>()

const sessions = useSessionsStore()
const ui = useUiStore()
const browser = useBrowserStore()
const { t } = useI18n()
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

/**
 * The agent's tabs the operator has not seen across the group's checkouts: the tabs that carry the "new" dot, so the
 * badge and the dots on the strips always count the same.
 */
const unseenTabs = computed(() => unseenAgentTabList(props.tree.paths))
const unseen = computed(() => unseenTabs.value.length)

function rowOf(entry: UnseenAgentTab): AgentPaneRow {
  const layout = tabs.layoutOf(entry.folder)
  const tab = layout.tabs[entry.tabId]
  let title = t('tabs.missing')
  if (tab?.kind === 'session') {
    const s = tab.target ? sessions.findSessionById(tab.target) : null
    if (s) title = sessionTitle(s, sessions.allSessions, t) || t('session.unnamed')
  } else if (tab) {
    const state = tab.kind === 'browser' ? browser.states[tab.id] : undefined
    title = paneTabText(
      tab,
      layout,
      (k, v) => t(k, v ?? {}),
      state ? headerTitle(state) : null
    ).title
  }
  const folder = sessions.findFolderByPath(entry.folder) ?? props.tree.primary
  return { ...entry, title, branch: checkoutLabel(folder) }
}
const rows = computed(() => unseenTabs.value.map(rowOf))

/** Jumps made since the badge appeared: "n of N" counts them in, so the walk reads 1 of 3, 2 of 3, 3 of 3. */
const jumped = ref(0)
watch(unseen, (n) => {
  if (n === 0) jumped.value = 0
})

const badgeLabel = computed(() => {
  const newest = rows.value[0]
  if (!newest) return ''
  const lines = [
    t('sidebar.agentPanes.showNewest', { n: jumped.value + 1, total: jumped.value + unseen.value }),
    t('sidebar.agentPanes.target', { title: newest.title, branch: newest.branch })
  ]
  if (unseen.value > 1) lines.push(t('sidebar.agentPanes.listHint'))
  return lines.join('\n')
})

const badgeEl = ref<HTMLButtonElement | null>(null)
const nameEl = ref<HTMLButtonElement | null>(null)
const listOpen = ref(false)
watch(unseen, (n) => {
  if (n === 0) listOpen.value = false
})

/** The header's hover card would sit over the tab or the list the badge is about to show: it goes with the press. */
function dropHoverCard(): void {
  hoverPreview.leave()
  ui.closePreview()
}

/** Take the operator to a tab. When it was the last, the badge goes: the keyboard lands on the folder's name. */
async function jump(row: AgentPaneRow): Promise<void> {
  const last = unseen.value <= 1
  dropHoverCard()
  listOpen.value = false
  jumped.value++
  // Loaded when first needed: `tab-sync` brings the terminal host (xterm) with it, which the sidebar's own module
  // graph stays free of (the app has loaded it long before the first click).
  const { jumpToAgentTab } = await import('../lib/tab-sync')
  jumpToAgentTab(row.folder, row.tabId)
  if (!last) return
  await nextTick()
  const active = document.activeElement
  if (!active || active === document.body) nameEl.value?.focus()
}

function showNewest(): void {
  const newest = rows.value[0]
  if (newest) void jump(newest)
}

function toggleList(): void {
  if (unseen.value === 0) return
  dropHoverCard()
  listOpen.value = !listOpen.value
}

function onBadgeKey(event: KeyboardEvent): void {
  if (event.key !== 'Enter' && event.key !== ' ') return
  // Never the header's own key handling; Shift+Enter is the list, Enter and Space the badge's click.
  event.stopPropagation()
  if (event.key === 'Enter' && event.shiftKey) {
    event.preventDefault()
    toggleList()
  }
}

function closeList(): void {
  listOpen.value = false
  badgeEl.value?.focus()
}
const blocked = computed(() =>
  members.value.filter((folder) => sessions.agentDeniedPaths.has(folder.path))
)
const orchestrators = computed(() =>
  members.value.filter((folder) => sessions.orchestratorDefaultPaths.has(folder.path))
)
/** The focused folder is always open. */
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

function signalLabel(label: string, folders: Folder[]): string {
  return props.tree.checkoutCount > 1
    ? `${label} · ${folders.map(checkoutLabel).join(', ')}`
    : label
}

const tags = useColourTagsStore()
const folderTag = computed(() => tags.get('folder', props.tree.primary.path))

const trayItems = computed(() => {
  const items: TrayItem[] = []
  if (tabCount.value > 0) {
    items.push({
      id: 'tab-count',
      label: t('sidebar.tree.tabCount', tabCount.value, { named: { n: tabCount.value } }),
      icon: Columns2,
      count: tabCount.value,
      fold: 'overflow'
    })
  }
  if (folderTag.value) {
    items.push({
      id: 'tag',
      label: t('colourTags.tagLabel', {
        colour: isCustomColour(folderTag.value)
          ? folderTag.value
          : t(`colourTags.${folderTag.value}`)
      }),
      fold: 'overflow'
    })
  }
  if (orchestrators.value.length) {
    items.push({
      id: 'orchestrator-default',
      label: signalLabel(t('sidebar.orchestratorDefaultIndicator'), orchestrators.value),
      icon: Crown,
      tone: 'accent',
      fold: 'overflow'
    })
  }
  if (blocked.value.length) {
    items.push({
      id: 'agent-blocked',
      label: signalLabel(t('sidebar.agentBlockedBadge'), blocked.value),
      icon: BotOff,
      fold: 'never'
    })
  }
  if (unseen.value) {
    items.push({ id: 'agent-panes', label: badgeLabel.value, count: unseen.value, fold: 'never' })
  }
  return items
})

function select(): void {
  if (!props.tree.open) sessions.toggleTreeFolder(props.tree.key)
  sessions.selectFolder(props.tree.primary.path)
}

function openMenu(event: MouseEvent | KeyboardEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  dropHoverCard()
  ui.openFolderMenu({
    projectPath: props.tree.primary.path,
    tagKind: 'folder',
    x: event instanceof MouseEvent ? event.clientX : rect.left,
    y: event instanceof MouseEvent ? event.clientY : rect.bottom,
    groupKey: props.tree.group?.key
  })
}

function startReorder(event: PointerEvent): void {
  const header = nameEl.value?.parentElement
  if (!header) return
  hoverPreview.leave()
  props.reorder?.start(event, props.tree.key, header)
}

function onNameKey(event: KeyboardEvent): void {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  event.stopPropagation()
  openMenu(event)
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
    class="sidebar-tree-head sidebar-row group sticky top-[var(--sidebar-tree-back-height,0px)] z-[3] @container/sidebar-row flex w-full items-center gap-2 bg-sidebar"
    :style="{ height: `${metrics.folderRowHeight}px` }"
    @click="select"
    @contextmenu.prevent="openMenu"
    @mouseenter="preview"
    @mouseleave="hoverPreview.leave()"
  >
    <button
      ref="nameEl"
      type="button"
      data-folder-select
      class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch pl-3 text-left text-[12.5px] font-medium text-text"
      :class="allHidden && 'opacity-50'"
      :aria-current="current ? 'page' : undefined"
      :aria-keyshortcuts="reorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined"
      @keydown="
        onNameKey($event)
        reorder?.onKeydown($event, tree.key)
      "
    >
      <EyeOff v-if="allHidden" :size="16" :stroke-width="1.6" class="shrink-0 text-text-4" />
      <FleetRing v-else :state="ring" :label="$t(ringLabel[ring])" />
      <span class="flex min-w-0 flex-1 items-baseline gap-2">
        <span class="truncate">{{ tree.label }}</span>
        <span v-if="tree.parentHint" class="truncate text-[10.5px] text-text-4"
          >· {{ tree.parentHint }}</span
        >
      </span>
    </button>
    <SidebarRowTray :items="trayItems" class="pr-3" @overflow-open="dropHoverCard">
      <template #item-tag>
        <TagChip v-if="folderTag" :colour="folderTag" />
      </template>
      <template #item-agent-panes>
        <button
          ref="badgeEl"
          type="button"
          data-signal="agent-panes"
          class="relative flex shrink-0 cursor-pointer items-center gap-[3px] h-[18px] rounded-full border border-accent-line bg-accent-soft px-1.5 text-[10px] text-accent tabular-nums transition-colors duration-(--dur-fast) ease-(--ease) after:absolute after:-inset-x-[3px] after:-inset-y-1 after:content-[''] hover:bg-accent-line hover:text-text focus-visible:outline-1 focus-visible:outline-accent aria-expanded:bg-accent-line aria-expanded:text-text"
          aria-haspopup="menu"
          :aria-expanded="listOpen"
          :title="badgeLabel"
          :aria-label="badgeLabel"
          @click.stop="showNewest"
          @contextmenu.prevent.stop="toggleList"
          @keydown="onBadgeKey"
        >
          <PanelRight :size="11" :stroke-width="1.6" aria-hidden="true" />
          {{ unseen }}
        </button>
      </template>
      <template #end>
        <SidebarValueSlot
          centered
          :count="count"
          :open="foldable ? tree.open : undefined"
          :label="
            $t(tree.open ? 'sidebar.tree.foldFolder' : 'sidebar.tree.openFolder', {
              name: tree.label
            })
          "
          :class="allHidden && 'opacity-50'"
          @toggle="sessions.toggleTreeFolder(tree.key)"
        />
      </template>
    </SidebarRowTray>
    <AgentPaneBadgePopover
      v-if="listOpen && badgeEl"
      :rows="rows"
      :anchor="badgeEl"
      @pick="jump"
      @close="closeList"
      @dismiss="listOpen = false"
    />
    <SidebarDragHandle
      v-if="reorder"
      :dragging="reorder.draggingKey.value !== null"
      @start="startReorder"
    />
  </div>
</template>
