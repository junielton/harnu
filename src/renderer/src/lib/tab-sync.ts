/**
 * The selection and the tab layout of the folder on screen, kept in step (tabs shell S-5, spec "Tabs" and "The
 * focused session", ADR 0027 §5).
 *
 * - A session selected anywhere (a sidebar row, the palette, a spawn) opens its tab in the active group of its
 *   folder, or focuses the tab it has.
 * - A folder selected with tabs in its layout shows them (D-3): the session its active group shows becomes the
 *   selection. With no tab, the Folder View fills the empty layout.
 * - Closing a session tab only stops showing it; the selection moves to the session tab shown after the close, or to
 *   the folder when none is left.
 *
 * `selectedId` keeps its meaning: the session tab focused last in the folder on screen.
 */
import { effectScope, watch, type EffectScope } from 'vue'
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { useViewMemoryStore, type ViewMemoryKind } from '../stores/view-memory'
import {
  closeTab,
  focusGroup,
  focusTab,
  openTab,
  splitGroup,
  canSplit,
  type SplitDirection,
  type TabLayout
} from './tab-layout'
import { focusedSession, sessionShownBy, sessionTabOf } from './tab-groups'
import { isPaneTab } from './pane-tabs'
import { isViewTab } from './view-tab-layout'
import { closePaneTab, placeAgentSessionTab } from './pane-tab-sync'
import { applyDrop, type DropTarget } from './tab-drop'

type Sessions = ReturnType<typeof useSessionsStore>

/**
 * The folder whose layout holds session `sessionId`: its working directory, as `activeFolderPath` reads it, else the
 * sidebar folder that lists it.
 */
export function folderOfSession(sessions: Sessions, sessionId: string): string | null {
  const own = sessions.findSessionById(sessionId)?.projectPath
  if (own) return own
  return (
    sessions.folders.find((f) => f.sessions.some((s) => s.sessionId === sessionId))?.path ?? null
  )
}

/** The folder whose layout is on screen: the selected folder, else the selected session's. */
export function folderOnScreen(sessions: Sessions): string | null {
  if (sessions.selectedFolderPath) return sessions.selectedFolderPath
  return sessions.selectedId ? folderOfSession(sessions, sessions.selectedId) : null
}

const exists =
  (sessions: Sessions) =>
  (id: string): boolean =>
    sessions.findSessionById(id) !== null

async function syncFromSelection(id: string | null, folderPath: string | null): Promise<void> {
  const sessions = useSessionsStore()
  const tabs = useTabsStore()
  if (id) {
    const folder = folderOfSession(sessions, id)
    if (!folder) return
    try {
      await tabs.load(folder)
    } catch {
      return
    }
    if (sessions.selectedId !== id) return // the selection moved on while the layout was read
    const layout = tabs.layoutOf(folder)
    if (sessionShownBy(layout, layout.activeGroupId) === id) return
    // A folder still selected beside the session: an agent's spawn took the empty selection in the background
    // (`selectInBackground`). Its tab is an agent's tab: it never covers the Folder View or what a group shows (S-7).
    if (sessions.selectedFolderPath !== null) {
      placeAgentSessionTab(folder, id)
      return
    }
    tabs.update(folder, (l) => openTab(l, { kind: 'session', target: id, openedBy: 'operator' }))
    return
  }
  if (!folderPath) return
  try {
    await tabs.load(folderPath)
  } catch {
    return
  }
  if (sessions.selectedFolderPath !== folderPath || sessions.selectedId) return
  const shown = focusedSession(tabs.layoutOf(folderPath), exists(sessions))
  if (shown) sessions.selectShown(shown)
}

let installed: { store: object; scope: EffectScope } | null = null

/**
 * Wire the selection to the layouts, once per sessions store; the watcher outlives the component that installs it.
 * A new store (a fresh Pinia: a test, a hot reload) replaces the old wiring.
 */
export function installTabSync(): void {
  const sessions = useSessionsStore()
  if (installed?.store === sessions) return
  installed?.scope.stop()
  const scope = effectScope(true)
  installed = { store: sessions, scope }
  scope.run(() => {
    watch(
      () => [sessions.selectedId, sessions.selectedFolderPath] as const,
      ([id, folderPath]) => void syncFromSelection(id, folderPath),
      { immediate: true }
    )
  })
}

/**
 * After the layout changed, select the session it now focuses, or the folder when it shows none (spec "The focused
 * session": the session tab focused last in the folder on screen, also while a file or a browser has the focus).
 *
 * 1. The session the active group shows.
 * 2. Else the selected session, while it still has a tab here: a file, a terminal, a browser or a view took the focus,
 *    and the session tab focused last stays the focused session even when another group shows a session (S-9).
 * 3. Else the first group in tree order that shows one; else the folder.
 */
function followLayout(folder: string): void {
  const sessions = useSessionsStore()
  const layout = useTabsStore().layoutOf(folder)
  const active = sessionShownBy(layout, layout.activeGroupId)
  if (active && exists(sessions)(active)) {
    if (sessions.selectedId !== active) sessions.selectShown(active)
    return
  }
  if (sessions.selectedId && sessionTabOf(layout, sessions.selectedId)) return
  const shown = focusedSession(layout, exists(sessions))
  if (shown) {
    if (sessions.selectedId !== shown) sessions.selectShown(shown)
  } else if (sessions.selectedFolderPath !== folder || sessions.selectedId) {
    sessions.selectFolder(folder)
  }
}

