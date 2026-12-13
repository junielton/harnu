import { describe, it, expect } from 'vitest'
import {
  checkLayout,
  createLayout,
  focusGroup,
  openTab,
  splitGroup,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import {
  clampDividerRatio,
  focusedSession,
  hasTabs,
  hostIdFor,
  minSizeOf,
  sessionShownBy,
  sessionTabOf
} from '../src/renderer/src/lib/tab-groups'

/** Tabs shell S-5: what the groups on screen read from a folder's layout. */

const session = (l: TabLayout, id: string, groupId?: string): TabLayout =>
  openTab(l, { kind: 'session', target: id }, { groupId })

describe('tab groups', () => {
  it('names a host by folder and group', () => {
    expect(hostIdFor('/work/acme', 'g-1')).toBe('tabs:/work/acme#g-1')
    expect(hostIdFor('/work/acme', 'g-1')).not.toBe(hostIdFor('/work/portal', 'g-1'))
  })

  it('reads the session each group shows and the focused one', () => {
    let l = session(session(createLayout(), 's1'), 's2')
    l = splitGroup(l, 'g-1', 'row') // s2 moves right, g-2 is active
    expect(sessionShownBy(l, 'g-1')).toBe('s1')
    expect(sessionShownBy(l, 'g-2')).toBe('s2')
    expect(focusedSession(l)).toBe('s2')
    expect(focusedSession(l, (id) => id !== 's2')).toBe('s1')
    expect(sessionTabOf(l, 's1')?.kind).toBe('session')
    expect(sessionTabOf(l, 'nope')).toBeUndefined()
    expect(hasTabs(l)).toBe(true)
    expect(hasTabs(createLayout())).toBe(false)
  })

  it('a click in a group makes it the active group and keeps the tab it shows', () => {
    let l = session(session(createLayout(), 's1'), 's2')
    l = splitGroup(l, 'g-1', 'row')
    const next = focusGroup(l, 'g-1')
    expect(next.activeGroupId).toBe('g-1')
    expect(sessionShownBy(next, 'g-1')).toBe('s1')
    expect(checkLayout(next)).toEqual([])
    expect(focusGroup(next, 'g-1')).toBe(next)
    expect(focusGroup(next, 'g-9')).toBe(next)
  })

  it('sums the minimum size of a subtree along its splits', () => {
    let l = session(session(session(createLayout(), 's1'), 's2'), 's3')
    l = splitGroup(l, 'g-1', 'row')
    l = splitGroup(l, 'g-2', 'column', { tabId: undefined })
    expect(minSizeOf({ type: 'group', groupId: 'g-1' }, 4)).toEqual({ width: 280, height: 160 })
    // g-1 | (g-2 over g-3): two widths side by side, two heights stacked on the right.
    expect(minSizeOf(l.root, 4)).toEqual({ width: 564, height: 324 })
  })

  it('clamps a divider so both sides keep their minimum', () => {
    expect(clampDividerRatio(0.5, 1000, 280, 280)).toBe(0.5)
    expect(clampDividerRatio(0.01, 1000, 280, 280)).toBeCloseTo(0.28)
    expect(clampDividerRatio(0.99, 1000, 280, 280)).toBeCloseTo(0.72)
    // Not enough room for both: the share follows their minimums, neither side is crushed to nothing.
    expect(clampDividerRatio(0.9, 400, 280, 561)).toBeCloseTo(280 / 841)
    expect(clampDividerRatio(Number.NaN, 1000, 280, 280)).toBe(0.5)
  })
})
