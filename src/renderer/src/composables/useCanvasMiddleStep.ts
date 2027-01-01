import { onBeforeUnmount, ref, watch, type Ref, type ShallowRef } from 'vue'
import type { Edge, EdgeView, Graph, Node as ShapeNode } from '@antv/x6'
import type { CanvasEdge } from '../../../main/canvas-core'
import type { CanvasTool } from '../components/canvas/canvas-tools'
import { toX6Edge } from '../components/canvas/canvas-cells'
import type { CanvasPalette } from '../components/canvas/canvas-theme'
import { mintCanvasId, takenCellIds } from '../components/canvas/canvas-edit'
import { isCanvasFrame } from '../components/canvas/canvas-graph'
import { asOneStep } from '../components/canvas/canvas-one-step'
import {
  LIT_WITHIN,
  arrowUnder,
  createLineMeasure,
  stepInMiddle,
  stepOut,
  takesStep,
  type BoardLine
} from '../components/canvas/canvas-middle-step'

/** How far the pointer goes, in screen pixels, before a press on a shape is a drag of it. */
const DRAGGED = 8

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

/** The press on a shape, up to the release. */
interface Press {
  x: number
  y: number
  /** `Esc`, a lost pointer or a change under it: this drag only moves the shape. */
  declined: boolean
  /** Has the pointer gone {@link DRAGGED} from where it was pressed? */
  dragged: boolean
}

/** A shape being dragged alone, which could become the middle step of an arrow. */
interface Held {
  node: ShapeNode
  /** The pointer's last event. */
  at: MouseEvent | null
}

/** An arrow of the board, as the file would hold it. */
const arrowOf = (edge: Edge): CanvasEdge => ({
  ...(edge.getData() as Omit<CanvasEdge, 'id' | 'source' | 'target'>),
  id: edge.id,
  source: edge.getSourceCellId(),
  target: edge.getTargetCellId()
})

/** Write `arrow` on `edge`, whose end moves. */
function retarget(edge: Edge, arrow: CanvasEdge): void {
  const { id: _id, source: _source, target, ...data } = arrow
  // The data first: the arrow is routed again on the new end, and reads it then.
  edge.setData(data, { overwrite: true })
  edge.setTarget({ cell: target })
}

/**
 * Delete `node` and join its neighbours, as one undo step, where {@link stepOut} says so. Returns
 * whether it did: where it did not, the board is untouched.
 */
