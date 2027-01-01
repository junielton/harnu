import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useHelpersStore } from '../stores/helpers'
import { useBrowserStore } from '../stores/browser'
import { useFolderActions } from './useFolderActions'
import { useFolderMenuActions } from './useFolderMenuActions'
import { focusGroupOf } from '../lib/tab-sync'
import { openTodayNote } from '../lib/notes'
import type { StripMenuItemId } from '../lib/strip-menus'

/**
 * Runs a row of a strip menu (tabs shell S-10, design.md §6 "Tab strip menus") for the group it was opened from:
 * that group becomes the active one first, so what the row opens lands there even when another group was active.
 */
export function useStripMenus(): {
  run: (folder: string, groupId: string, id: StripMenuItemId, opts?: { shift?: boolean }) => void
} {
  const sessions = useSessionsStore()
  const ui = useUiStore()
  const helpers = useHelpersStore()
  const browser = useBrowserStore()
  const actions = useFolderActions()
  const menuActions = useFolderMenuActions()

  function run(
    folder: string,
    groupId: string,
    id: StripMenuItemId,
    opts: { shift?: boolean } = {}
  ): void {
    focusGroupOf(folder, groupId)
    const label = actions.folderLabel(folder)
    switch (id) {
      case 'new-session':
        // Today's New session dialog, unchanged (NG-1).
        ui.openNewSession(folder)
        return
      case 'terminal':
        actions.newTerminal(folder)
        return
      case 'browser':
        // A click adds a page to the browser used last and focuses its tab; Shift always opens a new browser.
        void browser.openFromNewMenu(folder, { shift: !!opts.shift }, () =>
          actions.newBrowser(folder)
        )
        return
      case 'file':
      case 'explorer':
        // File… is the Explorer with its search focused: the file picked opens as a tab (no system dialog).
        actions.browseFiles(folder)
        return
      case 'roadmap':
        ui.openRoadmap(folder, label)
        return
      case 'project-memory':
        menuActions.run.projectMemory(folder)
        return
      case 'pr-stack':
        ui.openPrStack(folder, label)
        return
      case 'review':
        ui.openReview(folder)
        return
      case 'walks':
        helpers.addWalksHelper(folder)
        return
      case 'open-in-editor':
        void actions.openInEditor(folder)
        return
      case 'github-pulls':
        void actions.openGithubPulls(folder)
        return
      case 'today-note':
        // The note of the folder on screen, which is this strip's folder.
        if (sessions.activeFolderPath === folder) void openTodayNote()
        return
    }
  }

  return { run }
}
