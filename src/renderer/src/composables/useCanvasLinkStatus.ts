/**
 * How linked work is going, in the pane (canvas links S-4, `design.md` §6 "How linked work is
 * going"). The pane tells the main process which card and pull request links it shows while it is
 * seen, and draws the states it is told. Nothing of it is the board's: no cell changes, so there is
 * no undo step, no unsaved mark, no arrow routed again, and nothing in the file or a picture.
 */
import { onBeforeUnmount, onMounted, ref, watch, type ShallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Graph } from '@antv/x6'
import type { NodeView } from '@antv/x6'
import { hasBoxRow, shownLinks, type BoxLink } from '../../../shared/canvas-box-extras'
import type { LinkState, LinkStateEntry } from '../../../main/canvas-link-status'
import { propsOfData } from '../components/canvas/canvas-box-node'
import { linkStateWords, type ShownState } from '../components/canvas/canvas-link-state'
import { setLinkStates } from '../components/canvas/canvas-row'
import type { LinkBoard, LinkRef } from '../lib/canvas-link'

type StatedLink = Pick<BoxLink, 'kind' | 'ref'>

const keyOf = (link: StatedLink): string => `${link.kind}\0${link.ref}`

export function useCanvasLinkStatus(options: {
  graph: ShallowRef<Graph | null>
  /** The board's path and its pane's folder. */
  board: () => LinkBoard
  paneId: () => string
  /** The pane's tab is on screen. */
  shown: () => boolean
}): {
  /** What the popover's row of `link` says; `null` for a link that has no state. Reactive. */
  of: (link: StatedLink) => ShownState | null
} {
  const { t } = useI18n()
  const { graph } = options

  /** What the board was last told: it stays on screen while the pane is not asking. */
  const states = new Map<string, LinkState>()
  const revision = ref(0)
  const windowSeen = ref(document.visibilityState !== 'hidden')
  /** What was last asked for; '' when the pane asks for nothing. */
  let asking = ''
  let asked = 0
  let queued = false

  function of(link: StatedLink): ShownState | null {
    void revision.value
    const state = states.get(keyOf(link))
    return state ? { state, words: linkStateWords(state, t) } : null
  }

  /** The card and pull request links of the board, each one once. */
  function onBoard(): LinkRef[] {
    const found = new Map<string, LinkRef>()
    for (const node of graph.value?.getNodes() ?? []) {
      for (const { kind, ref: to } of shownLinks(propsOfData(node.getData())?.links)) {
        if (kind === 'card' || kind === 'pr') found.set(keyOf({ kind, ref: to }), { kind, ref: to })
      }
    }
    return [...found.keys()].sort().map((key) => found.get(key)!)
  }

  /** Redraw the rows: the states are read while X6 draws. */
  function redraw(): void {
    revision.value++
    const g = graph.value
    for (const node of g?.getNodes() ?? []) {
      if (!hasBoxRow(propsOfData(node.getData()))) continue
      ;(g!.findViewByCell(node) as NodeView | null)?.update()
    }
  }

  function take(entries: readonly LinkStateEntry[]): void {
    let changed = false
    for (const entry of entries) {
      const key = keyOf(entry)
      if (states.get(key) === entry.state) continue
      states.set(key, entry.state)
      changed = true
    }
    if (changed) redraw()
  }

  /** Ask for what the pane shows now, if that is not what it already asks for. */
  function sync(): void {
    const links = options.shown() && windowSeen.value ? onBoard() : []
    const { path } = options.board()
    const next = links.length > 0 ? JSON.stringify([path, links]) : ''
    if (next === asking) return
    asking = next
    const mine = ++asked
    void Promise.resolve(window.api.canvasLinksWatch?.(path, links, options.paneId())).then(
      (answer) => {
        if (mine === asked && Array.isArray(answer)) take(answer)
      }
    )
  }

  /** One look after a change of many cells: a redraw removes and adds every one of them. */
  function later(): void {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      sync()
    })
  }

  watch(
    graph,
    (g) => {
      if (!g) return
      setLinkStates(g, of)
      for (const event of ['model:reseted', 'cell:added', 'cell:removed', 'cell:change:data']) {
        g.on(event, later)
      }
      later()
    },
    { immediate: true, flush: 'sync' }
  )
  watch([options.shown, windowSeen, () => options.board().path], later)
  // The app's language changed: the words on the chips with it.
  watch(() => linkStateWords('unknown', t), redraw)

  const onVisibility = (): void => void (windowSeen.value = document.visibilityState !== 'hidden')
  let unheard: (() => void) | undefined
  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibility)
    unheard = window.api.onCanvasLinksChanged?.((change) => {
      if (change.paneId === options.paneId()) take(change.states)
    })
  })
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibility)
    unheard?.()
    if (asking === '') return
    asking = ''
    asked++
    void window.api.canvasLinksWatch?.(options.board().path, [], options.paneId())
  })

  return { of }
}
