<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArchiveRestore } from '@lucide/vue'
import Sidebar from './components/Sidebar.vue'
import TerminalPane from './components/TerminalPane.vue'
import TabWindowStrip from './components/TabWindowStrip.vue'
import MissionDropdown from './components/MissionDropdown.vue'
import StatusFooter from './components/StatusFooter.vue'
import EmptyState from './components/EmptyState.vue'
import FolderView from './components/FolderView.vue'
import { sessionTitle } from './lib/session-label'
import { openAllNotes, openTodayNote } from './lib/notes'
import TabLayout from './components/TabLayout.vue'
import { useTabsStore } from './stores/tabs'
import { groupsInOrder } from './lib/tab-layout'
import { hasTabs, hostIdFor, sessionTabOf } from './lib/tab-groups'
import {
  closeTabOf,
  focusTabOf,
  folderOfSession,
  folderOnScreen,
  installTabSync,
  keyboardBackFromPage
} from './lib/tab-sync'
import { installPaneTabSync } from './lib/pane-tab-sync'
import { watchClosedTabs } from './lib/tab-reopen'
import {
  currentRegion,
  focusRegionWithPage,
  followPagePointer,
  type PageFocusDeps
} from './lib/tab-focus'
import {
  closeActiveTabOf,
  openNewTabMenuOf,
  reopenTabOf,
  splitActiveGroupOf,
  stepTab,
  stepTabOf
} from './lib/tab-keys'
import { tabShortcutBindings } from './composables/useTabShortcuts'
import { isPaneTab } from './lib/pane-tabs'
import { installViewTabs, isViewTab } from './lib/view-tabs'
import { installMissionAnchor } from './lib/mission-anchor'
import type { BoardPictureRequest } from './lib/canvas-picture'
import Onboarding from './components/Onboarding.vue'
import AddFolderDialog from './components/AddFolderDialog.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import ClaudeBootDialog from './components/ClaudeBootDialog.vue'
import NewSessionDialog from './components/NewSessionDialog.vue'
import WorkerDialog from './components/WorkerDialog.vue'
import { useWorkersStore } from './stores/workers'
import RemoveWorktreeDialog from './components/RemoveWorktreeDialog.vue'
import NewWorktreeDialog from './components/NewWorktreeDialog.vue'
import NewFolderDialog from './components/NewFolderDialog.vue'
import OpenSubfolderDialog from './components/OpenSubfolderDialog.vue'
import RenameFolderDialog from './components/RenameFolderDialog.vue'
import NotesPickerDialog from './components/NotesPickerDialog.vue'
import TrustedHostsDialog from './components/TrustedHostsDialog.vue'
import RenameRepoDialog from './components/RenameRepoDialog.vue'
import MemoryLocationDialog from './components/MemoryLocationDialog.vue'
import SessionMenu from './components/SessionMenu.vue'
import SidebarHiddenPopover from './components/SidebarHiddenPopover.vue'
import FolderMenu from './components/FolderMenu.vue'
import SessionPreview from './components/SessionPreview.vue'
import FolderPreview from './components/FolderPreview.vue'
import CommandPalette from './components/CommandPalette.vue'
import McpConfirmOverlay from './components/McpConfirmOverlay.vue'
import ToastStack from './components/ToastStack.vue'
import TooltipLayer from './components/TooltipLayer.vue'
import TakeoverHost from './components/TakeoverHost.vue'
import { useThemeStore } from './stores/theme'
import { useSessionsStore } from './stores/sessions'
import { useWalkStore } from './stores/walk'
import { formatWindowTitle } from './stores/attention'
import { useUiStore, KEEP_TOAST, SETTINGS_TAB_IDS } from './stores/ui'
import { useHelpersStore, isAgentTerminalPane } from './stores/helpers'
import { useLayoutStore } from './stores/layout'
import { useClaudeChangelogStore } from './stores/claudeChangelog'
import { useCompanionStore } from './stores/companion'
import {
  useShortcuts,
  pushScope,
  popScope,
  activeScope,
  createShieldListener,
  type ShortcutBinding
} from './composables/useShortcuts'
import { closeTakeoverBinding, installKeyOrigin } from './lib/takeover-esc'
import { isMac } from './lib/platform'
import { sessionCloseEnabled } from './lib/session-close-guard'
import { useKeybindingsStore } from './stores/keybindings'
import { useBrowserStore } from './stores/browser'
import { useFolderActions } from './composables/useFolderActions'
import {
  useSessionActions,
  forkKeysGuard,
  type SessionAction
} from './composables/useSessionActions'
import { useSidebarActions } from './composables/useSidebarActions'
import {
  useFolderMenuActions,
  type FolderAction,
  type RepoGroupAction
} from './composables/useFolderMenuActions'
import { notInTextEntry, isTextEntryTarget } from './lib/text-entry'
import {
  DESCRIPTOR_BY_ID,
  defaultKeysFor,
  type ShortcutActionId
} from '../../main/keybindings-core'
import {
  useTerminalFocus,
  focusedRegionId,
  focusRegion,
  closeRegion
} from './composables/useTerminalFocus'
import {
  paneRing,
  focusPaneStep,
  togglePaneMaximize,
  closeFocusedPane,
  toggleTerminal,
  MAIN_REGION,
  type PaneCommandDeps
} from './lib/pane-ring'
import { startFleetArrival } from './lib/fleet-arrival'
import type { Session } from './stores/sessions'
import type { UserProject } from '../../preload'

// Canvas map S-4: the e2e suite calls the function `view_canvas` draws with, to compare what it
// drew with the pane (`tests/e2e/ci/canvas-picture.spec.ts`). It only draws the board it is given.
// Compiled in only by a build with `VITE_HARNU_E2E=1`, which the e2e job makes.
if (import.meta.env.VITE_HARNU_E2E === '1') {
  Object.assign(window, {
    // Imported when asked for, so the picture code stays out of the start-up bundle.
    __harnuCanvasPicture: (request: BoardPictureRequest) =>
      import('./lib/canvas-picture').then((m) => m.drawBoardPicture(request))
  })
}

const { t } = useI18n()

useThemeStore()
const sessions = useSessionsStore()
const workers = useWorkersStore()
const ui = useUiStore()
// Tabs shell S-4: the Fleet panel opens by itself when a session the operator cannot see stops.
onUnmounted(startFleetArrival(sessions, ui))
const helpers = useHelpersStore()
const tabs = useTabsStore()
// Guided walks S-7: the Mission dropdown's "Test it" asks this store whether a walk can start and starts it.
useWalkStore().installEntry()
const layout = useLayoutStore()
const claudeChangelog = useClaudeChangelogStore()
const companion = useCompanionStore()
// T1 P2: resolved keybindings (defaults ← keybindings.json). Seeded with
// defaults synchronously; `keybindings.init()` (main.ts) loads the file, and
// `useShortcuts` below re-keys its renderer watchers whenever `resolved` changes.
const keybindings = useKeybindingsStore()
const browser = useBrowserStore()
// T564 U1: main events, the native-overlay watcher and the forwarded-chord set (idempotent).
browser.start()
const folderActions = useFolderActions()
// T486 §3.2 / §3.3: the Session menu's and the sidebar header's own functions.
const sessionActions = useSessionActions()
const sidebarActions = useSidebarActions()
// T486 §3.4: the Folder menu's and the repo-group menu's own functions.
const folderMenuActions = useFolderMenuActions()

// T22: any interactive overlay shadows global shortcuts. One aggregate boolean
// (NOT per-surface pushes) so exactly one 'modal' is ever on the stack — the
// palette-over-dialog mutex transition keeps the union true, so we push/pop only
// on the real idle↔overlay edge. `preview` is excluded (decorative, no keys).
//
// The sidebar's dock (approvals included) is deliberately ABSENT from this union: it is
// part of a column that is on screen essentially always, not an overlay, so listing it
// would pin the 'modal' scope and kill every global shortcut in the app.
const anyOverlayOpen = computed(
  () =>
    ui.dialog !== null ||
    ui.palette.open ||
    ui.menu.open ||
    ui.folderMenu.open ||
    ui.sidebarHiddenPopover.open
)
watch(anyOverlayOpen, (open) => {
  if (open) pushScope('modal')
  else popScope('modal')
})

watch(
  () => helpers.currentWorktreePath,
  async (wt) => {
    if (wt) await helpers.ensureLoaded(wt)
  },
  { immediate: true }
)

// Out-of-window attention signal (attention-badge spec): the needs-input count in
// the window title + the OS dock/taskbar badge. `immediate` so the base title
// replaces index.html's static one and the badge clears (0) at boot.
watch(
  () => sessions.attentionCount,
  (n) => {
    document.title = formatWindowTitle(n, t('app.name'), t('window.titleAttentionPrefix', { n }))
    window.api.setAttentionBadge(n)
  },
  { immediate: true }
)

/**
 * Shared `terminalFocused` flag — flipped by `TerminalPane.vue` on the
 * xterm-managed element's `focusin`/`focusout` DOM events. Read here by the
 * `session.close` binding's `enabled` precondition so that, on Linux and
 * Windows, Ctrl+W reaches xterm/PTY (where it deletes the word before the
 * cursor) instead of closing the tab. On macOS ⌘W closes the tab regardless.
 *
 * See `findings/07-shortcuts-palette.md` §2 (matrix row "⌘W") and §8 (xterm
 * focus gotcha) for the rationale; `useTerminalFocus.ts` documents the
 * singleton + DOM-event design.
 */
const { terminalFocused } = useTerminalFocus()

// ── Sidebar resize handle (issue #8) ──────────────────────────────────────
// Mirrors the helper-pane divider mold (onMainDivider* above) but drives an
// absolute pixel width persisted globally in `layout` rather than a per-
// worktree ratio. The store clamps to [200, 480] (design.md §4), so we forward
// the raw `clientX` delta without bounds-checking here.
let sidebarDragStart: { startX: number; startWidth: number } | null = null

