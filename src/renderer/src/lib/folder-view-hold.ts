/**
 * Whether a folder's Folder View is what the operator sees in place of its tab groups. Tabs shell S-5 (D-3): the
 * folder is selected as a folder and its layout, once read, has no tab. S-7: also while the folder's Folder View is
 * held, because an agent opened the first tab while the operator looked at it (an agent's tab never covers what the
 * operator looks at). The hold ends when the operator asks for the tabs (`tabs.releaseFolderView`).
 */
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { hasTabs } from './tab-groups'

export function folderViewOnScreen(folder: string): boolean {
  if (useSessionsStore().selectedFolderPath !== folder) return false
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return false
  return !hasTabs(tabs.layoutOf(folder)) || tabs.isFolderViewHeld(folder)
}
