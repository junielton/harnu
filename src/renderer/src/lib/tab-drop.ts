/**
 * Where a dragged tab lands (tabs shell S-11, spec "Tabs", AC-39), as pure functions over measured rectangles, so the
 * drag controller only measures the page and draws what these return.
 *
 * - Over a strip, the tab lands between two tabs: the midpoints of the tabs, clipped to the part of the list that
 *   shows, decide the slot. A tab scrolled out of view is never a landing place (Orca #27927).
 * - Over a body, the outer {@link EDGE_SHARE} of its width or height is an edge: the tab splits that group and opens
 *   on that side. The rest of the body moves the tab into that group, at the end.
 * - A drop that would change nothing (its own slot, its own group's centre, an edge of its own one-tab group) and a
 *   split that would make a group smaller than 280px by 160px are no target: nothing is drawn and nothing dropped.
 */
import { moveTab, moveTabToEdge, type GroupEdge, type TabLayout } from './tab-layout'

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface DropGeometry {
  groups: Array<{
    groupId: string
    /** The whole strip, `+`, split and dots included: a point there lands in this strip. */
    strip: Rect
    /** The part of the tab list that shows (the list scrolls). */
    list: Rect
    body: Rect
    /** The group's tabs in order, as laid out (a scrolled list puts some outside `list`). */
    tabs: Array<{ tabId: string; rect: Rect }>
  }>
}

export type DropTarget =
  | {
      kind: 'strip'
      groupId: string
      index: number
      line: { x: number; top: number; bottom: number }
    }
  | { kind: 'edge'; groupId: string; edge: GroupEdge; area: Rect }
  | { kind: 'center'; groupId: string; area: Rect }

export interface DragSubject {
  tabId: string
  fromGroupId: string
  /** Whether splitting `groupId` on `edge` keeps both halves at their minimum size. */
  sizeOk: (groupId: string, edge: GroupEdge) => boolean
}

/** The share of a body's width or height, from each edge, that splits the group. */
export const EDGE_SHARE = 0.2

const inside = (r: Rect, p: { x: number; y: number }): boolean =>
  p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom

/** The slot in a strip: the index counted without the dragged tab, and where the line is drawn. */
function stripTarget(
  g: DropGeometry['groups'][number],
  p: { x: number; y: number },
  drag: DragSubject
): DropTarget | null {
  let index = 0
  let lineX: number | null = null
  let lastRight: number | null = null
  for (const { tabId, rect } of g.tabs) {
    if (tabId === drag.tabId) continue
    const left = Math.max(rect.left, g.list.left)
    const right = Math.min(rect.right, g.list.right)
    if (right <= left) {
      // Hidden: one scrolled out on the left is before every visible slot; one on the right is after them all.
      if (rect.right <= g.list.left) index++
      continue
    }
    if (p.x < (left + right) / 2) {
      lineX = left
      break
    }
    index++
    lastRight = right
  }
  const x = lineX ?? lastRight ?? g.list.left
  if (g.groupId === drag.fromGroupId) {
    const own = g.tabs.filter((t) => t.tabId !== drag.tabId).length
    const at = g.tabs.findIndex((t) => t.tabId === drag.tabId)
    if (at >= 0 && Math.min(index, own) === at) return null
  }
  return {
    kind: 'strip',
    groupId: g.groupId,
    index,
    line: { x, top: g.strip.top, bottom: g.strip.bottom }
  }
}

function half(body: Rect, edge: GroupEdge): Rect {
  const midX = (body.left + body.right) / 2
  const midY = (body.top + body.bottom) / 2
  switch (edge) {
    case 'left':
      return { ...body, right: midX }
    case 'right':
      return { ...body, left: midX }
    case 'top':
      return { ...body, bottom: midY }
    case 'bottom':
      return { ...body, top: midY }
  }
}

/** The landing place under point `p`, or `null` where a drop would do nothing. */
export function dropTargetAt(
  geometry: DropGeometry,
  p: { x: number; y: number },
  drag: DragSubject
): DropTarget | null {
  for (const g of geometry.groups) {
    if (inside(g.strip, p)) return stripTarget(g, p, drag)
    if (!inside(g.body, p)) continue
    const own = g.groupId === drag.fromGroupId
    const width = g.body.right - g.body.left
    const height = g.body.bottom - g.body.top
    const fx = width > 0 ? (p.x - g.body.left) / width : 0.5
    const fy = height > 0 ? (p.y - g.body.top) / height : 0.5
    const near: Array<[GroupEdge, number]> = [
      ['left', fx],
      ['right', 1 - fx],
      ['top', fy],
      ['bottom', 1 - fy]
    ]
    const [edge, distance] = near.reduce((a, b) => (b[1] < a[1] ? b : a))
    if (distance < EDGE_SHARE) {
      const alone = own && g.tabs.length <= 1
      if (alone || !drag.sizeOk(g.groupId, edge)) return null
      return { kind: 'edge', groupId: g.groupId, edge, area: half(g.body, edge) }
    }
    return own ? null : { kind: 'center', groupId: g.groupId, area: { ...g.body } }
  }
  return null
}

/** The layout after dropping `tabId` on `target`; a drop that leaves the tab where it is returns `layout` itself. */
export function applyDrop(layout: TabLayout, tabId: string, target: DropTarget): TabLayout {
  const from = Object.values(layout.groups).find((g) => g.tabOrder.includes(tabId))
  if (!from || !layout.groups[target.groupId]) return layout
  switch (target.kind) {
    case 'strip': {
      if (from.id === target.groupId) {
        const at = from.tabOrder.indexOf(tabId)
        const to = Math.max(0, Math.min(target.index, from.tabOrder.length - 1))
        if (at === to) return layout
      }
      return moveTab(layout, tabId, target.groupId, target.index)
    }
    case 'center':
      return from.id === target.groupId ? layout : moveTab(layout, tabId, target.groupId)
    case 'edge':
      return moveTabToEdge(layout, tabId, target.groupId, target.edge)
  }
}