function onSidebarDividerMouseDown(ev: MouseEvent): void {
  ev.preventDefault()
  sidebarDragStart = { startX: ev.clientX, startWidth: layout.sidebarWidth }
  document.addEventListener('mousemove', onSidebarDividerMouseMove)
  document.addEventListener('mouseup', onSidebarDividerMouseUp)
}

function onSidebarDividerMouseMove(ev: MouseEvent): void {
  if (!sidebarDragStart) return
  const deltaX = ev.clientX - sidebarDragStart.startX
  layout.setSidebarWidth(sidebarDragStart.startWidth + deltaX)
}

function onSidebarDividerMouseUp(): void {
  sidebarDragStart = null
  document.removeEventListener('mousemove', onSidebarDividerMouseMove)
  document.removeEventListener('mouseup', onSidebarDividerMouseUp)
}

// BUG-257: not while the folder model is still loading — a cold boot is "loading", not "empty".
// Nor over a file that a bot's screen opened: the bot's folder is not in the sidebar.
const fileIsOpen = computed(() => {
  const path = sessions.selectedFolderPath
  return !!path && !!tabs.layouts[path] && hasTabs(tabs.layoutOf(path))
})
const showOnboarding = computed(
  () =>
    sessions.folders.length === 0 &&
    !sessions.foldersLoading &&
    !sessions.foldersScanFailed &&
    !fileIsOpen.value
)
/**
 * Tabs shell S-5 — the folder whose tab layout is on screen (the selected folder, else the selected session's), and
 * that layout. The selection and the layout are kept in step by `lib/tab-sync.ts`.
 */
installTabSync()
// Tabs shell S-11: every tab that goes away can be reopened (`Cmd+Shift+T`).
watchClosedTabs()
// Tabs shell S-6: every side pane is a tab of its folder's layout.
installPaneTabSync()
installViewTabs()
// The Mission dropdown hangs from the focused session's tab (tabs shell S-10): mounted once below.
installMissionAnchor()
const tabsFolder = computed(() => (showOnboarding.value ? null : folderOnScreen(sessions)))
// Expand to window is per visit (design.md §6 "Expanding a group to the window → State"): leaving the folder ends it.
watch(tabsFolder, (_now, before) => {
  if (before) tabs.exitExpand(before)
})
const tabsLayoutLoaded = computed(() => !!tabsFolder.value && !!tabs.layouts[tabsFolder.value])
const tabsHaveTabs = computed(
  () => tabsLayoutLoaded.value && hasTabs(tabs.layoutOf(tabsFolder.value!))
)
// T212: a selected FOLDER renders its own view. It ranks BELOW the takeovers
// (see `tabsForeground`'s priority, BUG-103), so opening the Roadmap
// board from a folder shows the board, and closing it returns here — the
// folder selection was never lost. Tabs shell S-5 (D-3): a folder whose layout has tabs shows them instead; the
// Folder View fills only an empty layout, once it is read. S-7: it also stays while an agent's first tab is held
// behind it, until the operator asks for the tabs.
const showFolder = computed(
  () =>
    !showOnboarding.value &&
    !!sessions.selectedFolderPath &&
    tabsLayoutLoaded.value &&
    (!tabsHaveTabs.value || tabs.isFolderViewHeld(tabsFolder.value!))
)
/**
 * Tabs shell S-10, G-3: the Folder View is on screen with no tab strip, so the window strip above it carries the
 * folder's `+` and dots (a full-area view over it hides them).
 */
const folderStrip = computed(() => showFolder.value && !showActiveView.value && !!tabsFolder.value)
const showEmpty = computed(
  () => !showOnboarding.value && !sessions.selectedId && !sessions.selectedFolderPath
)
// T80 S1 / T297 U2 (T299): the full-area takeovers are born from ONE
// registry-backed `ui.activeView` (see `stores/ui.ts`'s `VIEW_REGISTRY`), all
// global, so none takes the onboarding gate. Tabs shell S-8: the Roadmap board,
// the PR stack and Review are tabs of their folder now (`lib/view-tabs.ts`),
// drawn by the folder's `TabPaneLayer`. BUG-102: every
// session-focus path (select, mint, fork, folder terminal) routes through
// `sessions.select()`, which already calls `ui.closeAllTakeovers()` — so
// whichever of these is open closes at the source, with no App-level watcher
// needed to rescue it after the fact.
// T47 P6 S2: the Usage Dashboard takeover, opened from the footer fleet pill's
// "Open full dashboard" link. Global (not per-repo/folder), so no onboarding
// gate — it's only ever open via an explicit user action.
const showUsageDashboard = computed(() => ui.activeView?.id === 'usageDashboard')
// T127 S2: the System Monitor takeover, opened via `ui.openSystemMonitor()`.
// Same shape as `showUsageDashboard` — global, no onboarding gate.
const showSystemMonitor = computed(() => ui.activeView?.id === 'systemMonitor')
// Reaper PR3: the Cleanup takeover, opened via `ui.openCleanup()`.
// Same shape as `showUsageDashboard` — global, no onboarding gate.
const showCleanup = computed(() => ui.activeView?.id === 'cleanup')
// T295: the Scheduler takeover, opened via `ui.openScheduler()`. Same shape as
// `showUsageDashboard` — global (a worker names its own folder), no onboarding gate.
const showScheduler = computed(() => ui.activeView?.id === 'scheduler')
// T331: the Containers takeover, opened from its footer pill. Global like
// Cleanup (every docker stack on the machine), so no onboarding gate.
const showContainers = computed(() => ui.activeView?.id === 'containers')
/**
 * Whether ANY of the full-area takeovers should render right now — the single `v-if`
 * `<TakeoverHost />` sits behind (T297/T299). The views are mutually exclusive by
 * construction (`ui.activeView` can only ever be one id). Hand-kept: a new
 * full-area view adds its gate here.
 */
const showActiveView = computed(
  () =>
    showCleanup.value ||
    showUsageDashboard.value ||
    showSystemMonitor.value ||
    showScheduler.value ||
    showContainers.value
)

/**
 * Whether the tab groups are the FOREGROUND layer (BUG-103 kept them mounted under every cover): a folder's layout is
 * on screen and no takeover or Folder View sits over it. The cloud panel of a cloud session is drawn inside its group.
 */
const tabsForeground = computed(
  () => !!tabsFolder.value && !showActiveView.value && !showFolder.value
)
/** The window strip shows (no tab strip on screen, tabs shell S-10): kept in step with its `v-if` in the template. */
const windowStrip = computed(
  () => folderStrip.value || (!tabsForeground.value && (isMac || layout.sidebarCollapsed))
)
/** One of the covers over the tab groups is drawn: a full-area view, onboarding, the Folder View or the empty state. */
const coverShown = computed(
  () => showActiveView.value || showOnboarding.value || showFolder.value || showEmpty.value
)
/**
 * BUG-103 companion fix: since the groups do not unmount when a takeover/folder covers them, a focused xterm helper
 * textarea would otherwise keep DOM focus (and keep receiving keystrokes) after its layer goes invisible. The
 * wrapper's `:inert` is the primary fix; this watch is the explicit backstop jsdom relies on
 * (`tests/terminal-pane-always-mounted.test.ts`).
 */
watch(tabsForeground, (foreground) => {
  if (foreground) return
  const active = document.activeElement as HTMLElement | null
  if (active?.closest('.xterm')) active.blur()
})
/** The expanded group hides the sidebar while its layout is in the foreground. */
const expandedToWindow = computed(
  () => tabsForeground.value && !!tabsFolder.value && !!tabs.expandedGroupOf(tabsFolder.value)
)
const sidebarHidden = computed(() => layout.sidebarCollapsed || expandedToWindow.value)

// A gesture that opens the dock (design.md §6 "Bottom dock") has to show the sidebar: an
// expand-to-window hides it without collapsing it, so leave that view too.
watch(
  () => layout.sidebarRevealRequest,
  () => {
    const folder = tabsFolder.value
    if (folder && expandedToWindow.value) tabs.exitExpand(folder)
  }
)

// Layout motion (design.md §7): an expand, a maximize or a sidebar collapse is a layout state change.
watch(
  [
    expandedToWindow,
    () => (tabsFolder.value ? tabs.maximizedGroupOf(tabsFolder.value) : null),
    () => layout.sidebarCollapsed
  ],
  () => void layout.beginLayoutMotion(),
  { flush: 'pre' }
)

/**
 * Resolve the most recently modified session across every project / worktree.
 * Used by the `session.resumeLast` shortcut — picks the top of `allSessions`
 * sorted by ISO `modified` desc. Returns `null` when no sessions exist (the
 * shortcut becomes a silent no-op in that case).
 */
function mostRecentSession(): Session | null {
  let best: Session | null = null
  for (const s of sessions.allSessions) {
    // "Resume last session" is about Claude sessions — skip folder terminals.
    if (s.isShellTerminal) continue
    if (!best || s.modified > best.modified) best = s
  }
  return best
}

/**
 * Action handlers registered against the shortcut dispatch table. Each entry
 * here is the renderer-side counterpart to a menu accelerator emitted by
 * `src/main/menu.ts`. The OS menu emits `shortcut:fired` for these IDs at the
 * OS level (so xterm.js cannot intercept), and the renderer ALSO binds the
 * same chord via `useMagicKeys` (the `keys` field) as defensive double-bind
 * in case the menu fails to fire — e.g. on Linux WMs that drop accelerators,
 * or under HMR where the menu briefly detaches.
 *
 * The action IDs match the `ShortcutActionId` union in `keybindings-core.ts`
 * 1:1. `app.devtools`, `app.fullscreen`, and `app.quit` are NOT
 * listed here — they're handled directly in the main process (see menu.ts
 * `click:` blocks) and the renderer has nothing useful to add. `app.openKeybindings`
 * IS listed (T1 P5): it is reserved, but opening a helper pane is renderer work,
 * so the menu item / ⌘⌥K chord routes here.
 *
 * Every `keys:` below comes from `kb(id)` — the resolved (override-aware) chord
 * from the keybindings store, which is seeded with the canonical defaults from
 * `keybindings-core.ts` so this is correct even before `keybindings.json` loads.
 * The second argument to `useShortcuts` keeps the renderer-level chord watchers
 * re-keyed as overrides change at runtime.
 */
