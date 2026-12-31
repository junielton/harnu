/**
 * What the properties panel does to a box's content (canvas shapes S-1, design.md §6 "Diagram
 * pane → Content"): which icon the selected boxes share, the icon popover, and the one undo step
 * a choice writes, with the growth it brings. The subtitle button only opens the field of
 * `useCanvasRename`.
 */
import { computed, nextTick, ref, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue'
import { ObjectExt, type Cell, type Graph, type Node } from '@antv/x6'
import type { CanvasIconAnchor } from '../components/CanvasIconPicker.vue'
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
}

export function useCanvasContent(options: {
  graph: ShallowRef<Graph | null>
  bodyEl: Ref<HTMLElement | null>
  /** The selected cells. */
  cells: Readonly<Ref<Cell[]>>
  nodeKind: (node: Node) => string
  /** End an open field first, keeping what it holds. */
  endVisit: () => void
  focusBoard: () => void
  writeSubtitle: (nodeId: string) => void
}): {
  /** `null` unless everything selected is a box. */
  content: ComputedRef<CanvasContentState | null>
  iconPicker: Ref<CanvasIconAnchor | null>
  toggleIcons: (button: HTMLElement) => void
  closeIcons: (refocus: boolean) => void
  /** The pane changed size: put the open popover beside its button again. */
  placeIcons: () => void
  chooseIcon: (icon: string | null) => void
  openSubtitle: () => void
} {
  const { graph, bodyEl, cells, nodeKind } = options

  const boxes = computed<Node[]>(() => {
    const selected = cells.value
    const all = selected.every((c) => c.isNode() && nodeKind(c as Node) === 'box')
    return all ? (selected as Node[]) : []
  })

  const content = computed<CanvasContentState | null>(() => {
    const nodes = boxes.value
    if (nodes.length === 0) return null
    const icons = new Set(nodes.map((n) => boxIconOf(propsOfData(n.getData()))))
    return { icon: icons.size === 1 ? [...icons][0] : undefined, single: nodes.length === 1 }
  })

  const iconPicker = ref<CanvasIconAnchor | null>(null)
  let opener: HTMLElement | null = null

  function closeIcons(refocus: boolean): void {
    iconPicker.value = null
    if (refocus) void nextTick(() => opener?.focus())
  }

  function toggleIcons(button: HTMLElement): void {
    if (iconPicker.value) return closeIcons(true)
    opener = button
    iconPicker.value = anchorOf(button)
  }

  function anchorOf(button: HTMLElement): CanvasIconAnchor | null {
    const body = bodyEl.value
    if (!body) return null
    const pane = body.getBoundingClientRect()
    const panel = (
      button.closest('[role="group"][data-canvas-panel]') ?? button
    ).getBoundingClientRect()
    return {
      panelLeft: panel.left - pane.left,
      panelRight: panel.right - pane.left,
      buttonTop: button.getBoundingClientRect().top - pane.top,
      paneWidth: body.clientWidth,
      paneHeight: body.clientHeight
    }
  }

  function placeIcons(): void {
    if (!iconPicker.value || !opener) return
    // The button went with the panel, which folded away.
    if (!opener.isConnected) {
      closeIcons(false)
      options.focusBoard()
      return
    }
    iconPicker.value = anchorOf(opener)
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
    if (!state) iconPicker.value = null
  })

  return {
    content,
    iconPicker,
    toggleIcons,
    closeIcons,
    placeIcons,
    chooseIcon,
    openSubtitle
  }
}
