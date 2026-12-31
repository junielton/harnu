/**
 * Canvas shapes S-4: what a copy takes from a board, and what it puts on the clipboard — PURE:
 * no DOM, no Vue, no X6. What a paste makes of it is the main process's (`canvas-paste.ts`).
 */
import type { CanvasDocument, CanvasEdge, CanvasNode } from '../../../../main/canvas-core'
import type { ResolvedImages } from './canvas-cells'
import { documentStackOrder } from './canvas-layers'

/** The clipboard entry a board reads. Its names go on as plain text beside it. */
export const CANVAS_CLIPBOARD_TYPE = 'application/x-harnu-canvas'

export interface TakenShapes {
  /** Bottom to top, ranked 1..n by `zIndex`: the order they stack in among themselves. */
  nodes: CanvasNode[]
  /** Every arrow whose two ends are both among `nodes`. */
  edges: CanvasEdge[]
  /** Images left out because the pane cannot read their file. */
  leftOut: number
}

const sourceOf = (node: CanvasNode): string =>
  typeof node.props?.src === 'string' ? node.props.src : ''

/**
 * The selected shapes, frames aside, with the arrows among them. `board` carries the live
 * stacking order. An image the pane cannot read is left out, unless the copy stays on this
 * board (`sameBoard`), where its file is where it was.
 */
export function takeShapes(
  board: CanvasDocument,
  selected: ReadonlySet<string>,
  images: ResolvedImages,
  sameBoard = false
): TakenShapes {
  const chosen = board.nodes.filter((n) => selected.has(n.id) && n.shape !== 'frame')
  const readable = chosen.filter(
    (n) => sameBoard || n.shape !== 'image' || Object.hasOwn(images, sourceOf(n))
  )
  const rank = new Map(documentStackOrder(readable).map((id, i) => [id, i + 1]))
  const nodes = readable
    .map((n) => ({ ...n, zIndex: rank.get(n.id)! }))
    .sort((a, b) => a.zIndex - b.zIndex)
  const edges = board.edges.filter((e) => rank.has(e.source) && rank.has(e.target))
  return { nodes, edges, leftOut: chosen.length - readable.length }
}

/** The names, top to bottom then left to right, one per line. Empty when no shape has one. */
export function namesOf(nodes: readonly CanvasNode[]): string {
  return [...nodes]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((n) => (n.label ?? '').replace(/\r\n|\r|\n/g, ' '))
    .filter((name) => name.trim() !== '')
    .join('\n')
}

/** The entry itself. `assets` names the folder the images came from, never its path. */
export function clipboardEntry(
  taken: TakenShapes,
  images: ResolvedImages,
  copyId: string,
  assets: string
): string {
  const sources = taken.nodes.filter((n) => n.shape === 'image').map(sourceOf)
  return JSON.stringify({
    version: 1,
    copyId,
    assets,
    nodes: taken.nodes,
    edges: taken.edges,
    images: Object.fromEntries(sources.map((src) => [src, images[src]]))
  })
}
