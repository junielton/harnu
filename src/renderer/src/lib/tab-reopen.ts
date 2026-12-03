/**
 * Reopen a closed tab (tabs shell S-11, spec "Keyboard": `Cmd+Shift+T`, the last 30 per folder, until Harnu quits).
 *
 * Every tab that goes away is kept here, whatever closed it, through the one rule the tabs store has for that
 * (`tabs.onTabsGone`); a layout put back after a restart is not a close. The list lives in memory only.
 *
 * Reopen takes the last one and brings it back where it was: its group and its place in it, or the active group when
 * that group is gone. It never starts anything twice: a tab whose target is open again is focused instead, and a
 * session is only shown again (a session that no longer exists is skipped). A shell does not come back from the dead:
 * a closed terminal reopens as a new shell, and the operator is told.
 */
import { nextTick } from 'vue'
import { useTabsStore } from '../stores/tabs'
import { useSessionsStore } from '../stores/sessions'
import { useHelpersStore } from '../stores/helpers'
import { useUiStore } from '../stores/ui'
import { i18n } from '../i18n'
import { findTabByTarget, moveTab, type Tab, type TabKind, type TabLayout } from './tab-layout'
import { paneOfTab } from './pane-tabs'
import { focusGroupOf, focusTabOf } from './tab-sync'

export const REOPEN_LIMIT = 30

export interface ClosedTab {
  tab: Tab
  /** The group it was in, and its place there. */
  groupId: string
  index: number
}

/** How a tab comes back; the real ones by default, fakes in tests. Each opener adds the tab to the active group. */
export interface ReopenDeps {
  sessionExists: (sessionId: string) => boolean
  openSession: (folder: string, sessionId: string) => void | Promise<void>
  openPane: (folder: string, tab: Tab) => void | Promise<void>
  openShell: (folder: string, tab: Tab) => void | Promise<void>
  openBrowser: (folder: string, url: string) => void | Promise<void>
  openView: (folder: string, kind: TabKind) => void | Promise<void>
  newShellNotice: () => void
}

const closed = new Map<string, ClosedTab[]>()

/** The tabs of `folder` that can be reopened, oldest first. */
export function closedTabsOf(folder: string): readonly ClosedTab[] {
  return closed.get(folder) ?? []
}

/** Forget every closed tab (tests; a quit forgets them anyway). */
export function forgetClosedTabs(): void {
  closed.clear()
}

function remember(folder: string, before: TabLayout, _after: TabLayout, removed: string[]): void {
  const list = closed.get(folder) ?? []
  for (const id of removed) {
    const tab = before.tabs[id]
    const group = Object.values(before.groups).find((g) => g.tabOrder.includes(id))
    if (!tab || !group) continue
    list.push({
      tab: JSON.parse(JSON.stringify(tab)) as Tab,
      groupId: group.id,
      index: group.tabOrder.indexOf(id)
    })
  }
  if (list.length > REOPEN_LIMIT) list.splice(0, list.length - REOPEN_LIMIT)
  closed.set(folder, list)
}

const watching = new WeakSet<object>()

/** Keep every tab the tabs store reports gone. Once per store. */
export function watchClosedTabs(): void {
  const tabs = useTabsStore()
  if (watching.has(tabs)) return
  watching.add(tabs)
  tabs.onTabsGone(remember)
}

const VIEW_KINDS: readonly TabKind[] = ['roadmap', 'pr-stack', 'review']

function folderLabel(folder: string): string {
  const f = useSessionsStore().findFolderByPath(folder)
  return f?.alias || folder.replace(/\/+$/, '').split('/').pop() || folder
}

