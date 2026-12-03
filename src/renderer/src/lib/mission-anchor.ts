import { watch } from 'vue'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useMissionsStore } from '../stores/missions'

/**
 * The Mission dropdown's anchor (tabs shell S-10, spec "Where the Topbar goes" → Mission pill, AC-36). With the
 * Topbar gone the dropdown hangs from the focused session's tab: its pill when the session is in a mission, the tab
 * itself when it is in none. So the anchor is there whenever a session (not a shell terminal) is the focused one,
 * also while a file or another view has the keyboard, and `view.missionProgress` opens the dropdown from it.
 * Installed once by `App.vue`. @returns the stop function.
 */
export function installMissionAnchor(): () => void {
  const sessions = useSessionsStore()
  const ui = useUiStore()
  // The pill draws only for a mission the store already knows: the store polls from the start, not from a pill.
  useMissionsStore().ensureStarted()
  return watch(
    () => {
      const s = sessions.selectedSession
      return !!s && !s.isShellTerminal
    },
    (present) => ui.setPopoverAnchor('missionProgress', present),
    { immediate: true }
  )
}
