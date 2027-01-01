import type { Ref, ShallowRef } from 'vue'
import type { Graph } from '@antv/x6'
import type { ResolvedImages, X6CellSpec } from '../components/canvas/canvas-cells'
import { imageNodeSize, operatorImageNode } from '../components/canvas/canvas-edit'
import type { CanvasNode } from '../../../main/canvas-core'
import type { CanvasSelection } from './useCanvasSelection'

/**
 * Pasted and dropped images on the canvas pane (T218 U6, spec §4.6).
 *
 * The handlers are bound on the pane's body in its template, so this adds no listeners.
 */
export interface CanvasImagesOptions {
  graph: ShallowRef<Graph | null>
  bodyEl: Ref<HTMLElement | null>
  /** Is a board loaded? */
  ready: () => boolean
  filePath: Ref<string>
  /** The folder the board's relative `assets/` paths start from. */
  boardDir: () => string
  /** `props.src` → `data:` URL, shared with the load and the redraws. */
  images: Ref<ResolvedImages>
  takenIds: () => Set<string>
  toCell: (node: CanvasNode) => X6CellSpec
  selectOnly: CanvasSelection['selectOnly']
  /** Main refused the bytes. */
  onFailed: () => void
}

export interface CanvasImages {
  onPaste: (ev: ClipboardEvent) => void
  onDragOver: (ev: DragEvent) => void
  onDrop: (ev: DragEvent) => void
}

/** How far each extra image in one paste is offset, so a multi-image paste is
 *  a visible stack rather than one node hiding the others. */
const IMAGE_PASTE_STAGGER = 24

/**
 * The image's intrinsic pixel size, or `[0, 0]` when it cannot be decoded —
 * `imageNodeSize` reads that as "unknown" and falls back to the default node
 * footprint. `createImageBitmap` is absent in jsdom and can reject on a corrupt
 * payload; neither is a reason to refuse an image main already accepted.
 */
async function naturalSize(file: File): Promise<[number, number]> {
  if (typeof createImageBitmap !== 'function') return [0, 0]
  try {
    const bitmap = await createImageBitmap(file)
    const size: [number, number] = [bitmap.width, bitmap.height]
    bitmap.close?.()
    return size
  } catch {
    return [0, 0]
  }
}

/** Image files out of a clipboard or drop payload, in the order they arrived.
 *  The MIME prefix is a cheap pre-filter only — main is the authority on what
 *  is an image, and refuses anything else with a code. */
function imageFilesFrom(data: DataTransfer | null): File[] {
  if (!data) return []
  return Array.from(data.files ?? []).filter((f) => f.type.startsWith('image/'))
}

export function useCanvasImages(options: CanvasImagesOptions): CanvasImages {
  const { graph, bodyEl, filePath, images } = options

  /**
   * **The bytes never enter the canvas file.** The clipboard payload is handed to
   * main, which externalises it into the canvas's `assets/` sibling directory
   * through the SAME server-side pipeline `draw_canvas` uses, and hands back the
   * RELATIVE `assets/<file>` the node stores. U3 could reasonably have inlined a
   * `data:` URI here — U6 is the unit that says why it must not: a 1,486-byte
   * paste became a 2,006-byte data URI and grew the spike's canvas by ~4.5 KB,
   * and §7.2 rewrites the whole file on every Save.
   *
   * **This is §7.1's one exception to "nothing touches the file until Save":**
   * the asset bytes are written immediately, because they exist only in a
   * clipboard event. The NODE that points at them is ordinary unsaved working
   * state, so an operator who never saves leaves an orphan in a gitignored
   * directory — the accepted cost, and why §4.6 does not garbage-collect.
   *
   * The pane sends BYTES, never a path: supplying bytes it already holds cannot
   * be a way to read a file it could not already read, so it stays strictly
   * inside main's source jail rather than asking to be let through it.
   */
  async function attachImageFiles(
    files: readonly File[],
    at: { x: number; y: number }
  ): Promise<void> {
    const g = graph.value
    if (!g || !options.ready() || files.length === 0) return
    const inputs = await Promise.all(
      files.map(async (file) => ({
        kind: 'bytes' as const,
        mime: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
        name: file.name || undefined
      }))
    )
    const res = await window.api.canvasAttachAssets(filePath.value, inputs)
    if (!res.ok) {
      options.onFailed()
      return
    }

    // Resolve the freshly written assets through the SAME confined reader a load
    // uses, so a pasted image and a reloaded one render off one code path.
    const resolved = { ...images.value }
    await Promise.all(
      res.srcs.map(async (src) => {
        try {
          const read = await window.api.markdownRead(src, options.boardDir())
          if (read.ok && read.kind === 'image') resolved[src] = read.content
        } catch {
          /* a node whose bytes cannot be read draws as a labelled placeholder */
        }
      })
    )
    images.value = resolved

    const taken = options.takenIds()
    const created: string[] = []
    for (let i = 0; i < res.srcs.length; i++) {
      const src = res.srcs[i]
      const [naturalW, naturalH] = await naturalSize(files[i])
      const size = imageNodeSize(naturalW, naturalH)
      const node = operatorImageNode(
        src,
        { x: at.x + i * IMAGE_PASTE_STAGGER, y: at.y + i * IMAGE_PASTE_STAGGER },
        size,
        taken,
        files[i].name || ''
      )
      taken.add(node.id)
      g.addNode(options.toCell(node))
      created.push(node.id)
    }
    options.selectOnly(g, created)
  }

  /** Where a pasted image lands: the centre of what the operator is looking at,
   *  in world coordinates, so it appears in view at any pan or zoom. */
  function viewportCentre(): { x: number; y: number } {
    const g = graph.value
    const box = bodyEl.value
    if (!g || !box) return { x: 0, y: 0 }
    const rect = box.getBoundingClientRect()
    const p = g.clientToLocal(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return { x: p.x - 80, y: p.y - 60 }
  }

  function onPaste(ev: ClipboardEvent): void {
    const files = imageFilesFrom(ev.clipboardData)
    if (files.length === 0) return
    ev.preventDefault()
    void attachImageFiles(files, viewportCentre())
  }

  /** `dragover` must be prevented or the browser never fires `drop` — and
   *  without the guard Electron would NAVIGATE the window to the dropped file,
   *  which replaces the whole app with an image. */
  function onDragOver(ev: DragEvent): void {
    if (!ev.dataTransfer) return
    ev.preventDefault()
    ev.dataTransfer.dropEffect = 'copy'
  }

  /**
   * Drop is deliberately the SAME path as paste (AC U6-2): the file's bytes are
   * read here and externalised by main exactly as a clipboard payload is. Reading
   * the dropped file's filesystem PATH instead would be a second, looser route to
   * the same directory — and the one the operator would find behaves differently
   * from paste the first time they dropped something from outside the repo.
   */
  function onDrop(ev: DragEvent): void {
    const files = imageFilesFrom(ev.dataTransfer)
    if (files.length === 0) return
    ev.preventDefault()
    const g = graph.value
    const at = g ? g.clientToLocal(ev.clientX, ev.clientY) : viewportCentre()
    void attachImageFiles(files, { x: at.x, y: at.y })
  }

  return { onPaste, onDragOver, onDrop }
}
