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
import { effectScope, nextTick, watch, type EffectScope } from 'vue'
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
import { focusedSession, hostIdFor, sessionShownBy, sessionTabOf } from './tab-groups'
import { isPaneTab } from './pane-tabs'
import { isViewTab } from './view-tab-layout'
import { closePaneTab, markKey, markTabSeen, placeAgentSessionTab } from './pane-tab-sync'
import { applyDrop, type DropTarget } from './tab-drop'
import { focusHost, sessionInHost } from './session-host'
import { focusRegion } from '../composables/useTerminalFocus'
import { floatGapPx } from './float-gap'
import { maybeShowClosedSessionHint } from './closed-session-hint'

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

/**
 * Bring session `id`'s tab forward in its folder, while `id` is still the selection: focus the tab it has, or open one
 * in the active group. Leaves a session the active group already shows as it is, and gives a session an agent's spawn
 * selected beside a folder an agent's tab (S-7). The one owner of where a selected session's tab goes: the selection
 * watcher calls it, and so does a caller that re-selects the session already selected, which the watcher never sees.
 *
 * `byOperator`: the operator picked the session, so its terminal gets the keyboard. A selection the app changed (a
 * session that got its real id) leaves the keyboard where the operator types.
 */
export async function showSessionTab(id: string, byOperator = false): Promise<void> {
  const sessions = useSessionsStore()
  const tabs = useTabsStore()
  const folder = folderOfSession(sessions, id)
  if (!folder) return
  try {
    await tabs.load(folder)
  } catch {
    return
  }
  if (sessions.selectedId !== id) return // the selection moved on while the layout was read
  const layout = tabs.layoutOf(folder)
  if (sessionShownBy(layout, layout.activeGroupId) === id) {
    if (byOperator) await focusSessionIn(folder, layout.activeGroupId, id)
    return
  }
  // A folder still selected beside the session: an agent's spawn took the empty selection in the background
  // (a direct selection update). Its tab is an agent's tab: it never covers the Folder View or what a group shows (S-7).
  if (sessions.selectedFolderPath !== null) {
    placeAgentSessionTab(folder, id)
    return
  }
  const after = tabs.update(folder, (l) =>
    openTab(l, { kind: 'session', target: id, openedBy: 'operator' })
  )
  if (byOperator) await focusSessionIn(folder, after.activeGroupId, id)
}

/**
 * Give the keyboard to session `id`'s terminal, already up in group `groupId`: it is not shown again, so nothing else
 * does (BUG-21). One that is not up yet takes it when `showInHost` puts it there. A tab strip that has the keyboard
 * (a title being renamed) keeps it.
 */
async function focusSessionIn(folder: string, groupId: string, id: string): Promise<void> {
  await nextTick()
  if (document.activeElement?.closest('[role="tablist"]')) return
  const hostId = hostIdFor(folder, groupId)
  if (useSessionsStore().selectedId === id && sessionInHost(hostId) === id) focusHost(hostId)
}