/** The real openers. */
export function defaultReopenDeps(): ReopenDeps {
  const sessions = useSessionsStore()
  const helpers = useHelpersStore()
  const ui = useUiStore()
  return {
    sessionExists: (id) => sessions.findSessionById(id) !== null,
    openSession: (_folder, id) => sessions.select(id),
    openPane: (folder, tab) => {
      const pane = paneOfTab(tab, folder) as (Record<string, unknown> & { cwd: string }) | null
      if (!pane) return
      const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
      switch (tab.kind) {
        case 'file':
          if (str(pane.filePath))
            helpers.addMarkdownHelper(folder, pane.filePath as string, pane.cwd)
          return
        case 'canvas':
          if (str(pane.filePath)) helpers.addCanvasHelper(folder, pane.filePath as string, pane.cwd)
          return
        case 'memory':
          helpers.addMemoryHelper(folder, str(pane.folder) ?? folder)
          return
        case 'explorer':
          helpers.addExplorerHelper(folder, str(pane.root) ?? folder)
          return
        case 'walks':
          helpers.addWalksHelper(folder)
          return
        case 'walk': {
          const payload = tab.payload ?? {}
          const walkId = str(payload.walkId)
          const runId = str(payload.runId)
          if (walkId && runId) helpers.addWalkHelper(folder, walkId, runId)
          return
        }
      }
    },
    openShell: (folder, tab) => {
      const payload = tab.payload ?? {}
      const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : folder
      const command = payload.command as { cmd: string; args: string[] } | undefined
      helpers.addShellHelper(folder, cwd, command ? { command } : undefined)
    },
    openBrowser: async (folder, url) => {
      const res = await window.api.browserOpen({ folder, url })
      if (!res?.ok) return
      helpers.addBrowserHelper(folder, {
        paneId: res.paneId,
        name: '',
        url,
        openedBy: 'operator',
        partition: 'operator',
        ownerSessionId: null
      })
    },
    openView: (folder, kind) => {
      if (kind === 'roadmap') ui.openRoadmap(folder, folderLabel(folder))
      else if (kind === 'pr-stack') ui.openPrStack(folder, folderLabel(folder))
      else if (kind === 'review') ui.openReview(folder)
    },
    newShellNotice: () =>
      ui.pushToast({
        kind: 'info',
        title: i18n.global.t('tabs.reopenNewShell'),
        description: i18n.global.t('tabs.reopenNewShellBody')
      })
  }
}

/** Wait for the tab an opener added (some open on a later tick); `null` when none came. */
async function newTab(folder: string, before: Set<string>): Promise<string | null> {
  for (let i = 0; i < 60; i++) {
    const ids = Object.keys(useTabsStore().layoutOf(folder).tabs).filter((id) => !before.has(id))
    if (ids.length > 0) return ids[0]!
    await (i < 10 ? nextTick() : new Promise((r) => setTimeout(r, 16)))
  }
  return null
}

/** Bring the last closed tab of `folder` back. */
export async function reopenClosedTab(
  folder: string,
  deps: ReopenDeps = defaultReopenDeps()
): Promise<'reopened' | 'new-shell' | 'nothing'> {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return 'nothing'
  const list = closed.get(folder) ?? []
  while (list.length > 0) {
    const { tab, groupId, index } = list.pop()!
    const layout = tabs.layoutOf(folder)
    const open = findTabByTarget(layout, tab)
    if (open) {
      focusTabOf(folder, open.id)
      return 'reopened'
    }
    if (tab.kind === 'review-companion') continue
    if (tab.kind === 'session' && (!tab.target || !deps.sessionExists(tab.target))) continue
    if (tab.kind === 'browser' && typeof tab.payload?.url !== 'string') continue
    if (layout.groups[groupId]) focusGroupOf(folder, groupId)
    const before = new Set(Object.keys(tabs.layoutOf(folder).tabs))
    if (tab.kind === 'session') await deps.openSession(folder, tab.target!)
    else if (tab.kind === 'terminal') await deps.openShell(folder, tab)
    else if (tab.kind === 'browser') await deps.openBrowser(folder, tab.payload!.url as string)
    else if (VIEW_KINDS.includes(tab.kind)) await deps.openView(folder, tab.kind)
    else await deps.openPane(folder, tab)
    const id = await newTab(folder, before)
    // Its old place, when the group it was in is still there and the tab landed in it.
    if (id && tabs.layoutOf(folder).groups[groupId]?.tabOrder.includes(id)) {
      tabs.update(folder, (l) => moveTab(l, id, groupId, index))
    }
    if (tab.kind === 'terminal') {
      deps.newShellNotice()
      return 'new-shell'
    }
    return 'reopened'
  }
  return 'nothing'
}
