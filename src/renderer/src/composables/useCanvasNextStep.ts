import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref, type ShallowRef } from 'vue'
import { ObjectExt, type Graph, type Node } from '@antv/x6'
import {
  directionOf,
  ghostPlaces,
  grownFrame,
  MAX_GHOSTS,
  nextShape,
  shiftToShow,
  takesElbow,
  type Direction
} from '../components/canvas/canvas-next-step'
import { BOX_RADIUS, type X6CellSpec } from '../components/canvas/canvas-cells'
import { mintCanvasId, operatorNode, type DrawnRect } from '../components/canvas/canvas-edit'
import {
  hideCanvasResizeHandles,
  isCanvasFrame,
  operatorEdgeSpec
} from '../components/canvas/canvas-graph'
import { linePathData, type LinePath } from '../components/canvas/canvas-line'
import { addInOneStep } from '../components/canvas/canvas-one-step'
import { previewRoutes } from '../components/canvas/canvas-routing'
import type { CanvasPalette } from '../components/canvas/canvas-theme'
import { FRAME_MARGIN, FRAME_MARGIN_TOP } from '../../../main/canvas-layout'
import type { CanvasNode } from '../../../main/canvas-core'

/**
 * Next step from the keyboard (design.md §6, "Diagram pane"): Ctrl or ⌘ and an arrow key show
 * where the next shapes would be, joined by an arrow, and letting the key go makes them.
 *
 * The ghosts are drawn over the board and are no part of it: nothing is dirty, saved or exported
 * until they are made. Anything else the operator or a session does throws them away first.
 */
export interface CanvasNextStepOptions {
  graph: ShallowRef<Graph | null>
  bodyEl: Ref<HTMLElement | null>
  /** Is the board ready, in Select, with no field or gesture of another kind? */
  free: () => boolean
  selectedIds: Ref<string[]>
  kindOf: (node: Node) => string
  palette: () => CanvasPalette
  toCell: (node: CanvasNode) => X6CellSpec
  takenIds: () => Set<string>
  selectOnly: (g: Graph, ids: readonly string[]) => void
  /** Note whether there is unsaved work; the call it returns puts that back. */
  holdUnsaved: () => () => void
  startRename: (nodeId: string) => void
  /** What floats over the board: a new shape is not left under it. */
  covers: () => (Element | null | undefined)[]
}

/** The ghosts, ready to draw: shapes and lines in board units, heads in screen pixels. */
export interface GhostData {
  /** Takes board units to the screen. */
  transform: string
  ghosts: (DrawnRect & { shape: 'box' | 'ellipse'; radius: number; line: string; head: string })[]
}

interface Held {
  source: string
  direction: Direction
  shape: 'box' | 'ellipse'
  places: DrawnRect[]
  /** The lines of their arrows, in board units. */
  paths: LinePath[]
  /** Which of their arrows are made with the elbow line. */
  elbows: boolean[]
}

/** The two strokes of the head: how long, and how far each stands off the line. */
const HEAD = 9
const HEAD_SPREAD = (28 * Math.PI) / 180
/** What a new shape keeps from the edge of the view. */
const VIEW_MARGIN = 8

const isTextField = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement && (el.matches('input, textarea, select') || el.isContentEditable)

