/**
 * The canvas pane's ways out (canvas export). The window draws the picture; the main
 * process puts it on the clipboard, or writes it to the path its own save dialog returned. The
 * renderer never names a path to write.
 */

import { BrowserWindow, ClipboardItem, clipboard, dialog, ipcMain } from 'electron'
import {
  decodePng,
  EXPORT_DECODERS,
  exportStem,
  writeExport,
  type ExportFormat
} from './canvas-export-target'

export type CanvasExportCopyResult = { ok: true } | { ok: false; error: string }
/** `saved` is the file written, or `null` when the operator cancelled. */
export type CanvasExportSaveResult =
  { ok: true; saved: string | null } | { ok: false; error: string }

const NOT_A_PNG = 'the picture is not a PNG'
const NOT_DRAWN: Record<ExportFormat, string> = {
  png: NOT_A_PNG,
  svg: 'the picture is not an SVG'
}
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export function registerCanvasExportHandlers(): void {
  ipcMain.handle(
    'canvas:exportCopy',
    async (_event, data: unknown): Promise<CanvasExportCopyResult> => {
      const png = decodePng(data)
      if (!png) return { ok: false, error: NOT_A_PNG }
      try {
        const blob = new Blob([new Uint8Array(png)], { type: 'image/png' })
        await clipboard.write([new ClipboardItem({ 'image/png': blob })])
        return { ok: true }
      } catch (err) {
        return { ok: false, error: message(err) }
      }
    }
  )

  ipcMain.handle(
    'canvas:exportSave',
    async (
      event,
      boardPath: unknown,
      data: unknown,
      format: unknown
    ): Promise<CanvasExportSaveResult> => {
      const ext: ExportFormat = format === 'svg' ? 'svg' : 'png'
      const bytes = EXPORT_DECODERS[ext](data)
      if (!bytes || typeof boardPath !== 'string') return { ok: false, error: NOT_DRAWN[ext] }
      try {
        const options = {
          defaultPath: `${exportStem(boardPath)}.${ext}`,
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
        }
        const window = BrowserWindow.fromWebContents(event.sender)
        const picked = window
          ? await dialog.showSaveDialog(window, options)
          : await dialog.showSaveDialog(options)
        if (picked.canceled || !picked.filePath) return { ok: true, saved: null }
        await writeExport(picked.filePath, bytes)
        return { ok: true, saved: picked.filePath }
      } catch (err) {
        return { ok: false, error: message(err) }
      }
    }
  )
}
