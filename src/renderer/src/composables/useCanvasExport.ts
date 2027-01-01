import { ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { CanvasExportChoice } from '../components/CanvasExportMenu.vue'
import { drawBoardPicture } from '../lib/canvas-picture'
import { useUiStore } from '../stores/ui'
import type { CanvasDocument } from '../../../main/canvas-core'

/** The two ways a board leaves the pane (design.md §6, "Diagram pane → Export menu"). */
export interface CanvasExportOptions {
  /** End a field that is open, so what it holds is in the picture. */
  commitRename: () => void
  /** The board the pane shows, as it is on disk; nothing while none is ready. */
  board: () => CanvasDocument | null
  /** The board as the pane shows it, unsaved edits and the live stacking included. */
  draft: (base: CanvasDocument) => CanvasDocument
  filePath: () => string
  boardDir: () => string
  /** The name of a saved file, for the toast. */
  fileName: (path: string) => string
}

/** What the toast says of each way out. */
const EXPORT_SAID: Record<CanvasExportChoice, { done: string; failed: string }> = {
  copy: { done: 'diagramPane.export.copied', failed: 'diagramPane.export.copyFailed' },
  png: { done: 'diagramPane.export.saved', failed: 'diagramPane.export.saveFailed' },
  svg: { done: 'diagramPane.export.svgSaved', failed: 'diagramPane.export.svgSaveFailed' }
}

export function useCanvasExport(options: CanvasExportOptions): {
  exporting: Ref<boolean>
  exportBoard: (choice: CanvasExportChoice) => Promise<void>
} {
  const { t } = useI18n()
  const ui = useUiStore()
  const exporting = ref(false)

  /**
   * The board as the pane shows it, unsaved edits and a name being typed included, drawn off
   * screen and copied or saved. It never writes the board file and never marks it dirty.
   */
  async function exportBoard(choice: CanvasExportChoice): Promise<void> {
    options.commitRename()
    const base = options.board()
    if (!base || exporting.value) return
    exporting.value = true
    const path = options.filePath()
    const said = EXPORT_SAID[choice]
    try {
      const picture = await drawBoardPicture({
        doc: options.draft(base),
        dir: options.boardDir(),
        size: 'export',
        ...(choice === 'svg' ? { format: 'svg' as const } : {})
      })
      if (!picture.ok) throw new Error(picture.error)
      if (choice === 'copy') {
        const res = await window.api.canvasExportCopy(picture.data)
        if (!res.ok) throw new Error(res.error)
        ui.pushToast({ kind: 'success', title: t(said.done), timeoutMs: 2500 })
      } else {
        const res = await window.api.canvasExportSave(path, picture.data, choice)
        if (!res.ok) throw new Error(res.error)
        // A cancelled dialog says nothing.
        if (res.saved === null) return
        ui.pushToast({
          kind: 'success',
          title: t(said.done),
          description: options.fileName(res.saved),
          timeoutMs: 2500
        })
      }
    } catch (err) {
      ui.pushToast({
        kind: 'danger',
        title: t(said.failed),
        description: err instanceof Error ? err.message : String(err)
      })
    } finally {
      exporting.value = false
    }
  }

  return { exporting, exportBoard }
}
