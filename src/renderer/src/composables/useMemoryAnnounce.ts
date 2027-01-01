import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHelpersStore } from '../stores/helpers'
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { KEEP_TOAST, useUiStore } from '../stores/ui'
import { folderViewOnScreen } from '../lib/folder-view-hold'
import { folderOnScreen } from '../lib/tab-sync'
import { useFolderMenuActions } from './useFolderMenuActions'

/**
 * The first day of the project memory (memory first use S-2, design.md §6 "Memory pane → First day"): at the first
 * start that has a folder in the sidebar, one toast says there is a memory and stays until closed or until the memory
 * is opened. Main claims it once per installation, before it shows, so a later start, a second instance or a restart
 * after a crash shows none.
 */

/** The folders the memory may be opened on, best first: the selected one, then the pinned ones, then the rest. */
function candidates(): string[] {
  const sessions = useSessionsStore()
  const selected = folderOnScreen(sessions)
  const listed = sessions.sidebarTree.flatMap((row) => [row.primary, ...row.checkouts, ...row.idle])
  const pinned = listed.filter((folder) => folder.pinned)
  const paths = [...pinned, ...listed].map((folder) => folder.path)
  return [...new Set(selected ? [selected, ...paths] : paths)]
}

/** Whether a Memory tab is in front of a tab group the operator sees, however it got there. */
function memoryOnScreen(): boolean {
  if (useUiStore().activeView) return false
  const folder = folderOnScreen(useSessionsStore())
  if (!folder || folderViewOnScreen(folder)) return false
  const tabs = useTabsStore()
  const layout = tabs.layouts[folder]
  if (!layout) return false
  const maximized = tabs.maximizedGroupOf(folder)
  return Object.entries(layout.groups).some(
    ([id, group]) =>
      (!maximized || id === maximized) && layout.tabs[group.activeTabId ?? '']?.kind === 'memory'
  )
}

/** A yes from main. A call that fails, or cannot be made, is a no: nothing here is worth an error. */
async function yes(call: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await call()) === true
  } catch {
    return false
  }
}

/** Where "open the memory" leads with no folder named: the first candidate whose directory is still there. */
export async function memoryTargetFolder(): Promise<string | null> {
  for (const path of candidates()) {
    if (await yes(() => window.api.memoryFolderExists(path))) return path
  }
  return null
}

export function useMemoryAnnounce(): void {
  const ui = useUiStore()
  const actions = useFolderMenuActions()
  const { t } = useI18n()
  /** This start has asked main for the notice. */
  let asked = false
  /** The memory was opened in this start: the notice has nothing left to say. */
  let opened = false
  let toastId: string | null = null

  function memoryOpened(): void {
    opened = true
    if (toastId) ui.dismissToast(toastId)
  }

  // Every way in adds the pane through this one action: the menus, the palette, Needs you and a reopened tab.
  useHelpersStore().$onAction(({ name, after }) => {
    if (name === 'addMemoryHelper') after(memoryOpened)
  })
  // A tab restored from the last run, or clicked in its strip, adds nothing: seeing it counts too.
  watch(
    memoryOnScreen,
    (shown) => {
      if (shown) memoryOpened()
    },
    { immediate: true }
  )

  async function announce(): Promise<void> {
    // With no folder to open, the notice waits: a new installation, or directories that are gone.
    if (asked || !(await memoryTargetFolder())) return
    asked = true
    // A claim that fails shows nothing: the menu rows are there, and the next start asks again.
    if (!(await yes(() => window.api.memoryClaimAnnouncement())) || opened) return
    toastId = ui.pushToast({
      kind: 'info',
      title: t('memoryPane.announce.title'),
      description: t('memoryPane.announce.body'),
      timeoutMs: 0,
      // It stays until closed, so it steps aside for a full-screen view or a dialog.
      yieldsToScreens: true,
      // Not kept in Activity, where its button would do nothing.
      persist: false,
      action: {
        label: t('memoryPane.announce.open'),
        handler: async () => {
          const folder = await memoryTargetFolder()
          // Every directory went away since it showed: the button leads nowhere yet, so the notice keeps waiting.
          if (!folder) return KEEP_TOAST
          actions.run.projectMemory(folder)
          return undefined
        }
      }
    })
  }

  // One check at a time, so a change that arrives while one runs is not lost.
  let queue = Promise.resolve()
  watch(
    () => candidates().join('\n'),
    (folders) => {
      if (folders) queue = queue.then(announce)
    },
    { immediate: true }
  )
}
