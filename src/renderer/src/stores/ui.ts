import { defineStore } from 'pinia'
import { computed, nextTick, ref } from 'vue'
import { useMissionsStore } from './missions'
import { useNotificationsStore } from './notifications'

/**
 * Identifier of the currently open dialog. `null` when no dialog is open.
 *
 * v1 only ships the "Add folder" dialog; additional IDs (e.g. `'confirmDelete'`,
 * `'settings'`) will be added here as new dialogs land. v1 forbids modal-over-
 * modal — only one dialog can be open at a time.
 */
export type DialogId =
  | 'addFolder'
  | 'settings'
  | 'claudeBoot'
  | 'newSession'
  | 'removeWorktree'
  | 'newWorktree'
  | 'newFolder'
  | 'openSubfolder'
  | 'renameFolder'
  | 'notesPicker'
  | 'trustedHosts'
  | 'renameRepo'
  | 'memoryLocation'
  | null

/**
 * Identifier of a main-pane "takeover" view — the full-area views that cover the
 * tab groups, born from `VIEW_REGISTRY` below (T297/T299). Tabs shell S-8: the
 * Roadmap board, the PR stack and Review left this list; they are tabs of their
 * folder now (`ViewTabKind`, `lib/view-tab-layout.ts`).
 * Adding a view is one entry in that registry plus `TakeoverHost.vue`'s
 * `VIEW_COMPONENTS`; there is no separate `ref`, `closeAllTakeovers()` line,
 * or `anyTakeoverOpen` clause left to remember.
 *
 * One branch is NOT yet folded in, though (T295): `App.vue`'s `showActiveView`
 * — the gate deciding whether `<TakeoverHost />` renders at all — is still a
 * hand-kept OR of one computed per view, so a new `ViewId` still needs a line
 * there too until the per-view onboarding gates it also carries
 * (`showRoadmap`/`showPrStack`/`showReview`) move into this registry.
 */
export type ViewId = 'cleanup' | 'usageDashboard' | 'systemMonitor' | 'scheduler' | 'containers'

/** The folder views that open as tabs (tabs shell S-8): the board, the PR stack and Review. */
export type FolderViewTabKind = 'roadmap' | 'pr-stack' | 'review'

/**
 * Where a folder view tab is opened and closed (tabs shell S-8). Registered by `lib/view-tabs.ts` through
 * `registerViewTabs`, as the Review-closed handlers are, so this store never imports the tab sync. `hostFolder` is
 * the folder whose layout gets the tab; `params` is what the view shows.
 */
export interface ViewTabsDriver {
  open(kind: FolderViewTabKind, hostFolder: string, params: Record<string, unknown>): void
  close(kind: FolderViewTabKind, hostFolder: string): void
}

/**
 * The params each `ViewId` needs to render, keyed so that opening a view with
 * the wrong params shape is a compile error rather than an `any`-typed runtime
 * bug. `cleanup`/`usageDashboard`/`systemMonitor` take none: `cleanup`'s
 * optional scroll-to target keeps riding the separate `cleanupScrollTarget`
 * ref below, exactly as it always has — `CleanupView` reads that directly,
 * not a prop.
 */
export interface ViewParams {
  cleanup: Record<string, never>
  usageDashboard: Record<string, never>
  systemMonitor: Record<string, never>
  /** T295 — global, like `cleanup`/`usageDashboard`/`systemMonitor`: a worker
   * names its own folder, so the takeover itself has nothing to scope to. */
  scheduler: Record<string, never>
  /** T331 — global, like `cleanup`: every docker stack on the machine, not one folder's. */
  containers: Record<string, never>
}

/**
 * The `{ id, params }` shape `activeView` holds, correlated per `ViewId` via a
 * distributed mapped type — so `{ id: 'roadmap', params: { cardSlug: '' } }`
 * (review's shape on roadmap's id) is a compile error, not a silent `any`.
 */
export type ActiveView = { [K in ViewId]: { id: K; params: ViewParams[K] } }[ViewId]

/**
 * Identifier of a full-screen "takeover" view or Settings — the destinations a
 * `NotificationRecord.target` (T163) can point at. Deliberately scoped to
 * views that need no transient click-time context (a DOM rect, a per-session
 * menu) that a notification fired minutes ago couldn't supply — so this is
 * NOT every `DialogId`, just the ones a stored, serializable target can open.
 * Every main-pane view (`ViewId`) qualifies, plus `'settings'` — a dialog, not
 * a takeover, but the same deep-linkable shape.
 */
export type NavigableViewId = ViewId | 'roadmap' | 'prStack' | 'review' | 'settings' | 'mission'

/**
 * Params a `NavigableViewId` opener may need beyond the bare id, mirroring what
 * each underlying `open*` function actually takes. `folderPath`/`repoLabel`
 * are roadmap-only (a board is per-repo); `tab` is settings-only. Most views
 * (`cleanup`, `usageDashboard`, `systemMonitor`) take no params at all.
 */
export interface NavTargetParams {
  tab?: SettingsTabId
  folderPath?: string
  repoLabel?: string
  /** T164: the card whose intent the review pane renders, when one is bound. */
  cardSlug?: string
  /** BUG-173: the mission an Activity row names; `'mission'` opens the Mission dropdown for it. */
  missionId?: string
}

/** Which tab the Settings dialog should open to. Consumed by SettingsDialog. */
export type SettingsTabId =
  | 'general'
  | 'keybindings'
  | 'appearance'
  | 'sidebar'
  | 'startup'
  | 'claudeConfig'
  | 'endpoints'
  | 'push'
  | 'voice'
  | 'mcp'
  | 'skills'
  | 'mods'
  | 'memory'
  | 'hibernationPolicy'
  | 'yourMove'
  | 'usageHistory'
  | 'changelog'
  | 'claudeCode'
  | 'cleanup'
  | 'containers'
  | 'prStack'
  | 'githubApi'

/**
 * Every `SettingsTabId`, in tab order (T486 §3.5). `App.vue` generates one
 * `view.settings.<tab>` keybinding per entry, so a new tab cannot ship without
 * an id. Built from a `Record` over the union: the compiler refuses a missing
 * tab and a stray one.
 */
const SETTINGS_TABS: Record<SettingsTabId, true> = {
  general: true,
  keybindings: true,
  appearance: true,
  sidebar: true,
  startup: true,
  claudeConfig: true,
  endpoints: true,
  push: true,
  voice: true,
  mcp: true,
  skills: true,
  mods: true,
  memory: true,
  hibernationPolicy: true,
  yourMove: true,
  usageHistory: true,
  changelog: true,
  claudeCode: true,
  cleanup: true,
  containers: true,
  prStack: true,
  githubApi: true
}
export const SETTINGS_TAB_IDS = Object.keys(SETTINGS_TABS) as readonly SettingsTabId[]

/**
 * Right-click context menu state. The menu is anchored at viewport coordinates
 * `(x, y)` and targets a specific session. Only one menu can be open at a time.
 */
