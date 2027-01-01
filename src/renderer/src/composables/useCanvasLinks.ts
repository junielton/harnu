/**
 * The links of a box by hand (canvas links S-3, `design.md` §6 "Diagram pane"): the chips in its
 * row, the popover that lists them and adds one, and the undo step each change writes. What a link
 * leads to is the main process's to say (`lib/canvas-link.ts`).
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  type ComputedRef,
  type Ref,
  type ShallowRef
} from 'vue'
import type { Graph, Node } from '@antv/x6'
import {
  addOperatorLink,
  hasBoxRow,
  linkEntries,
  linksFull,
  removeOperatorLink,
  shownLinks,
  type BoxLink
} from '../../../shared/canvas-box-extras'
import type { LinkSearch } from '../../../main/canvas-links'
import { growForRow, propsOfData, withProps } from '../components/canvas/canvas-box-node'
import { chipUnder } from '../components/canvas/canvas-row'
import { openBoardLink, type LinkBoard, type LinkRef } from '../lib/canvas-link'
import type { ShownState } from '../components/canvas/canvas-link-state'
import { useCanvasLinkStatus } from './useCanvasLinkStatus'
import { cellIdOf, pressRowButton } from './useCanvasPress'

const LINKS_BATCH = 'box-links'

/** What the popover shows of its box. */
export interface LinksView {
  /** A new opening is a new popover. */
  key: number
  rows: { at: number; link: BoxLink }[]
  full: boolean
  repo: string | null
  anchor: HTMLElement
  under?: () => { left: number; bottom: number } | null
  find: (text: string) => Promise<LinkSearch | null>
  /** How a link's work is going (S-4). */
  stateOf: (link: BoxLink) => ShownState | null
}

export function useCanvasLinks(options: {
  graph: ShallowRef<Graph | null>
  bodyEl: Ref<HTMLElement | null>
  /** The tool in use: the chips work in Select and Hand. */
  tool: () => string
  /** The board's path and its pane's folder. */
  board: () => LinkBoard
  /** End an open field first, keeping what it holds. */
  endVisit: () => void
  /** The press on a chip is not a selection. */
  keepSelection: () => void
  focusBoard: () => void
  /** For the states: see {@link useCanvasLinkStatus}. */
  paneId: () => string
  shown: () => boolean
}): {
  /** The box whose links are listed. */
  openId: Ref<string | null>
  view: ComputedRef<LinksView | null>
  /** The panel's Links button. */
  toggle: (nodeId: string, button: HTMLElement) => void
  /** The panel changed shape: close the list when its button went with it. */
  place: () => void
  /** What the popover asks for. */
  on: {
    add: (link: LinkRef) => void
    remove: (at: number) => void
    open: (link: LinkRef) => void
    close: (giveBack: boolean) => void
  }
} {
  const { graph, bodyEl } = options
  const status = useCanvasLinkStatus(options)

  const openId = ref<string | null>(null)
  /** What opened the list: the panel's button, or `null` for the "+n" of the box. */
  const button = shallowRef<HTMLElement | null>(null)
  const repo = ref<string | null>(null)
  /** The graph is not reactive: this makes the list read its box again. */
  const revision = ref(0)
  /** One per opening, so that the project's files are listed once for it. */
  let opening = 0

  function nodeOf(id: string | null): Node | null {
    const cell = id === null ? null : graph.value?.getCellById(id)
    return cell?.isNode() ? cell : null
  }
  const propsNow = (node: Node): Record<string, unknown> | undefined => propsOfData(node.getData())

  async function find(text: string): Promise<LinkSearch | null> {
    const found = await window.api.canvasLinkSearch(options.board().path, text, opening)
    return found.stale ? null : found
  }

  const view = computed<LinksView | null>(() => {
    void revision.value
    const node = nodeOf(openId.value)
    const g = graph.value
    const anchor = button.value ?? bodyEl.value
    if (!node || !g || !anchor) return null
    const props = propsNow(node)
    const onScreen = (): { left: number; bottom: number } => {
      const box = g.localToClient(node.getBBox())
      return { left: box.x, bottom: box.y + box.height }
    }
    return {
      key: opening,
      rows: linkEntries(props),
      full: linksFull(props),
      repo: repo.value,
      anchor,
      ...(button.value ? {} : { under: onScreen }),
      find,
      stateOf: status.of
    }
  })

  function show(nodeId: string, from: HTMLElement | null): void {
    options.endVisit()
    button.value = from
    openId.value = nodeId
    opening = Date.now()
    repo.value = null
    const mine = opening
    void window.api.canvasLinks(options.board().path, []).then((found) => {
      if (mine === opening) repo.value = found.repo
    })
  }

  function close(giveBack: boolean): void {
    const from = button.value
    openId.value = null
    if (!giveBack) return
    void nextTick(() => (from ? from.focus() : options.focusBoard()))
  }

  function toggle(nodeId: string, from: HTMLElement): void {
    if (openId.value === nodeId && button.value) return close(true)
    show(nodeId, from)
  }

  function place(): void {
    if (openId.value === null || !button.value || button.value.isConnected) return
    close(false)
    options.focusBoard()
  }

  /** One change of one box, one undo step, with the growth a new link brings. */
  function write(
    change: (props: Record<string, unknown> | undefined) => Record<string, unknown> | undefined,
    grows: boolean
  ): void {
    const g = graph.value
    const node = nodeOf(openId.value)
    if (!g || !node) return
    const data = node.getData() as Record<string, unknown>
    const props = propsOfData(data)
    const next = change(props)
    if (next === props) return
    g.startBatch(LINKS_BATCH)
    try {
      node.setData(withProps(data, next), { overwrite: true })
      if (grows && next) growForRow(node, next, hasBoxRow(props))
    } finally {
      g.stopBatch(LINKS_BATCH)
    }
    revision.value++
  }

  function open(link: LinkRef): void {
    void openBoardLink(link, options.board())
  }

  /** A press and release on a chip opens its link, and on "+n" the list. */
  function onPress(ev: MouseEvent): void {
    const chip = ev.button === 0 ? chipUnder(ev.target) : null
    if (chip === null) return
    if (options.tool() !== 'select' && options.tool() !== 'hand') return
    const id = cellIdOf(ev.target)
    const g = graph.value
    const node = nodeOf(id)
    if (id === null || !g || !node) return
    pressRowButton(ev, g, options.keepSelection, () => {
      if (chip === 'more') return show(id, null)
      const link = shownLinks(propsNow(node)?.links)[chip]
      if (link) open(link)
    })
  }

  let body: HTMLElement | null = null
  onMounted(() => {
    body = bodyEl.value
    body?.addEventListener('mousedown', onPress, true)
  })
  onBeforeUnmount(() => body?.removeEventListener('mousedown', onPress, true))

  return {
    openId,
    view,
    toggle,
    place,
    on: {
      add: (link) => write((props) => addOperatorLink(props, link), true),
      remove: (at) => write((props) => removeOperatorLink(props, at), false),
      // What opens may take the pane's place: the list goes first.
      open: (link) => {
        close(false)
        open(link)
      },
      close
    }
  }
}
