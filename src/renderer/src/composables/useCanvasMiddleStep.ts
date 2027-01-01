import { onBeforeUnmount, ref, watch, type Ref, type ShallowRef } from 'vue'
import type { Edge, EdgeView, Graph, Node as ShapeNode } from '@antv/x6'
import type { CanvasEdge } from '../../../main/canvas-core'
import type { CanvasTool } from '../components/canvas/canvas-tools'
import { toX6Edge } from '../components/canvas/canvas-cells'
import type { CanvasPalette } from '../components/canvas/canvas-theme'
import { mintCanvasId, takenCellIds } from '../components/canvas/canvas-edit'
import { isCanvasFrame } from '../components/canvas/canvas-graph'
import { arrowUnder, stepInMiddle } from '../components/canvas/canvas-middle-step'

/** How far apart, in board units, the points a drawn line is measured by. */
const SAMPLE = 2

/**
 * Points along a drawn line, from the browser's own geometry. X6's `toPoints` gives an S-shaped
 * curve as its two ends: its middle is on the chord, so it passes for straight.
 */
function along(d: string): { x: number; y: number }[] {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', d)
  const total = path.getTotalLength()
  const steps = Math.ceil(total / SAMPLE) || 1
  return Array.from({ length: steps + 1 }, (_, i) => {
    const { x, y } = path.getPointAtLength((total * i) / steps)
    return { x, y }
  })
}

/** The lit line, as `CanvasArrowOverlay.vue` draws it. */
export interface LitLine {
  edge: string
  /** The line as drawn, in board units, and the board's place in the pane. */
  d: string
  transform: string
  /** The arrow's text, in pixels of the pane's body: the lit line is not drawn over it. */
  pill: { x: number; y: number; width: number; height: number } | null
}

export interface CanvasMiddleStep {
  /** The line a release would split, or `null`. */
  lit: Ref<LitLine | null>
  inFlight: () => boolean
  cancel: () => void
}

/** A shape being dragged alone, which could become the middle step of an arrow. */
interface Held {
  node: ShapeNode
  from: { x: number; y: number }
  /** The pointer's last event. */
  at: MouseEvent | null
  /** `Esc`, a lost pointer or a change under it: this drag only moves the shape. */
  declined: boolean
}

/**
 * Put a step in the middle of an arrow by hand (`design.md` §6 "Editing arrows by hand"): while a
 * shape with no arrows is dragged alone, the arrow under the pointer lights, and a release on it
 * splits it. X6 does the drag; nothing here touches the board before the release.
 */