async function syncFromSelection(id: string | null, folderPath: string | null): Promise<void> {
  const sessions = useSessionsStore()
  const tabs = useTabsStore()
  const byOperator = sessions.takeOperatorPick(id)
  if (id) return showSessionTab(id, byOperator)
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
  watchCloses()
  const sessions = useSessionsStore()
  if (installed?.store === sessions) return
  installed?.scope.stop()
  sessions.registerPutAwayHandler(closeArchivedSessionTab)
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
 * An archived session's tab closes, and what comes up follows the one rule after a close. Not `closeTabOf`: archiving
 * ends the terminal, so its "still running" hint would be wrong. A layout not read yet is read first, or the saved tab
 * would come back the next time its folder shows.
 */
function closeArchivedSessionTab(sessionId: string): void {
  const sessions = useSessionsStore()
  const tabs = useTabsStore()
  const folder = folderOfSession(sessions, sessionId)
  if (!folder) return
  const close = (): void => {
    const tab = sessionTabOf(tabs.layoutOf(folder), sessionId)
    if (tab) tabs.update(folder, (l) => closeTab(l, tab.id))
  }
  if (tabs.layouts[folder]) close()
  else void tabs.load(folder).then(close, () => {})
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
function followLayout(folder: string, followFocus = false): void {
  const sessions = useSessionsStore()
  const layout = useTabsStore().layoutOf(folder)
  const active = sessionShownBy(layout, layout.activeGroupId)
  if (active && exists(sessions)(active)) {
    if (followFocus || sessions.selectedId !== active) sessions.selectShown(active, { followFocus })
    return
  }
  if (sessions.selectedId && sessionTabOf(layout, sessions.selectedId)) return
  const shown = focusedSession(layout, exists(sessions))
  if (shown) {
    if (followFocus || sessions.selectedId !== shown) sessions.selectShown(shown, { followFocus })
  } else if (sessions.selectedFolderPath !== folder || sessions.selectedId) {
    sessions.selectFolder(folder, { followFocus })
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
  watchCloses()
  if (isPaneTab(tab)) {
    closePaneTab(folder, tabId)
    return
  }
  tabs.update(folder, (l) => closeTab(l, tabId))
  // What a view showed goes with its tab (tabs shell S-8, AC-30).
  if (isViewTab(tab)) useViewMemoryStore().forget(folder, tab.kind as ViewMemoryKind)
  // A Review ends with its tab, and its companion with it (spec "Close another tab", tabs shell S-8).
  if (tab.kind === 'review') useUiStore().reviewClosed(folder)
  // T2: the session behind a closed tab keeps running; say so the first time (design.md §6 "Tab strip").
  if (tab.kind === 'session' && tab.target) {
    maybeShowClosedSessionHint(useSessionsStore().isSessionLive(tab.target), browserPageOnScreen)
  }
}

/**
 * Whether a group of the folder on screen shows a browser page (reactive). A page is a native view the app freezes
 * while a toast overlaps it, so the one-time hint never stands over one (T2).
 */
export function browserPageOnScreen(): boolean {
  const folder = folderOnScreen(useSessionsStore())
  const tabs = useTabsStore()
  if (!folder || !tabs.layouts[folder]) return false
  const layout = tabs.layoutOf(folder)
  return Object.values(layout.groups).some(
    (g) => !!g.activeTabId && layout.tabs[g.activeTabId]?.kind === 'browser'
  )
}

/**
 * The one rule after any tab went away (S-9, spec "After a close"), whatever closed it: its X, the shortcut, a shell
 * that exited, an agent that closed its browser, a recycle. Only the folder on screen is concerned.
 *
 * - The focused session's own tab went, or no session was focused: the selection follows what the layout shows
 *   (`followLayout`).
 * - The tab in front of the active group went: what comes up there is the tab the operator is on, so a session that
 *   comes up becomes the focused one.
 * - Anything else (a tab in the background, the front of another group) moves nothing.
 *
 * Then the keyboard, if it went with the tab, goes to what the active group shows, and never to another session's
 * terminal than the focused one.
 */
function afterTabsGone(
  folder: string,
  before: TabLayout,
  after: TabLayout,
  removed: string[]
): void {
  const sessions = useSessionsStore()
  if (folderOnScreen(sessions) !== folder) return
  // A Folder View held over agent tabs (S-7) shows none of them: one that goes away moves nothing.
  if (useTabsStore().isFolderViewHeld(folder)) return
  const selected = sessions.selectedId
  const front = before.groups[before.activeGroupId]?.activeTabId
  // The tab the operator was on went: what comes up takes the keyboard, whether a session was focused or not.
  let moved = !!front && removed.includes(front)
  if (!selected) {
    // No session was focused (every group showed something else): one that comes up anywhere is the one shown.
    followLayout(folder)
  } else if (sessionTabOf(before, selected) && !sessionTabOf(after, selected)) {
    followLayout(folder)
    moved = true
  } else if (moved) {
    const shown = sessionShownBy(after, after.activeGroupId)
    if (shown && exists(sessions)(shown) && sessions.selectedId !== shown)
      sessions.selectShown(shown)
  }
  void nextTick(() => keepKeyboard(folder, moved))
}

const groupElement = (groupId: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[data-group-id]')].find(
    (g) => g.dataset.groupId === groupId
  )

/**
 * Put the keyboard on what the active group shows when it went with a tab (S-9: never on nothing), or, with `moved`,
 * when the close moved the operator to another tab. One path whoever closed the tab (S-11 delta 2, AC-41):
 * `focusFrontOf`, the same as the tab keys, so a page in front is asked for the keyboard too. "The keyboard is still in
 * the group" is no reason to stop: a page that held the keyboard leaves `activeElement` on its pane's container. It
 * never goes to the terminal of a session that is not the focused one: the group itself takes it then. A close that
 * moved nothing (a tab behind, another group's tab: an agent closing its own page, AC-27) leaves the keyboard alone.
 */
function keepKeyboard(folder: string, moved: boolean): void {
  const sessions = useSessionsStore()
  if (folderOnScreen(sessions) !== folder) return
  const el = document.activeElement
  const lost = !el || el === document.body || !el.isConnected
  if (!lost && !moved) return
  void focusFrontOf(folder)
}

/** The keyboard to what the active group shows: a pane or view's region, the focused session's terminal, or the group. */
function focusFront(folder: string, layout: TabLayout): void {
  const sessions = useSessionsStore()
  const groupId = layout.activeGroupId
  const front = layout.groups[groupId]?.activeTabId
  const tab = front ? layout.tabs[front] : undefined
  if (front && tab && (isPaneTab(tab) || isViewTab(tab)) && focusRegion(front)) return
  if (tab?.kind === 'session' && tab.target === sessions.selectedId) {
    focusHost(hostIdFor(folder, groupId))
    if (groupElement(groupId)?.contains(document.activeElement)) return
  }
  groupElement(groupId)?.focus({ preventScroll: true })
}

/**
 * After a tab key showed another tab (tabs shell S-11): the keyboard goes to what the active group shows now. When a
 * browser page held it, the app takes it back from the page first: `fromPage` is the page the key came from (the app's
 * document keeps saying it has the focus while a page holds the keyboard, so `document.hasFocus()` alone misses it).
 */
export async function focusFrontOf(folder: string, fromPage: string | null = null): Promise<void> {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return
  if (!document.hasFocus() || fromPage !== null) await window.api?.browserFocusApp?.()
  await nextTick()
  const layout = tabs.layoutOf(folder)
  focusFront(folder, layout)
  // A page shown now takes the keyboard (AC-42), as F6 into its group does.
  const front = layout.groups[layout.activeGroupId]?.activeTabId
  if (front && layout.tabs[front]?.kind === 'browser') await focusPageWhenShown(folder, front)
}

/**
 * S-11 delta 1 (AC-41): the page that held the keyboard went away (closed, hidden, its folder left), and main gave the
 * keyboard back to the app's window. It goes on to what the folder on screen shows, a page included; with nothing
 * shown it stays on the window, where the app's keys still work.
 */
export async function keyboardBackFromPage(): Promise<void> {
  const folder = folderOnScreen(useSessionsStore())
  if (folder) await focusFrontOf(folder)
}

/** How many times, and how far apart, a page just shown is asked to take the keyboard. */
const PAGE_FOCUS_TRIES = 10
const PAGE_FOCUS_GAP_MS = 32

/**
 * Give page `paneId` the keyboard. A page just shown reports its place to main a frame or two later, and main refuses
 * it the keyboard until then: ask again, until it takes it or another tab is in front.
 */
async function focusPageWhenShown(folder: string, paneId: string): Promise<void> {
  const tabs = useTabsStore()
  for (let i = 0; i < PAGE_FOCUS_TRIES; i++) {
    if ((await window.api?.browserFocusPage?.(paneId)) !== false) return
    await new Promise((resolve) => setTimeout(resolve, PAGE_FOCUS_GAP_MS))
    if (!tabs.layouts[folder]) return
    const l = tabs.layoutOf(folder)
    if (l.groups[l.activeGroupId]?.activeTabId !== paneId) return
  }
}

const watching = new WeakSet<object>()
/** Wire `afterTabsGone` to the tabs store, once per store. */
function watchCloses(): void {
  const tabs = useTabsStore()
  if (watching.has(tabs)) return
  watching.add(tabs)
  tabs.onTabsGone(afterTabsGone)
}

/** Show tab `tabId` and make its group the active one (a tab clicked in a strip). */
export function focusTabOf(folder: string, tabId: string, { followFocus = false } = {}): void {
  watchCloses()
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]?.tabs[tabId]) return
  tabs.update(folder, (l) => focusTab(l, tabId))
  followLayout(folder, followFocus)
}

/**
 * Take the operator to an agent's new tab (the sidebar badge, its list): select the folder that holds it (which also
 * ends a Folder View hold, so the tab is on screen and not behind it), show the tab in its group and make the group
 * active. The operator asked for it in this window, so the tab is seen at once: its "new" mark goes with the jump.
 */
export function jumpToAgentTab(folder: string, tabId: string): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]?.tabs[tabId]) return
  useSessionsStore().selectFolder(folder)
  focusTabOf(folder, tabId)
  markTabSeen(markKey(folder, tabId))
}

