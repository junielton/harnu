/**
 * Tabs shell S-11 — where a dragged tab lands, as pure functions (spec "Tabs", AC-39). A point over a strip lands
 * between two tabs, a point near an edge of a group's body splits that group, the rest of a body moves the tab into
 * that group; a drop where the tab already is changes nothing; a tab scrolled out of its strip is never a target.
 */
import { describe, expect, it } from 'vitest'
import {
  checkLayout,
  closeOtherTabs,
  createLayout,
  groupsInOrder,
  moveTabToEdge,
  openTab,
  splitGroup,
  type LayoutNode,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import {
  EDGE_SHARE,
  applyDrop,
  dropTargetAt,
  type DropGeometry,
  type Rect
} from '../src/renderer/src/lib/tab-drop'

function withTabs(ids: string[]): TabLayout {
  let l = createLayout()
  for (const id of ids) l = openTab(l, { id, kind: 'file', target: `/f/${id}` })
  return l
}

/** g-1 holds a, b, c; g-2 (right) holds d. */
function twoGroups(): TabLayout {
  let l = withTabs(['a', 'b', 'c', 'd'])
  l = splitGroup(l, 'g-1', 'row', { tabId: 'd' })
  return l
}

const rect = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  right: left + width,
  bottom: top + height
})

/** g-1 at x 0..600, g-2 at x 600..1200; strips 30px tall; tabs 100px wide. */
function geometry(scroll = 0, listWidth = 400): DropGeometry {
  const tabsOf = (ids: string[], x0: number): Array<{ tabId: string; rect: Rect }> =>
    ids.map((tabId, i) => ({ tabId, rect: rect(x0 + i * 100 - scroll, 0, 100, 30) }))
  return {
    groups: [
      {
        groupId: 'g-1',
        strip: rect(0, 0, 600, 30),
        list: rect(0, 0, listWidth, 30),
        body: rect(0, 30, 600, 570),
        tabs: tabsOf(['a', 'b', 'c'], 0)
      },
      {
        groupId: 'g-2',
        strip: rect(600, 0, 600, 30),
        list: rect(600, 0, 400, 30),
        body: rect(600, 30, 600, 570),
        tabs: tabsOf(['d'], 600)
      }
    ]
  }
}

const anySize = (): boolean => true

function shape(node: LayoutNode): string {
  return node.type === 'group'
    ? node.groupId
    : `${node.direction}(${shape(node.first)},${shape(node.second)})`
}

describe('moveTabToEdge', () => {
  it('opens a new group on each side of the target and keeps the tree valid', () => {
    const cases = [
      ['right', 'row(g-1,row(g-2,g-3))'],
      ['left', 'row(g-1,row(g-3,g-2))'],
      ['bottom', 'row(g-1,column(g-2,g-3))'],
      ['top', 'row(g-1,column(g-3,g-2))']
    ] as const
    for (const [edge, expected] of cases) {
      const l = moveTabToEdge(twoGroups(), 'b', 'g-2', edge)
      expect(checkLayout(l)).toEqual([])
      expect(shape(l.root)).toBe(expected)
      expect(l.groups['g-3']!.tabOrder).toEqual(['b'])
      expect(l.groups['g-1']!.tabOrder).toEqual(['a', 'c'])
      expect(l.activeGroupId).toBe('g-3')
    }
  })

  it('splits its own group when that group has other tabs', () => {
    const l = moveTabToEdge(twoGroups(), 'a', 'g-1', 'left')
    expect(checkLayout(l)).toEqual([])
    expect(shape(l.root)).toBe('row(row(g-3,g-1),g-2)')
    expect(l.groups['g-3']!.tabOrder).toEqual(['a'])
  })

  it('takes away the group the move empties', () => {
    const l = moveTabToEdge(twoGroups(), 'd', 'g-1', 'bottom')
    expect(checkLayout(l)).toEqual([])
    expect(shape(l.root)).toBe('column(g-1,g-3)')
    expect(l.groups['g-2']).toBeUndefined()
  })

  it('leaves the layout as it is for its own one-tab group, an unknown tab or group', () => {
    const l = twoGroups()
    expect(moveTabToEdge(l, 'd', 'g-2', 'right')).toBe(l)
    expect(moveTabToEdge(l, 'nope', 'g-2', 'right')).toBe(l)
    expect(moveTabToEdge(l, 'a', 'g-9', 'right')).toBe(l)
  })
})

describe('closeOtherTabs', () => {
  it('keeps only the tab in its group and leaves other groups alone', () => {
    const l = closeOtherTabs(twoGroups(), 'b')
    expect(checkLayout(l)).toEqual([])
    expect(l.groups['g-1']!.tabOrder).toEqual(['b'])
    expect(l.groups['g-1']!.activeTabId).toBe('b')
    expect(l.groups['g-2']!.tabOrder).toEqual(['d'])
    expect(Object.keys(l.tabs).sort()).toEqual(['b', 'd'])
  })
})

