// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { holdPageFreeze } from '../src/renderer/src/lib/page-freeze'

/**
 * Tabs shell S-11: browser pages are still pictures while anything holds them so: a splitter drag, a layout motion
 * or a tab drag. One holder letting go never thaws the pages under another; the last one does, once.
 */

const browserDrag = vi.fn()

beforeEach(() => {
  browserDrag.mockClear()
  ;(window as unknown as { api: unknown }).api = { browserDrag }
})

describe('holdPageFreeze', () => {
  it('thaws only on the last release, once', () => {
    const motion = holdPageFreeze('motion')
    const drag = holdPageFreeze('tab-drag')
    motion()
    expect(browserDrag.mock.calls).toEqual([[true], [true]])
    drag()
    drag()
    expect(browserDrag.mock.calls).toEqual([[true], [true], [false]])
  })

  it('a new hold by the same owner replaces its old one', () => {
    const lost = holdPageFreeze('motion')
    const again = holdPageFreeze('motion')
    lost()
    expect(browserDrag.mock.calls).toEqual([[true], [true]])
    again()
    expect(browserDrag.mock.calls.at(-1)).toEqual([false])
  })

  it('a release that moved pages asks the thaw to wait for their new place', () => {
    const drag = holdPageFreeze('tab-drag')
    drag(true)
    expect(browserDrag.mock.calls).toEqual([[true], [false, true]])
  })
})
