<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useKeybindingsStore } from '../stores/keybindings'
import { useLayoutStore } from '../stores/layout'
import { useClaudeChangelogStore } from '../stores/claudeChangelog'
import SidebarTreeFolder from './SidebarTreeFolder.vue'
import { densityMetrics } from './sidebar-density'
import SidebarFocusBack from './SidebarFocusBack.vue'
import SidebarJumpPalette from './SidebarJumpPalette.vue'
import SidebarAttention from './SidebarAttention.vue'
import SidebarNeedsYou from './SidebarNeedsYou.vue'
import SidebarReturnZone from './SidebarReturnZone.vue'
import WatcherStatusPill from './WatcherStatusPill.vue'
import {
  ChevronsDownUp,
  ChevronsUpDown,
  EyeOff,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Target,
  TriangleAlert,
  X
} from '@lucide/vue'
import FolderDropOverlay from './ui/FolderDropOverlay.vue'
import { useFolderDrop } from '../composables/useFolderDrop'
import { useRowReorder } from '../composables/useRowReorder'
import { useSidebarActions } from '../composables/useSidebarActions'
import { isMac, macWindowControlsInset } from '../lib/platform'

const sessions = useSessionsStore()
const ui = useUiStore()
const keybindings = useKeybindingsStore()
const layout = useLayoutStore()
const claudeChangelog = useClaudeChangelogStore()
const { t } = useI18n()

/**
 * The message that stands in for the rows (BUG-257): folders still loading, none at all, or a
 * filter that leaves nothing of what the list shows (every folder, or the focused one).
 */
const listStatus = computed<'loading' | 'empty' | 'noMatch' | null>(() => {
  if (sessions.folders.length === 0) {
    if (sessions.foldersLoading) return 'loading'
    // A failed scan said nothing about what is on disk: the retry row stands in, not "no folders".
    return sessions.foldersScanFailed ? null : 'empty'
  }
  if (sessions.filterQuery.trim() && sessions.drawnTree.length === 0) return 'noMatch'
  return null
})

/**
 * S-2: folders are arriving in chunks — the first ones are on screen, the scan has not ended. A third
 * state between "loading" (no folders yet: the list spinner) and "loaded" (design.md §6 "Streaming
 * state"). A restored focus waits for its folder: it shows as soon as that folder arrives and is only
 * dropped once a load has ended without it.
 */
const partial = computed(() => sessions.foldersStreaming && sessions.folders.length > 0)
/** One row, at the height of a folder row, so the rows below do not shift when it goes away. */
const statusRowStyle = computed(() => ({
  height: `${densityMetrics(sessions.sidebarDensity).folderRowHeight}px`
}))

const filterInputRef = ref<HTMLInputElement | null>(null)
const asideRef = ref<HTMLElement | null>(null)

// T69 fix: when a `harnu .` adoption raises the reveal signal, scroll the matching
// folder row into view (it was just expanded by the store), then consume the signal.
// Purely a scroll — the folder view must be active and the row present in the DOM.
watch(
  () => sessions.revealFolderPath,
  async (path) => {
    if (!path) return
    await nextTick()
    const selector = `[data-folder-path="${CSS.escape(path)}"]`
    const row =
      asideRef.value?.querySelector(`${selector}[data-folder-head], ${selector} > button`) ??
      asideRef.value?.querySelector(selector)
    row?.scrollIntoView({ block: 'nearest' })
    sessions.clearRevealFolder()
  }
)

// A repo that loses its last other worktree becomes a standalone folder, whose
// open state is its own: carry the header's over, so it does not snap shut. Lives
// here, not in the store, so the tree is only built while it is on screen.
watch(
  () => sessions.sidebarTree,
  (next, previous) => {
    if (sessions.filterQuery.trim()) return
    for (const node of next) {
      if (node.group) continue
      const was = previous?.find((old) => old.group && old.paths.includes(node.primary.path))
      if (was?.open) node.primary.expanded = true
    }
  }
)

// BUG-31 fix: `activateSession` raises this once it has already expanded the
// folder (and any teammate group) the target session lives behind — scroll
// the now-rendered row into view, then consume the signal. `nextTick` lets
// those reveal-state writes flush to the DOM first.
watch(
  () => sessions.revealSessionId,
  async (sessionId) => {
    if (!sessionId) return
    await nextTick()
    const sel = `[data-session-id="${CSS.escape(sessionId)}"]`
    asideRef.value?.querySelector(sel)?.scrollIntoView({ block: 'nearest' })
    sessions.clearRevealSession()
  }
)

