import type { Component } from 'vue'
import type { Cell, Edge } from '@antv/x6'
import { AlignHorizontalJustifyCenter, ArrowLeftRight } from '@lucide/vue'
import { mergeCanvasPath, readCanvasPath, reverseArrow } from '../../../../main/canvas-path'

/**
 * What the operator can do to an arrow besides styling it (design.md §6, "Arrow actions"):
 * the buttons of the Properties panel's last group, as data, and the changes behind them.
 */
export interface CanvasAction {
  id: 'reverse' | 'auto-text-place'
  /** i18n key of the button's name and tooltip. */
  label: string
  /** i18n key of a tooltip that says why it is disabled. */
  hint?: string
  icon: Component
  /** It would change nothing. */
  disabled: boolean
}

const propsOf = (edge: Edge): Record<string, unknown> | undefined =>
  (edge.getData() as { props?: Record<string, unknown> }).props

/**
 * Store where an arrow's text sits, as a share of its line, or `null` to let the router place
 * it. One data write, so one undo step; the label follows through `cell:change:data`.
 */
export function setLabelPlace(edge: Edge, labelAt: number | null): void {
  const data = { ...(edge.getData() as Record<string, unknown>) }
  const props = mergeCanvasPath(propsOf(edge), { labelAt })
  if (props === propsOf(edge)) return
  if (props === undefined) delete data.props
  else data.props = props
  edge.setData(data, { overwrite: true })
}

/** Another arrow already goes from the shape this one reaches to the shape it leaves. */
function hasOpposite(edge: Edge): boolean {
  const from = edge.getSourceCellId()
  const to = edge.getTargetCellId()
  return (edge.model?.getEdges() ?? []).some(
    (other) =>
      other.id !== edge.id && other.getSourceCellId() === to && other.getTargetCellId() === from
  )
}

/** Turn an arrow round, as one undo step (`reverseArrow`). The router follows the new ends. */
function reverseEdge(edge: Edge): void {
  const data = edge.getData() as Record<string, unknown>
  const { source, target, props } = reverseArrow({
    source: edge.getSourceCellId(),
    target: edge.getTargetCellId(),
    props: propsOf(edge)
  })
  edge.model?.batchUpdate('update', () => {
    // The place first: the arrow is routed again on each end, and reads it then.
    if (props !== propsOf(edge)) edge.setData({ ...data, props }, { overwrite: true })
    edge.setSource({ cell: source })
    edge.setTarget({ cell: target })
  })
}

/** The one arrow the actions are for: they need exactly one selected. */
function only(cells: readonly Cell[]): Edge | null {
  const [cell, more] = cells
  return cell?.isEdge() && !more ? cell : null
}

export function arrowActions(cells: readonly Cell[]): CanvasAction[] {
  const edge = only(cells)
  if (!edge) return []
  const loop = edge.getSourceCellId() === edge.getTargetCellId()
  const taken = !loop && hasOpposite(edge)
  return [
    {
      id: 'reverse',
      label: 'diagramPane.actions.reverse',
      ...(taken ? { hint: 'diagramPane.actions.reverseTaken' } : {}),
      icon: ArrowLeftRight,
      disabled: loop || taken
    },
    {
      id: 'auto-text-place',
      label: 'diagramPane.actions.autoTextPlace',
      icon: AlignHorizontalJustifyCenter,
      disabled: readCanvasPath(propsOf(edge)).labelAt === undefined
    }
  ]
}

export function runArrowAction(cells: readonly Cell[], id: CanvasAction['id']): void {
  const edge = only(cells)
  if (!edge) return
  if (id === 'auto-text-place') setLabelPlace(edge, null)
  else if (!hasOpposite(edge)) reverseEdge(edge)
}
