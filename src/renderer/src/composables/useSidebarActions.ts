import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useLayoutStore } from '../stores/layout'

/**
 * The sidebar header's actions, shared by its buttons (`Sidebar.vue`) and the
 * keyboard bindings in `App.vue` (T486 §3.3, AC-37): each binding runs the same
 * function its button runs.
 */

/** Drives the rescan icon's spin while a scan is in flight (design.md §7). */
const rescanning = ref(false)

/** Rescans still running. A second one can start before the first ends (second click, bound shortcut). */
let rescansInFlight = 0

export interface SidebarActions {
  rescanning: Ref<boolean>
  rescan: () => Promise<void>
  nextCollapseLevel: ComputedRef<0 | 1 | 2>
  toggleCollapseAll: () => void
  toggleJump: () => void
  toggleHiddenFolders: () => Promise<void>
  hiddenFoldersAvailable: () => boolean
}

export function useSidebarActions(): SidebarActions {
  const sessions = useSessionsStore()
  const ui = useUiStore()
  const layout = useLayoutStore()
  const { t } = useI18n()

  /**
   * Rescan folders (BUG-55 AC6) — the manual refresh, the escape hatch for any
   * watcher gap. A failure toasts its message.
   */
  async function rescan(): Promise<void> {
    // While folders stream in the header icon is the loading signal, not an action: a second scan
    // would only restart the one already running (S-2). Covers the button and the keyboard binding.
    if (sessions.foldersStreaming) return
    rescansInFlight += 1
    rescanning.value = true
    try {
      await sessions.rescan()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      ui.pushToast({ kind: 'danger', title: t('sidebar.menu.rescanFailed'), description: message })
    } finally {
      rescansInFlight -= 1
      rescanning.value = rescansInFlight > 0
    }
  }

  const nextCollapseLevel = computed(() => {
    if (sessions.collapseLevel === 2) return 1
    if (sessions.collapseLevel === 1 && !(sessions.sidebarFocusMode && sessions.sidebarFocus)) {
      return 0
    }
    return 2
  })

  function toggleCollapseAll(): void {
    sessions.setCollapseLevel(nextCollapseLevel.value)
  }

  /**
   * Open or close the jump palette (T288). The palette mounts inside the
   * sidebar, so opening it expands a collapsed sidebar first; closing it never
   * collapses the sidebar again (T486 §3.3).
   */
  function toggleJump(): void {
    if (ui.sidebarJumpPalette.open) {
      ui.closeSidebarJumpPalette()
      return
    }
    if (layout.sidebarCollapsed) layout.setSidebarCollapsed(false)
    ui.openSidebarJumpPalette()
  }

  /**
   * Whether the header's Hidden button is rendered — the popover anchors to it.
   * The header toolbar needs at least one folder, and the inline filter bar
   * replaces it while a filter is active (`Sidebar.vue`).
   */
  function hiddenFoldersAvailable(): boolean {
    return sessions.folders.length > 0 && !sessions.filterActive
  }

  /**
   * Open or close the Hidden popover, anchored under the header's Hidden button.
   * A collapsed sidebar is expanded first so the button has a rect to anchor to.
   */
  async function toggleHiddenFolders(): Promise<void> {
    if (ui.sidebarHiddenPopover.open) {
      ui.closeSidebarHiddenPopover()
      return
    }
    if (layout.sidebarCollapsed) {
      layout.setSidebarCollapsed(false)
      await nextTick()
    }
    const btn = document.querySelector('[data-sidebar-hidden-trigger]')
    if (!btn) return
    const rect = btn.getBoundingClientRect()
    ui.openSidebarHiddenPopover({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom
    })
  }

  return {
    rescanning,
    rescan,
    nextCollapseLevel,
    toggleCollapseAll,
    toggleJump,
    toggleHiddenFolders,
    hiddenFoldersAvailable
  }
}
