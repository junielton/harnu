import type { CanvasDocument, CanvasEdge, CanvasNode } from './canvas-core'

export type CanvasPasteRequest =
  | {
      kind: 'paste'
      path: string
      board: CanvasDocument
      taken: string[]
      entry: string
      at: { x: number; y: number }
    }
  | {
      kind: 'duplicate'
      board: CanvasDocument
      taken: string[]
      nodes: CanvasNode[]
      edges: CanvasEdge[]
      by: { x: number; y: number }
    }

export type CanvasPasteResult =
  | { ok: true; nodes: CanvasNode[]; edges: CanvasEdge[] }
  | { ok: false; reason: 'broken' | 'full' | 'images' | 'image' }

export async function pasteIntoCanvas(_request: CanvasPasteRequest): Promise<CanvasPasteResult> {
  return { ok: true, nodes: [], edges: [] }
}
