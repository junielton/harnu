/**
 * Where the chrome that floats over the board goes: the toolbar (`design.md` §6 "Diagram pane →
 * Toolbar") and the properties panel's slot (§6 "Properties panel"). The pane draws both; this
 * only measures.
 */
import { nextTick, ref, watch, type Ref } from 'vue'
import { stylePanelCollapsed, stylePanelTop } from '../components/canvas/canvas-style'
import { toolbarNeedsOwnRow } from '../components/canvas/canvas-tools'

export function useCanvasChromePlacement(options: {
  bodyEl: Ref<HTMLElement | null>
  /** The board is drawn: the toolbar is there to be measured. */
  ready: () => boolean
  /** The icon popover stands beside its button: placed again once the panel has moved. */
  placeIcons: () => void
}): {
  clusterEl: Ref<HTMLElement | null>
  toolbarEl: Ref<HTMLElement | null>
  toolbarOwnRow: Ref<boolean>
  panelCollapsed: Ref<boolean>
  panelTop: Ref<number>
  panelRoom: Ref<number | undefined>
  measureToolbar: () => void
  measureStylePanel: () => void
} {
  /** The pane is too narrow for the panel beside a usable board. */
  const panelCollapsed = ref(false)
  /** Measured top offset, in px from the top of the body. */
  const panelTop = ref(stylePanelTop(0, false, 0))
  const panelRoom = ref<number | undefined>(undefined)

  const clusterEl = ref<HTMLElement | null>(null)
  const toolbarEl = ref<HTMLElement | null>(null)
  /** The pane is too narrow for bar and zoom cluster on one row. */
  const toolbarOwnRow = ref(false)

  /**
   * Measured on the body's existing ResizeObserver: the bar is centred, and drops
   * to its own row under the zoom cluster once its left edge would come within
   * 8px of the cluster. The BAR is measured, not the hint under it, so the hint
   * appearing or hiding never flips the row.
   */
  function measureToolbar(): void {
    try {
      const box = options.bodyEl.value
      const cluster = clusterEl.value
      const bar = toolbarEl.value?.querySelector<HTMLElement>('[role="toolbar"]')
      if (!box || !cluster || !bar) return
      toolbarOwnRow.value = toolbarNeedsOwnRow(
        box.clientWidth,
        bar.offsetWidth,
        cluster.offsetLeft + cluster.offsetWidth
      )
    } finally {
      // AFTER the row write, on every path: the `nextTick` inside then chains behind
      // the re-render that write queued, so the panel measures the toolbar where it
      // now sits rather than where it was (it would overlap a freshly own-row bar).
      measureStylePanel()
    }
  }
  watch(options.ready, async (ready) => {
    if (!ready) return
    await nextTick()
    measureToolbar()
  })

  /**
   * The properties panel's slot (design.md §6): collapsed below 384px of pane, and
   * 8px under the zoom cluster — or under the toolbar once it has its own row. The
   * width is read now; the top after a tick. Callers that change `toolbarOwnRow`
   * must call this AFTER that write (see `measureToolbar`): Vue's `nextTick` then
   * resolves after the re-render the write queued, so the toolbar's offsets are
   * its new ones. A body with no layout (0 wide) collapses nothing: there is no
   * width to judge by.
   */
  function measureStylePanel(): void {
    const box = options.bodyEl.value
    if (box && box.clientWidth > 0) panelCollapsed.value = stylePanelCollapsed(box.clientWidth)
    void nextTick(() => {
      const cluster = clusterEl.value
      if (!cluster) return
      const bar = toolbarEl.value
      panelTop.value = stylePanelTop(
        cluster.offsetTop + cluster.offsetHeight,
        toolbarOwnRow.value,
        bar ? bar.offsetTop + bar.offsetHeight : 0
      )
      // The panel ends 12px above the pane's bottom and scrolls past that.
      const height = box?.clientHeight ?? 0
      panelRoom.value = height > 0 ? Math.max(0, height - panelTop.value - 12) : undefined
      // After the panel has moved: the icon popover stands beside its button.
      void nextTick(options.placeIcons)
    })
  }

  return {
    clusterEl,
    toolbarEl,
    toolbarOwnRow,
    panelCollapsed,
    panelTop,
    panelRoom,
    measureToolbar,
    measureStylePanel
  }
}