export function useCanvasMiddleStep(options: {
  graph: ShallowRef<Graph | null>
  hostEl: Ref<HTMLElement | null>
  bodyEl: Ref<HTMLElement | null>
  activeTool: Ref<CanvasTool>
  palette: () => CanvasPalette
}): CanvasMiddleStep {
  const { graph, hostEl, bodyEl, activeTool } = options
  const lit = ref<LitLine | null>(null)
  let held: Held | null = null
  /** The points of each line met in this drag, by its path: most lines hold still for all of it. */
  const measured = new Map<string, { x: number; y: number }[]>()

  const edgeView = (g: Graph, edge: Edge): EdgeView | null =>
    g.findViewByCell(edge) as EdgeView | null

  /**
   * Is `node` a shape with no arrows? Several selected shapes are dragged by their selection box,
   * never as a node, so a node drag is always of one shape alone.
   */
  function takes(g: Graph, node: ShapeNode): boolean {
    if (activeTool.value !== 'select' || isCanvasFrame(node)) return false
    return !g.getConnectedEdges(node)?.length
  }

  /** Every arrow's line as drawn, the one on top last. */
  function drawn(g: Graph): { id: string; points: { x: number; y: number }[] }[] {
    return g
      .getEdges()
      .flatMap((edge) => {
        const view = edgeView(g, edge)
        if (!view?.path) return []
        const d = view.path.serialize()
        const points = measured.get(d) ?? along(d)
        measured.set(d, points)
        return [{ id: edge.id, points, el: view.container }]
      })
      .sort((a, b) =>
        a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
      )
  }

  /** The arrow a release here would split, or `null` when it would only move the shape. */
  function aimed(g: Graph): string | null {
    if (!held || held.declined || !held.at) return null
    const { node, from, at } = held
    // A board read again under the press: X6 drags on with a shape that is gone.
    if (g.getCellById(node.id) !== node) return null
    // Over a toolbar, a panel or outside the pane, the pointer is on no line.
    if (!hostEl.value?.contains(at.target as Node)) return null
    const now = node.getPosition()
    if (now.x === from.x && now.y === from.y) return null
    if (!takes(g, node)) return null
    const p = g.clientToLocal(at.clientX, at.clientY)
    return arrowUnder(drawn(g), p, g.zoom())
  }

  function litLine(g: Graph, id: string): LitLine | null {
    const view = edgeView(g, g.getCellById(id) as Edge)
    const body = bodyEl.value?.getBoundingClientRect()
    if (!view?.path || !body) return null
    const { tx, ty } = g.translate()
    const pill = view.container.querySelector('[data-canvas-pill]')?.getBoundingClientRect()
    return {
      edge: id,
      d: view.path.serialize(),
      transform: `translate(${tx} ${ty}) scale(${g.zoom()})`,
      pill: pill
        ? { x: pill.x - body.x, y: pill.y - body.y, width: pill.width, height: pill.height }
        : null
    }
  }

  function light(g: Graph): void {
    const id = aimed(g)
    lit.value = id ? litLine(g, id) : null
  }

  /** Put the line out. A drag in progress stays a drag, and no longer lights one. */
  function cancel(): void {
    if (held) held.declined = true
    lit.value = null
  }

  /** Both writes land in the drag's own batch, so the move and the split are one undo step. */
  function split(g: Graph, id: string, shape: string): void {
    const edge = g.getCellById(id) as Edge
    const arrow = {
      ...(edge.getData() as Omit<CanvasEdge, 'id' | 'source' | 'target'>),
      id,
      source: edge.getSourceCellId(),
      target: edge.getTargetCellId()
    }
    const taken = takenCellIds(g.getCells())
    const [first, second] = stepInMiddle(arrow, shape, mintCanvasId('e', taken))
    const { id: _id, source: _source, target, ...data } = first
    // The data first: the arrow is routed again on the new end, and reads it then.
    edge.setData(data, { overwrite: true })
    edge.setTarget({ cell: target })
    g.addEdge(toX6Edge(second, options.palette()))
  }

  function wire(g: Graph): void {
    g.on('node:move', ({ node }) => {
      lit.value = null
      measured.clear()
      held = takes(g, node) ? { node, from: node.getPosition(), at: null, declined: false } : null
    })
    g.on('node:moving', ({ node, e }) => {
      if (held?.node !== node) return
      const at = e as unknown as MouseEvent
      // The button came up where the pane could not hear it.
      if (at.buttons === 0) return cancel()
      held.at = at
      light(g)
    })
    // Not `node:moved`: by then the drag's undo step is closed.
    g.on('cell:mouseup', ({ cell, e }) => {
      if (held?.node !== cell) return
      held.at = e as unknown as MouseEvent
      const id = aimed(g)
      const { node } = held
      held = null
      lit.value = null
      if (id) split(g, id, node.id)
    })
    // A zoom or a scroll under a still pointer.
    g.on('scale', () => light(g))
    g.on('translate', () => light(g))
  }

  watch(graph, (g) => g && wire(g), { immediate: true })
  watch(activeTool, cancel)
  window.addEventListener('blur', cancel)
  onBeforeUnmount(() => window.removeEventListener('blur', cancel))

  return { lit, inFlight: (): boolean => lit.value !== null, cancel }
}