/**
 * Make `groupId` the active group (a click or the focus anywhere in it). Making a group active is not focusing its
 * session (S-9, spec "The focused session"): only `inTerminal`, a click or a key inside the terminal of the session
 * the group shows, makes that session the focused one. A click on its strip, a menu, a file, a browser or a view, and
 * F6 to it while another kind of tab is shown, leave the focused session where it was.
 */
export function focusGroupOf(folder: string, groupId: string, inTerminal = false): void {
  watchCloses()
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
  if (!canSplit(size, direction, floatGapPx())) return 'too-small'
  const before = tabs.layoutOf(folder)
  const after = tabs.update(folder, (l) => splitGroup(l, groupId, direction))
  if (after === before) return 'nothing'
  if (sessionShownBy(after, after.activeGroupId)) followLayout(folder)
  return 'split'
}

/**
 * Split the group of `groupId` on screen (its split button, a tab's menu): measures the group and, when the split
 * left the new group empty, gives that group the keyboard, since the control that asked may be gone with the old one.
 */
export function splitGroupOnScreen(
  folder: string,
  groupId: string,
  direction: SplitDirection
): 'split' | 'too-small' | 'nothing' {
  // Group ids repeat from folder to folder: look in this folder's layout.
  const inFolder = (id: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[data-tab-layout] [data-group-id]')].find(
      (g) =>
        g.dataset.groupId === id &&
        g.closest<HTMLElement>('[data-tab-layout]')?.dataset.folder === folder
    )
  const box = inFolder(groupId)?.getBoundingClientRect()
  const size = { width: box?.width ?? 0, height: box?.height ?? 0 }
  const result = splitGroupOf(folder, groupId, direction, size)
  if (result === 'split') {
    const layout = useTabsStore().layoutOf(folder)
    const fresh = layout.activeGroupId
    if (!sessionShownBy(layout, fresh)) {
      void nextTick(() => inFolder(fresh)?.focus({ preventScroll: true }))
    }
  }
  return result
}