export interface MenuState {
  open: boolean
  /** Which session this menu targets. */
  sessionId: string | null
  /** Anchor coordinates (viewport). */
  x: number
  y: number
  /**
   * Opened on a tab (tabs shell S-11): the menu leads with that tab's entries, then the session's when the tab shows
   * one (`sessionId`).
   */
  tab?: { folder: string; groupId: string; tabId: string }
}

/**
 * Per-folder right-click context menu state. Mirrors `MenuState` but
 * targets a project by its absolute path (which is what
 * `userProjectsHide` / `userProjectsUnhide` IPC use for identification).
 * Only one folder menu open at a time; mutually exclusive with the
 * session menu (`openFolderMenu` / `openMenu` close each other).
 */
export interface FolderMenuState {
  open: boolean
  /** Absolute path of the project this menu targets. */
  projectPath: string | null
  /** Sidebar row identity, separate from the path the existing actions use. */
  tagKind?: 'folder' | 'checkout'
  /** Repo header that opened this menu, when applicable. */
  groupKey?: string
  /** Anchor coordinates (viewport). */
  x: number
  y: number
}

/**
 * Sidebar Hidden-folders popover state. Anchors to the toolbar's Hidden
 * button's bounding rect (left-aligned, below) — same anchoring idiom the
 * old combined `⋯` menu used, now scoped to just this one disclosure
 * (2026-07-19 — the Expand/Collapse-all action moved to its own toolbar
 * button, `SidebarSectionMenu.vue` is gone).
 */
export interface SidebarHiddenPopoverState {
  open: boolean
  anchorRect: { left: number; top: number; right: number; bottom: number } | null
}

/**
 * Sidebar jump-palette state (T288). Unlike the Hidden popover it carries no
 * anchor rect: the palette is positioned INSIDE the sidebar `<aside>` (absolute,
 * `top: 46px`, 8px insets), so it tracks the sidebar's width and clipping for
 * free instead of being pinned to a snapshot of a button's viewport rect.
 */
export interface SidebarJumpPaletteState {
  open: boolean
}

/**
 * The anchored popovers whose open flag lives here (T486 U4a, spec §3.5 / §6.1):
 * the Mission dropdown, the footer's Activity bell, pasted images, links shelf,
 * Claude service status and plan usage. Each
 * component keeps its own Esc and click-outside handlers; the flag moved here so
 * a keybinding can open the popover and so `anyPopoverOpen` can tell the App's
 * Esc binding (U4b `view.closeTakeover`) that a popover owns this Esc.
 *
 * They sit OUTSIDE the floating-surface mutex below, as they did when the flags
 * were component-local: opening one never closes the palette or a dialog, and
 * only the footer pair (pasted images ↔ plan usage) close each other.
 */
export const POPOVER_IDS = [
  'activity',
  'missionProgress',
  'pastedImages',
  'links',
  'claudeStatus',
  'usagePanel',
  'githubBudget'
] as const
export type PopoverId = (typeof POPOVER_IDS)[number]

function popoverFlags(): Record<PopoverId, boolean> {
  return Object.fromEntries(POPOVER_IDS.map((id) => [id, false])) as Record<PopoverId, boolean>
}

/**
 * The footer popovers that close each other when one opens (T611: the GitHub budget joins them;
 * T617: so does the Links shelf).
 */
const POPOVER_MUTEX: Partial<Record<PopoverId, PopoverId[]>> = {
  pastedImages: ['usagePanel', 'githubBudget', 'links'],
  usagePanel: ['pastedImages', 'githubBudget', 'links'],
  githubBudget: ['pastedImages', 'usagePanel', 'links'],
  links: ['pastedImages', 'usagePanel', 'githubBudget']
}

/**
 * Hover preview state. The preview is anchored to the trigger row's bounding
 * rectangle and shows after a 400 ms delay (see `useHoverPreview`).
 */
export interface PreviewState {
  open: boolean
  /** The session this preview describes (mutually exclusive with `folderPath`). */
  sessionId: string | null
  /** The folder this preview describes (T52 — mutually exclusive with `sessionId`). */
  folderPath: string | null
  /** Anchor rect of the trigger row (viewport). */
  rect: { top: number; left: number; right: number; bottom: number } | null
}

/**
 * Command palette state — Cmd+K spotlight overlay. Mutually exclusive with
 * every other floating surface (it sits at the very top of the z-order; see
 * `design.md` §6 floating-surface table). v1 only needs `open`; future
 * variants (e.g. pre-filtered "switch project" mode) can extend this shape.
 */
export interface PaletteState {
  open: boolean
}

/**
 * Optional action button rendered on the trailing edge of a toast. The
 * `label` is either a translation key under `toast.actions.*` (resolved by
 * the component via `$t`) or a literal label string — both are accepted so
 * call sites can choose between localized standard actions and one-off
 * inline copy.
 *
 * `handler` runs when the user clicks the action. After the handler resolves
 * (or rejects — failures are swallowed; the caller is responsible for its
 * own error reporting) the toast is dismissed automatically by
 * `ToastStack.vue`'s `onAction` wrapper, unless it returned `KEEP_TOAST`.
 */
export interface ToastAction {
  /** Localization key under `toast.actions.*` OR a literal label string. */
  label: string
  handler: () => unknown
}

/**
 * What an action handler returns (or resolves to) to leave its toast on screen. A symbol, not
 * `false`: some handlers return `false` for "could not do it" and their toast must still close.
 */
export const KEEP_TOAST = Symbol('keep-toast')

/** A button of an art toast's row; `ghost` unless it is the one to reach for first. */
export interface ToastArtAction extends ToastAction {
  variant?: 'soft' | 'ghost'
  /** Leading glyph, by what the button opens (`Toast.vue` maps it to a lucide icon). */
  icon?: 'card' | 'board'
}

/**
 * A single toast notification. Toasts are visual, non-modal, bottom-right
 * pile; they live outside the four-floating-surface mutex (palette, dialog,
 * menu, preview) on purpose — a toast announcing "update ready" should not
 * be dismissed by opening the command palette, and vice versa.
 *
 * `title` and `description` are free text — callers are expected to
 * localize via `$t()` before pushing. The store does not interpret them.
 *
 * `kind` selects the 2px left-border accent (see `Toast.vue`): info →
 * accent, success → green, warning → warning, danger → red. The body of
 * the toast stays neutral (`bg-surface`) regardless of kind so the color
 * cue is consistent with the rest of the surface system.
 *
 * `action` is optional; when present the toast renders a small ghost-style
 * button on the right. `timeoutMs` is the auto-dismiss delay; 0 disables
 * auto-dismiss (used for sticky toasts that require an explicit action or
 * X click). Default is 6000 ms — see `pushToast` below.
 */
