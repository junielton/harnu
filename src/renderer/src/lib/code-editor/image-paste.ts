import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

/**
 * Paste / drop an image into the editor (the VS Code idiom): an image on the clipboard, or
 * dropped on the editor, is handed to `attach`, which stores it and answers with the markdown
 * to insert at the caret. Nothing else changes: text pastes, and pastes in a read-only view,
 * go through CodeMirror untouched.
 */

/** One image taken off the clipboard or a drop. */
export interface PastedImage {
  mime: string
  bytes: Uint8Array
}

/** Stores the image and returns the text to insert, or `null` when it could not be stored. */
export type AttachImage = (image: PastedImage) => Promise<string | null>

/**
 * Pure: the image files of a clipboard / drop payload, or `[]` when the paste should stay a
 * normal text paste. A payload that ALSO carries text (a spreadsheet cell range comes with a
 * picture of itself) is a text paste: the text is what the user copied. Copying an image in a
 * browser carries HTML and the image but no plain text, so it still counts as an image.
 */
export function imageFilesOf(data: DataTransfer | null, isDrop = false): File[] {
  if (!data) return []
  const images = Array.from(data.files ?? []).filter((f) => f.type.startsWith('image/'))
  if (images.length === 0) return []
  if (!isDrop && data.getData('text/plain').trim().length > 0) return []
  return images
}

async function insertImages(
  view: EditorView,
  files: File[],
  attach: AttachImage,
  at: { from: number; to: number }
): Promise<void> {
  const docAtStart = view.state.doc
  const snippets: string[] = []
  for (const file of files) {
    const snippet = await attach({
      mime: file.type,
      bytes: new Uint8Array(await file.arrayBuffer())
    })
    if (snippet) snippets.push(snippet)
  }
  if (snippets.length === 0 || !view.dom.isConnected) return
  const text = snippets.join('\n')
  // The save takes a moment: if the document is unchanged the image goes exactly where the
  // paste happened, otherwise at the caret the user has moved to.
  const unchanged = view.state.doc === docAtStart
  const from = unchanged ? at.from : view.state.selection.main.from
  const to = unchanged ? at.to : view.state.selection.main.to
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    scrollIntoView: true,
    userEvent: 'input.paste'
  })
}

/**
 * The CodeMirror extension. `getAttach` is read on every event, so the host can enable or
 * disable image paste (a file that is not markdown) without rebuilding the editor.
 */
export function imagePasteExtension(getAttach: () => AttachImage | undefined): Extension {
  const handle =
    (isDrop: boolean) =>
    (event: ClipboardEvent | DragEvent, view: EditorView): boolean => {
      const attach = getAttach()
      if (!attach || view.state.readOnly) return false
      const data =
        'clipboardData' in event ? event.clipboardData : (event as DragEvent).dataTransfer
      const files = imageFilesOf(data, isDrop)
      if (files.length === 0) return false
      event.preventDefault()
      const sel = view.state.selection.main
      let at = { from: sel.from, to: sel.to }
      if (isDrop) {
        const pos = view.posAtCoords({
          x: (event as DragEvent).clientX,
          y: (event as DragEvent).clientY
        })
        if (pos !== null) at = { from: pos, to: pos }
      }
      void insertImages(view, files, attach, at)
      return true
    }
  return EditorView.domEventHandlers({
    paste: handle(false) as (e: ClipboardEvent, v: EditorView) => boolean,
    drop: handle(true) as (e: DragEvent, v: EditorView) => boolean
  })
}
