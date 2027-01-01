/**
 * The planned model by hand (canvas links S-5, design.md §6 "Diagram pane → Model popover"): what
 * the selected boxes share, the popover's button, and the one undo step a press writes on all of
 * them, with the growth it brings. It is a plan: nothing here starts a session.
 */
import { computed, nextTick, shallowRef, type ComputedRef, type ShallowRef } from 'vue'
import { ObjectExt, type Graph, type Node } from '@antv/x6'
import {
  hasBoxRow,
  runIsForeign,
  shownRun,
  writeOperatorRun
} from '../../../shared/canvas-box-extras'
import { growForRow, propsOfData, withProps } from '../components/canvas/canvas-box-node'

const RUN_BATCH = 'box-run'

export type RunField = 'model' | 'effort'

export interface CanvasRunState {
  /** What every selected box has; `undefined` with none, or when they differ. */
  model: string | undefined
  effort: string | undefined
  /** A selected box's `run` was made by a newer Harnu: nothing writes it. */
  foreign: boolean
}

export function useCanvasRun(options: {
  graph: ShallowRef<Graph | null>
  /** The selected boxes, empty unless everything selected is one. */
  boxes: ComputedRef<Node[]>
  /** End an open field first, keeping what it holds. */
  endVisit: () => void
}): {
  state: ComputedRef<CanvasRunState>
  /** The Model button while its popover is open. */
  anchor: ShallowRef<HTMLElement | null>
  toggle: (button: HTMLElement) => void
  close: (refocus: boolean) => void
  /** Set a half of the planned model on every selected box, or take it away (`undefined`). */
  plan: (field: RunField, value: string | undefined) => void
} {
  const state = computed<CanvasRunState>(() => {
    const props = options.boxes.value.map((n) => propsOfData(n.getData()))
    const runs = props.map((p) => shownRun(p?.run))
    const shared = (field: RunField): string | undefined =>
      runs.every((r) => r?.[field] === runs[0]?.[field]) ? runs[0]?.[field] : undefined
    return { model: shared('model'), effort: shared('effort'), foreign: props.some(runIsForeign) }
  })

  const anchor = shallowRef<HTMLElement | null>(null)
  let opener: HTMLElement | null = null

  function close(refocus: boolean): void {
    anchor.value = null
    if (refocus) void nextTick(() => opener?.focus())
  }

  function toggle(button: HTMLElement): void {
    if (anchor.value) return close(true)
    opener = button
    anchor.value = button
  }

  /** One press, one undo step, however many boxes it changes. The popover stays open. */
  function plan(field: RunField, value: string | undefined): void {
    const g = options.graph.value
    if (!g) return
    options.endVisit()
    g.startBatch(RUN_BATCH)
    try {
      for (const node of options.boxes.value) {
        const data = node.getData() as Record<string, unknown>
        const props = propsOfData(data)
        const next = writeOperatorRun(props, field, value)
        if (ObjectExt.isEqual(next, props)) continue
        node.setData(withProps(data, next), { overwrite: true })
        // Only a choice grows a box: taking away keeps its size.
        if (value !== undefined && next) growForRow(node, next, hasBoxRow(props))
      }
    } finally {
      g.stopBatch(RUN_BATCH)
    }
  }

  return { state, anchor, toggle, close, plan }
}