/**
 * `enabled` + `handler` for a Session-menu action on the SELECTED session:
 * enabled only when the menu would show that item for it (§3.10).
 */
function onSelected(action: SessionAction): { enabled: () => boolean; handler: () => void } {
  return {
    enabled: () => sessionActions.selectedFor(action) !== null,
    handler: () => {
      const id = sessionActions.selectedFor(action)
      if (id) sessionActions.run[action](id)
    }
  }
}

/**
 * `enabled` + `handler` for a Folder-menu action on the ACTIVE folder: enabled
 * only when the menu would show that item for it (§3.10).
 */
function onActiveFolder(action: FolderAction): { enabled: () => boolean; handler: () => void } {
  return {
    enabled: () => folderMenuActions.activeFor(action) !== null,
    handler: () => {
      const path = folderMenuActions.activeFor(action)
      if (path) folderMenuActions.run[action](path)
    }
  }
}

/**
 * `enabled` + `handler` for a repo-group menu action on the cursor's group row,
 * else the group holding the active folder (§3.10).
 */
function onGroup(action: RepoGroupAction): { enabled: () => boolean; handler: () => void } {
  return {
    enabled: () => folderMenuActions.groupFor(action) !== null,
    handler: () => {
      const group = folderMenuActions.groupFor(action)
      if (group) folderMenuActions.group[action](group)
    }
  }
}

// T486 §6.1 — records where each key press starts (window capture, ahead of every
// field), so `view.closeTakeover`'s key guard can tell an Esc typed in a text field
// even when that field blurs itself on Esc before the binding runs.
onUnmounted(installKeyOrigin())

/**
 * T486 U5b — what the pane commands (`lib/pane-ring.ts`) act through: the ring
 * over what is on screen, the pane-focus registry, and the helpers / layout / ui
 * stores. `afterRender` waits a tick, so a pane revealed or restored by the same
 * command is mounted (and registered) before it is focused.
 */
/**
 * Tabs shell S-11 (AC-42): a browser page is a native view that holds the keyboard apart from the app. F6 into a
 * page's group hands the page the keyboard; F6 from a page (main forwards it) takes it back to the app first.
 */
const pageFocus: PageFocusDeps = {
  hasFocus: () => document.hasFocus(),
  pageWithKeyboard: () => browser.forwardingFrom(),
  isPage: (id) => {
    const folder = tabsFolder.value
    return !!folder && tabs.layoutOf(folder).tabs[id]?.kind === 'browser'
  },
  focusApp: () => window.api.browserFocusApp(),
  focusPage: (id) => window.api.browserFocusPage(id),
  focusRegion
}
// A real click in a page makes its group the active one.
window.api.onBrowserPagePointerDown?.(({ paneId }) => followPagePointer(paneId))
// A page that held the keyboard went away: what the folder on screen shows takes it (S-11 delta 1, AC-41).
window.api.onBrowserKeyboardBack?.(() => void keyboardBackFromPage())

const paneDeps: PaneCommandDeps = {
  // Tabs shell S-6: F6 walks the groups; a group's region is its shown tab's (a pane's own, or the session host's).
  ring: () =>
    paneRing({
      mainForeground: tabsForeground.value,
      mainRegions: groupRegions(),
      stackShown: false,
      helperCollapsed: false,
      paneIds: [],
      maximizedId: null
    }),
  current: () => currentRegion(pageFocus, focusedRegionId()),
  main: () => activeGroupRegion() ?? MAIN_REGION,
  focus: (id) => void focusRegionWithPage(pageFocus, id),
  close: (id) => closeRegion(id),
  worktree: () => tabsFolder.value,
  panes: () =>
    (tabsFolder.value ? (helpers.byWorktree.get(tabsFolder.value)?.panes ?? []) : []).map((p) => ({
      id: p.id,
      type: p.type,
      agentOwned: isAgentTerminalPane(p)
    })),
  // Tabs shell S-6: a pane maximizes with its group; the "maximized pane" is the tab the maximized group shows.
  maximizedId: () => {
    const folder = tabsFolder.value
    const g = folder ? tabs.maximizedGroupOf(folder) : null
    return folder && g ? (tabs.layoutOf(folder).groups[g]?.activeTabId ?? null) : null
  },
  toggleMaximize: (wt, paneId) => {
    const g = Object.values(tabs.layoutOf(wt).groups).find((x) => x.tabOrder.includes(paneId))
    if (g) tabs.toggleMaximize(wt, g.id)
  },
  addShell: (wt) => void helpers.addShellHelper(wt, wt),
  // Tabs shell S-6: no panel is left to collapse. "Toggle terminal" from the terminal shows the tab used before it.
  setHelperCollapsed: (collapsed) => {
    const folder = tabsFolder.value
    if (collapsed && folder) showPreviousTab(folder)
  },
  show: (wt, paneId) => focusTabOf(wt, paneId),
  closeCoveringTakeover: () => {
    if (ui.activeView) ui.closeAllTakeovers()
  },
  blur: () => (document.activeElement as HTMLElement | null)?.blur(),
  afterRender: (fn) => void nextTick(fn)
}

/** Show the tab of the active group used before the one shown (toggle terminal, from the terminal). */
function showPreviousTab(folder: string): void {
  const l = tabs.layoutOf(folder)
  const g = l.groups[l.activeGroupId]
  const prev = g?.recentTabIds.find((id) => id !== g.activeTabId && l.tabs[id])
  if (prev) focusTabOf(folder, prev)
}

/**
 * T628 — the expanded view: Esc exits it. A window listener in the bubble phase, so a dialog, a menu
 * or a text field that already took the key keeps it, and a terminal (xterm stops the event) keeps
 * its own Esc: Claude Code cancels with it. A terminal exits with the button or ⌘⇧M.
 */
function onExpandEscape(ev: KeyboardEvent): void {
  if (ev.key !== 'Escape' || ev.defaultPrevented) return
  const folder = tabsFolder.value
  if (!folder || !tabs.expandedGroupOf(folder)) return
  if (anyOverlayOpen.value || isTextEntryTarget()) return
  if (ev.target instanceof Element && ev.target.closest('.xterm')) return
  tabs.exitExpand(folder)
}
onMounted(() => window.addEventListener('keydown', onExpandEscape))
onUnmounted(() => window.removeEventListener('keydown', onExpandEscape))

/** `pane.toggleMaximize` (⌘⇧M): while a pane is expanded it exits the expanded view instead. */
function onToggleMaximizeChord(): void {
  const folder = tabsFolder.value
  if (folder && tabs.expandedGroupOf(folder)) {
    tabs.exitExpand(folder)
    return
  }
  const group = folder ? groupOfRegion(focusedRegionId()) : null
  if (folder && group && tabsForeground.value) {
    tabs.toggleMaximize(folder, group)
    return
  }
  togglePaneMaximize(paneDeps)
}

/** Tabs shell S-5 — the focus regions of the groups on screen, in tree order (F6 walks them). */
function groupRegions(): string[] {
  const folder = tabsFolder.value
  if (!folder) return []
  const l = tabs.layoutOf(folder)
  // A maximized or expanded group covers the others: F6 walks only it, never a group hidden under it.
  const max = tabs.maximizedGroupOf(folder)
  if (max) return [regionOfGroup(folder, max)]
  return groupsInOrder(l).map((g) => regionOfGroup(folder, g.id))
}

/** A group's focus region: its shown pane tab's own region, else its session host's. */
function regionOfGroup(folder: string, groupId: string): string {
  const l = tabs.layoutOf(folder)
  const shown = l.groups[groupId]?.activeTabId
  return shown && (isPaneTab(l.tabs[shown]) || isViewTab(l.tabs[shown]))
    ? shown
    : hostIdFor(folder, groupId)
}

/** The focus region of the active group, or null without one. */
function activeGroupRegion(): string | null {
  const folder = tabsFolder.value
  if (!folder) return null
  const l = tabs.layoutOf(folder)
  return l.groups[l.activeGroupId] ? regionOfGroup(folder, l.activeGroupId) : null
}

/** The group whose focus region is `region`, or null when it is not a group of the folder on screen. */
function groupOfRegion(region: string | null): string | null {
  const folder = tabsFolder.value
  if (!folder || !region) return null
  return (
    groupsInOrder(tabs.layoutOf(folder)).find((g) => regionOfGroup(folder, g.id) === region)?.id ??
    null
  )
}

/** The pane or view tab of the folder on screen whose region holds the focus, or null. */
function focusedPaneTab(): { folder: string; tabId: string } | null {
  const folder = tabsFolder.value
  const region = focusedRegionId()
  if (!folder || !region) return null
  const tab = tabs.layoutOf(folder).tabs[region]
  return isPaneTab(tab) || isViewTab(tab) ? { folder, tabId: region } : null
}

/**
 * `session.close` (⌘W) — close the tab of the selected session (spec "Closing"). The session keeps running; the
 * group shows the tab used before it, and the selection follows.
 */
/** Whether the active group of the folder on screen shows a tab. */
function activeTabOnScreen(): boolean {
  const folder = tabsFolder.value
  if (!folder || !tabs.layouts[folder]) return false
  const l = tabs.layoutOf(folder)
  return !!l.groups[l.activeGroupId]?.activeTabId
}

function closeSelectedSessionTab(): void {
  // Tabs shell S-6: a pane tab that holds the focus is the tab on screen; the session tab may sit hidden behind it.
  const pane = focusedPaneTab()
  if (pane) {
    closeTabOf(pane.folder, pane.tabId)
    return
  }
  // Tabs shell S-11 (spec "Keyboard"): Cmd+W closes the active tab of the active group, whatever it shows.
  const onScreen = tabsFolder.value
  if (onScreen && activeTabOnScreen()) {
    closeActiveTabOf(onScreen)
    return
  }
  const id = sessions.selectedId
  const folder = id ? folderOfSession(sessions, id) : null
  const tab = folder && id ? sessionTabOf(tabs.layoutOf(folder), id) : undefined
  if (folder && tab) closeTabOf(folder, tab.id)
  else sessions.clearSelection()
}

