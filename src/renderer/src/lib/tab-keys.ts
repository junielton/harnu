/**
 * What the tab keys do (tabs shell S-11, spec "Keyboard", `composables/useTabShortcuts.ts` binds them). Each acts on
 * the active group of `folder`, the folder on screen.
 */
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { useBrowserStore } from '../stores/browser'
import { i18n } from '../i18n'
import type { TabLayout } from './tab-layout'
import { closeTabOf, focusFrontOf, focusTabOf, splitGroupOnScreen } from './tab-sync'
import { reopenClosedTab } from './tab-reopen'

/** The tab `dir` steps from the active tab of the active group, wrapping; `null` when it has no other tab. */
export function stepTab(layout: TabLayout, dir: 1 | -1): string | null {
  const g = layout.groups[layout.activeGroupId]
  if (!g || g.tabOrder.length < 2) return null
  const at = g.activeTabId ? g.tabOrder.indexOf(g.activeTabId) : -1
  const n = g.tabOrder.length
  return g.tabOrder[(((at + dir) % n) + n) % n] ?? null
}

/** Next or previous tab: it is shown and takes the keyboard, wherever the keyboard was. */
export function stepTabOf(folder: string, dir: 1 | -1): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return
  const id = stepTab(tabs.layoutOf(folder), dir)
  if (!id) return
  // Read now: the page a forwarded key came from is known only while that key is being handled.
  const fromPage = useBrowserStore().forwardingFrom()
  focusTabOf(folder, id, { followFocus: true })
  void focusFrontOf(folder, fromPage)
}

/** Close the active tab of the active group (`Cmd+Shift+W`), the way its X closes it. */
export function closeActiveTabOf(folder: string): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return
  const l = tabs.layoutOf(folder)
  const id = l.groups[l.activeGroupId]?.activeTabId
  if (id) closeTabOf(folder, id)
}

/** Reopen the last closed tab of the folder; it takes the keyboard. */
export async function reopenTabOf(folder: string): Promise<void> {
  // Read before any wait: the page a forwarded key came from is known only while that key is being handled.
  const fromPage = useBrowserStore().forwardingFrom()
  if ((await reopenClosedTab(folder)) !== 'nothing') await focusFrontOf(folder, fromPage)
}

/** Split the active group (the unbound split keys), saying so when there is no room. */
export function splitActiveGroupOf(folder: string, direction: 'row' | 'column'): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return
  const result = splitGroupOnScreen(folder, tabs.layoutOf(folder).activeGroupId, direction)
  if (result === 'too-small') {
    useUiStore().pushToast({
      kind: 'info',
      title: i18n.global.t('tabs.splitTooSmall'),
      description: i18n.global.t('tabs.splitTooSmallBody')
    })
  }
}

/** Open the `+` menu of the active group's strip (the unbound new-tab-menu key). */
export function openNewTabMenuOf(folder: string): void {
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return
  const groupId = tabs.layoutOf(folder).activeGroupId
  const group = [
    ...document.querySelectorAll<HTMLElement>('[data-tab-layout] [data-group-id]')
  ].find(
    (g) =>
      g.dataset.groupId === groupId &&
      g.closest<HTMLElement>('[data-tab-layout]')?.dataset.folder === folder
  )
  group?.querySelector<HTMLElement>('[data-strip-menu-trigger="new"]')?.click()
}
