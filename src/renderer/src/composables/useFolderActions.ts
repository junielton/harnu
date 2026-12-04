import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useHelpersStore } from '../stores/helpers'
import { useBrowserStore } from '../stores/browser'

/**
 * The per-folder actions behind the strip menus (`+` and the dots, tabs shell S-10), the folder menu and their
 * keyboard shortcuts (`App.vue`'s `useShortcuts`, T1). Every action targets the folder it is given, else
 * `sessions.activeFolderPath` — the selected session's folder, or the selected folder itself (T212) — and is a
 * no-op when there is none.
 */
export interface FolderActions {
  folderLabel: (path: string) => string
  toggleRoadmap: () => void
  togglePrStack: () => void
  openInFileManager: (folder?: string) => void
  openInEditor: (folder?: string) => Promise<void>
  openGithubPulls: (folder?: string) => Promise<void>
  browseFiles: (folder?: string) => void
  newTerminal: (folder?: string) => void
  /** T564 U1: open an operator browser as a tab of the folder's active group. */
  newBrowser: (folder?: string) => Promise<void>
}

export function useFolderActions(): FolderActions {
  const sessions = useSessionsStore()
  const ui = useUiStore()
  const helpers = useHelpersStore()
  const { t } = useI18n()

  /**
   * The label the per-repo takeovers carry in their header — the folder's alias
   * when the operator set one, else its basename. Same resolution `FolderMenu`
   * uses, so every entry point titles the view identically.
   */
  function folderLabel(path: string): string {
    const f = sessions.findFolderByPath(path)
    return f?.alias || path.replace(/\/+$/, '').split('/').pop() || path
  }

  /**
   * "Roadmap board" / "PR Stack" for the `view.roadmap` / `view.prStack` keys, scoped to the active folder. The
   * folder views are tabs (tabs shell S-8): these open or focus the tab, never close it.
   */
  function toggleRoadmap(): void {
    const wt = sessions.activeFolderPath
    if (!wt) return
    ui.toggleRoadmap(wt, folderLabel(wt))
  }

  function togglePrStack(): void {
    const wt = sessions.activeFolderPath
    if (!wt) return
    ui.togglePrStack(wt, folderLabel(wt))
  }

  /**
   * "Open folder" → reveal the folder in the OS file manager via the
   * main process (`shell.openPath`). `openPath` resolves with an error string on
   * failure (never throws).
   */
  function openInFileManager(folder?: string): void {
    const wt = folder ?? sessions.activeFolderPath
    if (!wt) return
    void window.api.openPath(wt)
  }

  /**
   * "Open in {editor}" → launch the editor configured in Settings (T581; VS Code
   * by default) on the active folder. Main resolves the command from
   * `settings.json` and either spawns a GUI editor detached or, for a terminal
   * editor, hands back `{ cmd, args }` for a shell pane to run — in the session's
   * split stack, or as a folder terminal when only a folder is selected (the same
   * split `newTerminal` makes). The IPC never rejects; every failure becomes a
   * toast instead of a silent no-op.
   */
  async function openInEditor(folder?: string): Promise<void> {
    const wt = folder ?? sessions.activeFolderPath
    if (!wt) return
    const res = await window.api.openInEditor(wt)
    if (!res.ok) {
      const editor = res.editorId === 'custom' || !res.name ? t('editorLaunch.generic') : res.name
      let description = res.error
      if (res.code === 'not-found') {
        description =
          res.editorId === 'vscode'
            ? t('editorLaunch.vscodeHint')
            : t('editorLaunch.notFound', { command: res.command ?? editor })
      } else if (res.code === 'bad-command') {
        description = t('editorLaunch.badCommand')
      }
      ui.pushToast({
        kind: 'danger',
        title: t('editorLaunch.failed', { editor }),
        description
      })
      return
    }
    if (res.mode !== 'terminal') return
    const command = { cmd: res.cmd, args: res.args }
    if (!sessions.selectedSession) {
      sessions.createFolderTerminal(wt, command)
      return
    }
    helpers.addShellHelper(wt, wt, { command })
  }

  /**
   * "Pull requests on GitHub" → the folder's `origin` as its github.com
   * `/pulls` page, resolved in main. A no-op when the folder has no GitHub
   * origin — the folder menu shows its row disabled in that case, the shortcut just
   * does nothing.
   */
  async function openGithubPulls(folder?: string): Promise<void> {
    const wt = folder ?? sessions.activeFolderPath
    if (!wt) return
    const url = await window.api.githubPullsUrl(wt)
    if (url) void window.api.shellOpenExternal(url)
  }

  /**
   * "Explorer" / "File…" → open the in-app project file tree as a tab of the
   * folder's active group, confined to that folder's root, with its search field
   * focused. Dedup by root means a repeat focuses the existing tab.
   */
  function browseFiles(folder?: string): void {
    const wt = folder ?? sessions.activeFolderPath
    if (!wt) return
    helpers.addExplorerHelper(wt, wt)
  }

  /**
   * "Terminal" → a fresh shell tab in the folder's active group, cwd = the
   * folder. With a folder selected and no session (T212), `createFolderTerminal`
   * — the folder-level equivalent — runs instead.
   */
  function newTerminal(folder?: string): void {
    const wt = folder ?? sessions.activeFolderPath
    if (!wt) return
    if (!sessions.selectedSession) {
      sessions.createFolderTerminal(wt)
      return
    }
    helpers.addShellHelper(wt, wt)
  }

  /**
   * "Browser" (T564 U1, spec §2.2): ask main for an operator-class guest view, then show it as a tab of the
   * folder's active group and put the cursor in its address bar. An operator pane starts at `about:blank`.
   */
  async function newBrowser(folder?: string): Promise<void> {
    const wt = folder ?? sessions.activeFolderPath
    if (!wt) return
    const res = await window.api.browserOpen({ folder: wt })
    if (!res.ok) {
      ui.pushToast({ kind: 'danger', title: t('browserPane.openFailed'), description: res.error })
      return
    }
    helpers.addBrowserHelper(wt, {
      paneId: res.paneId,
      name: '',
      url: 'about:blank',
      openedBy: 'operator',
      partition: 'operator',
      ownerSessionId: null
    })
    // The pane mounts on the next tick; its address field takes the focus request when it does.
    useBrowserStore().requestFocusAddress(res.paneId)
  }

  return {
    folderLabel,
    toggleRoadmap,
    togglePrStack,
    openInFileManager,
    openInEditor,
    openGithubPulls,
    browseFiles,
    newTerminal,
    newBrowser
  }
}