export interface Toast {
  id: string
  title: string
  description?: string
  kind: 'info' | 'success' | 'warning' | 'danger'
  action?: ToastAction
  /** `false`: only the action button runs the action, never a click or key on the card. */
  cardClick?: boolean
  /** A push with the key of a toast still on screen replaces that toast in place. */
  key?: string
  /** For a toast that stays: not drawn while a full-screen view or a modal dialog is up. */
  yieldsToScreens?: boolean
  /** Auto-dismiss after this many ms. 0 disables auto-dismiss. Default 6000. */
  timeoutMs?: number
  /**
   * The session this toast is about, if any (BUG-49). Threaded through to the
   * persisted `NotificationRecord` by `pushToast` so the Activity bell can
   * navigate on row click — without this, a persisted row has no way to know
   * what "go to session" even means, since `ToastAction.handler` is dropped
   * at persist time (see `NotificationAction` in `stores/notifications.ts`).
   */
  sessionId?: string
  /**
   * Unit of work + notice kind (T599) — threaded to the persisted record so the
   * Activity history folds repeats of the same notice for one unit into one row.
   */
  unit?: string
  notificationType?: string
  /**
   * The view this toast should open on click, if any (T163) — the
   * view-targeted twin of `sessionId` above. Threaded through to the
   * persisted `NotificationRecord` the same way, so a notification with no
   * session to navigate to (e.g. the Reaper harvestable alert, or the
   * manifest "needs a per-card confirm" toast) still has a real destination
   * the Activity bell can open.
   */
  target?: { view: NavigableViewId } & NavTargetParams
  /**
   * T874: an optional art block between the title and the description (design.md §6 Toast,
   * "Status-change art"). `card-move` is the mini-board a roadmap card move plays; `artBackward`
   * mirrors it for a move to an earlier column. No new `kind`: the art rides an `info` toast.
   * T902: `card-create` is the same art for a card born on the board.
   */
  art?: 'card-move' | 'card-create'
  artBackward?: boolean
  /** Second line of an art toast's text block: card id, column and who did it. */
  artMeta?: string
  /**
   * The button row at the bottom of an art toast. Unlike `action`, they never make the whole card
   * clickable and do not require a sticky toast.
   */
  artActions?: ToastArtAction[]
}

/**
 * Is `next` the notice `shown` already carries (design.md §6 Toast, "One notice, one card")? A
 * keyed toast matches by key alone. An un-keyed one only when both are passive and read the same:
 * two action toasts can read the same and hold different handlers.
 */
function isSameNotice(shown: Toast, next: Omit<Toast, 'id'>): boolean {
  if (shown.key || next.key) return shown.key === next.key
  const passive = (t: Omit<Toast, 'id'>): boolean => !t.action && !t.artActions && !t.art
  return (
    passive(shown) &&
    passive(next) &&
    shown.kind === next.kind &&
    shown.title === next.title &&
    shown.description === next.description &&
    shown.sessionId === next.sessionId &&
    JSON.stringify(shown.target) === JSON.stringify(next.target)
  )
}

/**
 * Pinia store coordinating the four floating surfaces — palette, dialog,
 * context menu, and hover preview — with strict **mutex semantics** (only
 * one is visible at a time). See `design.md` §6 (floating-surface z-order table) for
 * the layering contract.
 *
 * Mutex rules (highest priority first; opening a surface closes lower ones):
 * - Opening the palette closes everything else. It is the topmost surface.
 * - Opening the dialog closes the menu and the preview.
 * - Opening the menu closes the preview and the dialog (v1: no menu inside
 *   modal; revisit in v2).
 * - Opening the preview is silently no-op when a palette, dialog, or menu is
 *   already open — previews are decorative and must never overlay an
 *   interactive surface.
 * - Esc closes each surface on its own listener; an open main-pane takeover
 *   closes through the `view.closeTakeover` keybinding (`lib/takeover-esc.ts`).
 *
 * The store is intentionally leaf-level: no IPC. The one exception is
 * `notifications.ts` (T83 S1) — `pushToast` funnels every persisted toast through
 * `useNotificationsStore().notify()`. That store imports nothing back, so this
 * stays a one-directional DAG edge, not a cycle.
 */