/** `pane.expandToWindow` (unbound): expand the active group to the window, or leave the expanded view. */
function onExpandToWindow(): void {
  const folder = tabsFolder.value
  if (!folder) return
  const l = tabs.layoutOf(folder)
  if (tabs.expandedGroupOf(folder) || !l.groups[l.activeGroupId]) {
    tabs.exitExpand(folder)
    return
  }
  const focused = focusedRegionId()
  tabs.toggleExpand(folder, l.activeGroupId)
  if (focused) void nextTick(() => void focusRegion(focused))
}

function kb(id: ShortcutActionId): string | undefined {
  return keybindings.chordFor(id) ?? defaultKeysFor(DESCRIPTOR_BY_ID[id], isMac) ?? undefined
}

/** Run `fn` on the folder on screen, when there is one (the tab keys act on its active group). */
function onTabsFolder(fn: (folder: string) => void): () => void {
  return () => {
    const folder = tabsFolder.value
    if (folder) fn(folder)
  }
}

useShortcuts(
  [
    // Tabs shell S-11 (spec "Keyboard"): next, previous, close and reopen are shielded, so they work from a
    // terminal, and a browser page forwards them.
    ...tabShortcutBindings(kb, {
      next: onTabsFolder((f) => stepTabOf(f, 1)),
      prev: onTabsFolder((f) => stepTabOf(f, -1)),
      canStep: () => {
        const f = tabsFolder.value
        return !!f && !!tabs.layouts[f] && stepTab(tabs.layoutOf(f), 1) !== null
      },
      close: onTabsFolder(closeActiveTabOf),
      reopen: onTabsFolder((f) => void reopenTabOf(f)),
      splitRight: onTabsFolder((f) => splitActiveGroupOf(f, 'row')),
      splitDown: onTabsFolder((f) => splitActiveGroupOf(f, 'column')),
      newMenu: onTabsFolder(openNewTabMenuOf)
    }),
    {
      id: 'session.new',
      scope: 'global',
      keys: kb('session.new'),
      // U-1.5: spawn a synthetic session entry whose terminal pane will run
      // `claude` (no args) in the resolved worktree's cwd. The store helper
      // picks the worktree of the current selection, falling back to the main
      // worktree of the first project. CommandPalette's `session.new` action
      // calls the same helper so the two routes stay in lockstep. Silent
      // no-op (with a console.warn) when the sidebar is empty.
      handler: () => {
        sessions.newSessionInCurrentContext()
      }
    },
    {
      id: 'app.search',
      scope: 'global',
      keys: kb('app.search'),
      handler: () => ui.openPalette()
    },
    {
      // T1 P5 — open keybindings.json in a MarkdownPane helper pane. Reserved
      // (its chord can't be rebound), but the open is renderer work. The native
      // View → "Open keybindings.json" item emits the same id over `shortcut:fired`.
      id: 'app.openKeybindings',
      scope: 'global',
      keys: kb('app.openKeybindings'),
      handler: () => keybindings.openInEditor()
    },
    {
      // The approvals chord: the dock's Needs you section, expanding a collapsed sidebar;
      // pressed again it folds the section. A pane expanded to the window hides the sidebar,
      // so an open section is not on screen there and the chord opens instead of folding.
      id: 'inbox.toggle',
      scope: 'global',
      keys: kb('inbox.toggle'),
      handler: () => (expandedToWindow.value ? layout.openNeedsYou() : layout.toggleNeedsYou())
    },
    // --- T486 §3.5: the footer popovers and the Mission dropdown. Unbound. Each runs its button's own
    // call; a popover is enabled only while its anchor is on screen (the Mission dropdown's is the focused
    // session's tab, `lib/mission-anchor.ts`),
    // and its open flag lives in the ui store, so the popover's own Esc still closes it.
    {
      // "Open approvals": opens, never folds.
      id: 'inbox.open',
      scope: 'global',
      keys: kb('inbox.open'),
      handler: () => layout.openNeedsYou()
    },
    {
      id: 'view.activity',
      scope: 'global',
      keys: kb('view.activity'),
      enabled: () => ui.popoverAnchors.activity,
      handler: () => ui.togglePopover('activity')
    },
    {
      id: 'view.missionProgress',
      scope: 'global',
      keys: kb('view.missionProgress'),
      enabled: () => ui.popoverAnchors.missionProgress,
      handler: () => ui.togglePopover('missionProgress')
    },
    {
      id: 'view.pastedImages',
      scope: 'global',
      keys: kb('view.pastedImages'),
      enabled: () => ui.popoverAnchors.pastedImages,
      handler: () => ui.togglePopover('pastedImages')
    },
    {
      id: 'view.claudeStatus',
      scope: 'global',
      keys: kb('view.claudeStatus'),
      enabled: () => ui.popoverAnchors.claudeStatus,
      handler: () => ui.togglePopover('claudeStatus')
    },
    {
      id: 'view.usagePanel',
      scope: 'global',
      keys: kb('view.usagePanel'),
      enabled: () => ui.popoverAnchors.usagePanel,
      handler: () => ui.togglePopover('usagePanel')
    },
    {
      id: 'view.toggleSidebar',
      scope: 'global',
      // Collapse/expand the left folder/session sidebar ("full screen for the
      // terminal"). ⌘B / Ctrl+B, mirroring VS Code's primary-sidebar toggle.
      // Owned by the OS menu (menu.ts `&View`) so the accelerator is consumed
      // BEFORE xterm sees it — ⌘/Ctrl chords bound at the menu level are the
      // only ones the terminal pane can't intercept (see menu.ts header). This
      // `keys` entry is the defensive renderer fallback for WMs that drop the
      // accelerator, exactly like `session.new` / `app.search`.
      keys: kb('view.toggleSidebar'),
      // While a group is expanded the sidebar is off screen whatever its flag says: bring it back (BUG-334).
      handler: () => (expandedToWindow.value ? layout.revealSidebar() : layout.toggleSidebar())
    },
    {
      // Session navigation history (docs/specs/2026-10-06-session-nav-history.md
      // §5.4), rebindable since T486 U5a. Shielded: the shield listener below is
      // the only key path (no `useMagicKeys` watcher). Off macOS it only stops the
      // chord, and the OS menu (menu.ts `&Session`) dispatches; on macOS the
      // shield dispatches itself. The mouse side buttons are wired separately
      // (`onNavMouseButton`).
      id: 'nav.back',
      scope: 'global',
      keys: kb('nav.back'),
      handler: () => sessions.goBack()
    },
    {
      id: 'nav.forward',
      scope: 'global',
      keys: kb('nav.forward'),
      handler: () => sessions.goForward()
    },
    // T486 §3.7 / §8 — the pane focus ring. F6 / ⇧F6 and the terminal toggle are
    // shielded: the shield listener below is their only key path, so they work
    // from inside a terminal (and from a text field). Inert under `'modal'`.
    {
      id: 'pane.focusNext',
      scope: 'global',
      keys: kb('pane.focusNext'),
      handler: () => focusPaneStep(paneDeps, 1)
    },
    {
      id: 'pane.focusPrev',
      scope: 'global',
      keys: kb('pane.focusPrev'),
      handler: () => focusPaneStep(paneDeps, -1)
    },
    {
      // ⌘⇧M / Ctrl+Shift+M — bubbles out of xterm, so no shield is needed.
      id: 'pane.toggleMaximize',
      scope: 'global',
      keys: kb('pane.toggleMaximize'),
      handler: onToggleMaximizeChord
    },
    {
      // T628 — unbound. Expand the focused helper pane to the window, or leave the expanded view.
      id: 'pane.expandToWindow',
      scope: 'global',
      keys: kb('pane.expandToWindow'),
      handler: onExpandToWindow
    },
    {
      // Unbound. Runs the focused pane's own close (discard guards hold).
      id: 'pane.close',
      scope: 'global',
      keys: kb('pane.close'),
      handler: () => closeFocusedPane(paneDeps)
    },
    {
      // Unbound. Add → reveal and focus → collapse the first shell pane (§8.2);
      // Split ▸ New shell (`folder.newTerminal`) still always appends one.
      id: 'terminal.toggle',
      scope: 'global',
      keys: kb('terminal.toggle'),
      enabled: () => !!helpers.currentWorktreePath,
      handler: () => toggleTerminal(paneDeps)
    },
    {
      id: 'project.switch',
      scope: 'global',
      keys: kb('project.switch'),
      // v1: open the plain palette. v1.1 will pre-fill `>p ` so the palette
      // filters to the Projects section per finding 07 §2.
      handler: () => ui.openPalette()
    },
    {
      id: 'folder.add',
      scope: 'global',
      keys: kb('folder.add'),
      handler: () => ui.openDialog('addFolder')
    },
    {
      // Quick notes. No `enabled` gate on purpose: with no folder selected the handler shows a toast
      // steering the operator to pick one (spec §6.3), and the palette row runs the same handler.
      id: 'notes.openToday',
      scope: 'global',
      keys: kb('notes.openToday'),
      handler: () => void openTodayNote()
    },
    {
      id: 'notes.open',
      scope: 'global',
      keys: kb('notes.open'),
      handler: () => openAllNotes()
    },
    {
      // T164 — review the active folder's branch. PRD §9 Q3 (where the "review
      // this branch" affordance lives) was answered at the screen and NOT with
      // the row/folder menus: the pane is reached from the dots menu of every
      // tab strip and from each PR Stack card, both of which are already
      // branch-scoped the way the pane is (PRD D2). All three call the same door.
      id: 'view.review',
      scope: 'global',
      keys: kb('view.review'),
      enabled: () => !!sessions.activeFolderPath,
      handler: () => {
        const folder = sessions.activeFolderPath
        if (folder) ui.toggleReview(folder)
      }
    },
    // The per-folder actions (roadmap board, PR Stack, open folder, editor,
    // GitHub pulls, Explorer, terminal). They ship with no default chord —
    // `kb()` is `undefined` until the user binds one — and run the same
    // `useFolderActions` code as the strip menus and the folder menu. Each
    // no-ops with no active folder.
    {
      id: 'view.roadmap',
      scope: 'global',
      keys: kb('view.roadmap'),
      enabled: () => !!sessions.activeFolderPath,
      handler: () => folderActions.toggleRoadmap()
    },
    {
      id: 'view.prStack',
      scope: 'global',
      keys: kb('view.prStack'),
      enabled: () => !!sessions.activeFolderPath,
      handler: () => folderActions.togglePrStack()
    },
    {
      id: 'folder.openInFileManager',
      scope: 'global',
      keys: kb('folder.openInFileManager'),
      enabled: () => !!sessions.activeFolderPath,
      handler: () => folderActions.openInFileManager()
    },
    {
      id: 'folder.openInEditor',
      scope: 'global',
      keys: kb('folder.openInEditor'),
      enabled: () => !!sessions.activeFolderPath,
      handler: () => folderActions.openInEditor()
    },
    {
      id: 'folder.openGithubPulls',
      scope: 'global',
      keys: kb('folder.openGithubPulls'),
      enabled: () => !!sessions.activeFolderPath,
      handler: () => folderActions.openGithubPulls()
    },
    {
      id: 'folder.browseFiles',
      scope: 'global',
      keys: kb('folder.browseFiles'),
      enabled: () => !!sessions.activeFolderPath,
      handler: () => folderActions.browseFiles()
    },
    {
      id: 'folder.newTerminal',
      scope: 'global',
      keys: kb('folder.newTerminal'),
      enabled: () => !!sessions.activeFolderPath,
      handler: () => folderActions.newTerminal()
    },
    {
      // ⌘, / Ctrl+, — opens Settings on its default tab. While the dialog is up
      // it holds the `'modal'` scope, so a second press is inert (Esc closes).
      id: 'view.settings',
      scope: 'global',
      keys: kb('view.settings'),
      handler: () => ui.openSettings()
    },
    // T486 §3.5 — one id per Settings tab, generated from `SETTINGS_TAB_IDS` so a
    // new tab cannot ship without one. Only Keyboard Shortcuts is bound (⌘⌥S /
    // Ctrl+Alt+S, its native menu item emits the same id). With Settings already
    // open the `'modal'` scope blocks them: the dialog reads its tab only on open.
    ...SETTINGS_TAB_IDS.map((tab): ShortcutBinding => ({
      id: `view.settings.${tab}`,
      scope: 'global',
      keys: kb(`view.settings.${tab}`),
      handler: () => ui.openSettings(tab)
    })),
    {
      // Toggles the Usage Dashboard takeover. No default chord.
      id: 'view.usageDashboard',
      scope: 'global',
      keys: kb('view.usageDashboard'),
      handler: () => ui.toggleUsageDashboard()
    },
    // T486 §3.6 — Esc closes the open takeover exactly like its X (§6.1). Off
    // while a footer popover or the Mission dropdown is open (its own Esc closes it first), and
    // a press made in a text field is left to the field. Dialogs, palettes,
    // menus and the takeovers' own state take Esc before it in capture.
    {
      id: 'view.closeTakeover',
      scope: 'global',
      keys: kb('view.closeTakeover'),
      ...closeTakeoverBinding(ui)
    },
    // The footer takeovers' own toggles (the Cleanup and Scheduler pills, the heap
    // gauge; Containers has no button since T443). Unbound.
    {
      id: 'view.cleanup',
      scope: 'global',
      keys: kb('view.cleanup'),
      handler: () => ui.toggleCleanup()
    },
    {
      id: 'view.scheduler',
      scope: 'global',
      keys: kb('view.scheduler'),
      handler: () => ui.toggleScheduler()
    },
    {
      id: 'view.systemMonitor',
      scope: 'global',
      keys: kb('view.systemMonitor'),
      handler: () => ui.toggleSystemMonitor()
    },
    {
      id: 'view.containers',
      scope: 'global',
      keys: kb('view.containers'),
      handler: () => ui.toggleContainers()
    },
    {
      id: 'session.resumeLast',
      scope: 'global',
      keys: kb('session.resumeLast'),
      handler: () => {
        const target = mostRecentSession()
        if (target) sessions.select(target.sessionId)
      }
    },
    {
      id: 'session.rename',
      scope: 'global',
      // Defensive double-bind: the OS menu owns Cmd+R, but we also bind it in the renderer in case a
      // webview-controlled element swallows the menu accelerator. The store
      // flips `requestRenameFocus`; the strip that holds the focused session's
      // tab makes its title editable (tabs shell S-10).
      keys: kb('session.rename'),
      enabled: () => !!sessions.selectedId,
      handler: () => ui.triggerRenameFocus()
    },
    {
      id: 'session.close',
      scope: 'global',
      keys: kb('session.close'),
      // T-4.5: off macOS a focused terminal keeps Ctrl+W; on macOS ⌘W closes the tab from a terminal too.
      // browser-tabs S-4: a focused browser pane chrome takes the chord (macOS routes ⌘W here through the menu
      // before the pane's own key handler sees it). The rules live in `lib/session-close-guard.ts`.
      enabled: () =>
        sessionCloseEnabled({
          isMac,
          browserChromeFocused: !!browser.chromeFocusPaneId,
          terminalFocused: terminalFocused.value,
          hasTarget: !!sessions.selectedId || !!focusedPaneTab() || activeTabOnScreen()
        }),
      // Closes the selected session's tab (tabs shell S-5). We do NOT delete
      // or stop the session — the JSONL on disk, the sessions store model
      // entry and the live terminal stay intact; ⌘W is "close current tab".
      handler: () => {
        if (browser.chromeFocusPaneId) void browser.tabCloseActive(browser.chromeFocusPaneId)
        else closeSelectedSessionTab()
      }
    },
    // --- T486 §3.2: the Session menu's items, on the SELECTED session. ---
    // Unbound by default. Each runs the menu item's own function and is
    // enabled only when the menu would show that item for the selection
    // (`sessionActionVisible`). A key press from a text field is left alone.
    {
      id: 'session.newInFolder',
      scope: 'global',
      keys: kb('session.newInFolder'),
      keysGuard: notInTextEntry,
      enabled: () => !!sessions.activeFolderPath,
      handler: () => {
        const folder = sessions.activeFolderPath
        if (folder) ui.openNewSession(folder)
      }
    },
    {
      id: 'session.fork',
      scope: 'global',
      keys: kb('session.fork'),
      // Also yields inside the Diagram pane, whose own ⌘D duplicates (§3.10).
      keysGuard: forkKeysGuard,
      ...onSelected('fork')
    },
    {
      // ⌘↩ / Ctrl+↩ — the cursor's session row, else the selection (§3.10).
      id: 'session.openToSide',
      scope: 'global',
      keys: kb('session.openToSide'),
      keysGuard: notInTextEntry,
      enabled: () => sessionActions.openToSideTarget() !== null,
      handler: () => {
        const id = sessionActions.openToSideTarget()
        if (id) sessionActions.run.openToSide(id)
      }
    },
    {
      // ⇧F10 — the Session or Folder menu for the cursor row, else the
      // selection, else the active folder, anchored at the row (§8.3).
      id: 'session.contextMenu',
      scope: 'global',
      keys: kb('session.contextMenu'),
      keysGuard: notInTextEntry,
      enabled: () => sessionActions.contextMenuEnabled(),
      handler: () => {
        sessionActions.openContextMenu()
        const cursor = sessions.keyboardCursor
        if (cursor?.kind !== 'group') return
        const tree = sessions.sidebarTree.find((folder) => folder.key === cursor.id)
        if (!tree) return
        const row = document.querySelector(
          `[data-sidebar-row="${CSS.escape(`group:${tree.key}`)}"]`
        )
        const rect = row?.getBoundingClientRect()
        ui.openFolderMenu({
          projectPath: tree.primary.path,
          groupKey: tree.group?.key,
          tagKind: 'folder',
          x: rect?.left ?? 8,
          y: rect?.bottom ?? 42
        })
      }
    },
    {
      id: 'session.restart',
      scope: 'global',
      keys: kb('session.restart'),
      keysGuard: notInTextEntry,
      ...onSelected('restart')
    },
    {
      id: 'session.copyId',
      scope: 'global',
      keys: kb('session.copyId'),
      keysGuard: notInTextEntry,
      ...onSelected('copyId')
    },
    {
      id: 'session.copyTranscriptPath',
      scope: 'global',
      keys: kb('session.copyTranscriptPath'),
      keysGuard: notInTextEntry,
      ...onSelected('copyTranscriptPath')
    },
    {
      id: 'session.copyResumeCommand',
      scope: 'global',
      keys: kb('session.copyResumeCommand'),
      keysGuard: notInTextEntry,
      ...onSelected('copyResumeCommand')
    },
    {
      id: 'session.copyContextDigest',
      scope: 'global',
      keys: kb('session.copyContextDigest'),
      keysGuard: notInTextEntry,
      ...onSelected('copyContextDigest')
    },
    {
      id: 'session.toggleNoFlicker',
      scope: 'global',
      keys: kb('session.toggleNoFlicker'),
      keysGuard: notInTextEntry,
      ...onSelected('toggleNoFlicker')
    },
    {
      id: 'session.toggleArchived',
      scope: 'global',
      keys: kb('session.toggleArchived'),
      keysGuard: notInTextEntry,
      ...onSelected('toggleArchived')
    },
    {
      id: 'session.delete',
      scope: 'global',
      keys: kb('session.delete'),
      keysGuard: notInTextEntry,
      ...onSelected('delete')
    },
    {
      id: 'session.retryBoot',
      scope: 'global',
      keys: kb('session.retryBoot'),
      keysGuard: notInTextEntry,
      ...onSelected('retryBoot')
    },
    {
      id: 'session.dismiss',
      scope: 'global',
      keys: kb('session.dismiss'),
      keysGuard: notInTextEntry,
      ...onSelected('dismiss')
    },
    {
      // The folder terminal row's X (SidebarFolder.vue), on the selected terminal.
      id: 'session.closeTerminal',
      scope: 'global',
      keys: kb('session.closeTerminal'),
      keysGuard: notInTextEntry,
      enabled: () => sessions.selectedSession?.isShellTerminal === true,
      handler: () => {
        const id = sessions.selectedId
        if (id) sessions.closeFolderTerminal(id)
      }
    },
    // --- T486 §3.3: the sidebar header's buttons. ---
    {
      // ⌘⇧F / Ctrl+Shift+F — toggles like the search button. No keysGuard on
      // purpose: the second press must close the palette while its own input
      // holds focus. Expands a collapsed sidebar first (`toggleJump`).
      id: 'sidebar.jump',
      scope: 'global',
      keys: kb('sidebar.jump'),
      handler: () => sidebarActions.toggleJump()
    },
    {
      id: 'sidebar.toggleFocusMode',
      scope: 'global',
      keys: kb('sidebar.toggleFocusMode'),
      keysGuard: notInTextEntry,
      enabled: () => sessions.folders.length > 0,
      handler: () => sessions.toggleSidebarFocusMode()
    },
    {
      id: 'sidebar.rescan',
      scope: 'global',
      keys: kb('sidebar.rescan'),
      keysGuard: notInTextEntry,
      enabled: () => sessions.folders.length > 0,
      handler: () => sidebarActions.rescan()
    },
    {
      id: 'sidebar.toggleCollapseAll',
      scope: 'global',
      keys: kb('sidebar.toggleCollapseAll'),
      keysGuard: notInTextEntry,
      enabled: () => sessions.folders.length > 0,
      handler: () => sidebarActions.toggleCollapseAll()
    },
    {
      id: 'sidebar.hiddenFolders',
      scope: 'global',
      keys: kb('sidebar.hiddenFolders'),
      keysGuard: notInTextEntry,
      enabled: sidebarActions.hiddenFoldersAvailable,
      handler: () => sidebarActions.toggleHiddenFolders()
    },
    // --- Browser pane (T564 U1, spec §2.5). ---
    // `browser`-scope bindings run only from a chord a FOCUSED browser pane forwarded (main swallows the key
    // and hands it over), so each acts on the pane that sent it (`browser.chordPaneId`). Zoom and the overlay
    // toggle have their ids and labels here and are disabled until the zoom (U5) and overlay (U6) units land.
    {
      id: 'browser.back',
      scope: 'browser',
      keys: kb('browser.back'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.navigate(browser.chordPaneId!, { action: 'back' })
    },
    {
      id: 'browser.forward',
      scope: 'browser',
      keys: kb('browser.forward'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.navigate(browser.chordPaneId!, { action: 'forward' })
    },
    {
      id: 'browser.reload',
      scope: 'browser',
      keys: kb('browser.reload'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.navigate(browser.chordPaneId!, { action: 'reload' })
    },
    {
      id: 'browser.focusAddress',
      scope: 'browser',
      keys: kb('browser.focusAddress'),
      enabled: () => !!browser.chordPaneId,
      handler: () => browser.requestFocusAddress(browser.chordPaneId!)
    },
    {
      id: 'browser.devtools',
      scope: 'browser',
      keys: kb('browser.devtools'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void window.api.browserDevtools(browser.chordPaneId!)
    },
    {
      id: 'browser.zoom.in',
      scope: 'browser',
      keys: kb('browser.zoom.in'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.zoom(browser.chordPaneId!, 'in')
    },
    {
      id: 'browser.zoom.out',
      scope: 'browser',
      keys: kb('browser.zoom.out'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.zoom(browser.chordPaneId!, 'out')
    },
    {
      id: 'browser.zoom.reset',
      scope: 'browser',
      keys: kb('browser.zoom.reset'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.zoom(browser.chordPaneId!, 'reset')
    },
    {
      id: 'browser.overlay.toggle',
      scope: 'browser',
      keys: kb('browser.overlay.toggle'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.toggleOverlay(browser.chordPaneId!)
    },
    // browser-tabs S-4: the focused pane's tab chords (from the page through main, or from the pane chrome).
    {
      id: 'browser.tab.new',
      scope: 'browser',
      keys: kb('browser.tab.new'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.tabNewActive(browser.chordPaneId!)
    },
    {
      id: 'browser.tab.close',
      scope: 'browser',
      keys: kb('browser.tab.close'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.tabCloseActive(browser.chordPaneId!)
    },
    {
      id: 'browser.tab.next',
      scope: 'browser',
      keys: kb('browser.tab.next'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.tabStep(browser.chordPaneId!, 1)
    },
    {
      id: 'browser.tab.prev',
      scope: 'browser',
      keys: kb('browser.tab.prev'),
      enabled: () => !!browser.chordPaneId,
      handler: () => void browser.tabStep(browser.chordPaneId!, -1)
    },
    // --- Sidebar arrow-key navigation (T-4.6). ---
    // The four arrow keys + Enter walk the flattened visible tree
    // (`folders → worktrees → sessions`). Scope stays `'global'` rather than
    // a dedicated `'sidebar'` scope because the bindings naturally no-op when
    // the model is empty, and the alternative — pushing `'sidebar'` on focus
    // — would shadow Cmd+K / Cmd+N which the user still expects to fire
    // while the sidebar has focus. See finding 07 §2 (arrow nav row).
    //
    // The cursor is separate from `selectedId`: arrows only move the visual
    // focus ring, Enter activates (selects a session, toggles a project /
    // worktree). This matches Finder / VS Code's explorer behaviour and keeps
    // the terminal from re-mounting on every keystroke.
    //
    // The store no-ops on `null` cursors and on out-of-tree ids, so the
    // bindings are safe to fire whenever the renderer has focus. ArrowUp /
    // ArrowDown / ArrowLeft / ArrowRight inside the xterm-hosted div get
    // swallowed by xterm before useMagicKeys sees them (xterm calls
    // `preventDefault()` on cursor keys), so the user can still scroll the
    // terminal contents without interference. Inputs inside the palette /
    // dialog push their own scope (`'modal'`), shadowing these.
    //
    // TODO(v1.1): scroll the focused row into view after each cursor move.
    // For now the user must scroll manually; the visible ring is enough to
    // confirm the cursor moved even when off-screen.
    {
      id: 'sidebar.cursor.down',
      scope: 'global',
      keys: kb('sidebar.cursor.down'),
      keysGuard: notInTextEntry,
      handler: () => sessions.cursorDown()
    },
    {
      id: 'sidebar.cursor.up',
      scope: 'global',
      keys: kb('sidebar.cursor.up'),
      keysGuard: notInTextEntry,
      handler: () => sessions.cursorUp()
    },
    {
      id: 'sidebar.cursor.right',
      scope: 'global',
      keys: kb('sidebar.cursor.right'),
      keysGuard: notInTextEntry,
      handler: () => sessions.cursorRight()
    },
    {
      id: 'sidebar.cursor.left',
      scope: 'global',
      keys: kb('sidebar.cursor.left'),
      keysGuard: notInTextEntry,
      handler: () => sessions.cursorLeft()
    },
    {
      id: 'sidebar.cursor.activate',
      scope: 'global',
      keys: kb('sidebar.cursor.activate'),
      // Only fire when the cursor is on a row. A key press from a text-entry
      // surface is left alone (T22 — the tab title's inline-rename contenteditable
      // pushes no scope, so scope gating alone wouldn't catch it). The store
      // also no-ops on a null cursor.
      enabled: () => sessions.keyboardCursor !== null,
      keysGuard: notInTextEntry,
      handler: () => sessions.cursorActivate()
    },
    // --- T486 §3.4: the Folder menu's items and the row's peeks, on the ACTIVE
    // folder, and the repo-group menu's. Unbound except F2. Each runs the menu
    // item's own function and is enabled only when the menu would show that
    // item. A key press from a text field is left alone.
    {
      // F2 — the cursor's folder row, else the active folder. A session or
      // group cursor row is a no-op (§3.10).
      id: 'folder.rename',
      scope: 'global',
      keys: kb('folder.rename'),
      keysGuard: notInTextEntry,
      enabled: () => folderMenuActions.renameTarget() !== null,
      handler: () => {
        const path = folderMenuActions.renameTarget()
        if (path) folderMenuActions.run.rename(path)
      }
    },
    {
      id: 'folder.newFolderTerminal',
      scope: 'global',
      keys: kb('folder.newFolderTerminal'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('newFolderTerminal')
    },
    {
      id: 'folder.toggleBranchAlias',
      scope: 'global',
      keys: kb('folder.toggleBranchAlias'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('toggleBranchAlias')
    },
    {
      id: 'folder.bootOptions',
      scope: 'global',
      keys: kb('folder.bootOptions'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('bootOptions')
    },
    {
      id: 'folder.projectMemory',
      scope: 'global',
      keys: kb('folder.projectMemory'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('projectMemory')
    },
    {
      id: 'folder.memoryLocation',
      scope: 'global',
      keys: kb('folder.memoryLocation'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('memoryLocation')
    },
    {
      id: 'folder.newSubfolder',
      scope: 'global',
      keys: kb('folder.newSubfolder'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('newSubfolder')
    },
    {
      id: 'folder.openSubfolder',
      scope: 'global',
      keys: kb('folder.openSubfolder'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('openSubfolder')
    },
    {
      id: 'folder.newWorktree',
      scope: 'global',
      keys: kb('folder.newWorktree'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('newWorktree')
    },
    {
      id: 'folder.worktreeMd',
      scope: 'global',
      keys: kb('folder.worktreeMd'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('worktreeMd')
    },
    {
      id: 'folder.askAgentWorktreeMd',
      scope: 'global',
      keys: kb('folder.askAgentWorktreeMd'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('askAgentWorktreeMd')
    },
    {
      id: 'folder.toggleAutoOrganize',
      scope: 'global',
      keys: kb('folder.toggleAutoOrganize'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('toggleAutoOrganize')
    },
    {
      id: 'folder.toggleOrchestratorDefault',
      scope: 'global',
      keys: kb('folder.toggleOrchestratorDefault'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('toggleOrchestratorDefault')
    },
    {
      id: 'folder.toggleHidden',
      scope: 'global',
      keys: kb('folder.toggleHidden'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('toggleHidden')
    },
    {
      id: 'folder.removeWorktree',
      scope: 'global',
      keys: kb('folder.removeWorktree'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('removeWorktree')
    },
    {
      id: 'folder.toggleOlder',
      scope: 'global',
      keys: kb('folder.toggleOlder'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('toggleOlder')
    },
    {
      id: 'folder.toggleArchived',
      scope: 'global',
      keys: kb('folder.toggleArchived'),
      keysGuard: notInTextEntry,
      ...onActiveFolder('toggleArchived')
    },
    {
      id: 'repoGroup.rename',
      scope: 'global',
      keys: kb('repoGroup.rename'),
      keysGuard: notInTextEntry,
      ...onGroup('rename')
    },
    {
      id: 'repoGroup.resetName',
      scope: 'global',
      keys: kb('repoGroup.resetName'),
      keysGuard: notInTextEntry,
      ...onGroup('resetName')
    },
    {
      id: 'repoGroup.cleanup',
      scope: 'global',
      keys: kb('repoGroup.cleanup'),
      keysGuard: notInTextEntry,
      ...onGroup('cleanup')
    }
  ],
  () => keybindings.resolved
)

/**
 * Mouse back / forward side buttons (DOM buttons 3 / 4) drive the session
 * navigation history (docs/specs/2026-10-06-session-nav-history.md §5.4).
 *
 * Bound on `window` in the CAPTURE phase so it runs before xterm, which forwards
 * mouse events to the PTY when the TUI enables mouse tracking: every
 * mousedown / mouseup / auxclick of those two buttons is swallowed, so the TUI
 * never receives them. Navigation fires once, on `mouseup`, and only while no
 * overlay holds the `'modal'` scope (the same gate as every global shortcut).
 *
 * Electron's `app-command` (`browser-backward` / `browser-forward`) is
 * deliberately NOT subscribed: Chromium already delivers the side buttons as
 * DOM button 3 / 4 events, and listening to both would navigate twice.
 */
const NAV_MOUSE_EVENTS = ['mousedown', 'mouseup', 'auxclick'] as const
function onNavMouseButton(e: MouseEvent): void {
  if (e.button !== 3 && e.button !== 4) return
  e.preventDefault()
  e.stopPropagation()
  if (e.type !== 'mouseup' || activeScope() !== 'global') return
  if (e.button === 3) sessions.goBack()
  else sessions.goForward()
}
/**
 * The shield (T486 §7.4) — the one window CAPTURE `keydown` listener for every
 * shielded action (`nav.back` / `nav.forward` today). It takes the action's
 * RESOLVED chord before xterm sees it, so a rebind moves it. Electron's
 * views-based windows run a menu accelerator only for a key the page left
 * unhandled and xterm handles `Alt+←/→` (word-jump), so off macOS the shield
 * only stops a menu-backed chord and lets the accelerator dispatch; see
 * `createShieldListener`. Spec D-4: the bound chord no longer reaches the
 * terminal. Stands down while an overlay holds the `'modal'` scope.
 */
const onShieldKeydown = createShieldListener(() => keybindings.resolved)
onMounted(() => {
  for (const type of NAV_MOUSE_EVENTS) window.addEventListener(type, onNavMouseButton, true)
  window.addEventListener('keydown', onShieldKeydown, true)
})
onUnmounted(() => {
  for (const type of NAV_MOUSE_EVENTS) window.removeEventListener(type, onNavMouseButton, true)
  window.removeEventListener('keydown', onShieldKeydown, true)
})

/**
 * Add-folder submit handler (U-2.4).
 *
 * Persists the user's chosen folder + worktree subset to
 * `<userData>/projects.json` via the `userProjects:add` IPC, then triggers
 * `sessions.reloadModel()` so the merge layer (U-2.3) re-overlays the
 * user-intent record onto whatever the disk scan returns. The end result:
 * the project lands in the sidebar even when Claude hasn't yet written a
 * `sessions-index.json` for it, AND it survives a restart.
 *
 * The dialog component itself already closes the modal on submit
 * (`ui.closeDialog()` inside `AddFolderDialog.vue#submit`), so we don't need
 * to touch the UI state here — only push the persistence + reload chain.
 *
 * TODO(v1.2): wire a `userProjectsRemove` call from a future "Remove project"
 * menu item; the IPC is already exposed via `window.api.userProjectsRemove`,
 * but no UI surface invokes it yet.
 */
async function onAddFolderSubmit(payload: { path: string; alias: string }): Promise<void> {
  // Folder-first (spec §6): adding a project pins exactly the chosen folder.
  // `worktrees` is vestigial on the on-disk record (we always write `[]`) —
  // runtime worktree grouping is now derived per-folder by the git probe, not
  // from this snapshot.
  const addedAt = new Date().toISOString()
  const entry: UserProject = {
    path: payload.path,
    alias: payload.alias,
    addedAt,
    worktrees: []
  }
  try {
    await window.api.userProjectsAdd(entry)
    await sessions.reloadModel()
  } catch (err) {
    console.error('[AddFolderDialog] failed to add folder', err)
    ui.pushToast({
      title: t('toast.addFolderFailed.title'),
      description: String(err),
      kind: 'danger'
    })
  }
}

/**
 * Auto-update event bridge (U-3.3). Three of the updater channels surface
 * as toasts; the rest (`available`, `none`, `progress`) stay available on
 * `window.api` for a future progress component but are not shown to the
 * user today — there's no UI need to interrupt the user with a "checking
 * for update" prompt every hour.
 *
 *  - `onUpdateDownloaded`: sticky `success` toast with a "Restart now"
 *    action (Linux AppImage, and signed macOS builds once Squirrel.Mac has
 *    accepted the update). `timeoutMs: 0` because the toast is actionable.
 *    "Restart now" calls `updaterInstallAndRestart`; the main process asks
 *    first, like quitting, when an agent is working or a file is unsaved.
 *    On a Cancel it resolves `false` and the toast stays. Only the button
 *    restarts (`cardClick: false`), never a click on the card.
 *
 *  - `onUpdateError`: with a `releaseUrl` (the automatic macOS flow could not
 *    download or install an update it found), a sticky `danger` toast with
 *    "Download update" for that version's release page. Without one, a
 *    transient 8 s toast with the error message, as before.
 *
 *  - `onUpdateManualAvailable`: the manual flow (see `updater-policy.ts`'s
 *    `usesManualUpdateFlow`): Windows, which is unsigned, and macOS builds
 *    that cannot update themselves (ad-hoc, run from a read-only place, or
 *    right after an install that did not happen). A sticky `info` toast with
 *    a "Download update" action that opens the GitHub release page; with
 *    `moveToApplications` it also says to move Harnu to Applications.
 */
let unsubscribeUpdater: (() => void) | null = null
let unsubscribeUpdateError: (() => void) | null = null
let unsubscribeQuitGuard: (() => void) | null = null
let unsubscribeUpdateManualAvailable: (() => void) | null = null
let unsubscribeChangelogActivate: (() => void) | null = null
onMounted(() => {
  unsubscribeUpdater = window.api.onUpdateDownloaded((info) => {
    // electron-updater's `UpdateInfo` has a `version` string; we read it
    // defensively without importing the type (preload keeps the shape as
    // `unknown` to avoid pulling electron-updater into the preload graph).
    const version =
      typeof info === 'object' && info !== null && 'version' in info
        ? String((info as { version?: unknown }).version ?? '')
        : ''
    // The hourly check announces the same version again: `key` keeps it one toast.
    ui.pushToast({
      key: 'updater:ready',
      title: t('toast.updateReady.title'),
      description: version
        ? t('toast.updateReady.descriptionVersion', { version })
        : t('toast.updateReady.description'),
      kind: 'success',
      timeoutMs: 0,
      cardClick: false,
      action: {
        label: 'toast.actions.restartNow',
        // Cancelled in the "agents are working / unsaved files" dialog: nothing closed.
        handler: async () =>
          (await window.api.updaterInstallAndRestart()) ? undefined : KEEP_TOAST
      }
    })
  })
  unsubscribeUpdateError = window.api.onUpdateError((e) => {
    if (e?.releaseUrl) {
      const releaseUrl = e.releaseUrl
      ui.pushToast({
        key: 'updater:error',
        title: t('toast.updateError.title'),
        description: e.version
          ? t('toast.updateError.descriptionVersion', { version: e.version })
          : t('toast.updateError.description'),
        kind: 'danger',
        timeoutMs: 0,
        action: {
          label: 'toast.actions.downloadUpdate',
          handler: () => window.api.shellOpenExternal(releaseUrl)
        }
      })
      return
    }
    // Its own key: a later bare message must not take the download button above off the screen.
    ui.pushToast({
      key: 'updater:error-message',
      title: t('toast.updateError.title'),
      description: e?.message ?? '',
      kind: 'danger',
      timeoutMs: 8000
    })
  })
  unsubscribeUpdateManualAvailable = window.api.onUpdateManualAvailable((e) => {
    const description = e.moveToApplications
      ? e.version
        ? t('toast.updateManual.moveVersion', { version: e.version })
        : t('toast.updateManual.move')
      : e.version
        ? t('toast.updateManual.descriptionVersion', { version: e.version })
        : t('toast.updateManual.description')
    ui.pushToast({
      key: 'updater:manual',
      title: t('toast.updateManual.title'),
      description,
      kind: 'info',
      timeoutMs: 0,
      action: {
        label: 'toast.actions.downloadUpdate',
        handler: () => window.api.shellOpenExternal(e.releaseUrl)
      }
    })
  })
  // T579: main is about to show the native "agents still working" dialog and asks for readable
  // session names + the translated copy. `{app}`/`{count}`/`{n}` stay literal — main fills them.
  unsubscribeQuitGuard = window.api.onQuitGuardLabelsRequest((req) => {
    const labels: Record<string, string> = {}
    for (const id of req.ids) {
      const s = sessions.findSessionById(id)
      if (s) labels[id] = sessionTitle(s, sessions.allSessions, t)
    }
    const literal = { app: '{app}', count: '{count}', n: '{n}' }
    window.api.quitGuardLabelsReply({
      requestId: req.requestId,
      labels,
      strings: {
        messageOne: t('quitGuard.messageOne', literal),
        messageMany: t('quitGuard.messageMany', literal),
        detail: t('quitGuard.detail', literal),
        andMore: t('quitGuard.andMore', literal),
        quitAnyway: t('quitGuard.quitAnyway'),
        cancel: t('quitGuard.cancel'),
        dontAskAgain: t('quitGuard.dontAskAgain'),
        unsavedOne: t('quitGuard.unsavedOne', literal),
        unsavedMany: t('quitGuard.unsavedMany', literal),
        unsavedDetail: t('quitGuard.unsavedDetail', literal),
        quitWithoutSaving: t('quitGuard.quitWithoutSaving'),
        restartDetail: t('quitGuard.restartDetail', literal),
        restartUnsavedDetail: t('quitGuard.restartUnsavedDetail', literal),
        restartAnyway: t('quitGuard.restartAnyway'),
        restartWithoutSaving: t('quitGuard.restartWithoutSaving')
      }
    })
  })
  void claudeChangelog.init()
  // T389 P1W4: the Harnu mod state, and the one-time notice that precedes loading it.
  void companion.init()
  unsubscribeChangelogActivate = window.api.onClaudeChangelogActivate(() => {
    ui.openSettings('claudeCode')
  })
})
onUnmounted(() => {
  unsubscribeUpdater?.()
  unsubscribeUpdater = null
  unsubscribeUpdateError?.()
  unsubscribeUpdateError = null
  unsubscribeQuitGuard?.()
  unsubscribeQuitGuard = null
  unsubscribeUpdateManualAvailable?.()
  unsubscribeUpdateManualAvailable = null
  claudeChangelog.dispose()
  companion.dispose()
  unsubscribeChangelogActivate?.()
  unsubscribeChangelogActivate = null
})
</script>

<template>
  <div
    class="flex flex-col h-screen w-screen text-text"
    data-app-shell
    :data-expand="expandedToWindow ? '' : undefined"
    :data-layout-motion="layout.layoutMotion ? 'on' : undefined"
  >
    <div class="flex min-h-0 flex-1" data-columns>
      <!--
        The sidebar stays mounted so its scroll, filter and folder state survive a collapse.
        The resize divider is removed on collapse and follows the sidebar during expand motion. Reopen affordance: the
        show-sidebar button at the start of the top-left tab strip (or the window strip when no strip is
        on screen) + ⌘B / Ctrl+B. The sidebar toolbar hides it.
      -->
      <Sidebar data-lm :class="{ 'lm-collapse-w': sidebarHidden }" :inert="sidebarHidden" />
      <div
        v-if="!layout.sidebarCollapsed"
        data-lm
        class="flex shrink-0 cursor-col-resize items-center justify-center"
        :class="{ 'lm-collapse-w': sidebarHidden }"
        data-float-divider
        role="separator"
        aria-orientation="vertical"
        :aria-label="$t('sidebar.resize')"
        @mousedown="onSidebarDividerMouseDown"
        @dblclick="layout.resetSidebarWidth()"
      >
        <div aria-hidden="true" />
      </div>
      <main class="flex min-w-0 flex-1 flex-col" data-main>
        <div class="relative flex min-h-0 flex-1">
          <!--
            Main-content view. Wrapped in a sizing div (rather than each view
            owning its own flex-basis) so the SAME split-ratio math applies
            whichever view is active — this is what lets the Roadmap board
            (T80) share the row with the helper stack instead of the two
            being mutually exclusive takeovers.
          -->
          <!-- Each tab group and cover has its own island. This box keeps its size when a cover
               comes or goes, so the terminals underneath keep their size. -->
          <div class="relative flex min-w-0 min-h-0 flex-1 flex-col" data-lm>
            <!--
              BUG-103: a session host renders UNCONDITIONALLY here (never `v-if`). Every takeover below used
              to outrank the terminal in a `v-else-if` chain, so the component (and the background
              agent-boot-queue watchers it owns) didn't exist at all while a takeover was open — a boot
              dispatched into that window silently never ran until `armAgentBootDeadline` failed it. Tabs shell
              S-5: the tab groups of the folder on screen are the session hosts; this hidden boot host shows
              nothing and keeps the drain alive while no group exists (an empty layout, no folder, a cover).

              `invisible`/`pointer-events-none` handle paint and pointer input; `:inert` (not `aria-hidden`)
              handles the third axis — a covered terminal must not be reachable by sequential (Tab) focus
              navigation, which an unmounted component never was. Toggling `inert` on this static wrapper never
              touches the terminals' own lifecycle, so their xterm/PTY state is untouched by covering them.
            -->
            <div
              class="absolute inset-0 flex"
              data-test="terminal-pane-host"
              :class="{
                invisible: !tabsForeground,
                'pointer-events-none': !tabsForeground
              }"
              :inert="!tabsForeground"
            >
              <div
                class="invisible pointer-events-none absolute inset-0"
                data-test="session-boot-host"
                inert
              >
                <TerminalPane :session-id="null" :register-focus="false" :primary="false" covered />
              </div>
              <!-- The "Restoring worktree" cover below is HTML: a native page view of a browser tab would paint
                   over it, so the groups count as covered while it shows. -->
              <TabLayout
                v-if="tabsFolder"
                :key="tabsFolder"
                :folder="tabsFolder"
                :covered="!tabsForeground || !!sessions.shelvedRestoringLabel"
              />
            </div>
            <!--
              The covers. With no tab strip on screen, the window strip on top keeps the window's duties (tabs shell
              S-10, AC-38), and above the Folder View it carries the folder's + and dots menus (G-3). It lives here,
              over the groups' host, never in its flow: the covered terminals keep their size when it comes and goes.
            -->
            <div
              v-if="windowStrip || coverShown"
              class="absolute inset-0 flex flex-col"
              data-island="session"
            >
              <TabWindowStrip
                v-if="folderStrip || (!tabsForeground && (isMac || layout.sidebarCollapsed))"
                :folder="folderStrip ? (tabsFolder ?? undefined) : undefined"
              />
              <div class="relative min-h-0 flex-1">
                <div v-if="showActiveView" class="absolute inset-0 bg-bg">
                  <TakeoverHost />
                </div>
                <div v-else-if="showOnboarding" class="absolute inset-0 bg-bg">
                  <Onboarding />
                </div>
                <div v-else-if="showFolder" class="absolute inset-0 bg-bg">
                  <FolderView />
                </div>
                <div v-else-if="showEmpty" class="absolute inset-0 bg-bg">
                  <EmptyState />
                </div>
              </div>
            </div>
            <!-- U2.3b: a session of a shelved worktree was clicked; its folder is being restored.
                 Nothing starts in the missing folder, so the pane says what it waits for
                 (design.md § "Shelved section", States). -->
            <div
              v-if="sessions.shelvedRestoringLabel"
              class="absolute inset-0 flex items-center justify-center bg-bg"
              data-island="session"
              data-test="shelved-restoring-pane"
              role="status"
            >
              <div class="flex items-center text-text-3" style="gap: 9px; font-size: 12.5px">
                <ArchiveRestore
                  :size="14"
                  :stroke-width="1.6"
                  class="anim-shimmer-dot shrink-0"
                  aria-hidden="true"
                />
                <i18n-t keypath="sidebar.shelved.restoringPane" tag="span">
                  <template #branch>
                    <code class="font-mono text-text-2">{{ sessions.shelvedRestoringLabel }}</code>
                  </template>
                </i18n-t>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>

    <StatusFooter />

    <!--
      Floating surfaces. Teleported to body so they escape any ancestor
      stacking context that might otherwise clip them. Coordinated by the
      `ui` Pinia store; mutex semantics enforce one-at-a-time for the
      four interactive surfaces. ToastStack is the exception — it lives in
      the same teleport for stacking-context hygiene, but is non-modal and
      ignores the mutex (toasts can co-exist with any other surface).
      Z-order (per design.md §6 floating-surface table):
        preview 40 < menu 50 < dialog 60 < palette 70 < toast stack 80.
    -->
    <Teleport to="body">
      <SessionPreview />
      <FolderPreview />
      <SessionMenu />
      <FolderMenu />
      <SidebarHiddenPopover />
      <AddFolderDialog @submit="onAddFolderSubmit" />
      <SettingsDialog />
      <ClaudeBootDialog />
      <NewSessionDialog />
      <!-- New worker and "Hand off to a worker…" (P6 S-8): over whatever is on screen. -->
      <WorkerDialog v-if="workers.dialog" :key="workers.dialog.seq" />
      <RemoveWorktreeDialog />
      <NewWorktreeDialog />
      <NewFolderDialog />
      <OpenSubfolderDialog />
      <RenameFolderDialog />
      <NotesPickerDialog />
      <TrustedHostsDialog />
      <RenameRepoDialog />
      <MemoryLocationDialog />
      <CommandPalette />
      <McpConfirmOverlay />
      <MissionDropdown />
      <ToastStack />
      <TooltipLayer />
    </Teleport>
  </div>
</template>
