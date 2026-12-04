/**
 * Where a tab an agent opens goes (tabs shell S-7, spec "Tabs" → "Opened by an agent", D-2). Pure.
 *
 * An agent's tab never takes the focus, never changes the active group and never covers what a group shows. It goes to
 * the group used last that is not the active one, behind the tab that group shows. With a single group that shows
 * something, a second group opens on the right and shows it (D-2), unless that would make a group narrower than
 * `MIN_GROUP_WIDTH` (spec "Splits and sizes"): then it goes behind the tab the group shows. A single group that shows
 * nothing takes it, since it covers nothing. A target that already has a tab is left where it is: it only gets the mark (`pane-tab-sync.ts`).
 */
import {
  canSplit,
  findTabByTarget,
  groupsInOrder,
  openTab,
  openTabInNewGroup,
  type TabInput,
  type TabLayout
} from './tab-layout'

/**
 * The group an agent's tab goes to: the first of `recent` (groups most recently active first) that exists and is not
 * the active one, else the group after the active one in tree order, else the one before. `null` with a single group.
 */
export function agentGroupOf(layout: TabLayout, recent: readonly string[]): string | null {
  const active = layout.activeGroupId
  const used = recent.find((id) => id !== active && !!layout.groups[id])
  if (used) return used
  const order = groupsInOrder(layout)
  const at = order.findIndex((g) => g.id === active)
  return (order[at + 1] ?? order[at - 1])?.id ?? null
}

/**
 * Place `input`, an agent's tab, in `layout` by the rules above. `room` is the size of the active group on screen; with
 * no size (the folder is not on screen) a single group is split.
 */
export function placeAgentTab(
  layout: TabLayout,
  input: TabInput,
  recent: readonly string[],
  room?: { width: number; height: number }
): TabLayout {
  if (findTabByTarget(layout, input)) return layout
  const groupId = agentGroupOf(layout, recent)
  if (groupId) return openTab(layout, input, { groupId, focus: false })
  const only = layout.groups[layout.activeGroupId]!
  if (only.tabOrder.length === 0) return openTab(layout, input, { focus: false })
  if (room && !canSplit(room, 'row'))
    return openTab(layout, input, { groupId: only.id, focus: false })
  return openTabInNewGroup(layout, input, only.id)
}