/**
 * Close a tab of `folder` (spec "Close a session tab", "After a close"). A session tab only stops being shown: its
 * session keeps running and its sidebar row opens it again. When it was the selected session, the selection follows
 * the tab shown after the close.
 */
export function closeTabOf(folder: string, tabId: string): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return
  const tab = tabs.layoutOf(folder).tabs[tabId]
  if (!tab) return
  // A side pane's tab closes as the pane did (tabs shell S-6): its own close, which may ask first.
  const before = tabs.layoutOf(folder)
  if (isPaneTab(tab)) {
    closePaneTab(folder, tabId)
    followRevealed(folder, before, tabId)
    return
  }
  tabs.update(folder, (l) => closeTab(l, tabId))
  // What a view showed goes with its tab (tabs shell S-8, AC-30).
  if (isViewTab(tab)) useViewMemoryStore().forget(folder, tab.kind as ViewMemoryKind)
  // A Review ends with its tab, and its companion with it (spec "Close another tab", tabs shell S-8).
  if (tab.kind === 'review') useUiStore().reviewClosed(folder)
  const sessions = useSessionsStore()
  if (tab.kind === 'session' && tab.target === sessions.selectedId) followLayout(folder)
  else followRevealed(folder, before, tabId)
}

/**
 * After the operator closed a tab of the group they are on, the session that group now shows is the tab they are on,
 * so it becomes the focused session (S-9). A close in another group, or a close still waiting on a confirm, changes
 * nothing.
 */
function followRevealed(folder: string, before: TabLayout, tabId: string): void {
  const after = useTabsStore().layoutOf(folder)
  if (after.tabs[tabId]) return
  const group = Object.values(before.groups).find((g) => g.tabOrder.includes(tabId))
  if (!group || before.activeGroupId !== group.id) return
  const sessions = useSessionsStore()
  const shown = sessionShownBy(after, after.activeGroupId)
  if (shown && exists(sessions)(shown) && sessions.selectedId !== shown) sessions.selectShown(shown)
}

/** Show tab `tabId` and make its group the active one (a tab clicked in a strip). */
export function focusTabOf(folder: string, tabId: string): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]?.tabs[tabId]) return
  tabs.update(folder, (l) => focusTab(l, tabId))
  followLayout(folder)
}

/**
 * Make `groupId` the active group (a click or the focus anywhere in it). Making a group active is not focusing its
 * session (S-9, spec "The focused session"): only `inTerminal`, a click or a key inside the terminal of the session
 * the group shows, makes that session the focused one. A click on its strip, a menu, a file, a browser or a view, and
 * F6 to it while another kind of tab is shown, leave the focused session where it was.
 */
export function focusGroupOf(folder: string, groupId: string, inTerminal = false): void {
  const tabs = useTabsStore()
  const layout = tabs.layouts[folder]
  if (!layout) return
  if (layout.activeGroupId !== groupId) tabs.update(folder, (l) => focusGroup(l, groupId))
  if (!inTerminal) return
  const shown = sessionShownBy(tabs.layoutOf(folder), groupId)
  const sessions = useSessionsStore()
  if (shown && exists(sessions)(shown) && sessions.selectedId !== shown) sessions.selectShown(shown)
}

/**
 * Split a group (spec "Splits and sizes"): a new group on the right, or below with `column`, takes the active tab.
 * Refused, with nothing changed, when the group's `size` cannot give both halves 280px by 160px. A one-tab group
 * opens the new group empty: it is the active one, and the selected session stays the one selected before.
 */
export function splitGroupOf(
  folder: string,
  groupId: string,
  direction: SplitDirection,
  size: { width: number; height: number }
): 'split' | 'too-small' | 'nothing' {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return 'nothing'
  if (!canSplit(size, direction)) return 'too-small'
  const before = tabs.layoutOf(folder)
  const after = tabs.update(folder, (l) => splitGroup(l, groupId, direction))
  if (after === before) return 'nothing'
  if (sessionShownBy(after, after.activeGroupId)) followLayout(folder)
  return 'split'
}

/**
 * Put back the layout `layout` of `folder` (a tab drag that ended without a drop, AC-40), and the focused session with
 * it. Only a layout of the same tabs comes back: one that lost or gained a tab meanwhile is left as it is.
 */
export function restoreLayoutOf(folder: string, layout: TabLayout): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return
  const now = tabs.layoutOf(folder)
  const same = (a: TabLayout, b: TabLayout): boolean =>
    Object.keys(a.tabs).sort().join() === Object.keys(b.tabs).sort().join()
  if (!same(now, layout)) return
  tabs.update(folder, () => layout)
  followLayout(folder)
}

/**
 * Drop a dragged tab (tabs shell S-11, AC-39): between two tabs of a strip, into a group, or on an edge of a group,
 * which splits it. The tab is the same tab wherever it lands: its shell, page and unsaved edits stay. A drop that
 * changes nothing saves nothing. A session the drop shows in the active group becomes the focused one.
 */
export function dropTabOf(folder: string, tabId: string, target: DropTarget): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]?.tabs[tabId]) return
  const before = tabs.layoutOf(folder)
  const after = tabs.update(folder, (l) => applyDrop(l, tabId, target))
  if (after !== before && sessionShownBy(after, after.activeGroupId)) followLayout(folder)
}
