/**
 * The folder's views as tabs (tabs shell S-8): where the ui store's `openRoadmap` / `openPrStack` / `openReview` (and
 * their strip-menu, folder-menu, link and notification doors) put the tab, and how a view tab closes. The pure mapping lives in
 * `view-tab-layout.ts`; this module only drives the stores.
 */
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { useUiStore, type FolderViewTabKind } from '../stores/ui'
import { useViewMemoryStore } from '../stores/view-memory'
import { closeTab } from './tab-layout'
import { ensurePanes } from './pane-tab-sync'
import { folderOnScreen } from './tab-sync'
import { openViewTab, viewTabInput, viewTabOf, type ViewTabParams } from './view-tab-layout'

export * from './view-tab-layout'

/**
 * Open the view `kind` as a focused tab of `hostFolder`'s active group, or focus the one that folder has and give it
 * `params` (one per folder). The folder comes on screen, and a Folder View an agent's tab held gives way: the
 * operator asked for this tab.
 */
export async function openViewTabOf(
  kind: FolderViewTabKind,
  hostFolder: string,
  params: Record<string, unknown>
): Promise<void> {
  const tabs = useTabsStore()
  const sessions = useSessionsStore()
  tabs.releaseFolderView(hostFolder)
  if (folderOnScreen(sessions) !== hostFolder)
    sessions.selectFolder(hostFolder, { followFocus: false })
  if (!(await ensurePanes(hostFolder))) return
  const input = viewTabInput(kind, params as unknown as ViewTabParams[typeof kind])
  // A Review re-pointed at another card, PR or folder ends the one before it: its companion read that diff.
  const before = viewTabOf(tabs.layoutOf(hostFolder), kind)
  const repointed = !!before && JSON.stringify(before.payload) !== JSON.stringify(input.payload)
  tabs.update(hostFolder, (l) => openViewTab(l, input))
  if (kind === 'review' && repointed) useUiStore().reviewClosed(hostFolder)
  // The board needs the room: in a split folder its group fills the main area, as `pane.toggleMaximize` would, and
  // the same toggle brings the split back. A single group already fills it.
  if (kind === 'roadmap') {
    const layout = tabs.layoutOf(hostFolder)
    const board = viewTabOf(layout, 'roadmap')
    const group = board && Object.values(layout.groups).find((g) => g.tabOrder.includes(board.id))
    if (group && Object.keys(layout.groups).length > 1) tabs.maximize(hostFolder, group.id)
  }
}

/** Close the tab of view `kind` in `hostFolder`'s layout. A Review that closes ends its folder's companion. */
export function closeViewTabOf(kind: FolderViewTabKind, hostFolder: string): void {
  const tabs = useTabsStore()
  const layout = tabs.layouts[hostFolder]
  const tab = layout ? viewTabOf(layout, kind) : undefined
  if (!tab) return
  tabs.update(hostFolder, (l) => closeTab(l, tab.id))
  // What the view showed goes with its tab (AC-30).
  useViewMemoryStore().forget(hostFolder, kind)
  if (kind === 'review') useUiStore().reviewClosed(hostFolder)
}

let installedFor: object | null = null

/** Point the ui store's view openers at the tabs, once per ui store (a fresh Pinia replaces the wiring). */
export function installViewTabs(): void {
  const ui = useUiStore()
  if (installedFor === ui) return
  installedFor = ui
  ui.registerViewTabs({
    open: (kind, hostFolder, params) => void openViewTabOf(kind, hostFolder, params),
    close: (kind, hostFolder) => closeViewTabOf(kind, hostFolder)
  })
}
