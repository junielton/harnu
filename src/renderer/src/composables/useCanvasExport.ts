/**
 * The pane's ways out (design.md §6 "Diagram pane → Export menu"): the board as the pane shows
 * it, unsaved edits and a name being typed included, drawn off screen and copied or saved. It
 * never writes the board file and never marks it dirty.
 */
import { ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { CanvasDocument } from '../../../main/canvas-core'
import type { CanvasExportChoice } from '../components/CanvasExportMenu.vue'
import { drawBoardPicture } from '../lib/canvas-picture'
import { useUiStore } from '../stores/ui'

/** What the toast says of each way out. */
const EXPORT_SAID: Record<CanvasExportChoice, { done: string; failed: string }> = {
  copy: { done: 'diagramPane.export.copied', failed: 'diagramPane.export.copyFailed' },
  png: { done: 'diagramPane.export.saved', failed: 'diagramPane.export.saveFailed' },
  svg: { done: 'diagramPane.export.svgSaved', failed: 'diagramPane.export.svgSaveFailed' }
}

export function useCanvasExport(options: {
  /** End an open field first, keeping what it holds. */
  endVisit: () => void
  /** The board as it stands, or `null` while there is none. */
  draft: () => CanvasDocument | null
  filePath: () => string
  dirname: (path: string) => string
  basename: (path: string) => string
}): { exporting: Ref<boolean>; exportBoard: (choice: CanvasExportChoice) => Promise<void> } {
  const { t } = useI18n()
  const ui = useUiStore()
  const exporting = ref(false)

  async function exportBoard(choice: CanvasExportChoice): Promise<void> {
    options.endVisit()
    if (exporting.value) return
    const doc = options.draft()
    if (!doc) return
    exporting.value = true
    const path = options.filePath()
    const said = EXPORT_SAID[choice]
    try {
      const picture = await drawBoardPicture({
        doc,
        dir: options.dirname(path),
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
          description: options.basename(res.saved),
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
