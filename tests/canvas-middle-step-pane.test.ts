// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, shallowRef } from 'vue'
import { mount } from '@vue/test-utils'
import { useCanvasMiddleStep } from '../src/renderer/src/composables/useCanvasMiddleStep'
import type { CanvasPalette } from '../src/renderer/src/components/canvas/canvas-theme'

describe('useCanvasMiddleStep, when its pane goes away', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('takes every window listener it added with it', () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const pane = mount(
      defineComponent({
        setup() {
          useCanvasMiddleStep({
            graph: shallowRef(null),
            hostEl: ref(null),
            bodyEl: ref(null),
            activeTool: ref('select'),
            palette: () => ({}) as CanvasPalette
          })
          return () => h('div')
        }
      })
    )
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
