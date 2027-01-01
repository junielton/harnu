// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, shallowRef } from 'vue'
import { mount } from '@vue/test-utils'
import { useCanvasMiddleStep } from '../src/renderer/src/composables/useCanvasMiddleStep'
import type { CanvasPalette } from '../src/renderer/src/components/canvas/canvas-theme'

// The frame test reads X6's own node; the board below is a stand-in.
vi.mock('../src/renderer/src/components/canvas/canvas-graph', () => ({
  isCanvasFrame: () => false
}))

/**
 * A board with one shape and one arrow along `y = 0`, as much of it as the composable asks of
 * X6. The page may send a mouse move after a zoom or it may not, so this one never does.
 */
function standIn() {
  const heard = new Map<string, (args: unknown) => void>()
  const node = { id: 'n-s' }
  const edge = { id: 'e-1' }
  const view = {
    path: {
      segments: [
        {
          type: 'M',
          end: { x: 0, y: 0 }
        },
        { type: 'L', end: { x: 400, y: 0 } }
      ],
      serialize: () => 'M 0 0 L 400 0'
    },
    container: document.createElement('div'),
    getConnectionPathData: () => 'M 0 0 L 400 0'
  }
  const at = { zoom: 1 }
  const graph = {
    on: (name: string, handler: (args: unknown) => void) => heard.set(name, handler),
    isSelected: () => false,
    getSelectedCellCount: () => 0,
    getConnectedEdges: () => [],
    getCellById: (id: string) => (id === node.id ? node : edge),
    getEdges: () => [edge],
    findViewByCell: () => view,
    clientToLocal: (x: number, y: number) => ({ x: x / at.zoom, y: y / at.zoom }),
    zoom: () => at.zoom,
    translate: () => ({ tx: 0, ty: 0 })
  }
  const emit = (name: string, args?: unknown): void => heard.get(name)?.(args)
  return { graph, node, at, emit }
}

/** The composable on its own, in a component that draws nothing. */
function mountMiddle(args: Partial<Parameters<typeof useCanvasMiddleStep>[0]> = {}) {
  let middle!: ReturnType<typeof useCanvasMiddleStep>
  const pane = mount(
    defineComponent({
      setup() {
        middle = useCanvasMiddleStep({
          graph: shallowRef(null),
          hostEl: ref(null),
          bodyEl: ref(null),
          activeTool: ref('select'),
          palette: () => ({}) as CanvasPalette,
          ...args
        })
        return () => h('div')
      }
    })
  )
  return { pane, middle }
}

describe('useCanvasMiddleStep, under a still pointer', () => {
  it.each(['scale', 'translate'])('looks again when the board says %s', (change) => {
    const { graph, node, at, emit } = standIn()
    const host = document.createElement('div')
    const { pane, middle } = mountMiddle({
      graph: shallowRef(graph) as never,
      hostEl: ref(host),
      bodyEl: ref(host)
    })
    // On the shape, 100 under the line, then dragged up onto it.
    const pointer = (y: number) => ({ clientX: 200, clientY: y, buttons: 1, target: host })
    emit('node:mousedown', { e: pointer(100) })
    emit('node:move', { node })
    emit('node:moving', { node, e: pointer(4) })
    expect(middle.lit.value?.edge).toBe('e-1')
    // Zoomed far out, the same spot on screen is far from the line on the board.
    at.zoom = 0.02
    emit(change)
    expect(middle.lit.value).toBeNull()
    at.zoom = 1
    emit(change)
    expect(middle.lit.value?.edge).toBe('e-1')
    pane.unmount()
  })
})

describe('useCanvasMiddleStep, and the button that drags', () => {
  /** A drag of the shape onto the line, begun with `button`; `held` is what is down by then. */
  function dragged(button: number, held: number) {
    const { graph, node, emit } = standIn()
    const host = document.createElement('div')
    const { pane, middle } = mountMiddle({
      graph: shallowRef(graph) as never,
      hostEl: ref(host),
      bodyEl: ref(host)
    })
    const pointer = (y: number) => ({ clientX: 200, clientY: y, buttons: held, target: host })
    const press = (e: object): void => emit('node:mousedown', { e: { ...pointer(100), ...e } })
    press({ button })
    emit('node:move', { node })
    const moveOnto = (): void => emit('node:moving', { node, e: pointer(4) })
    return { pane, middle, press, moveOnto }
  }

  it.each([
    ['middle', 1, 4],
    ['right', 2, 2]
  ])('lights nothing for a drag with the %s button', (_name, button, held) => {
    const { pane, middle, moveOnto } = dragged(button, held)
    moveOnto()
    expect(middle.lit.value).toBeNull()
    pane.unmount()
  })

  it('keeps the left drag when another button is pressed on its way', () => {
    const { pane, middle, press, moveOnto } = dragged(0, 1)
    press({ button: 1, buttons: 5 })
    moveOnto()
    expect(middle.lit.value?.edge).toBe('e-1')
    pane.unmount()
  })
})

describe('useCanvasMiddleStep, when its pane goes away', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('takes every window listener it added with it', () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const { pane } = mountMiddle()
    const listened = [...added.mock.calls]
    expect(listened.map(([type]) => type)).toEqual(
      expect.arrayContaining(['blur', 'keydown', 'mousedown', 'mouseup'])
    )
    pane.unmount()
    for (const call of listened) {
      expect(removed.mock.calls, String(call[0])).toContainEqual(call)
    }
  })
})
