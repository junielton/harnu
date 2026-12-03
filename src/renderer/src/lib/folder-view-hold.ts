/**
 * Whether a folder's Folder View is what the operator sees in place of its tab groups (tabs shell S-5, D-3): the
 * folder is selected as a folder and its layout, once read, has no tab.
 */
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { hasTabs } from './tab-groups'

export function folderViewOnScreen(folder: string): boolean {
  if (useSessionsStore().selectedFolderPath !== folder) return false
  const tabs = useTabsStore()
  if (!tabs.layouts[folder]) return false
  return !hasTabs(tabs.layoutOf(folder))
}
