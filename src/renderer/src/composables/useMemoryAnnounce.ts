import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { folderOnScreen } from '../lib/tab-sync'
import { useFolderMenuActions } from './useFolderMenuActions'

/**
 * The first day of the project memory (memory first use S-2, design.md §6 "Memory pane → First day"): at the first
 * start that has a folder in the sidebar, one toast says there is a memory and stays until closed. Main claims it
 * once per installation, before it shows, so a later start, a second instance or a restart after a crash shows none.
 */

/** Where "open the memory" leads with no folder named: the selected folder, else the first pinned one in the sidebar. */
export function memoryTargetFolder(): string | null {
  const sessions = useSessionsStore()
  const selected = folderOnScreen(sessions)
  if (selected) return selected
  const listed = sessions.sidebarTree.flatMap((row) => [row.primary, ...row.checkouts, ...row.idle])
  return (listed.find((folder) => folder.pinned) ?? listed[0])?.path ?? null
}

export function useMemoryAnnounce(): void {
  const sessions = useSessionsStore()
  const ui = useUiStore()
  const actions = useFolderMenuActions()
  const { t } = useI18n()
  let asked = false

  async function announce(): Promise<void> {
    // A claim that fails shows nothing: the menu rows are there, and the next start asks again.
    if (!(await window.api.memoryClaimAnnouncement().catch(() => false))) return
    ui.pushToast({
      kind: 'info',
      title: t('memoryPane.announce.title'),
      description: t('memoryPane.announce.body'),
      timeoutMs: 0,
      // Not kept in Activity, where its button would do nothing.
      persist: false,
      action: {
        label: t('memoryPane.announce.open'),
        handler: () => {
          const folder = memoryTargetFolder()
          if (folder) actions.run.projectMemory(folder)
        }
      }
    })
  }

  // A new installation has no folder yet: the toast waits for the first one.
  watch(
    () => sessions.sidebarTree.length > 0,
    (hasFolder) => {
      if (!hasFolder || asked) return
      asked = true
      void announce()
    },
    { immediate: true }
  )
}
