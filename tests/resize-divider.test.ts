// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import ResizeDivider from '../src/renderer/src/components/ui/ResizeDivider.vue'

/** The divider both sidebars share (design.md §6 "Resizable divider"). */

let wrappers: VueWrapper[] = []

afterEach(() => {
  wrappers.forEach((w) => w.unmount())
  wrappers = []
  document.body.innerHTML = ''
})

function divider(side: 'left' | 'right', width = 300): VueWrapper {
  const w = mount(ResizeDivider, {
    props: { side, width, label: 'Resize' },
    attachTo: document.body
  })
  wrappers.push(w)
  return w
}

const down = (w: VueWrapper, x: number): boolean =>
  w.element.dispatchEvent(
    new MouseEvent('mousedown', { clientX: x, bubbles: true, cancelable: true })
  )
const move = (x: number): boolean =>
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, bubbles: true }))
const up = (): boolean => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))

describe('ResizeDivider', () => {
  it('drives both sides with opposite deltas', () => {
    const left = divider('left')
    down(left, 500)
    move(540)
    move(470)
    up()
    expect(left.emitted('resize')).toEqual([[340], [270]])

    const right = divider('right')
    down(right, 500)
    move(540)
    move(470)
    up()
    expect(right.emitted('resize')).toEqual([[260], [330]])
  })

  it('measures a drag from the width it started at, however the width changes on the way', async () => {
    const w = divider('right', 300)
    down(w, 500)
    move(480)
    await w.setProps({ width: 320 })
    move(470)
    up()
    expect(w.emitted('resize')).toEqual([[320], [330]])
  })

  it('stops following the pointer on release and when it is removed mid-drag', () => {
    const released = divider('left')
    down(released, 100)
    up()
    move(200)
    expect(released.emitted('resize')).toBeUndefined()

    const removed = divider('left')
    down(removed, 100)
    const emitted = removed.emitted()
    removed.unmount()
    wrappers = wrappers.filter((w) => w !== removed)
    move(200)
    expect(emitted.resize).toBeUndefined()
  })

  it('keeps the handle contract: separator role, label, col-resize cursor, reset on double click', async () => {
    const w = divider('right')
    expect(w.attributes('role')).toBe('separator')
    expect(w.attributes('aria-orientation')).toBe('vertical')
    expect(w.attributes('aria-label')).toBe('Resize')
    expect(w.attributes('data-float-divider')).toBe('')
    // The browser store freezes the native pages on a press over this cursor.
    expect(w.classes()).toContain('cursor-col-resize')
    expect(down(w, 10), 'the press is consumed, so no text gets selected').toBe(false)
    up()
    await w.trigger('dblclick')
    expect(w.emitted('reset')).toHaveLength(1)
  })
})
