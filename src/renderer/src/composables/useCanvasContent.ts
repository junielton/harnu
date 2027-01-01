/**
 * What the properties panel does to a box's content (canvas shapes S-1, design.md §6 "Diagram
 * pane → Content"): which icon the selected boxes share, the icon popover, and the one undo step
 * a choice writes, with the growth it brings. The subtitle button only opens the field of
 * `useCanvasRename`, and the Links button the list of `useCanvasLinks`.
 */
import {
  computed,
  nextTick,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef
} from 'vue'
import { ObjectExt, type Cell, type Graph, type Node } from '@antv/x6'
import { linksAreForeign, textIsForeign } from '../../../shared/canvas-box-extras'
import type { LinkBoard } from '../lib/canvas-link'
import { useCanvasLinks } from './useCanvasLinks'
import { useCanvasRun } from './useCanvasRun'
import { boxIconOf, grownBoxSize, withBoxIcon } from '../components/canvas/canvas-box-content'
import {
  contentOfNode,
  labelOfNode,
  propsOfData,
  withProps
} from '../components/canvas/canvas-box-node'

const ICON_BATCH = 'icon'

export interface CanvasContentState {
  /** The icon every selected box has, `null` for none; `undefined` when they differ. */
  icon: string | null | undefined
  single: boolean
  /** The one selected box, `null` with more. */
  id: string | null
  /** That box's text is not a list: a newer Harnu made it. */
  foreign: boolean
  /** Its links are not: a newer Harnu made them. */
  foreignLinks: boolean
  /** A selected box's planned model is not: a newer Harnu made it. */
  foreignRun: boolean
}

export function useCanvasContent(options: {
  graph: ShallowRef<Graph | null>
  /** The selected cells. */
  cells: Readonly<Ref<Cell[]>>
  nodeKind: (node: Node) => string
  /** End an open field first, keeping what it holds. */
  endVisit: () => void
  focusBoard: () => void
  writeSubtitle: (nodeId: string) => void
  /** For the links: see {@link useCanvasLinks}. */
  bodyEl: Ref<HTMLElement | null>
  tool: () => string
  board: () => LinkBoard
  keepSelection: () => void
  paneId: () => string
  shown: () => boolean
}): {
  /** `null` unless everything selected is a box. */
  content: ComputedRef<CanvasContentState | null>
  /** The Icon button while its popover is open. */
  iconPicker: ShallowRef<HTMLElement | null>
  toggleIcons: (button: HTMLElement) => void
  closeIcons: (refocus: boolean) => void
  /** The panel changed shape: close the popover whose button went with it. */
  placeIcons: () => void
  chooseIcon: (icon: string | null) => void
  openSubtitle: () => void
  links: ReturnType<typeof useCanvasLinks>
  run: ReturnType<typeof useCanvasRun>
  /** A popover of a box's content is open: the board's keys are its own. */
  popoverOpen: () => boolean
} {
  const { graph, cells, nodeKind } = options
  const links = useCanvasLinks(options)

  const boxes = computed<Node[]>(() => {
    const selected = cells.value
    const all = selected.every((c) => c.isNode() && nodeKind(c as Node) === 'box')
    return all ? (selected as Node[]) : []
  })

  const run = useCanvasRun({ graph, boxes, endVisit: options.endVisit })

  const content = computed<CanvasContentState | null>(() => {
    const nodes = boxes.value
    if (nodes.length === 0) return null
    const icons = new Set(nodes.map((n) => boxIconOf(propsOfData(n.getData()))))
    const only = nodes.length === 1 ? nodes[0] : null
    return {
      icon: icons.size === 1 ? [...icons][0] : undefined,
      single: only !== null,
      id: only?.id ?? null,
      foreign: only !== null && textIsForeign(propsOfData(only.getData())),
      foreignLinks: only !== null && linksAreForeign(propsOfData(only.getData())),
      foreignRun: run.state.value.foreign
    }
  })

  const iconPicker = shallowRef<HTMLElement | null>(null)
  let opener: HTMLElement | null = null

  function closeIcons(refocus: boolean): void {
    iconPicker.value = null
    if (refocus) void nextTick(() => opener?.focus())
  }

  function toggleIcons(button: HTMLElement): void {
    if (iconPicker.value) return closeIcons(true)
    opener = button
    iconPicker.value = button
  }

  function placeIcons(): void {
    links.place()
    if (run.anchor.value && !run.anchor.value.isConnected) {
      run.close(false)
      options.focusBoard()
    }
    // The button went with the panel, which folded away.
    if (!iconPicker.value || iconPicker.value.isConnected) return
    closeIcons(false)
    options.focusBoard()
  }

  /** One choice, one undo step, however many boxes it changes. Only a new icon grows a box. */
  function chooseIcon(icon: string | null): void {
    const g = graph.value
    if (!g) return
    const targets = boxes.value
    closeIcons(true)
    options.endVisit()
    g.startBatch(ICON_BATCH)
    try {
      for (const node of targets) {
        const data = node.getData() as Record<string, unknown>
        const props = propsOfData(data)
        const next = withBoxIcon(props, icon)
        if (ObjectExt.isEqual(next, props)) continue
        node.setData(withProps(data, next), { overwrite: true })
        if (icon === null) continue
        const size = node.getSize()
        const grown = grownBoxSize(contentOfNode(node, labelOfNode(node), next), size)
        if (!ObjectExt.isEqual(grown, size)) node.resize(grown.width, grown.height)
      }
    } finally {
      g.stopBatch(ICON_BATCH)
    }
  }

  function openSubtitle(): void {
    if (content.value?.single) options.writeSubtitle(boxes.value[0].id)
  }

  watch(content, (state) => {
    if (!state) iconPicker.value = run.anchor.value = null
    else if (state.foreignRun) run.anchor.value = null
  })

  return {
    content,
    iconPicker,
    toggleIcons,
    closeIcons,
    placeIcons,
    chooseIcon,
    openSubtitle,
    links,
    run,
    popoverOpen: () =>
      iconPicker.value !== null || run.anchor.value !== null || links.openId.value !== null
  }
}
