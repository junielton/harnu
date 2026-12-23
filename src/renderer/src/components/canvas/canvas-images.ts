import { canvasImageSources, type ResolvedImages } from './canvas-cells'
import type { CanvasDocument } from '../../../../main/canvas-core'

/**
 * Resolve every image node's relative `props.src` through the SAME confined
 * reader the Markdown pane's image fast-path uses: it returns a base64 `data:`
 * URL, which the CSP allows (`img-src data:`) where a `file://` reference would
 * be blocked outright. An asset that cannot be read is simply absent from the
 * map, and `canvas-cells.ts` draws a labelled placeholder — the honest state
 * for a node whose bytes are missing, rather than a broken-image glyph.
 */
export async function resolveImages(
  document_: CanvasDocument,
  dir: string
): Promise<ResolvedImages> {
  const sources = canvasImageSources(document_)
  if (sources.length === 0) return {}
  const entries = await Promise.all(
    sources.map(async (src) => {
      try {
        const res = await window.api.markdownRead(src, dir)
        return res.ok && res.kind === 'image' ? ([src, res.content] as const) : null
      } catch {
        return null
      }
    })
  )
  return Object.fromEntries(entries.filter((e): e is readonly [string, string] => e !== null))
}
