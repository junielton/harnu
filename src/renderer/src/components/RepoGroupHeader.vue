<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { BotOff, Columns2, Crown, EyeOff, PanelRight, Target } from '@lucide/vue'
import type { RowReorder } from '../composables/useRowReorder'
import { useHoverPreview } from '../composables/useHoverPreview'
import { unseenAgentTabList, type UnseenAgentTab } from '../lib/pane-tab-sync'
import { checkoutLabel, treeHeaderCursor, type TreeFolder } from '../lib/sidebar-tree'
import { sessionTitle } from '../lib/session-label'
import { paneTabText } from '../lib/tab-view'
import { headerTitle } from '../lib/browser-pane'
import { useBrowserStore } from '../stores/browser'
import { useSessionsStore, type Folder } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import AgentPaneBadgePopover, { type AgentPaneRow } from './AgentPaneBadgePopover.vue'
import { densityMetrics } from './sidebar-density'
import SidebarDragHandle from './SidebarDragHandle.vue'
import SidebarValueSlot from './SidebarValueSlot.vue'

/**
 * The folder header of the sidebar tree (design.md §6 "Sidebar tree → Folder
 * header"): one per repo or standalone folder — state ring, name, the signals
 * of any of its checkouts, the Focus button and the shared value slot. A click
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

function startReorder(event: PointerEvent): void {
  const header = nameEl.value?.parentElement
  if (!header) return
  hoverPreview.leave()
  props.reorder?.start(event, props.tree.key, header)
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
      ref="nameEl"
      type="button"
      data-folder-select
      class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch pl-3 text-left text-[12.5px] font-medium text-text"
      :class="allHidden && 'opacity-50'"
      :aria-current="current ? 'page' : undefined"
      :aria-keyshortcuts="reorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined"
      @keydown="reorder?.onKeydown($event, tree.key)"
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
    <!-- The agent-panes badge: its own button (never inside the name's), in a lane that is always there, so the row
         does not shift when it appears, changes its count or goes. Its hit area grows with ::after, not the row. -->
    <span data-agent-pane-lane class="flex w-9 shrink-0 items-center justify-end self-stretch">
      <button
        v-if="unseen"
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
    </span>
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