export const useUiStore = defineStore('ui', () => {
  const dialog = ref<DialogId>(null)

  // Target tab for the next Settings open. `null` = default (general). Read +
  // cleared by SettingsDialog on open; lets the notification-activate path deep-
  // link to the Claude Code tab without changing the generic openDialog mutex.
  const settingsTab = ref<SettingsTabId | null>(null)
  // Absolute path the per-folder "Claude Boot" dialog targets. Read by
  // `ClaudeBootDialog.vue` when `dialog === 'claudeBoot'`. Paired with the
  // generic `dialog` mutex the same way `settingsTab` pairs with `'settings'`.
  const claudeBootPath = ref<string | null>(null)
  // Folder path the New session dialog targets (launch-options before spawn).
  const newSessionPath = ref<string | null>(null)
  // Worktree the "Remove worktree" confirm dialog targets. Read by
  // `RemoveWorktreeDialog.vue` when `dialog === 'removeWorktree'`. Paired with
  // the generic `dialog` mutex the same way `newSessionPath` pairs with
  // `'newSession'`. `{ path, branch }` — the linked worktree's own path + branch.
  const removeWorktreeTarget = ref<{ path: string; branch: string } | null>(null)
  // Repo/folder path the "New worktree" dialog targets (dry-run plan + create).
  // Read by `NewWorktreeDialog.vue` when `dialog === 'newWorktree'`. Paired with
  // the generic `dialog` mutex the same way `newSessionPath` pairs with
  // `'newSession'`.
  const newWorktreePath = ref<string | null>(null)
  // Parent/root folder the "New folder" and "Open subfolder" dialogs target
  // (T69). Read by `NewFolderDialog.vue` / `OpenSubfolderDialog.vue` — both peer
  // the generic `dialog` mutex via `'newFolder'` / `'openSubfolder'`. Shared
  // because the two dialogs are mutually exclusive (one dialog open at a time).
  const folderActionPath = ref<string | null>(null)
  // Repo-group the "Rename repo" dialog targets (T88). Read by `RenameRepoDialog.vue`
  // when `dialog === 'renameRepo'`, paired with the generic `dialog` mutex like
  // `removeWorktreeTarget`. `repoId` keys the persisted per-repo alias; `derivedLabel`
  // is the basename-derived fallback shown as the subtitle + used on reset.
  const renameRepoTarget = ref<{ groupKey: string; derivedLabel: string } | null>(null)
  const menu = ref<MenuState>({ open: false, sessionId: null, x: 0, y: 0 })
  const folderMenu = ref<FolderMenuState>({ open: false, projectPath: null, x: 0, y: 0 })
  const preview = ref<PreviewState>({ open: false, sessionId: null, folderPath: null, rect: null })
  const palette = ref<PaletteState>({ open: false })
  const sidebarHiddenPopover = ref<SidebarHiddenPopoverState>({ open: false, anchorRect: null })
  const sidebarJumpPalette = ref<SidebarJumpPaletteState>({ open: false })

  // T486 U4a — the anchored popovers (see `POPOVER_IDS`). `popoverAnchors[id]`
  // is whether the button the popover hangs off is rendered right now; its
  // component reports it. A popover cannot open without its anchor, and losing
  // the anchor closes it, so `anyPopoverOpen` never stays true with nothing on
  // screen (it would swallow every later Esc).
  const popovers = ref<Record<PopoverId, boolean>>(popoverFlags())
  const popoverAnchors = ref<Record<PopoverId, boolean>>(popoverFlags())
  // The pasted-images lightbox (a tile in that popover opens it). `null` = closed.
  const imageLightboxIndex = ref<number | null>(null)
  const anyPopoverOpen = computed<boolean>(
    () => POPOVER_IDS.some((id) => popovers.value[id]) || imageLightboxIndex.value !== null
  )

  // The Fleet panel (design.md §6 "Fleet icon and panel"). Outside both mutexes on purpose: no
  // dialog, palette, menu or footer popover closes it, and a click elsewhere does not either. Only its
  // own close, its footer icon, Esc inside it and a click on a session close it.
  const fleetPanelOpen = ref(false)
  /**
   * Tabs shell S-4: the panel is open because a session the operator could not see stopped
   * (`lib/fleet-arrival.ts`). Such a panel also closes when nothing urgent is left.
   */
  const fleetPanelOpenedByArrival = ref(false)
  function openFleetPanel(by: 'operator' | 'arrival' = 'operator'): void {
    if (fleetPanelOpen.value && by === 'arrival') return
    fleetPanelOpen.value = true
    fleetPanelOpenedByArrival.value = by === 'arrival'
  }
  function closeFleetPanel(): void {
    fleetPanelOpen.value = false
    fleetPanelOpenedByArrival.value = false
  }
  function toggleFleetPanel(): void {
    if (fleetPanelOpen.value) closeFleetPanel()
    else openFleetPanel('operator')
  }

  // NOTE: pending approvals are NOT a floating surface. They sit in the sidebar's bottom dock
  // (design.md §6 "Bottom dock"), whose open state is layout (`stores/layout.ts`), so no
  // dialog, palette or menu open ever hides or closes the queue.

  // Main-pane "takeover" views (T80 S1 §4, T47 P6 S2, T127 S2, Reaper PR3, T198,
  // T164, T295) — seven views that replace the transcript area, mutually exclusive with
  // each other and OUTSIDE the floating-surface mutex above. Before T297/T299
  // these were six independent refs (`roadmap`, `usageDashboardOpen`,
  // `systemMonitorOpen`, `cleanupOpen`, `prStack`, `review`), each closed by
  // hand inside `closeAllTakeovers()` — a list that silently rotted the moment
  // a sixth view landed (it did: T198 had to touch all four). `activeView` is
  // now the ONE piece of state; `VIEW_REGISTRY` is the one place a view's
  // scope (drives the per-repo/per-folder toggle rule below) and close-edge
  // hook are declared. A view absent from this registry has no way to reach
  // the screen — see `App.vue`'s `<TakeoverHost />` and design.md §6 "Takeover
  // dismissal".
  //
  // Deliberately holds no Vue `Component` reference: every one of the six
  // components already imports `useUiStore` (they read their own params
  // straight off the backward-compat computed getters below, e.g.
  // `ui.roadmap.folderPath`), so importing them back here would open a
  // store↔component import cycle — exactly what `lib/pane-components.ts`'s own
  // header comment calls out avoiding. `TakeoverHost.vue` (a leaf — nothing
  // imports it) owns the `ViewId → Component` map instead.
  const activeView = ref<ActiveView | null>(null)

  interface ViewRegistryEntry {
    /**
     * `'repo'`/`'folder'` entries compare `params.folderPath` in `toggleView`
     * (below): clicking the entry-point button while ANOTHER repo's/folder's
     * view is open switches instead of closing. `'global'` entries have no
     * folder to compare — their toggle is a plain open/close flip.
     */
    scope: 'global' | 'repo' | 'folder'
    /** i18n key for the view's header title (consumed by a future shared shell — T300/U3). */
    titleKey: string
    /**
     * Fired on the CLOSE edge only — via `closeAllTakeovers()`, never from
     * `openView` — so opening this view does not immediately dispose
     * whatever the previous close edge was about to tear down.
     */
    onClose?: () => void
  }

  const VIEW_REGISTRY: Record<ViewId, ViewRegistryEntry> = {
    cleanup: { scope: 'global', titleKey: 'cleanup.title' },
    usageDashboard: { scope: 'global', titleKey: 'usageDashboard.title' },
    systemMonitor: { scope: 'global', titleKey: 'systemMonitor.title' },
    scheduler: { scope: 'global', titleKey: 'automations.title' },
    containers: { scope: 'global', titleKey: 'containers.title' }
  }

  /**
   * Closes whichever main-pane takeover is open. One assignment plus the
   * leaving entry's `onClose` — there is no per-view list left to rot.
   */
  function closeAllTakeovers(): void {
    const leaving = activeView.value ? VIEW_REGISTRY[activeView.value.id] : null
    activeView.value = null
    leaving?.onClose?.()
  }

  /**
   * Subscribers notified when a folder's Review tab closes (T245 AC-6, tabs shell S-8): the companion of THAT
   * folder ends with it.
   *
   * A registration seam rather than a direct `useHelpersStore()` call: the
   * helpers store already imports THIS one, so reaching back the other way at
   * module scope would close an import cycle. Same shape as
   * `helpers.registerRemoveHandler` / `sessions.registerMigrateHandler`.
   *
   * Fired on the close edge only (`reviewClosed`, called by the tab sync when a Review tab closes), so opening or
   * re-focusing the Review never disposes the companion it is about to host.
   */
  const reviewClosedHandlers = new Set<(folder: string) => void>()

  function registerReviewClosedHandler(fn: (folder: string) => void): () => void {
    reviewClosedHandlers.add(fn)
    return () => reviewClosedHandlers.delete(fn)
  }

  /** The Review tab of `folder`'s layout closed: its companion ends. */
  function reviewClosed(folder: string): void {
    for (const fn of reviewClosedHandlers) fn(folder)
  }

  /** Where the folder views open as tabs (tabs shell S-8); unset, opening one does nothing. */
  let viewTabs: ViewTabsDriver | null = null

  function registerViewTabs(driver: ViewTabsDriver): () => void {
    viewTabs = driver
    return () => {
      if (viewTabs === driver) viewTabs = null
    }
  }

  /**
   * Open (or focus) a folder view's tab in the layout of `hostFolder`. Like a takeover opener, it closes every
   * floating surface and any full-area view first, so the tab it shows is on screen.
   */
  function openViewTab(
    kind: FolderViewTabKind,
    hostFolder: string,
    params: Record<string, unknown>
  ): void {
    closeDialog()
    closeMenu()
    closeFolderMenu()
    closePreview()
    closeSidebarHiddenPopover()
    closeSidebarJumpPalette()
    closePalette()
    closeAllTakeovers()
    viewTabs?.open(kind, hostFolder, params)
  }

  /**
   * Opens `id`, closing whatever else is open (mutex) — including this same
   * view, so re-opening it fires its own close edge first (see
   * `fireReviewClosed` above). Private: the seven named `open*` wrappers below
   * are the public surface, so the ~47 call sites outside this store never
   * see the generic form (and so this identifier never collides with the
   * `open[A-Z]` view-opener tripwire in `tests/folder-selection.test.ts`).
   */
  function openView<K extends ViewId>(id: K, params: ViewParams[K]): void {
    // Mutex: a main-pane view supersedes every floating surface too.
    closeDialog()
    closeMenu()
    closeFolderMenu()
    closePreview()
    closeSidebarHiddenPopover()
    closeSidebarJumpPalette()
    closePalette()
    closeAllTakeovers()
    activeView.value = { id, params } as ActiveView
  }

  /** Closes `id` only if it is the one currently open — a no-op otherwise. */
  function closeView(id: ViewId): void {
    if (activeView.value?.id === id) closeAllTakeovers()
  }

  /**
   * Toggle semantics for a view's entry-point button (design.md §6 "Takeover
   * dismissal"). `'repo'`/`'folder'`-scoped views compare `params.folderPath`:
   * the same folder closes, a different one switches. `'global'`-scoped views
   * have nothing to compare — already-open always closes.
   */
  function toggleView<K extends ViewId>(id: K, params: ViewParams[K]): void {
    const current = activeView.value
    if (current?.id === id) {
      const entry = VIEW_REGISTRY[id]
      const samePath =
        entry.scope === 'global' ||
        (params as { folderPath?: string }).folderPath ===
          (current.params as { folderPath?: string }).folderPath
      if (samePath) {
        closeAllTakeovers()
        return
      }
    }
    openView(id, params)
  }

  /** True while ANY main-pane takeover covers the transcript. */
  const anyTakeoverOpen = computed<boolean>(() => activeView.value !== null)

  /**
   * The active takeover's i18n title key, straight off `VIEW_REGISTRY` — the
   * one thing `TakeoverShell` (T300/U3) needs from the registry that isn't
   * already on `activeView` itself. `null` when nothing is open.
   */
  const activeViewTitleKey = computed<string | null>(() =>
    activeView.value ? VIEW_REGISTRY[activeView.value.id].titleKey : null
  )

  /** Read-only projections of `activeView` for the params-less full-area views. */
  const usageDashboardOpen = computed(() => activeView.value?.id === 'usageDashboard')
  const systemMonitorOpen = computed(() => activeView.value?.id === 'systemMonitor')
  const cleanupOpen = computed(() => activeView.value?.id === 'cleanup')
  const schedulerOpen = computed(() => activeView.value?.id === 'scheduler')
  const containersOpen = computed(() => activeView.value?.id === 'containers')

  /**
   * Repo path to scroll `CleanupView` to on open (Reaper PR4, repo-group
   * context-menu entry). Cosmetic scroll-to-group only — no filter prop
   * (YAGNI per plan T11). `CleanupView` reads and clears it once consumed.
   */
  const cleanupScrollTarget = ref<string | null>(null)

  /**
   * Active toast stack. Bottom-right pile rendered by `ToastStack.vue`. Order
   * is insertion-order: oldest first; `ToastStack` uses `flex-direction:
   * column-reverse` so the newest entry visually piles at the top of the
   * stack while accessibility order (DOM order) stays oldest→newest.
   *
   * Toasts are NOT modal — Esc leaves them alone on purpose. They're cleared individually via `dismissToast`
   * (X button, action click, or auto-timeout).
   */
  const toasts = ref<Toast[]>([])

  /**
   * Cross-component signal asking the tab strip that holds the focused
   * session's tab to make its title editable (tabs shell S-10). Flipped to
   * `true` by `triggerRenameFocus()` (which the `session.rename` shortcut in
   * `App.vue` and the sidebar row's Rename call), the strip watches it, edits
   * the title, and resets the flag back to `false` to keep the signal one-shot.
   *
   * This is the lightest possible "request" channel between two components
   * that have no parent/child relationship — a Pinia ref + watcher beats
   * threading callbacks through props or emit chains.
   */
  const requestRenameFocus = ref(false)

  function triggerRenameFocus(): void {
    requestRenameFocus.value = true
    // One-shot: the strips' watchers run before this callback; when none took the ask (a terminal tab, no strip on
    // screen) it is dropped, so a strip mounted later never starts a rename by itself.
    void nextTick(() => {
      requestRenameFocus.value = false
    })
  }

  function openDialog(id: DialogId): void {
    // Mutex: a dialog supersedes menu, preview, palette, and sidebar menu.
    menu.value = { open: false, sessionId: null, x: 0, y: 0 }
    preview.value = { open: false, sessionId: null, folderPath: null, rect: null }
    palette.value = { open: false }
    sidebarHiddenPopover.value = { open: false, anchorRect: null }
    sidebarJumpPalette.value = { open: false }
    dialog.value = id
  }

  function closeDialog(): void {
    dialog.value = null
  }

  function openSettings(tab?: SettingsTabId): void {
    settingsTab.value = tab ?? null
    openDialog('settings')
  }

  /** Open the per-folder Claude Boot dialog for `folderPath`. */
  function openClaudeBoot(folderPath: string): void {
    claudeBootPath.value = folderPath
    openDialog('claudeBoot')
  }

  /** Open the New session launch dialog for `folderPath`. */
  function openNewSession(folderPath: string): void {
    newSessionPath.value = folderPath
    openDialog('newSession')
  }

  /** Open the destructive "Remove worktree" confirm dialog for a linked worktree. */
  function openRemoveWorktree(path: string, branch: string): void {
    removeWorktreeTarget.value = { path, branch }
    openDialog('removeWorktree')
  }

  /** Open the "New worktree" plan/create dialog for a git repo folder. */
  function openNewWorktree(path: string): void {
    newWorktreePath.value = path
    openDialog('newWorktree')
  }

  /** Open the "New folder" dialog (create + pin a subfolder inside `path`). */
  function openNewFolder(path: string): void {
    folderActionPath.value = path
    openDialog('newFolder')
  }

  /** Open the "Open subfolder" picker (list subfolders of `path` → pin one). */
  function openOpenSubfolder(path: string): void {
    folderActionPath.value = path
    openDialog('openSubfolder')
  }

  /** Open the "Rename folder" dialog for `path` (T52). */
  function openRenameFolder(path: string): void {
    folderActionPath.value = path
    openDialog('renameFolder')
  }

  /** Open the Quick notes picker for the repo folder `path` (lists its daily notes). */
  function openNotesPicker(path: string): void {
    folderActionPath.value = path
    openDialog('notesPicker')
  }

  /** Open the "Trusted dev hosts" dialog for `path` (T571, spec §7.2). */
  function openTrustedHosts(path: string): void {
    folderActionPath.value = path
    openDialog('trustedHosts')
  }

  /** Open the "Rename group" dialog for a sidebar group, by namespaced key (T88). */
  function openRenameRepo(groupKey: string, derivedLabel: string): void {
    renameRepoTarget.value = { groupKey, derivedLabel }
    openDialog('renameRepo')
  }

  /** Open the "Store this project's memory in…" override dialog for `path` (T89). */
  function openMemoryLocation(path: string): void {
    folderActionPath.value = path
    openDialog('memoryLocation')
  }

  function openMenu(opts: { sessionId: string; x: number; y: number }): void {
    // Mutex: a menu supersedes preview, dialog, palette, sidebar menu, and
    // the folder menu (v1 forbids menu inside modal).
    preview.value = { open: false, sessionId: null, folderPath: null, rect: null }
    dialog.value = null
    palette.value = { open: false }
    sidebarHiddenPopover.value = { open: false, anchorRect: null }
    sidebarJumpPalette.value = { open: false }
    folderMenu.value = { open: false, projectPath: null, x: 0, y: 0 }
    menu.value = { open: true, sessionId: opts.sessionId, x: opts.x, y: opts.y }
  }

  /** The menu of a tab (a right click on it, tabs shell S-11); `sessionId` when the tab shows a session. */
  function openTabMenu(opts: {
    folder: string
    groupId: string
    tabId: string
    sessionId: string | null
    x: number
    y: number
  }): void {
    openMenu({ sessionId: opts.sessionId ?? '', x: opts.x, y: opts.y })
    menu.value = {
      open: true,
      sessionId: opts.sessionId,
      x: opts.x,
      y: opts.y,
      tab: { folder: opts.folder, groupId: opts.groupId, tabId: opts.tabId }
    }
  }

  function closeMenu(): void {
    menu.value = { open: false, sessionId: null, x: 0, y: 0 }
  }

  /**
   * Open the per-folder context menu (right-click on a project row in the
   * sidebar). Mutex: closes everything else first to maintain the
   * single-menu-open contract. The session menu, sidebar section menu,
   * and folder menu are all mutually exclusive — only one can be visible
   * at a time.
   */
  function openFolderMenu(opts: {
    projectPath: string
    x: number
    y: number
    groupKey?: string
    tagKind?: FolderMenuState['tagKind']
  }): void {
    preview.value = { open: false, sessionId: null, folderPath: null, rect: null }
    dialog.value = null
    palette.value = { open: false }
    sidebarHiddenPopover.value = { open: false, anchorRect: null }
    sidebarJumpPalette.value = { open: false }
    menu.value = { open: false, sessionId: null, x: 0, y: 0 }
    folderMenu.value = { open: true, ...opts }
  }

  function closeFolderMenu(): void {
    folderMenu.value = { open: false, projectPath: null, x: 0, y: 0 }
  }

  function openPreview(opts: { sessionId: string; rect: PreviewState['rect'] }): void {
    // Mutex: preview is lowest priority — never overlay a palette, dialog,
    // menu, or sidebar menu.
    if (palette.value.open) return
    if (dialog.value !== null) return
    if (menu.value.open) return
    if (sidebarHiddenPopover.value.open) return
    preview.value = { open: true, sessionId: opts.sessionId, folderPath: null, rect: opts.rect }
  }

  /** Folder-preview twin of {@link openPreview} (T52). Same lowest-priority mutex. */
  function openFolderPreview(opts: { folderPath: string; rect: PreviewState['rect'] }): void {
    if (palette.value.open) return
    if (dialog.value !== null) return
    if (menu.value.open) return
    if (sidebarHiddenPopover.value.open) return
    preview.value = { open: true, sessionId: null, folderPath: opts.folderPath, rect: opts.rect }
  }

  function closePreview(): void {
    preview.value = { open: false, sessionId: null, folderPath: null, rect: null }
  }

  /**
   * Open the command palette. The palette is the topmost floating surface
   * (above dialogs) — opening it closes every other surface so the user
   * always sees a clean overlay over the bare app shell.
   */
  function openPalette(): void {
    closeDialog()
    closeMenu()
    closePreview()
    closeSidebarHiddenPopover()
    closeSidebarJumpPalette()
    palette.value = { open: true }
  }

  function closePalette(): void {
    palette.value = { open: false }
  }

  /**
   * Open the sidebar Hidden-folders popover. Closes every other floating
   * surface first per the existing mutex contract (palette, dialog, session
   * menu, preview). Anchor rect comes from the trigger button's
   * `getBoundingClientRect()`.
   */
  function openSidebarHiddenPopover(
    anchorRect: NonNullable<SidebarHiddenPopoverState['anchorRect']>
  ): void {
    closeDialog()
    closeMenu()
    closePreview()
    closePalette()
    sidebarJumpPalette.value = { open: false }
    sidebarHiddenPopover.value = { open: true, anchorRect }
  }

  function closeSidebarHiddenPopover(): void {
    sidebarHiddenPopover.value = { open: false, anchorRect: null }
  }

  /**
   * Open the sidebar jump palette (T288) — the search button's surface, anchored
   * under the one-line header. Peer of the Hidden popover in the floating mutex:
   * opening it closes every other surface, including that one.
   */
  function openSidebarJumpPalette(): void {
    closeDialog()
    closeMenu()
    closeFolderMenu()
    closePreview()
    closePalette()
    closeSidebarHiddenPopover()
    sidebarJumpPalette.value = { open: true }
  }

  function closeSidebarJumpPalette(): void {
    sidebarJumpPalette.value = { open: false }
  }

  /**
   * Open popover `id` — what its button and its keybinding both run (through
   * {@link togglePopover}). Refused (returns false) while its anchor is not
   * rendered. Opening a footer popover closes its mutex peer.
   */
  function openPopover(id: PopoverId): boolean {
    if (!popoverAnchors.value[id]) return false
    for (const peer of POPOVER_MUTEX[id] ?? []) closePopover(peer)
    popovers.value[id] = true
    return true
  }

  /** Close popover `id`. Closing pasted images ends its lightbox too. */
  function closePopover(id: PopoverId): void {
    popovers.value[id] = false
    if (id === 'pastedImages') imageLightboxIndex.value = null
  }

  function togglePopover(id: PopoverId): void {
    if (popovers.value[id]) closePopover(id)
    else openPopover(id)
  }

  /** A popover's component reports whether its anchor button is rendered. */
  function setPopoverAnchor(id: PopoverId, present: boolean): void {
    popoverAnchors.value[id] = present
    if (!present && popovers.value[id]) closePopover(id)
  }

  function openImageLightbox(index: number): void {
    imageLightboxIndex.value = index
  }

  function closeImageLightbox(): void {
    imageLightboxIndex.value = null
  }

  /**
   * Open the Roadmap Kanban board for a folder (T80 §4). Tabs shell S-8: a tab of that folder, opened focused in its
   * active group, or focused when the folder already has one (one per folder). Kept as its own named export so the
   * call sites outside this store never change.
   */
  function openRoadmap(folderPath: string, repoLabel: string): void {
    openViewTab('roadmap', folderPath, { folderPath, repoLabel })
  }

  /** Close the board tab of `folderPath`'s layout. */
  function closeRoadmap(folderPath: string): void {
    viewTabs?.close('roadmap', folderPath)
  }

  function openUsageDashboard(): void {
    openView('usageDashboard', {})
  }

  function closeUsageDashboard(): void {
    closeView('usageDashboard')
  }

  /** Open the System Monitor takeover (T127 S2). Mutually exclusive with the board and the Usage Dashboard. */
  function openSystemMonitor(): void {
    openView('systemMonitor', {})
  }

  function closeSystemMonitor(): void {
    closeView('systemMonitor')
  }

  /** Open the Scheduler takeover (T291/T295). Mutually exclusive with the other main-pane views. */
  function openScheduler(): void {
    openView('scheduler', {})
  }

  function closeScheduler(): void {
    closeView('scheduler')
  }

  /**
   * Open the Cleanup takeover (Reaper PR3). Mutually exclusive with the other
   * main-pane views. `scrollToRepoPath` (Reaper PR4, repo-group context-menu
   * entry) asks `CleanupView` to scroll to that repo's group once mounted —
   * via the separate `cleanupScrollTarget` ref (not a registered param: it's
   * consumed once and cleared by `CleanupView` itself, not held for the life
   * of the view).
   */
  function openCleanup(scrollToRepoPath?: string): void {
    cleanupScrollTarget.value = scrollToRepoPath ?? null
    openView('cleanup', {})
  }

  function closeCleanup(): void {
    closeView('cleanup')
  }

  /** Open the Containers takeover (T331). Global, like Cleanup: no params. */
  function openContainers(): void {
    openView('containers', {})
  }

  function closeContainers(): void {
    closeView('containers')
  }

  /**
   * Open the PR Stack Canvas for a folder (T198). Per repo, like `openRoadmap`
   * — `folderPath` anchors it to a folder whose repo owns the PRs, `repoLabel`
   * is the header title. Any worktree of the repo opens the same canvas.
   */
  function openPrStack(folderPath: string, repoLabel: string): void {
    openViewTab('pr-stack', folderPath, { folderPath, repoLabel })
  }

  /** Close the PR stack tab of `folderPath`'s layout. */
  function closePrStack(folderPath: string): void {
    viewTabs?.close('pr-stack', folderPath)
  }

  /**
   * Open the Review takeover for a folder (T164). `cardSlug` is optional: with
   * one the intent rail renders that card's body and the header offers Close /
   * Bounce back; without one the pane still shows the full branch-vs-base diff
   * and its evidence, which is the point of anchoring on the branch (PRD D2).
   *
   * Tabs shell S-8: a tab of `opts.from` (default `folderPath`): a PR stack card asks for the Review of another
   * worktree from its own folder, so the tab opens beside the PR stack and shows that worktree.
   */
  function openReview(
    folderPath: string,
    cardSlug?: string | null,
    prNumber?: number | null,
    opts: { from?: string } = {}
  ): void {
    openViewTab('review', opts.from ?? folderPath, {
      folderPath,
      cardSlug: cardSlug ?? null,
      prNumber: prNumber ?? null
    })
  }

  /** Close the Review tab of `hostFolder`'s layout; its companion ends with it. */
  function closeReview(hostFolder: string): void {
    viewTabs?.close('review', hostFolder)
  }

  /**
   * The `view.roadmap` / `view.prStack` / `view.review` keys. Tabs shell S-8 (AC-31): the
   * folder views are tabs, so these open or focus the tab and never close it (a tab closes from its
   * strip). The names stay so the call sites never change.
   */
  function toggleRoadmap(folderPath: string, repoLabel: string): void {
    openRoadmap(folderPath, repoLabel)
  }

  function togglePrStack(folderPath: string, repoLabel: string): void {
    openPrStack(folderPath, repoLabel)
  }

  function toggleReview(folderPath: string, cardSlug?: string | null): void {
    openReview(folderPath, cardSlug ?? null)
  }

  /**
   * Toolbar/footer twins of the full-area `open*` functions: the button that
   * opened a view also closes it, so a persistent affordance behaves like the
   * toggle it visually is. Each is a thin wrapper over `toggleView` (T297/T299).
   */

  function toggleUsageDashboard(): void {
    toggleView('usageDashboard', {})
  }

  function toggleSystemMonitor(): void {
    toggleView('systemMonitor', {})
  }

  function toggleScheduler(): void {
    toggleView('scheduler', {})
  }

  function toggleContainers(): void {
    toggleView('containers', {})
  }

  /**
   * Not a plain `toggleView` call: `openCleanup`'s `scrollToRepoPath` side
   * effect (the `cleanupScrollTarget` ref) only makes sense on the OPEN edge,
   * so this stays hand-written rather than folding into the generic toggle.
   */
  function toggleCleanup(scrollToRepoPath?: string): void {
    if (activeView.value?.id === 'cleanup') {
      closeAllTakeovers()
      return
    }
    openCleanup(scrollToRepoPath)
  }

  /**
   * Central dispatch for `NavigableViewId` → the concrete `open*` call
   * (T163). Reuses the existing openers so their sibling-close/mutex logic
   * never gets duplicated — this is the ONLY place that maps a stored,
   * serializable `target` back to app state. `viewOpeners`, the hand-kept
   * id → opener Record this used to hold, is gone (T297/T299 "one registry,
   * not two") — this now switches directly on `NavigableViewId`, one arm per
   * id, each still just resolving the notification's loosely-typed
   * `NavTargetParams` into the concrete `open*` call.
   */
  function openNavigableView(view: NavigableViewId, params?: NavTargetParams): void {
    switch (view) {
      case 'cleanup':
        openCleanup()
        return
      case 'roadmap': {
        if (!params?.folderPath) return
        const label =
          params.repoLabel ??
          params.folderPath.replace(/\/+$/, '').split('/').pop() ??
          params.folderPath
        openRoadmap(params.folderPath, label)
        return
      }
      case 'settings':
        openSettings(params?.tab)
        return
      case 'usageDashboard':
        openUsageDashboard()
        return
      case 'systemMonitor':
        openSystemMonitor()
        return
      case 'scheduler':
        openScheduler()
        return
      case 'containers':
        openContainers()
        return
      case 'prStack': {
        if (!params?.folderPath) return
        openPrStack(
          params.folderPath,
          params.repoLabel ?? params.folderPath.split('/').pop() ?? params.folderPath
        )
        return
      }
      case 'review': {
        if (!params?.folderPath) return
        openReview(params.folderPath, params.cardSlug ?? null)
        return
      }
      case 'mission': {
        // Not a takeover: select the owner first (the caller's job), then open the Mission dropdown under the
        // owner's session tab, which follows the selected session (Mission dropdown S-7, tabs shell S-10).
        if (!params?.missionId) return
        useMissionsStore().openMissionDropdown(params.missionId)
        return
      }
    }
  }

  /**
   * Push a new toast onto the stack. Returns the assigned id so the caller
   * can dismiss it programmatically (e.g. when the underlying condition
   * disappears before the user acted on it).
   *
   * Auto-dismiss: the store schedules its own `setTimeout` per toast based
   * on `timeoutMs` (default 6000). `Toast.vue` is intentionally stateless
   * about timing — keeping the timer here means HMR-induced re-renders of
   * the component don't reset visible toasts back to "fresh", and the
   * store remains the single source of truth for lifecycle.
   *
   * `timeoutMs: 0` disables auto-dismiss; use it for toasts that MUST be
   * dismissed explicitly (action toasts where missing the action defeats
   * the purpose, e.g. "Restart now to install update").
   *
   * `persist` (default `true`) also funnels the toast into the notification
   * history (T83 S1, `stores/notifications.ts`) — the durable log that survives
   * past the toast's own auto-dismiss. Pass `persist: false` for trivia that
   * isn't worth a history row (e.g. "copied to clipboard").
   *
   * A repeat of a notice still on screen (`isSameNotice`) takes its place under the same id
   * instead of stacking. A keyed repeat with the same text adds no history row.
   */
  function pushToast(t: Omit<Toast, 'id'> & { persist?: boolean }): string {
    const { persist, ...toast } = t
    const index = toasts.value.findIndex((shown) => isSameNotice(shown, toast))
    const prior = index >= 0 ? toasts.value[index] : undefined
    const id = prior?.id ?? crypto.randomUUID()
    const unchanged =
      Boolean(toast.key) && prior?.title === toast.title && prior?.description === toast.description
    if (prior) toasts.value[index] = { id, ...toast }
    else toasts.value.push({ id, ...toast })
    armToastTimer(id, toast.timeoutMs ?? 6000)
    if (persist !== false && !unchanged) {
      useNotificationsStore().notify({
        ts: Date.now(),
        source: 'app',
        kind: toast.kind,
        title: toast.title,
        description: toast.description,
        sessionId: toast.sessionId,
        unit: toast.unit,
        notificationType: toast.notificationType,
        target: toast.target,
        action: toast.action ? { label: toast.action.label } : undefined
      })
    }
    return id
  }

  /** One auto-dismiss timer per toast, so `updateToast` can restart it. */
  const toastTimers = new Map<string, ReturnType<typeof setTimeout>>()

  function armToastTimer(id: string, ttl: number): void {
    const prior = toastTimers.get(id)
    if (prior) clearTimeout(prior)
    toastTimers.delete(id)
    if (ttl > 0)
      toastTimers.set(
        id,
        setTimeout(() => dismissToast(id), ttl)
      )
  }

  /**
   * T874: change a toast still on screen in place (a batch of card moves grows "T702 moved" into
   * "3 cards moved") and restart its auto-dismiss from now. The card keeps its DOM node, so its
   * art does not replay and the stack does not shift. Returns false when the toast is gone.
   */
  function updateToast(
    id: string,
    patch: Partial<
      Pick<Toast, 'title' | 'description' | 'artBackward' | 'artMeta' | 'artActions' | 'timeoutMs'>
    >
  ): boolean {
    const target = toasts.value.find((t) => t.id === id)
    if (!target) return false
    Object.assign(target, patch)
    armToastTimer(id, target.timeoutMs ?? 6000)
    return true
  }

  /**
   * Remove a toast by id. No-op if the id is not in the stack (already
   * dismissed, or never existed). Called by the auto-dismiss timer, the X
   * button, and `ToastStack.vue`'s action wrapper after the handler runs.
   */
  function dismissToast(id: string): void {
    const timer = toastTimers.get(id)
    if (timer) clearTimeout(timer)
    toastTimers.delete(id)
    const idx = toasts.value.findIndex((t) => t.id === id)
    if (idx >= 0) toasts.value.splice(idx, 1)
  }

  /**
   * Tabs shell S-4: withdraw the "needs your input" / "failed" toasts of these sessions. The Fleet panel
   * that just opened for them says the same, and a toast left over a browser page would keep it frozen
   * after the operator closed the panel. The Activity row stays.
   */
  function dismissSessionToasts(sessionIds: readonly string[]): void {
    const ids = new Set(sessionIds)
    const urgent = new Set(['needs-input', 'failed'])
    toasts.value = toasts.value.filter(
      (t) => !(t.sessionId && ids.has(t.sessionId) && urgent.has(t.notificationType ?? ''))
    )
  }

  return {
    dialog,
    settingsTab,
    claudeBootPath,
    newSessionPath,
    removeWorktreeTarget,
    newWorktreePath,
    folderActionPath,
    renameRepoTarget,
    menu,
    folderMenu,
    preview,
    palette,
    sidebarHiddenPopover,
    sidebarJumpPalette,
    popovers,
    popoverAnchors,
    imageLightboxIndex,
    anyPopoverOpen,
    fleetPanelOpen,
    fleetPanelOpenedByArrival,
    openFleetPanel,
    closeFleetPanel,
    toggleFleetPanel,
    activeView,
    activeViewTitleKey,
    usageDashboardOpen,
    systemMonitorOpen,
    cleanupOpen,
    schedulerOpen,
    containersOpen,
    anyTakeoverOpen,
    cleanupScrollTarget,
    toasts,
    requestRenameFocus,
    openDialog,
    openSettings,
    openClaudeBoot,
    openNewSession,
    openRemoveWorktree,
    openNewWorktree,
    openNewFolder,
    openOpenSubfolder,
    openRenameFolder,
    openNotesPicker,
    openTrustedHosts,
    openRenameRepo,
    openMemoryLocation,
    closeDialog,
    openMenu,
    openTabMenu,
    closeMenu,
    openFolderMenu,
    closeFolderMenu,
    openPreview,
    openFolderPreview,
    closePreview,
    openPalette,
    closePalette,
    openSidebarHiddenPopover,
    closeSidebarHiddenPopover,
    openSidebarJumpPalette,
    closeSidebarJumpPalette,
    openPopover,
    closePopover,
    togglePopover,
    setPopoverAnchor,
    openImageLightbox,
    closeImageLightbox,
    openRoadmap,
    closeRoadmap,
    openUsageDashboard,
    closeUsageDashboard,
    openSystemMonitor,
    closeSystemMonitor,
    openScheduler,
    closeScheduler,
    openCleanup,
    closeCleanup,
    openContainers,
    closeContainers,
    openPrStack,
    closePrStack,
    openReview,
    closeReview,
    registerReviewClosedHandler,
    reviewClosed,
    registerViewTabs,
    closeAllTakeovers,
    toggleRoadmap,
    togglePrStack,
    toggleReview,
    toggleUsageDashboard,
    toggleSystemMonitor,
    toggleScheduler,
    toggleCleanup,
    toggleContainers,
    openNavigableView,
    pushToast,
    updateToast,
    dismissToast,
    dismissSessionToasts,
    triggerRenameFocus
  }
})