describe('dropTargetAt', () => {
  const drag = { tabId: 'a', fromGroupId: 'g-1', sizeOk: anySize }

  it('lands between two tabs of a strip, counted without the dragged tab', () => {
    // Right half of c: after c. Without a, c is at index 1, so after it is index 2.
    const t = dropTargetAt(geometry(), { x: 280, y: 15 }, drag)
    expect(t).toMatchObject({ kind: 'strip', groupId: 'g-1', index: 2 })
    expect(t?.kind === 'strip' && t.line.x).toBe(300)
    // Left half of d, another group: before d.
    expect(dropTargetAt(geometry(), { x: 610, y: 15 }, drag)).toMatchObject({
      kind: 'strip',
      groupId: 'g-2',
      index: 0
    })
    // The empty part of a strip: its end.
    expect(dropTargetAt(geometry(), { x: 900, y: 15 }, drag)).toMatchObject({
      kind: 'strip',
      groupId: 'g-2',
      index: 1
    })
  })

  it('hidden tabs of a scrolled strip are not targets', () => {
    // Scrolled by 150: a is at -150..-50 (hidden), b at -50..50 (half hidden), c at 50..150.
    const g = geometry(150, 400)
    // d comes from the other group, so every tab of this strip counts.
    const d = { tabId: 'd', fromGroupId: 'g-2', sizeOk: anySize }
    // x 10 is over the visible part of b: its midpoint is taken from what shows (0..50 → 25), so x 10 is before b
    // (index 1: a, scrolled out on the left, is before every visible slot).
    expect(dropTargetAt(g, { x: 10, y: 15 }, d)).toMatchObject({ kind: 'strip', index: 1 })
    // x 30 is past the visible midpoint of b: after b.
    expect(dropTargetAt(g, { x: 30, y: 15 }, d)).toMatchObject({ kind: 'strip', index: 2 })
    // a is never reachable: no point gives index 0 except before the first visible tab, which is b.
    for (let x = 0; x < 400; x += 5) {
      const t = dropTargetAt(g, { x, y: 15 }, d)
      expect(t?.kind === 'strip' && t.index).not.toBe(0)
    }
  })

  it('splits near an edge of a body and moves into the group elsewhere', () => {
    const at = (x: number, y: number): ReturnType<typeof dropTargetAt> =>
      dropTargetAt(geometry(), { x, y }, drag)
    const share = EDGE_SHARE * 600
    expect(at(600 + share - 4, 300)).toMatchObject({ kind: 'edge', groupId: 'g-2', edge: 'left' })
    expect(at(600 + share + 4, 300)).toMatchObject({ kind: 'center', groupId: 'g-2' })
    expect(at(1195, 300)).toMatchObject({ kind: 'edge', groupId: 'g-2', edge: 'right' })
    expect(at(900, 40)).toMatchObject({ kind: 'edge', groupId: 'g-2', edge: 'top' })
    expect(at(900, 595)).toMatchObject({ kind: 'edge', groupId: 'g-2', edge: 'bottom' })
    // The area drawn for an edge is that half of the body.
    const right = at(1195, 300)
    expect(right?.kind === 'edge' && right.area).toEqual(rect(900, 30, 300, 570))
  })

  it('draws nothing where a drop would change nothing or break the minimum size', () => {
    // The centre of its own group.
    expect(dropTargetAt(geometry(), { x: 300, y: 300 }, drag)).toBeNull()
    // Its own place in its strip.
    expect(dropTargetAt(geometry(), { x: 40, y: 15 }, drag)).toBeNull()
    // An edge of its own one-tab group.
    const lone = { tabId: 'd', fromGroupId: 'g-2', sizeOk: anySize }
    expect(dropTargetAt(geometry(), { x: 1195, y: 300 }, lone)).toBeNull()
    // A split the size refuses.
    const small = { ...drag, sizeOk: (): boolean => false }
    expect(dropTargetAt(geometry(), { x: 1195, y: 300 }, small)).toBeNull()
    // Outside every group.
    expect(dropTargetAt(geometry(), { x: 1300, y: 300 }, drag)).toBeNull()
  })
})

describe('applyDrop', () => {
  it('a drop on its own place is no change', () => {
    const l = twoGroups()
    // a is at index 0 of g-1: dropping it at index 0 of g-1 (counted without it) changes nothing.
    expect(
      applyDrop(l, 'a', {
        kind: 'strip',
        groupId: 'g-1',
        index: 0,
        line: { x: 0, top: 0, bottom: 30 }
      })
    ).toBe(l)
    expect(applyDrop(l, 'a', { kind: 'center', groupId: 'g-1', area: rect(0, 0, 1, 1) })).toBe(l)
    expect(
      applyDrop(l, 'd', { kind: 'edge', groupId: 'g-2', edge: 'right', area: rect(0, 0, 1, 1) })
    ).toBe(l)
  })

  it('reorders, moves and splits', () => {
    const line = { x: 0, top: 0, bottom: 30 }
    const area = rect(0, 0, 1, 1)
    const reordered = applyDrop(twoGroups(), 'a', { kind: 'strip', groupId: 'g-1', index: 2, line })
    expect(reordered.groups['g-1']!.tabOrder).toEqual(['b', 'c', 'a'])
    const moved = applyDrop(twoGroups(), 'b', { kind: 'center', groupId: 'g-2', area })
    expect(moved.groups['g-2']!.tabOrder).toEqual(['d', 'b'])
    expect(moved.groups['g-2']!.activeTabId).toBe('b')
    const split = applyDrop(twoGroups(), 'c', {
      kind: 'edge',
      groupId: 'g-2',
      edge: 'bottom',
      area
    })
    expect(groupsInOrder(split).map((g) => g.tabOrder)).toEqual([['a', 'b'], ['d'], ['c']])
    for (const l of [reordered, moved, split]) expect(checkLayout(l)).toEqual([])
  })
})