export function useCanvasNextStep(options: CanvasNextStepOptions): {
  ghosts: Ref<GhostData | null>
  discard: () => void
} {
  const { graph, bodyEl } = options
  const ghosts = ref<GhostData | null>(null)
  let held: Held | null = null
  /** A mouse button is down on the pane: its gesture has the board. */
  let pressing = false

  const pane = (): Element | null => bodyEl.value?.closest('[data-testid="diagram-pane"]') ?? null

  /** A menu or a popover of the pane is open: whatever opened it says so. */
  const popoverOpen = (): boolean => !!pane()?.querySelector('[aria-expanded="true"]')

  /** The one shape a next step can be made from. */
  function sourceOf(g: Graph): Node | null {
    const [id, ...more] = options.selectedIds.value
    const cell = id && more.length === 0 ? g.getCellById(id) : null
    return cell?.isNode() && !isCanvasFrame(cell) ? cell : null
  }

  /** The head at the end of a line, on screen: it does not grow with the zoom. */
  function headOf(g: Graph, path: LinePath): string {
    const last = path.segments[path.segments.length - 1]
    const before = last.c2 ?? path.segments[path.segments.length - 2]?.to ?? path.start
    const tip = g.localToGraph(path.end.x, path.end.y)
    const from = g.localToGraph(before.x, before.y)
    const angle = Math.atan2(tip.y - from.y, tip.x - from.x)
    const [a, b] = [angle - HEAD_SPREAD, angle + HEAD_SPREAD].map(
      (at) => `${tip.x - HEAD * Math.cos(at)} ${tip.y - HEAD * Math.sin(at)}`
    )
    return `M ${a} L ${tip.x} ${tip.y} L ${b}`
  }

  function draw(): void {
    const g = graph.value
    if (!g || !held) {
      ghosts.value = null
      return
    }
    const { shape, paths } = held
    const radius = shape === 'box' ? BOX_RADIUS : 0
    const { tx, ty } = g.translate()
    ghosts.value = {
      transform: `translate(${tx} ${ty}) scale(${g.zoom()})`,
      ghosts: held.places.map((place, i) => ({
        ...place,
        shape,
        radius,
        line: linePathData(paths[i]),
        head: headOf(g, paths[i])
      }))
    }
  }

  function discard(): void {
    held = null
    ghosts.value = null
  }

  /**
   * Which arrows to the new places read as a flow to the left with the elbow line. A frame
   * around either end is not in the way of it; every other shape is, the new ones too.
   */
  function elbowsTo(g: Graph, source: Node, places: DrawnRect[]): boolean[] {
    const from = source.getBBox()
    const others = g.getNodes().filter((node) => node.id !== source.id)
    const named = (frame: Node): boolean => {
      const { props } = frame.getData() as { props?: { around?: unknown } }
      return Array.isArray(props?.around) && props.around.includes(source.id)
    }
    return places.map((place, i) => {
      const shapes = others
        .filter((node) => {
          if (!isCanvasFrame(node)) return true
          const box = node.getBBox()
          return !(
            named(node) ||
            box.containsRect(from) ||
            box.containsRect(place.x, place.y, place.width, place.height)
          )
        })
        .map((node) => node.getBBox())
      return takesElbow(from, place, [...shapes, ...places.filter((_, j) => j !== i)])
    })
  }

  /** One more ghost, or the first of another direction; nothing changes where there is no room. */
  function press(direction: Direction): void {
    const g = graph.value
    const source = g && sourceOf(g)
    if (!g || !source) return
    const count = held?.direction === direction ? held.places.length + 1 : 1
    if (count > MAX_GHOSTS) return
    const made = nextShape(options.kindOf(source), source.getSize())
    const others = g
      .getNodes()
      .filter((node) => node.id !== source.id && !isCanvasFrame(node))
      .map((node) => node.getBBox())
    const places = ghostPlaces(source.getBBox(), made, direction, count, others)
    if (!places) return
    const ids = places.map((_, i) => `ghost-${i}`)
    const elbows = direction === 'left' ? elbowsTo(g, source, places) : places.map(() => false)
    const paths = previewRoutes(
      g,
      source.id,
      places.map((place, i) => ({ ...place, id: ids[i], shape: made.shape })),
      (frames) =>
        frames.map((frame) =>
          frame.around.includes(source.id)
            ? {
                ...frame,
                ...grownFrame(frame, places, FRAME_MARGIN, FRAME_MARGIN_TOP),
                around: [...frame.around, ...ids]
              }
            : frame
        ),
      new Set(ids.filter((_, i) => elbows[i]))
    )
    held = { source: source.id, direction, shape: made.shape, places, paths, elbows }
    draw()
  }

  /** The frames that name `source` name the new shapes too, and grow around them. */
  function joinFrames(g: Graph, source: string, ids: string[], places: DrawnRect[]): void {
    for (const frame of g.getNodes().filter(isCanvasFrame)) {
      const data = ObjectExt.cloneDeep(frame.getData() as Record<string, unknown>)
      const props = data.props as Record<string, unknown> | undefined
      const around = props?.around
      if (!Array.isArray(around) || !around.includes(source)) continue
      const box = grownFrame(frame.getBBox(), places, FRAME_MARGIN, FRAME_MARGIN_TOP)
      frame.setPosition(box.x, box.y)
      frame.resize(box.width, box.height)
      frame.setData(
        { ...data, props: { ...props, around: [...around, ...ids] } },
        {
          overwrite: true
        }
      )
    }
  }

  /** The ghosts made real, as one undo step, the first one selected with its name open. */
  function commit(): void {
    const g = graph.value
    const step = held
    discard()
    if (!g || !step || !g.getCellById(step.source)) return
    const taken = options.takenIds()
    const nodes = step.places.map((place) => {
      const node = operatorNode(place, taken, '', step.shape)
      taken.add(node.id)
      return node
    })
    addInOneStep(g, 'harnu-next-step', options.holdUnsaved, (added) => {
      for (const node of nodes) {
        added.push(node.id)
        g.addNode(options.toCell(node))
      }
      for (const [i, node] of nodes.entries()) {
        const id = mintCanvasId('e', taken)
        taken.add(id)
        added.push(id)
        const spec = operatorEdgeSpec(options.palette())
        // The line type the panel calls Elbow, which Automatic takes back.
        const line = { style: { line: 'elbow' } }
        g.addEdge({
          ...spec,
          ...(step.elbows[i] ? { data: { ...spec.data, props: line } } : {}),
          id,
          source: { cell: step.source },
          target: { cell: node.id }
        })
      }
      joinFrames(
        g,
        step.source,
        nodes.map((node) => node.id),
        step.places
      )
    })
    const [first] = nodes
    // Handles left on the shape the arrows leave would look like a second selection.
    hideCanvasResizeHandles(g)
    options.selectOnly(g, [first.id])
    // After the render: the panel of the new selection is then where it will be.
    void nextTick(() => {
      show(g, first.id)
      options.startRename(first.id)
    })
  }

  /** Scroll just enough to have the shape in view and clear of what floats there. */
  function show(g: Graph, id: string): void {
    const node = g.getCellById(id)
    const body = bodyEl.value
    if (!node?.isNode() || !body) return
    const view = body.getBoundingClientRect()
    const box = node.getBBox()
    const at = g.localToGraph(box.x, box.y)
    const covers = options
      .covers()
      .map((el) => el?.getBoundingClientRect())
      .filter((r) => !!r && r.width > 0)
      .map((r) => ({
        x: r!.left - view.left,
        y: r!.top - view.top,
        width: r!.width,
        height: r!.height
      }))
    const shift = shiftToShow(
      { x: at.x, y: at.y, width: box.width * g.zoom(), height: box.height * g.zoom() },
      { width: view.width, height: view.height },
      covers,
      VIEW_MARGIN
    )
    if (shift.x || shift.y) g.translateBy(shift.x, shift.y)
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (['Control', 'Meta', 'Shift', 'Alt'].includes(ev.key)) return
    const direction = directionOf(ev.key)
    const root = pane()
    const g = graph.value
    const here = !!root && root.contains(document.activeElement)
    if (direction && (ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey) {
      if (!here || isTextField(ev.target) || pressing || popoverOpen() || !options.free()) return
      if (!g || (!held && !sourceOf(g))) return
      ev.preventDefault()
      // A held key is one press.
      if (!ev.repeat) press(direction)
      return
    }
    if (!held) return
    if (ev.key === 'Escape') {
      // Esc only takes the ghosts: the pane's own Esc would drop the selection too.
      ev.preventDefault()
      ev.stopPropagation()
    }
    discard()
  }

  function onKeyUp(ev: KeyboardEvent): void {
    if (!held || (ev.key !== 'Control' && ev.key !== 'Meta') || ev.ctrlKey || ev.metaKey) return
    commit()
  }

  function onMouseDown(): void {
    pressing = true
    discard()
  }
  function onMouseUp(): void {
    pressing = false
  }
  function onFocusOut(ev: FocusEvent): void {
    if (!pane()?.contains(ev.relatedTarget as globalThis.Node | null)) discard()
  }

  // The ghosts are drawn from the board's zoom and place: they follow both.
  watch(
    graph,
    (g) => {
      g?.on('scale', draw)
      g?.on('translate', draw)
    },
    { immediate: true }
  )

  // In the capture phase, on the window: before the pane's other keys, so that they find the
  // board without ghosts and Esc can be kept from them.
  let root: Element | null = null
  onMounted(() => {
    root = pane()
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('mouseup', onMouseUp, true)
    window.addEventListener('blur', discard)
    root?.addEventListener('mousedown', onMouseDown, true)
    root?.addEventListener('focusout', onFocusOut as EventListener)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('keyup', onKeyUp, true)
    window.removeEventListener('mouseup', onMouseUp, true)
    window.removeEventListener('blur', discard)
    root?.removeEventListener('mousedown', onMouseDown, true)
    root?.removeEventListener('focusout', onFocusOut as EventListener)
    discard()
  })

  return { ghosts, discard }
}
