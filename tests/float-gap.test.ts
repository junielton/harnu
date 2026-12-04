// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { dividerPx, floatGapPx } from '../src/renderer/src/lib/float-gap'
import { canSplit, createLayout, openTab, splitGroup } from '../src/renderer/src/lib/tab-layout'
import { minSizeOf } from '../src/renderer/src/lib/tab-groups'

/**
 * Tabs shell S-12: with Floating panels on, the space between two tab groups is `--float-gap`, read from the token
 * (never a 4px literal), and every minimum and split check counts it as real space. Off, the divider is the 1px line
 * of S-5 and nothing changes.
 */

const root = document.documentElement

afterEach(() => {
  root.removeAttribute('data-floating')
  root.style.removeProperty('--float-gap')
})

describe('the floating gap', () => {
  it('is nothing with the setting off, and the token with it on', () => {
    root.style.setProperty('--float-gap', '6px')
    expect(floatGapPx()).toBe(0)
    expect(dividerPx()).toBe(1)
    root.setAttribute('data-floating', 'on')
    expect(floatGapPx()).toBe(6)
    expect(dividerPx()).toBe(6)
  })

  it('falls back to the 1px divider when the token cannot be read', () => {
    root.setAttribute('data-floating', 'on')
    root.style.setProperty('--float-gap', 'nonsense')
    expect(floatGapPx()).toBe(0)
    expect(dividerPx()).toBe(1)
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
    expect(minSizeOf(l.root)).toEqual({ width: 561, height: 321 })
    expect(minSizeOf(l.root, 4)).toEqual({ width: 564, height: 324 })
  })

  it('refuses a split whose halves and gap do not fit', () => {
    expect(canSplit({ width: 560, height: 100 }, 'row', 4)).toBe(false)
    expect(canSplit({ width: 564, height: 100 }, 'row', 4)).toBe(true)
    expect(canSplit({ width: 100, height: 323 }, 'column', 4)).toBe(false)
    expect(canSplit({ width: 100, height: 324 }, 'column', 4)).toBe(true)
    // Without a gap the S-5 rule stands.
    expect(canSplit({ width: 560, height: 100 }, 'row')).toBe(true)
  })
})
