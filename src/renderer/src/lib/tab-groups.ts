/**
 * What the tab groups on screen read from a folder's layout (tabs shell S-5, spec "Tabs", "Splits and sizes"). Pure
 * functions over `lib/tab-layout.ts`: no Vue, no store.
 */
import {
  groupsInOrder,
  MIN_GROUP_HEIGHT,
  MIN_GROUP_WIDTH,
  MAX_RATIO,
  MIN_RATIO,
  type LayoutNode,
  type Tab,
  type TabLayout
} from './tab-layout'

/**
 * The session-host id of a group. It names the folder too, so the groups of a folder that leaves the screen
 * unregister and the next folder's groups never inherit what they asked for.
 */
export function hostIdFor(folder: string, groupId: string): string {
  return `tabs:${folder}#${groupId}`
}

/** The tab that shows session `sessionId`, if any. */
export function sessionTabOf(layout: TabLayout, sessionId: string): Tab | undefined {
  return Object.values(layout.tabs).find((t) => t.kind === 'session' && t.target === sessionId)
}

/** The session group `groupId` shows (its active tab is a session tab), else null. */
export function sessionShownBy(layout: TabLayout, groupId: string): string | null {
  const g = layout.groups[groupId]
  const tab = g?.activeTabId ? layout.tabs[g.activeTabId] : undefined
  return tab?.kind === 'session' && tab.target ? tab.target : null
}

/**
 * The session the operator works with in this layout (spec "The focused session"): the one the active group shows,
 * else the first group in tree order that shows one. `exists` skips a session the store no longer knows.
 */
export function focusedSession(
  layout: TabLayout,
  exists: (sessionId: string) => boolean = () => true
): string | null {
  const active = sessionShownBy(layout, layout.activeGroupId)
  if (active && exists(active)) return active
  for (const g of groupsInOrder(layout)) {
    const s = sessionShownBy(layout, g.id)
    if (s && exists(s)) return s
  }
  return null
}

/** Whether the layout has any tab. An empty layout lets the Folder View fill the main area (D-3). */
export function hasTabs(layout: TabLayout): boolean {
  return Object.keys(layout.tabs).length > 0
}

/**
 * The smallest box a subtree fits in with every group at least 280px by 160px. Each divider counts `divider` px: the
 * 1px line, or the floating gap (tabs shell S-12, `lib/float-gap.ts`).
 */
export function minSizeOf(node: LayoutNode, divider = 1): { width: number; height: number } {
  if (node.type === 'group') return { width: MIN_GROUP_WIDTH, height: MIN_GROUP_HEIGHT }
  const a = minSizeOf(node.first, divider)
  const b = minSizeOf(node.second, divider)
  return node.direction === 'row'
    ? { width: a.width + b.width + divider, height: Math.max(a.height, b.height) }
    : { width: Math.max(a.width, b.width), height: a.height + b.height + divider }
}

/**
 * The share a divider can give its first side: `ratio` clamped so both sides keep their minimum along the axis, in a
 * split whose two sides share `totalPx` (the divider excluded). When both minimums do not fit, the share follows
 * their proportion, so neither side is the one crushed.
 */
export function clampDividerRatio(
  ratio: number,
  totalPx: number,
  firstMinPx: number,
  secondMinPx: number
): number {
  if (!Number.isFinite(ratio) || totalPx <= 0) return Math.min(MAX_RATIO, Math.max(MIN_RATIO, 0.5))
  const lo = firstMinPx / totalPx
  const hi = 1 - secondMinPx / totalPx
  const clamped =
    lo > hi ? firstMinPx / (firstMinPx + secondMinPx) : Math.min(hi, Math.max(lo, ratio))
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, clamped))
}

/**
 * The groups whose strip runs along the top edge of the layout (tabs shell S-10, spec "Where the Topbar goes": "the
 * empty part of the top strips" drags the window): both sides of a side-by-side split, the upper side of a split
 * below. In tree order.
 */
export function topGroupIds(node: LayoutNode): string[] {
  if (node.type === 'group') return [node.groupId]
  return node.direction === 'row'
    ? [...topGroupIds(node.first), ...topGroupIds(node.second)]
    : topGroupIds(node.first)
}

/** The group in the top-left corner of the layout: its strip starts with the button that shows a hidden sidebar. */
export function cornerGroupId(node: LayoutNode): string {
  return node.type === 'group' ? node.groupId : cornerGroupId(node.first)
}

/**
 * The window's duties a group's strip takes (tabs shell S-10, AC-38). The corner (top-left) strip leaves `inset` px
 * for the macOS window buttons while the sidebar is out of the way, collapsed or hidden by an expanded view, and shows
 * the show-sidebar button when it is collapsed (an expanded view has its own way out). On macOS the empty part of
 * every top strip drags the window, but not a covered one: a maximized group is drawn over the others, which stay
 * laid out underneath, and their drag areas would win over its tabs.
 */
export function stripChrome(input: {
  corner: boolean
  top: boolean
  covered: boolean
  sidebarCollapsed: boolean
  sidebarHiddenByExpand: boolean
  mac: boolean
  inset: number
}): { room: number; showSidebar: boolean; drag: boolean } {
  const hidden = input.sidebarCollapsed || input.sidebarHiddenByExpand
  return {
    room: input.corner && hidden ? input.inset : 0,
    showSidebar: input.corner && input.sidebarCollapsed,
    drag: input.mac && input.top && !input.covered
  }
}
