// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { floatGapPx } from '../src/renderer/src/lib/float-gap'
import { canSplit, createLayout, openTab, splitGroup } from '../src/renderer/src/lib/tab-layout'
import { minSizeOf } from '../src/renderer/src/lib/tab-groups'

const root = document.documentElement

afterEach(() => {
  root.style.removeProperty('--float-gap')
})

describe('the floating gap', () => {
  it('reads its width from the stylesheet token', () => {
    root.style.setProperty('--float-gap', '6px')
    expect(floatGapPx()).toBe(6)
  })

  it('returns zero when a stylesheet does not supply a usable gap', () => {
    root.style.setProperty('--float-gap', 'nonsense')
    expect(floatGapPx()).toBe(0)
  })

  it('counts the divider at its thickness in the minimum size of a subtree', () => {
    let l = openTab(
      openTab(openTab(createLayout(), { kind: 'session', target: 's1' }), {
        kind: 'session',
        target: 's2'
      }),
      {
        kind: 'session',
        target: 's3'
      }
    )
    l = splitGroup(l, 'g-1', 'row')
    l = splitGroup(l, 'g-2', 'column', { tabId: undefined })
    expect(minSizeOf(l.root, 4)).toEqual({ width: 564, height: 324 })
  })

  it('refuses a split whose halves and gap do not fit', () => {
    expect(canSplit({ width: 560, height: 100 }, 'row', 4)).toBe(false)
    expect(canSplit({ width: 564, height: 100 }, 'row', 4)).toBe(true)
    expect(canSplit({ width: 100, height: 323 }, 'column', 4)).toBe(false)
    expect(canSplit({ width: 100, height: 324 }, 'column', 4)).toBe(true)
  })
})