export function takeStepOut(g: Graph, node: ShapeNode): boolean {
  const kind = (node.getData() as { kind?: string } | undefined)?.kind ?? ''
  const edges = g.getEdges().map(arrowOf)
  const joined = stepOut({ nodes: [{ id: node.id, shape: kind }], edges }, node.id)
  if (!joined) return false
  asOneStep(g, 'harnu-step-out', () => {
    retarget(g.getCellById(joined.id) as Edge, joined)
    // The arrow that went out goes with its shape.
    g.removeCells([node])
  })
  return true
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
  let press: Press | null = null
  let held: Held | null = null
  const measure = createLineMeasure()

  const edgeView = (g: Graph, edge: Edge): EdgeView | null =>
    g.findViewByCell(edge) as EdgeView | null

  const takes = (g: Graph, node: ShapeNode): boolean =>
    takesStep({
      tool: activeTool.value,
      frame: isCanvasFrame(node),
      arrows: g.getConnectedEdges(node)?.length ?? 0,
      selected: g.isSelected(node),
      selection: g.getSelectedCellCount()
    })

  /** Every arrow's line as drawn, in drawing order: the one on top last. */
  function lines(g: Graph): BoardLine[] {
    return g.getEdges().flatMap((edge) => {
      const view = edgeView(g, edge)
      if (!view?.path) return []
      const { segments } = view.path
      return [{ id: edge.id, d: view.getConnectionPathData(), segments }]
    })
  }

  /** The arrow a release here would split, or `null` when it would only move the shape. */
  function aimed(g: Graph): string | null {
    if (!press?.dragged || press.declined || !held?.at) return null
    const { node, at } = held
    // A board read again under the press: X6 drags on with a shape that is gone.
    if (g.getCellById(node.id) !== node) return null
    // Over a toolbar, a panel or outside the pane, the pointer is on no line.
    if (!hostEl.value?.contains(at.target as Node)) return null
    if (!takes(g, node)) return null
    const p = g.clientToLocal(at.clientX, at.clientY)
    const zoom = g.zoom()
    return arrowUnder(measure.near(lines(g), p, (LIT_WITHIN + 1) / zoom), p, zoom)
  }

  /** The pointer moved, or came up: it is a drag once it has gone far enough. */
  function follow(at: MouseEvent): void {
    if (!held || !press) return
    held.at = at
    press.dragged ||= Math.hypot(at.clientX - press.x, at.clientY - press.y) >= DRAGGED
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
    if (press) press.declined = true
    lit.value = null
  }

  /** Both writes land in the drag's own batch, so the move and the split are one undo step. */
  function split(g: Graph, id: string, shape: string): void {
    const edge = g.getCellById(id) as Edge
    const taken = takenCellIds(g.getCells())
    const [first, second] = stepInMiddle(arrowOf(edge), shape, mintCanvasId('e', taken))
    retarget(edge, first)
    g.addEdge(toX6Edge(second, options.palette()))
  }

  function wire(g: Graph): void {
    g.on('node:mousedown', ({ e }) => {
      // Only a press of the left button can light an arrow. Another one pressed on the way of a
      // left drag leaves that drag as it is.
      if (e.button > 0 && e.buttons & 1) return
      // A line lit by another button would have `onOtherButton` swallow its own release.
      press = e.button > 0 ? null : { x: e.clientX, y: e.clientY, declined: false, dragged: false }
    })
    // X6 says this once for every selected node when one of them is dragged.
    g.on('node:move', ({ node }) => {
      lit.value = null
      held = takes(g, node) ? { node, at: null } : null
    })
    g.on('node:moving', ({ node, e }) => {
      if (held?.node !== node) return
      const at = e as unknown as MouseEvent
      // The button came up where the pane could not hear it.
      if (at.buttons === 0) return cancel()
      follow(at)
      light(g)
    })
    // Not `node:moved`: by then the drag's undo step is closed.
    g.on('cell:mouseup', ({ cell, e }) => {
      if (held?.node !== cell) return
      const at = e as unknown as MouseEvent
      follow(at)
      const id = at.button === 0 ? aimed(g) : null
      const { node } = held
      press = null
      held = null
      lit.value = null
      if (id) split(g, id, node.id)
    })
    // The held shape deleted or cut, and a zoom or a scroll under a still pointer.
    g.on('cell:removed', () => light(g))
    g.on('scale', () => light(g))
    g.on('translate', () => light(g))
  }

  /** `Esc` at any moment of a drag makes it only a move; what `Esc` does otherwise stays. */
  function onEscape(ev: KeyboardEvent): void {
    // The line itself is put out by the pane's Esc ladder, which asks what is in flight.
    if (ev.key === 'Escape' && press) press.declined = true
  }

  /** While a line is lit another button does nothing: X6 would end the drag on its release. */
  function onOtherButton(ev: MouseEvent): void {
    if (ev.button === 0 || !lit.value) return
    ev.preventDefault()
    ev.stopPropagation()
  }

  const OTHER_BUTTON = ['mousedown', 'mouseup', 'contextmenu', 'auxclick'] as const

  watch(graph, (g) => g && wire(g), { immediate: true })
  watch(activeTool, cancel)
  window.addEventListener('blur', cancel)
  window.addEventListener('keydown', onEscape, true)
  for (const type of OTHER_BUTTON) window.addEventListener(type, onOtherButton, true)
  onBeforeUnmount(() => {
    window.removeEventListener('blur', cancel)
    window.removeEventListener('keydown', onEscape, true)
    for (const type of OTHER_BUTTON) window.removeEventListener(type, onOtherButton, true)
  })

  return { lit, inFlight: (): boolean => lit.value !== null, cancel }
}
