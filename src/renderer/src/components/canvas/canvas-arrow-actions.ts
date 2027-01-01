import type { Component } from 'vue'
import type { Cell, Edge } from '@antv/x6'
import { AlignHorizontalJustifyCenter, ArrowLeftRight, Network } from '@lucide/vue'
import {
  changePath,
  mergeCanvasPath,
  readCanvasPath,
  reverseArrow,
  type CanvasPathPatch
} from '../../../../main/canvas-path'
import { connectedTo } from './canvas-connected'
import { isCanvasFrame } from './canvas-graph'
import { LINE_KINDS } from './canvas-line'
import { EDGE_STYLE_KIND, mergeCanvasStyle, readCanvasStyle } from './canvas-style'

/**
 * What the operator can do with an arrow or a shape besides styling it (design.md §6, "Panel
 * actions"): the buttons of the Properties panel's last group, as data, and what they do.
 */
export interface CanvasAction {
  id: 'reverse' | 'auto-text-place' | 'select-connected'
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

/** One data write, so one undo step; the line and the label follow through `cell:change:data`. */
function writeProps(edge: Edge, props: Record<string, unknown> | undefined): void {
  if (props === propsOf(edge)) return
  const data = { ...(edge.getData() as Record<string, unknown>) }
  if (props === undefined) delete data.props
  else data.props = props
  edge.setData(data, { overwrite: true })
}

/** Change an arrow's `props.path`: its text's place, its bends or its runs. */
export function setPath(edge: Edge, patch: NonNullable<CanvasPathPatch>): void {
  writeProps(edge, mergeCanvasPath(propsOf(edge), patch))
}

/**
 * Store where an arrow's text sits, as a share of its line, or `null` to let the router place
 * it.
 */
export function setLabelPlace(edge: Edge, labelAt: number | null): void {
  setPath(edge, { labelAt })
}

/** Move one end of an arrow to another shape, as one undo step; its runs go with the old one. */
export function moveEnd(edge: Edge, end: 'source' | 'target', node: string): void {
  edge.model?.batchUpdate('update', () => {
    // The data first: the arrow is routed again on the end, and reads it then.
    writeProps(edge, changePath(propsOf(edge), { kind: 'end' }))
    if (end === 'source') edge.setSource({ cell: node })
    else edge.setTarget({ cell: node })
  })
}

/**
 * The line the panel shows for an automatic arrow with bends or runs, which it is drawn like:
 * `curve` with bends, `elbow` with runs. Nothing for any other arrow.
 */
export function shownLine(
  props: Record<string, unknown> | undefined
): 'curve' | 'elbow' | undefined {
  if (readCanvasStyle(props, EDGE_STYLE_KIND).line) return undefined
  const { bends, runs } = readCanvasPath(props)
  return bends ? 'curve' : runs ? 'elbow' : undefined
}

/**
 * "Automatic" of the panel: the data of the arrow Harnu would draw. Its `line`, its `router` and
 * its whole `props.path`, the label's place included, are gone. A session's `line: 'auto'` does
 * less, on purpose: `labelAt` and `router` have keys of their own there.
 */
export function automaticArrow(data: Record<string, unknown>): Record<string, unknown> {
  const next = { ...data }
  delete next.router
  const styled = mergeCanvasStyle(next.props as Record<string, unknown> | undefined, {
    line: null
  })
  if (styled === undefined) {
    delete next.props
    return next
  }
  const props = { ...styled }
  delete props.path
  if (Object.hasOwn(styled, 'path') && Object.keys(props).length === 0) delete next.props
  else next.props = props
  return next
}

/** An arrow's data once a line is chosen for it: what of its bends and runs that line keeps. */
export function lineChosen(data: Record<string, unknown>, line: unknown): Record<string, unknown> {
  const kind = LINE_KINDS.find((k) => k === line)
  const props = data.props as Record<string, unknown> | undefined
  const next = kind ? changePath(props, { kind: 'line', line: kind }) : props
  if (next === props) return data
  if (next !== undefined) return { ...data, props: next }
  const rest = { ...data }
  delete rest.props
  return rest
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

/** The one shape or arrow the actions are for: they need exactly one selected, and no frame. */
function only(cells: readonly Cell[]): Cell | null {
  const [cell, more] = cells
  return cell && !more && !isCanvasFrame(cell) ? cell : null
}

/** Every shape and arrow reachable from `cell`, itself included. */
function connected(cell: Cell): string[] {
  const shapes = (cell.model?.getNodes() ?? []).filter((node) => !isCanvasFrame(node))
  const arrows = (cell.model?.getEdges() ?? []).map((edge) => ({
    id: edge.id,
    source: edge.getSourceCellId(),
    target: edge.getTargetCellId()
  }))
  return connectedTo(
    shapes.map((node) => node.id),
    arrows,
    cell.id
  )
}

export function canvasActions(cells: readonly Cell[]): CanvasAction[] {
  const cell = only(cells)
  if (!cell) return []
  const select: CanvasAction = {
    id: 'select-connected',
    label: 'diagramPane.actions.selectConnected',
    icon: Network,
    disabled: false
  }
  if (!cell.isEdge()) {
    // A shape with no arrows reaches only itself.
    const alone = connected(cell).length === 1
    return [
      {
        ...select,
        ...(alone ? { hint: 'diagramPane.actions.selectConnectedNone' } : {}),
        disabled: alone
      }
    ]
  }
  const loop = cell.getSourceCellId() === cell.getTargetCellId()
  const taken = !loop && hasOpposite(cell)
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
      disabled: readCanvasPath(propsOf(cell)).labelAt === undefined
    },
    select
  ]
}

export function runCanvasAction(
  cells: readonly Cell[],
  id: CanvasAction['id'],
  selectOnly: (ids: string[]) => void
): void {
  const cell = only(cells)
  if (!cell) return
  if (id === 'select-connected') selectOnly(connected(cell))
  else if (!cell.isEdge()) return
  else if (id === 'auto-text-place') setLabelPlace(cell, null)
  else if (!hasOpposite(cell)) reverseEdge(cell)
}