/** A tab's menu, Split right or Split down: the tab is shown, then its group splits and the tab takes the new group. */
export function splitTabOf(
  folder: string,
  tabId: string,
  direction: SplitDirection
): 'split' | 'too-small' | 'nothing' {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]?.tabs[tabId]) return 'nothing'
  const group = Object.values(tabs.layoutOf(folder).groups).find((g) => g.tabOrder.includes(tabId))
  if (!group) return 'nothing'
  focusTabOf(folder, tabId)
  return splitGroupOnScreen(folder, group.id, direction)
}

/**
 * A tab's menu, Close others: every other tab of its group closes the way its own X closes it (a pane's own close,
 * a view's memory, the one rule after a close), and the tab is shown.
 */
export function closeOtherTabsOf(folder: string, tabId: string): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]?.tabs[tabId]) return
  const group = Object.values(tabs.layoutOf(folder).groups).find((g) => g.tabOrder.includes(tabId))
  if (!group) return
  focusTabOf(folder, tabId)
  for (const other of [...group.tabOrder]) if (other !== tabId) closeTabOf(folder, other)
}

/**
 * Put back the layout `layout` of `folder` (a tab drag that ended without a drop, AC-40), and the focused session with
 * it unless `follow` is false (the layout went away or was covered: the operator is elsewhere). Only a layout of the
 * same tabs comes back: one that lost or gained a tab meanwhile is left as it is.
 */
export function restoreLayoutOf(folder: string, layout: TabLayout, follow = true): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return
  const now = tabs.layoutOf(folder)
  const same = (a: TabLayout, b: TabLayout): boolean =>
    Object.keys(a.tabs).sort().join() === Object.keys(b.tabs).sort().join()
  if (!same(now, layout)) return
  tabs.update(folder, () => layout)
  if (follow) followLayout(folder)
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