/**
 * T288 — flash the row a jump just landed on. The paint lives here rather than
 * in the row components because `SidebarFolder.vue` renders folder AND session
 * rows and is owned elsewhere; `Sidebar.vue` already resolves both grains by
 * selector for the scroll-into-view above, so it resolves them once more and
 * runs `.anim-jump-flash` (design.md §7 — "Jump flash"). `prefers-reduced-motion`
 * is neutralized by the global reset in `main.css`.
 */
watch(
  () => sessions.jumpFlash,
  async (signal) => {
    if (!signal) return
    // Two ticks: the first flushes the expand/reveal writes, the second lets the
    // row that was just expanded into existence actually mount.
    await nextTick()
    await nextTick()
    const [kind, ...rest] = signal.token.split(':')
    const value = rest.join(':')
    const path = `[data-folder-path="${CSS.escape(value)}"]`
    const sel =
      kind === 'session'
        ? `[data-session-id="${CSS.escape(value)}"]`
        : `${path}[data-folder-head], ${path} > button`
    const el = asideRef.value?.querySelector(sel)
    sessions.clearJumpFlash()
    if (!(el instanceof HTMLElement)) return
    el.classList.remove('anim-jump-flash')
    // Force a reflow so re-adding the class restarts the animation when the
    // operator jumps to the same row twice.
    void el.offsetWidth
    el.classList.add('anim-jump-flash')
    el.addEventListener('animationend', () => el.classList.remove('anim-jump-flash'), {
      once: true
    })
  }
)

// The arrow cursor and keyboard focus draw the same bar (design.md §6 "Row states"),
// so only one row may show it: a row still holding DOM focus (it was clicked) gives it
// up when the cursor moves elsewhere.
watch(
  () => sessions.keyboardCursor,
  async (cursor) => {
    if (!cursor) return
    await nextTick()
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !asideRef.value?.contains(active)) return
    const row = active.closest('[data-row-bar]')
    if (row && row.getAttribute('data-focused') !== 'true') active.blur()
  }
)

// The header buttons and their keyboard bindings (App.vue) run the same functions.
const {
  rescanning,
  rescan,
  nextCollapseLevel,
  toggleCollapseAll,
  toggleJump,
  toggleHiddenFolders
} = useSidebarActions()

const collapseLabel = computed(() => {
  if (nextCollapseLevel.value === 1) return t('sidebar.menu.collapseSessions')
  if (nextCollapseLevel.value === 0) return t('sidebar.menu.collapseFolders')
  return t('sidebar.menu.expandAll')
})

const willCollapse = computed(() => nextCollapseLevel.value < 2)
const focusModeLabel = computed(() =>
  t(sessions.sidebarFocusMode ? 'sidebar.menu.focusModeOn' : 'sidebar.menu.focusModeOff')
)

/** A newly focused folder starts at the top of the list, under its back row. */
const treeRef = ref<HTMLElement | null>(null)
const reorderKeys = computed(() => sessions.drawnTree.map((row) => row.key))
const reorderAnnouncement = ref('')
const reorder = useRowReorder({
  keys: () => reorderKeys.value,
  list: () => treeRef.value,
  bounds: () => asideRef.value,
  prepareCopy(copy) {
    copy.removeAttribute('data-sidebar-row')
    copy.removeAttribute('data-folder-path')
    copy.removeAttribute('data-folder-head')
  },
  onReorder(order, moved, position) {
    const rows = new Map(sessions.drawnTree.map((row) => [row.key, row]))
    sessions.reorderFolders(order.map((key) => rows.get(key)!))
    reorderAnnouncement.value = t('sidebar.reorder.position', {
      name: rows.get(moved)!.label,
      position: position + 1,
      total: order.length
    })
  }
})

watch(
  () => sessions.sidebarFocus,
  (path) => {
    if (path !== null && treeRef.value) treeRef.value.scrollTop = 0
  },
  { flush: 'post' }
)

const treeHeaderHeight = computed(() => densityMetrics(sessions.sidebarDensity).folderRowHeight)

// What the dock sections must leave the list island (design.md "Bottom dock"): the folder list's
// own minimum plus Needs attention at its full height (a 37px head, and up to six 28px rows), so
// an open dock body scrolls before a session that needs the operator leaves the screen. The cap
// keeps both dock heads and Add folder (111px) on screen: only on a very short window does Needs
// attention give way, down to its head.
const listIslandMinHeight = computed(() => {
  const rows = sessions.attentionSessions.length
  if (rows === 0) return 'min(160px, 40vh)'
  const attention = 37 + (layout.attentionOpen ? Math.min(rows * 28, 168) : 0)
  return `min(calc(min(160px, 40vh) + ${attention}px), calc(100% - 111px))`
})

// `⇥` in the jump palette flips `filterActive` on from outside this component;
// focus the input once it renders so the operator can keep typing.
watch(
  () => sessions.filterActive,
  async (active) => {
    if (!active) return
    await nextTick()
    filterInputRef.value?.focus()
  }
)

function onFilterClose(): void {
  sessions.setFilterActive(false)
}

function onFilterEsc(e: KeyboardEvent): void {
  e.stopPropagation()
  onFilterClose()
}

// Drag & drop: dropping a directory anywhere on the sidebar pins it as a folder.
// Shared with the onboarding hero — see `useFolderDrop` for the dragleave and
// stranded-overlay subtleties it handles.
const { dragOver, onDragOver, onDragLeave, onDrop } = useFolderDrop()
</script>

<template>
  <aside
    ref="asideRef"
    data-sidebar
    data-column="sidebar"
    class="sidebar-contain scrollable relative flex shrink-0 select-none flex-col"
    :style="{ width: layout.sidebarWidth + 'px' }"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <!-- Header (42px) — ONE row (T288): the old separate toolbar row merged into
         it, so the tree starts directly under the header. Order, right-aligned:
         Focus mode · rescan · collapse cycle · hidden(n) · divider · search, with
         search LAST. It still morphs to the inline filter input, which is now
         reached only via the jump palette's `⇥` fallback. On macOS the left
         padding also clears the window controls (traffic lights), which the
         `hiddenInset` title bar paints over this corner (design.md §4 — "macOS
         window-controls inset"). On macOS the whole header drags the window (that
         corner included); its buttons and the filter input never do (BUG-4). -->
    <!-- The toolbar and folder list share an island; the Jump palette is positioned against the aside. -->
    <SidebarJumpPalette />
    <div
      class="flex min-h-0 flex-1 flex-col"
      :style="{ minHeight: listIslandMinHeight }"
      data-island="sidebar-list"
    >
      <header
        role="toolbar"
        data-dsqa-part="toolbar"
        data-island-head="sidebar-toolbar"
        data-island-band
        :aria-label="$t('sidebar.menu.label')"
        class="flex shrink-0 items-center border-b border-border"
        :class="isMac ? 'app-drag' : ''"
        style="padding: 8px 8px 8px 12px; gap: 2px; justify-content: flex-end"
        :style="
          macWindowControlsInset ? { paddingLeft: `${12 + macWindowControlsInset}px` } : undefined
        "
      >
        <!-- Hide the sidebar (tabs shell S-10, the Topbar's sidebar toggle). The start of the top-left tab strip
             shows it back. -->
        <button
          type="button"
          data-sidebar-hide
          class="mr-auto flex size-[26px] shrink-0 items-center justify-center rounded text-text-4 transition hover:bg-surface hover:text-text"
          :title="keybindings.withChord($t('sidebar.hide'), 'view.toggleSidebar')"
          :aria-label="$t('sidebar.hide')"
          @click="layout.toggleSidebar()"
        >
          <PanelLeftClose :size="14" :stroke-width="1.7" />
        </button>
        <template v-if="!sessions.filterActive">
          <template v-if="sessions.folders.length > 0">
            <button
              type="button"
              data-sidebar-focus-toggle
              class="flex size-[26px] items-center justify-center rounded transition"
              :class="
                sessions.sidebarFocusMode
                  ? 'bg-accent-soft text-accent'
                  : 'text-text-4 hover:bg-surface hover:text-text'
              "
              :title="keybindings.withChord(focusModeLabel, 'sidebar.toggleFocusMode')"
              :aria-label="focusModeLabel"
              :aria-pressed="sessions.sidebarFocusMode"
              @click="sessions.toggleSidebarFocusMode()"
              @keydown.enter.stop
              @keydown.space.stop
            >
              <Target :size="14" :stroke-width="1.7" />
            </button>
            <button
              data-sidebar-rescan
              class="flex items-center justify-center rounded text-text-4 transition hover:bg-surface hover:text-text"
              style="width: 26px; height: 26px"
              :title="
                partial
                  ? $t('sidebar.loading')
                  : keybindings.withChord($t('sidebar.menu.rescan'), 'sidebar.rescan')
              "
              :aria-label="partial ? $t('sidebar.loading') : $t('sidebar.menu.rescan')"
              @click="rescan()"
            >
              <RefreshCw
                :size="14"
                :stroke-width="1.7"
                :class="rescanning || partial ? 'anim-spin' : ''"
              />
            </button>
            <button
              :data-collapse-level="sessions.collapseLevel"
              class="relative flex size-[26px] items-center justify-center rounded text-text-4 transition hover:bg-surface hover:text-text"
              :title="keybindings.withChord(collapseLabel, 'sidebar.toggleCollapseAll')"
              :aria-label="collapseLabel"
              @click="toggleCollapseAll"
            >
              <ChevronsDownUp v-if="willCollapse" :size="14" :stroke-width="1.7" />
              <ChevronsUpDown v-else :size="14" :stroke-width="1.7" />
              <span class="absolute bottom-0.5 flex gap-0.5" aria-hidden="true">
                <span
                  v-for="dot in sessions.collapseLevel + 1"
                  :key="dot"
                  data-level-dot
                  class="size-0.5 rounded-full bg-current"
                />
              </span>
            </button>
            <button
              data-sidebar-hidden-trigger
              class="flex items-center rounded text-text-4 transition hover:bg-surface hover:text-text"
              :class="ui.sidebarHiddenPopover.open ? 'bg-surface text-text' : ''"
              style="height: 26px; padding: 0 7px; gap: 4px"
              :title="
                keybindings.withChord(
                  $t('sidebar.menu.hidden', { count: sessions.dismissedFolders.length }),
                  'sidebar.hiddenFolders'
                )
              "
              :aria-label="$t('sidebar.menu.hidden', { count: sessions.dismissedFolders.length })"
              :aria-expanded="ui.sidebarHiddenPopover.open"
              @click.stop="toggleHiddenFolders"
              @keydown.enter.stop
              @keydown.space.stop
            >
              <EyeOff :size="14" :stroke-width="1.7" />
              <span
                v-if="sessions.dismissedFolders.length > 0"
                class="tabular-nums"
                style="font-size: 11px"
                >{{ sessions.dismissedFolders.length }}</span
              >
            </button>
            <!-- Divider between the tree actions and the search affordance. -->
            <div
              class="bg-border-2"
              style="width: 1px; height: 16px; margin: 0 4px"
              aria-hidden="true"
            />
          </template>
          <button
            data-sidebar-jump-trigger
            class="flex items-center justify-center rounded transition"
            :class="
              ui.sidebarJumpPalette.open
                ? 'bg-accent-soft text-accent'
                : 'text-text-4 hover:bg-surface hover:text-text'
            "
            style="width: 26px; height: 26px"
            :title="keybindings.withChord($t('sidebar.jump.label'), 'sidebar.jump')"
            :aria-label="$t('sidebar.jump.label')"
            :aria-expanded="ui.sidebarJumpPalette.open"
            @click.stop="toggleJump"
          >
            <Search :size="14" :stroke-width="1.5" />
          </button>
        </template>
        <template v-else>
          <input
            ref="filterInputRef"
            type="text"
            class="flex-1 bg-transparent text-text placeholder:text-text-4 focus:outline-none"
            style="font-size: 12.5px; min-width: 0"
            :placeholder="$t('sidebar.filter.placeholder')"
            :value="sessions.filterQuery"
            @input="(e) => sessions.setFilterQuery((e.target as HTMLInputElement).value)"
            @keydown.escape="onFilterEsc"
          />
          <button
            class="flex items-center justify-center rounded text-text-3 transition hover:bg-surface hover:text-text"
            style="width: 24px; height: 24px"
            :title="$t('sidebar.filter.clear')"
            :aria-label="$t('sidebar.filter.clear')"
            @click="onFilterClose"
          >
            <X :size="14" :stroke-width="1.5" />
          </button>
        </template>
      </header>

      <!-- Needs attention: pinned under the toolbar, outside the scroller, so it never leaves the
         screen with the tree. Part of the list island (design.md §6 "Needs attention"). -->
      <SidebarAttention />

      <!-- Loading signal (S-2, D-5 changed): while folders stream, the header Rescan icon spins and is
         labelled "Loading folders…"; there is no row. This visually hidden status element keeps the state
         announced to screen readers (design.md §6 "Streaming state"). After a failed scan the retry row
         below shows. -->
      <div data-sidebar-status role="status" class="sr-only">
        {{ partial ? $t('sidebar.loading') : '' }}
      </div>
      <div data-reorder-status role="status" class="sr-only">{{ reorderAnnouncement }}</div>
      <div
        v-if="sessions.foldersScanFailed"
        data-sidebar-scan-failed
        role="status"
        class="flex shrink-0 items-center text-text-3"
        style="gap: 8px; padding: 0 12px"
        :style="statusRowStyle"
      >
        <TriangleAlert :size="12" :stroke-width="1.5" class="shrink-0 text-warning" />
        <span class="min-w-0 flex-1 truncate" style="font-size: 11.5px">{{
          $t('sidebar.scanFailed')
        }}</span>
        <button
          class="shrink-0 rounded text-text-2 transition hover:bg-surface hover:text-text"
          style="padding: 2px 6px; font-size: 11.5px"
          @click="sessions.retryFoldersScan()"
        >
          {{ $t('sidebar.scanRetry') }}
        </button>
      </div>

      <!-- Tree (folder view): every folder, or the focused one under its back row. -->
      <div
        ref="treeRef"
        data-dsqa-part="tree"
        class="scrollable sidebar-tree-scroll flex-1 overflow-y-auto"
        :class="listStatus && 'flex flex-col'"
        :style="{
          '--sidebar-tree-header-height': `${treeHeaderHeight}px`,
          '--sidebar-tree-back-height': sessions.sidebarFocus === null ? '0px' : '35px',
          minHeight: 'calc(min(160px, 40vh) - 42px)'
        }"
      >
        <!-- Spacer elements, not padding, so the sticky rows stick flush. A status message
             fills what is left of the list on its own. -->
        <SidebarFocusBack v-if="sessions.sidebarFocus !== null" />
        <div
          v-if="!listStatus || sessions.sidebarFocus !== null"
          class="h-2 shrink-0"
          aria-hidden="true"
        />
        <div
          v-if="listStatus === 'loading'"
          data-sidebar-loading
          class="flex flex-1 flex-col items-center justify-center gap-3"
        >
          <RefreshCw :size="20" :stroke-width="1.5" class="text-accent anim-spin" />
          <div class="text-text-3" style="font-size: 11.5px">{{ $t('sidebar.loading') }}</div>
        </div>
        <div
          v-else-if="listStatus"
          data-sidebar-status
          class="text-text-3"
          style="padding: 14px 12px; font-size: 11.5px; line-height: 1.5"
        >
          {{ listStatus === 'empty' ? $t('sidebar.emptyShort') : $t('sidebar.filter.empty') }}
        </div>

        <SidebarTreeFolder
          v-for="tree in sessions.drawnTree"
          :key="tree.key"
          :tree="tree"
          :reorder="reorderKeys.length > 1 ? reorder : undefined"
        />
        <div v-if="!listStatus" class="h-2" aria-hidden="true" />
      </div>
    </div>

    <!-- The bottom dock (design.md §6 "Bottom dock"): Needs you, Return here, then Add folder.
         Each of the two is absent while empty and folded until the operator opens it; the list
         island above keeps a minimum height, so an open body never squeezes it away. -->
    <SidebarNeedsYou />
    <SidebarReturnZone />

    <!-- Dock (design.md §6 "Sidebar dock (slot)"): the lower island is a slot that stacks N
         sections. Each `data-dock-section` child owns its padding; a new section is a drop-in
         sibling of this one. -->
    <footer class="shrink-0" data-island="sidebar-dock">
      <div data-dock-section class="flex items-center gap-1" style="padding: 0 8px">
        <button
          data-dock-add
          class="group flex h-[34px] flex-1 items-center gap-[7px] rounded text-text-3 transition hover:bg-surface hover:text-text"
          style="padding: 0 8px; font-size: 12px"
          @click="ui.openDialog('addFolder')"
        >
          <Plus :size="13" :stroke-width="1.6" />
          <span>{{ $t('sidebar.addFolder') }}</span>
        </button>
        <WatcherStatusPill />
        <div class="relative flex items-center justify-center">
          <button
            class="flex items-center justify-center rounded text-text-3 transition hover:bg-surface hover:text-text"
            style="width: 26px; height: 26px"
            :title="
              keybindings.withChord(
                claudeChangelog.hasUnread
                  ? $t('sidebar.settingsWithUpdate')
                  : $t('sidebar.settings'),
                'view.settings'
              )
            "
            :aria-label="
              claudeChangelog.hasUnread ? $t('sidebar.settingsWithUpdate') : $t('sidebar.settings')
            "
            @click="ui.openDialog('settings')"
          >
            <Settings :size="14" :stroke-width="1.5" />
          </button>
          <span
            v-if="claudeChangelog.hasUnread"
            class="bg-accent"
            style="
              position: absolute;
              top: 3px;
              right: 3px;
              width: 6px;
              height: 6px;
              border-radius: 100%;
              pointer-events: none;
            "
            aria-hidden="true"
          />
        </div>
      </div>
    </footer>

    <!-- Drop-to-pin affordance (design.md — "Dropping a folder onto the
         sidebar"), dimmed against the sidebar's own surface. -->
    <FolderDropOverlay v-if="dragOver" scrim="sidebar" />
  </aside>
</template>
