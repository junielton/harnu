/**
 * The tab layout of one folder (tabs shell S-1, spec `docs/specs/2026-12-02-tabs-shell/spec.md`, ADR 0027): a binary
 * split tree whose leaves are tab groups. A group is one tab strip and the body under it; it holds the order of its
 * tabs, its active tab and the tabs it showed most recently.
 *
 * Every operation here is a pure function: it never changes the layout it is given and returns a new one. Ids are
 * minted deterministically (the smallest free `g-<n>`, `s-<n>`, `t-<n>`), so the same call always gives the same
 * result. No Vue and no Electron: the renderer store and, later, main can both run these.
 *
 * The invariants every operation keeps are spelled out in {@link checkLayout}.
 */

import { ARTIFACT_ID_RE } from '../../../shared/artifacts'
export type TabKind =
  | 'session'
  | 'review-companion'
  | 'terminal'
  | 'browser'
  | 'file'
  | 'canvas'
  | 'memory'
  | 'explorer'
  | 'walk'
  | 'walks'
  | 'roadmap'
  | 'pr-stack'
  | 'review'

export const TAB_KINDS: readonly TabKind[] = [
  'session',
  'review-companion',
  'terminal',
  'browser',
  'file',
  'canvas',
  'memory',
  'explorer',
  'walk',
  'walks',
  'roadmap',
  'pr-stack',
  'review'
]

export interface Tab {
  /** Unique in the layout. An imported side pane keeps its pane id (`h-…`), which is also its PTY or browser id. */
  id: string
  kind: TabKind
  /** What the tab shows: a session id, a file path, a folder. Absent for terminals, browsers and the folder views. */
  target?: string
  /** State the tab's body keeps (a browser's address and pages, a walk's ids). Not read by the tree. */
  payload?: Record<string, unknown>
  openedBy?: 'operator' | 'agent'
  /** The session whose agent opened it last (ADR-0031). Absent: unknown, or the operator opened it. */
  ownerSessionId?: string
  /** The record of what this tab shows, in the repo's artifact store (artifacts S-3). */
  artifactId?: string
  /** Epoch ms of the last time an agent showed this target. */
  openedAt?: number
  /**
   * A preview tab (T3, design.md §6 "Preview tabs"): a file the operator single-clicked in the Explorer. A group holds
   * at most one; the next single click replaces its file, and it is pinned (this field goes) by a double click, an edit
   * or a move to another group. Only {@link PREVIEW_KINDS} carry it.
   */
  preview?: true
}

/** The kinds a preview tab can be: the file-backed ones. */
export const PREVIEW_KINDS: readonly TabKind[] = ['file', 'canvas']

export type TabInput = Omit<Tab, 'id'> & { id?: string }

export type SplitDirection = 'row' | 'column'

/** `row` puts `first` left of `second` (split right); `column` puts it above (split down). */
export type LayoutNode =
  | { type: 'group'; groupId: string }
  | {
      type: 'split'
      id: string
      direction: SplitDirection
      /** The share of `first`, in `[MIN_RATIO, MAX_RATIO]`. */
      ratio: number
      first: LayoutNode
      second: LayoutNode
    }

export interface TabGroup {
  id: string
  tabOrder: string[]
  /** `null` only while the group has no tab. */
  activeTabId: string | null
  /** The tabs of this group, most recently shown first: closing the active tab shows the first one left. */
  recentTabIds: string[]
  /** Opened empty by splitting a group of one tab: allowed to stay empty until it receives a tab. */
  openedEmpty?: true
}

export interface TabLayout {
  version: 1
  root: LayoutNode
  groups: Record<string, TabGroup>
  tabs: Record<string, Tab>
  /** The group focused last. */
  activeGroupId: string
  /** The side panes of `helpers.json` were imported once (spec "Saved layout"). */
  importedHelpers?: true
}

export const MIN_GROUP_WIDTH = 280
export const MIN_GROUP_HEIGHT = 160
export const MIN_RATIO = 0.05
export const MAX_RATIO = 0.95
export const DEFAULT_RATIO = 0.5

/* ---- Small helpers ------------------------------------------------------------------------------- */

/** A deep copy. JSON is enough (a layout is plain data) and also copies a Vue reactive proxy. */
function clone(l: TabLayout): TabLayout {
  return JSON.parse(JSON.stringify(l)) as TabLayout
}

function mint(prefix: string, taken: (id: string) => boolean): string {
  for (let n = 1; ; n++) {
    const id = `${prefix}-${n}`
    if (!taken(id)) return id
  }
}

function leaves(node: LayoutNode): string[] {
  return node.type === 'group' ? [node.groupId] : [...leaves(node.first), ...leaves(node.second)]
}

function splitIds(node: LayoutNode): string[] {
  return node.type === 'group' ? [] : [node.id, ...splitIds(node.first), ...splitIds(node.second)]
}

function groupOf(l: TabLayout, tabId: string): TabGroup | undefined {
  return Object.values(l.groups).find((g) => g.tabOrder.includes(tabId))
}

function touch(g: TabGroup, tabId: string): void {
  g.activeTabId = tabId
  g.recentTabIds = [tabId, ...g.recentTabIds.filter((id) => id !== tabId)]
}

/** Take `tabId` out of `g`; when it was the active tab, show the tab used before it, else a neighbour. */
function detach(g: TabGroup, tabId: string): void {
  const index = g.tabOrder.indexOf(tabId)
  if (index < 0) return
  g.tabOrder.splice(index, 1)
  g.recentTabIds = g.recentTabIds.filter((id) => id !== tabId)
  if (g.activeTabId !== tabId) return
  g.activeTabId =
    g.recentTabIds.find((id) => g.tabOrder.includes(id)) ??
    g.tabOrder[index] ??
    g.tabOrder[index - 1] ??
    null
  if (g.activeTabId !== null) touch(g, g.activeTabId)
}

/** Drop a group from the tree; its sibling takes the split's place and, if it was the active group, the focus. */
function removeGroup(l: TabLayout, groupId: string): void {
  let promoted: LayoutNode | null = null
  const prune = (node: LayoutNode): LayoutNode | null => {
    if (node.type === 'group') return node.groupId === groupId ? null : node
    const first = prune(node.first)
    const second = prune(node.second)
    if (first && second) return { ...node, first, second }
    promoted = first ?? second
    return promoted
  }
  const root = prune(l.root)
  if (!root) return // the only group is never removed
  l.root = root
  delete l.groups[groupId]
  if (l.activeGroupId === groupId) {
    l.activeGroupId = leaves(promoted ?? root)[0] ?? leaves(root)[0]!
  }
}

/** Remove `groupId` when it has no tab left and is not the only group (spec "After a close"). */
function dropIfEmpty(l: TabLayout, groupId: string): void {
  const g = l.groups[groupId]
  if (g && g.tabOrder.length === 0 && Object.keys(l.groups).length > 1) removeGroup(l, groupId)
}

function replaceLeaf(node: LayoutNode, groupId: string, by: LayoutNode): LayoutNode {
  if (node.type === 'group') return node.groupId === groupId ? by : node
  return {
    ...node,
    first: replaceLeaf(node.first, groupId, by),
    second: replaceLeaf(node.second, groupId, by)
  }
}

function clampRatio(ratio: number): number {
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio))
}

/** Add `input` to `l.tabs` (in no group yet), keeping its id when it is free; returns the id. */
function addTab(l: TabLayout, input: TabInput): string {
  const id =
    typeof input.id === 'string' && input.id !== '' && !l.tabs[input.id]
      ? input.id
      : mint('t', (x) => x in l.tabs)
  const tab: Tab = { id, kind: input.kind }
  if (input.target !== undefined) tab.target = input.target
  if (input.payload !== undefined) tab.payload = JSON.parse(JSON.stringify(input.payload))
  if (input.openedBy !== undefined) tab.openedBy = input.openedBy
  if (input.ownerSessionId !== undefined) tab.ownerSessionId = input.ownerSessionId
  if (input.openedAt !== undefined) tab.openedAt = input.openedAt
  if (input.artifactId !== undefined) tab.artifactId = input.artifactId
  if (input.preview === true && PREVIEW_KINDS.includes(input.kind)) tab.preview = true
  l.tabs[id] = tab
  return id
}

/* ---- Queries -------------------------------------------------------------------------------------- */

/**
 * What makes two tabs the same (spec "One tab per target"): `null` for terminals and browsers, which open a new tab
 * each time; otherwise the kind and its target, or the kind alone for a view of the folder.
 */
export function targetKey(tab: Pick<Tab, 'kind' | 'target'>): string | null {
  if (tab.kind === 'terminal' || tab.kind === 'browser') return null
  return tab.target ? `${tab.kind}:${tab.target}` : tab.kind
}

/** The tab that already shows the same target as `tab`, if any. */
export function findTabByTarget(l: TabLayout, tab: Pick<Tab, 'kind' | 'target'>): Tab | undefined {
  const key = targetKey(tab)
  if (key === null) return undefined
  return Object.values(l.tabs).find((t) => targetKey(t) === key)
}

/** The groups in tree order: left to right, top to bottom. */
export function groupsInOrder(l: TabLayout): TabGroup[] {
  return leaves(l.root).map((id) => l.groups[id]!)
}

/**
 * Whether a group of `size` px can split in `direction` with both halves at least 280px wide (`row`) or 160px tall
 * (`column`), and `gap` px between them (the floating gap, tabs shell S-12). Only the divided side counts: a split
 * never makes the other one smaller.
 */
export function canSplit(
  size: { width: number; height: number },
  direction: SplitDirection,
  gap = 0
): boolean {
  return direction === 'row'
    ? size.width >= 2 * MIN_GROUP_WIDTH + gap
    : size.height >= 2 * MIN_GROUP_HEIGHT + gap
}

/** Every broken invariant, in words; an empty list is a valid layout. */
export function checkLayout(l: TabLayout): string[] {
  const problems: string[] = []
  const inTree = leaves(l.root)
  const groupIds = Object.keys(l.groups)
  if (new Set(inTree).size !== inTree.length) problems.push('a group is in the tree twice')
  for (const id of inTree) if (!l.groups[id]) problems.push(`tree names unknown group ${id}`)
  for (const id of groupIds)
    if (!inTree.includes(id)) problems.push(`group ${id} is not in the tree`)
  const sIds = splitIds(l.root)
  if (new Set(sIds).size !== sIds.length) problems.push('a split id is used twice')
  const walk = (node: LayoutNode): void => {
    if (node.type === 'group') return
    if (node.direction !== 'row' && node.direction !== 'column') {
      problems.push(`split ${node.id} has no direction`)
    }
    if (!Number.isFinite(node.ratio) || node.ratio < MIN_RATIO || node.ratio > MAX_RATIO) {
      problems.push(`split ${node.id} has ratio ${node.ratio}`)
    }
    walk(node.first)
    walk(node.second)
  }
  walk(l.root)
  if (!l.groups[l.activeGroupId]) problems.push('the active group does not exist')

  const seen = new Map<string, string>()
  for (const g of Object.values(l.groups)) {
    if (g.id === undefined || l.groups[g.id] !== g) problems.push(`group ${g.id} is filed wrong`)
    for (const tabId of g.tabOrder) {
      if (!l.tabs[tabId]) problems.push(`group ${g.id} lists unknown tab ${tabId}`)
      const other = seen.get(tabId)
      if (other !== undefined) problems.push(`tab ${tabId} is in ${other} and ${g.id}`)
      seen.set(tabId, g.id)
    }
    if (g.tabOrder.length === 0) {
      if (g.activeTabId !== null) problems.push(`empty group ${g.id} has an active tab`)
      if (groupIds.length > 1 && !g.openedEmpty) problems.push(`group ${g.id} is empty`)
    } else if (g.activeTabId === null || !g.tabOrder.includes(g.activeTabId)) {
      problems.push(`group ${g.id} shows no tab of its own`)
    }
    if (g.recentTabIds.some((id) => !g.tabOrder.includes(id))) {
      problems.push(`group ${g.id} remembers a tab it does not have`)
    }
    if (g.tabOrder.filter((id) => l.tabs[id]?.preview).length > 1) {
      problems.push(`group ${g.id} has more than one preview tab`)
    }
  }
  const keys = new Set<string>()
  for (const tab of Object.values(l.tabs)) {
    if (!seen.has(tab.id)) problems.push(`tab ${tab.id} is in no group`)
    if (!TAB_KINDS.includes(tab.kind)) problems.push(`tab ${tab.id} has kind ${String(tab.kind)}`)
    if (tab.preview && !PREVIEW_KINDS.includes(tab.kind)) {
      problems.push(`tab ${tab.id} of kind ${tab.kind} is a preview`)
    }
    const key = targetKey(tab)
    if (key !== null) {
      if (keys.has(key)) problems.push(`two tabs show ${key}`)
      keys.add(key)
    }
  }
  return problems
}

/* ---- Operations ----------------------------------------------------------------------------------- */

/** One empty group. */
export function createLayout(): TabLayout {
  return {
    version: 1,
    root: { type: 'group', groupId: 'g-1' },
    groups: { 'g-1': { id: 'g-1', tabOrder: [], activeTabId: null, recentTabIds: [] } },
    tabs: {},
    activeGroupId: 'g-1'
  }
}

/**
 * Open a tab right of the active tab of `groupId` (default: the active group). A target that already has a tab is
 * focused instead. With `focus: false` (a tab an agent opens) neither the active group nor the tab the group shows
 * changes, unless the group showed nothing.
 */
export function openTab(
  layout: TabLayout,
  input: TabInput,
  opts: { groupId?: string; focus?: boolean } = {}
): TabLayout {
  const focus = opts.focus !== false
  const existing = findTabByTarget(layout, input)
  if (existing) return focus ? focusTab(layout, existing.id) : layout
  const l = clone(layout)
  const groupId = opts.groupId && l.groups[opts.groupId] ? opts.groupId : l.activeGroupId
  const g = l.groups[groupId]!
  const id = addTab(l, input)
  const at = g.activeTabId === null ? g.tabOrder.length : g.tabOrder.indexOf(g.activeTabId) + 1
  g.tabOrder.splice(at, 0, id)
  delete g.openedEmpty
  if (focus) {
    touch(g, id)
    l.activeGroupId = groupId
  } else if (g.activeTabId === null) {
    touch(g, id)
  } else {
    g.recentTabIds.push(id)
  }
  return l
}

/** The agent showed `tabId` again: its owner and time are those of this open. Unchanged → the same layout. */
export function setTabOwner(
  layout: TabLayout,
  tabId: string,
  from: Pick<Tab, 'ownerSessionId' | 'openedAt' | 'artifactId'>
): TabLayout {
  const tab = layout.tabs[tabId]
  // A show with no id (not recorded) keeps the one the tab has.
  const artifactId = from.artifactId ?? tab?.artifactId
  if (
    !tab ||
    (tab.ownerSessionId === from.ownerSessionId &&
      tab.openedAt === from.openedAt &&
      tab.artifactId === artifactId)
  )
    return layout
  const l = clone(layout)
  const next = l.tabs[tabId]!
  if (artifactId !== undefined) next.artifactId = artifactId
  if (from.ownerSessionId === undefined) delete next.ownerSessionId
  else next.ownerSessionId = from.ownerSessionId
  if (from.openedAt !== undefined) next.openedAt = from.openedAt
  return l
}

/** Main found the record of what `tabId` shows. Unknown tab or the same id → the same layout. */
export function setTabArtifact(layout: TabLayout, tabId: string, artifactId: string): TabLayout {
  if (!ARTIFACT_ID_RE.test(artifactId)) return layout
  const tab = layout.tabs[tabId]
  if (!tab || tab.artifactId === artifactId) return layout
  const l = clone(layout)
  l.tabs[tabId]!.artifactId = artifactId
  return l
}

/** A session changed id: the tabs it owns follow it. None → the same layout. */
export function rekeyTabOwners(layout: TabLayout, fromId: string, toId: string): TabLayout {
  if (!Object.values(layout.tabs).some((t) => t.ownerSessionId === fromId)) return layout
  const l = clone(layout)
  for (const tab of Object.values(l.tabs)) {
    if (tab.ownerSessionId === fromId) tab.ownerSessionId = toId
  }
  return l
}

/**
 * Open a tab in a new group right of `besideGroupId`, shown there (tabs shell S-7, D-2: an agent's tab in a folder with
 * a single group). The active group stays the one it was, unless `focus` is true. A target that already has a tab, or
 * a group that does not exist, leaves the layout as it is.
 */
export function openTabInNewGroup(
  layout: TabLayout,
  input: TabInput,
  besideGroupId: string,
  opts: { focus?: boolean } = {}
): TabLayout {
  if (!layout.groups[besideGroupId] || findTabByTarget(layout, input)) return layout
  const l = clone(layout)
  const id = addTab(l, input)
  const groupId = mint('g', (x) => x in l.groups)
  const group: TabGroup = { id: groupId, tabOrder: [id], activeTabId: null, recentTabIds: [] }
  touch(group, id)
  l.groups[groupId] = group
  const taken = new Set(splitIds(l.root))
  l.root = replaceLeaf(l.root, besideGroupId, {
    type: 'split',
    id: mint('s', (x) => taken.has(x)),
    direction: 'row',
    ratio: DEFAULT_RATIO,
    first: { type: 'group', groupId: besideGroupId },
    second: { type: 'group', groupId }
  })
  if (opts.focus === true) l.activeGroupId = groupId
  return l
}

/** Show `tabId` in its group and make that group the active one. */
export function focusTab(layout: TabLayout, tabId: string): TabLayout {
  if (!groupOf(layout, tabId)) return layout
  const l = clone(layout)
  const g = groupOf(l, tabId)!
  touch(g, tabId)
  l.activeGroupId = g.id
  return l
}

/** The preview tab of `groupId`, if it has one. */
export function previewTabOf(l: TabLayout, groupId: string): string | undefined {
  return l.groups[groupId]?.tabOrder.find((id) => l.tabs[id]?.preview === true)
}

/**
 * Open `input` as the preview tab of `groupId` (default: the active group), focused (T3, an Explorer single click).
 * The group's preview tab, when it has one, is replaced in place: the new tab takes its slot and the old one is gone.
 * Without one, the tab opens as {@link openTab} opens it, marked preview. A target that already has a tab is only
 * focused, preview or pinned as it was. A kind that cannot be a preview opens as a normal tab.
 */
export function openPreviewTab(
  layout: TabLayout,
  input: TabInput,
  opts: { groupId?: string } = {}
): TabLayout {
  if (!PREVIEW_KINDS.includes(input.kind)) return openTab(layout, input, opts)
  const existing = findTabByTarget(layout, input)
  if (existing) return focusTab(layout, existing.id)
  const groupId = opts.groupId && layout.groups[opts.groupId] ? opts.groupId : layout.activeGroupId
  const old = previewTabOf(layout, groupId)
  if (old === undefined) return openTab(layout, { ...input, preview: true }, { groupId })
  const l = clone(layout)
  const g = l.groups[groupId]!
  delete l.tabs[old]
  const id = addTab(l, { ...input, preview: true })
  g.tabOrder[g.tabOrder.indexOf(old)] = id
  g.recentTabIds = g.recentTabIds.filter((x) => x !== old)
  touch(g, id)
  l.activeGroupId = groupId
  return l
}

/**
 * Open an Explorer single click's preview (T3). When the active group shows the Explorer, the preview goes to the most
 * recently used other group (`recentGroupIds`, most recent first; then any other group, such as the one the last
 * preview opened), or to a new group right of the Explorer when there is none, and the Explorer's group stays the active one: the Explorer stays on screen, so the next click, and the
 * second click of a double click, reach the tree. Otherwise it is {@link openPreviewTab} in the active group.
 */
export function openExplorerPreview(
  layout: TabLayout,
  input: TabInput,
  recentGroupIds: readonly string[]
): TabLayout {
  const here = layout.activeGroupId
  const shown = layout.groups[here]?.activeTabId
  if (!shown || layout.tabs[shown]?.kind !== 'explorer') return openPreviewTab(layout, input)
  if (findTabByTarget(layout, input)) return openPreviewTab(layout, input)
  const others = [...recentGroupIds, ...Object.keys(layout.groups)]
  const other = others.find((g) => g !== here && layout.groups[g])
  if (other === undefined) {
    const preview = PREVIEW_KINDS.includes(input.kind)
      ? { ...input, preview: true as const }
      : input
    return openTabInNewGroup(layout, preview, here)
  }
  const l = openPreviewTab(layout, input, { groupId: other })
  return l.activeGroupId === here ? l : { ...l, activeGroupId: here }
}

/** Pin `tabId`: a preview tab becomes a normal tab (T3). Any other tab leaves the layout as it is. */
export function pinTab(layout: TabLayout, tabId: string): TabLayout {
  if (!layout.tabs[tabId]?.preview) return layout
  const l = clone(layout)
  delete l.tabs[tabId]!.preview
  return l
}

/** Make `groupId` the active group (a click in its body), keeping the tab it shows. */
export function focusGroup(layout: TabLayout, groupId: string): TabLayout {
  if (!layout.groups[groupId] || layout.activeGroupId === groupId) return layout
  const l = clone(layout)
  l.activeGroupId = groupId
  return l
}

/** Close a tab: its group shows the tab used before; an emptied group goes unless it is the last one. */
export function closeTab(layout: TabLayout, tabId: string): TabLayout {
  if (!groupOf(layout, tabId)) return layout
  const l = clone(layout)
  const g = groupOf(l, tabId)!
  detach(g, tabId)
  delete l.tabs[tabId]
  dropIfEmpty(l, g.id)
  return l
}

/**
 * Move a tab to `index` of `toGroupId` (default: its end), and show it there. `index` counts the destination's tabs
 * without the moved one. A group the move empties goes away.
 */
export function moveTab(
  layout: TabLayout,
  tabId: string,
  toGroupId: string,
  index?: number
): TabLayout {
  if (!groupOf(layout, tabId) || !layout.groups[toGroupId]) return layout
  const l = clone(layout)
  const from = groupOf(l, tabId)!
  const to = l.groups[toGroupId]!
  if (from === to) {
    from.tabOrder.splice(from.tabOrder.indexOf(tabId), 1)
  } else {
    detach(from, tabId)
    // A preview tab that leaves its group is kept (T3): a group never holds two previews.
    delete l.tabs[tabId]!.preview
  }
  const at = Math.max(0, Math.min(index ?? to.tabOrder.length, to.tabOrder.length))
  to.tabOrder.splice(at, 0, tabId)
  delete to.openedEmpty
  touch(to, tabId)
  l.activeGroupId = to.id
  if (from !== to) dropIfEmpty(l, from.id)
  return l
}

/**
 * Split a group: a new group opens right of it (`row`) or below it (`column`), or before it with `before`, and becomes
 * the active group. It takes `tabId` (default: the active tab) when the group has more than one tab, and opens empty
 * when the group has one. A group with no tab, or a one-tab group split by that tab, is left as it is.
 */
export function splitGroup(
  layout: TabLayout,
  groupId: string,
  direction: SplitDirection,
  opts: { tabId?: string; before?: boolean } = {}
): TabLayout {
  const source = layout.groups[groupId]
  if (!source || source.tabOrder.length === 0) return layout
  if (opts.tabId !== undefined) {
    if (!source.tabOrder.includes(opts.tabId) || source.tabOrder.length === 1) return layout
  }
  const l = clone(layout)
  const g = l.groups[groupId]!
  const newId = mint('g', (x) => x in l.groups)
  const fresh: TabGroup = { id: newId, tabOrder: [], activeTabId: null, recentTabIds: [] }
  if (g.tabOrder.length === 1) {
    fresh.openedEmpty = true
  } else {
    const moving = opts.tabId ?? g.activeTabId!
    detach(g, moving)
    delete l.tabs[moving]!.preview
    fresh.tabOrder = [moving]
    touch(fresh, moving)
  }
  l.groups[newId] = fresh
  const taken = new Set(splitIds(l.root))
  const oldLeaf: LayoutNode = { type: 'group', groupId }
  const newLeaf: LayoutNode = { type: 'group', groupId: newId }
  l.root = replaceLeaf(l.root, groupId, {
    type: 'split',
    id: mint('s', (x) => taken.has(x)),
    direction,
    ratio: DEFAULT_RATIO,
    first: opts.before ? newLeaf : oldLeaf,
    second: opts.before ? oldLeaf : newLeaf
  })
  l.activeGroupId = newId
  return l
}

export type GroupEdge = 'left' | 'right' | 'top' | 'bottom'

/**
 * A tab dropped on an edge of a group (tabs shell S-11): it leaves its group (an emptied group goes) and becomes the
 * only tab of a new group on that side of `targetGroupId`, which becomes the active group. A tab dropped on an edge of
 * its own one-tab group, or an unknown tab or group, leaves the layout as it is.
 */
export function moveTabToEdge(
  layout: TabLayout,
  tabId: string,
  targetGroupId: string,
  edge: GroupEdge
): TabLayout {
  const from = groupOf(layout, tabId)
  if (!from || !layout.groups[targetGroupId]) return layout
  if (from.id === targetGroupId && from.tabOrder.length === 1) return layout
  const l = clone(layout)
  detach(groupOf(l, tabId)!, tabId)
  delete l.tabs[tabId]!.preview
  const newId = mint('g', (x) => x in l.groups)
  const fresh: TabGroup = { id: newId, tabOrder: [tabId], activeTabId: null, recentTabIds: [] }
  touch(fresh, tabId)
  l.groups[newId] = fresh
  const taken = new Set(splitIds(l.root))
  const before = edge === 'left' || edge === 'top'
  const targetLeaf: LayoutNode = { type: 'group', groupId: targetGroupId }
  const newLeaf: LayoutNode = { type: 'group', groupId: newId }
  l.root = replaceLeaf(l.root, targetGroupId, {
    type: 'split',
    id: mint('s', (x) => taken.has(x)),
    direction: edge === 'left' || edge === 'right' ? 'row' : 'column',
    ratio: DEFAULT_RATIO,
    first: before ? newLeaf : targetLeaf,
    second: before ? targetLeaf : newLeaf
  })
  l.activeGroupId = newId
  // The group the tab came from goes when the move emptied it (it is never the target: that one had other tabs).
  dropIfEmpty(l, from.id)
  return l
}

function setRatio(layout: TabLayout, splitId: string, ratio: number): TabLayout {
  if (!splitIds(layout.root).includes(splitId)) return layout
  const l = clone(layout)
  const visit = (node: LayoutNode): void => {
    if (node.type === 'group') return
    if (node.id === splitId) node.ratio = ratio
    visit(node.first)
    visit(node.second)
  }
  visit(l.root)
  return l
}

/** Drag a divider: the share of the split's first side, clamped; a value that is not a number changes nothing. */
export function resizeSplit(layout: TabLayout, splitId: string, ratio: number): TabLayout {
  if (!Number.isFinite(ratio)) return layout
  return setRatio(layout, splitId, clampRatio(ratio))
}

/** Double click on a divider: back to half and half. */
export function resetSplit(layout: TabLayout, splitId: string): TabLayout {
  return setRatio(layout, splitId, DEFAULT_RATIO)
}

/* ---- Repair ---------------------------------------------------------------------------------------- */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const MAX_ID_CHARS = 200
const MAX_TARGET_CHARS = 4096

const isId = (v: unknown): v is string =>
  typeof v === 'string' && v !== '' && v.length <= MAX_ID_CHARS

function parseTab(raw: unknown): Tab | null {
  if (!isRecord(raw) || !isId(raw.id)) return null
  if (!TAB_KINDS.includes(raw.kind as TabKind)) return null
  const tab: Tab = { id: raw.id, kind: raw.kind as TabKind }
  if (
    typeof raw.target === 'string' &&
    raw.target !== '' &&
    raw.target.length <= MAX_TARGET_CHARS
  ) {
    tab.target = raw.target
  }
  if (isRecord(raw.payload)) tab.payload = JSON.parse(JSON.stringify(raw.payload))
  if (raw.openedBy === 'operator' || raw.openedBy === 'agent') tab.openedBy = raw.openedBy
  if (isId(raw.ownerSessionId)) tab.ownerSessionId = raw.ownerSessionId
  if (typeof raw.artifactId === 'string' && ARTIFACT_ID_RE.test(raw.artifactId))
    tab.artifactId = raw.artifactId
  if (typeof raw.openedAt === 'number' && Number.isFinite(raw.openedAt) && raw.openedAt > 0)
    tab.openedAt = raw.openedAt
  if (raw.preview === true && PREVIEW_KINDS.includes(tab.kind)) tab.preview = true
  return tab
}

/**
 * A layout read from disk, made valid (spec "Saved layout", AC-2). It never throws and never drops a valid tab:
 * - what is not a tab (no id, an unknown kind) is dropped, and a second tab for a target merges into the first;
 * - a tree leaf naming an unknown group, or a group already placed, is dropped and its split collapses;
 * - a tab listed twice stays where the tree meets it first; tabs outside the tree (in no group, or in a group the tree
 *   does not reach) are adopted by the active group, else the first one;
 * - a bad ratio becomes half and half, a bad direction `row`; the active tab, the recent list and the active group are
 *   fixed; a group left empty that is not alone (and was not opened empty) goes away.
 */
export function repairLayout(raw: unknown): TabLayout {
  if (!isRecord(raw)) return createLayout()

  // Tabs, and the duplicates that merge into an earlier tab of the same target.
  const tabs: Record<string, Tab> = {}
  const alias = new Map<string, string>()
  const byKey = new Map<string, string>()
  for (const value of Object.values(isRecord(raw.tabs) ? raw.tabs : {})) {
    const tab = parseTab(value)
    if (!tab || tab.id in tabs || alias.has(tab.id)) continue
    const key = targetKey(tab)
    const owner = key === null ? undefined : byKey.get(key)
    if (owner !== undefined) {
      alias.set(tab.id, owner)
      continue
    }
    if (key !== null) byKey.set(key, tab.id)
    tabs[tab.id] = tab
  }

  // The tree: known groups only, each once.
  const rawGroups = isRecord(raw.groups) ? raw.groups : {}
  const placed = new Set<string>()
  const splitTaken = new Set<string>()
  const parseNode = (node: unknown, depth: number): LayoutNode | null => {
    if (!isRecord(node) || depth > 64) return null
    if (node.type === 'group') {
      const id = node.groupId
      if (!isId(id) || !isRecord(rawGroups[id]) || placed.has(id)) return null
      placed.add(id)
      return { type: 'group', groupId: id }
    }
    if (node.type !== 'split') return null
    const first = parseNode(node.first, depth + 1)
    const second = parseNode(node.second, depth + 1)
    if (!first || !second) return first ?? second
    const id = isId(node.id) && !splitTaken.has(node.id) ? node.id : ''
    if (id !== '') splitTaken.add(id)
    const ratio =
      typeof node.ratio === 'number' && Number.isFinite(node.ratio)
        ? clampRatio(node.ratio)
        : DEFAULT_RATIO
    const direction: SplitDirection = node.direction === 'column' ? 'column' : 'row'
    return { type: 'split', id, direction, ratio, first, second }
  }
  let root = parseNode(raw.root, 0)
  if (!root) root = { type: 'group', groupId: 'g-1' }
  const fixSplitIds = (node: LayoutNode): void => {
    if (node.type === 'group') return
    if (node.id === '') {
      node.id = mint('s', (x) => splitTaken.has(x))
      splitTaken.add(node.id)
    }
    fixSplitIds(node.first)
    fixSplitIds(node.second)
  }
  fixSplitIds(root)

  // The groups, in tree order: their own tabs, each tab once.
  const groups: Record<string, TabGroup> = {}
  const assigned = new Set<string>()
  for (const id of leaves(root)) {
    const g = isRecord(rawGroups[id]) ? rawGroups[id] : {}
    const order: string[] = []
    for (const entry of Array.isArray(g.tabOrder) ? g.tabOrder : []) {
      if (typeof entry !== 'string') continue
      const tabId = alias.get(entry) ?? entry
      if (!(tabId in tabs) || assigned.has(tabId)) continue
      assigned.add(tabId)
      order.push(tabId)
    }
    const recent: string[] = []
    for (const entry of Array.isArray(g.recentTabIds) ? g.recentTabIds : []) {
      if (typeof entry === 'string' && order.includes(entry) && !recent.includes(entry)) {
        recent.push(entry)
      }
    }
    const active =
      typeof g.activeTabId === 'string' && order.includes(g.activeTabId)
        ? g.activeTabId
        : (recent[0] ?? order[0] ?? null)
    const group: TabGroup = { id, tabOrder: order, activeTabId: active, recentTabIds: recent }
    if (active !== null && recent[0] !== active) touch(group, active)
    if (g.openedEmpty === true && order.length === 0) group.openedEmpty = true
    groups[id] = group
  }

  const layout: TabLayout = {
    version: 1,
    root,
    groups,
    tabs,
    activeGroupId:
      typeof raw.activeGroupId === 'string' && raw.activeGroupId in groups
        ? raw.activeGroupId
        : leaves(root)[0]!
  }
  if (raw.importedHelpers === true) layout.importedHelpers = true

  // Adopt the tabs the tree does not reach.
  const adopter = groups[layout.activeGroupId]!
  for (const tabId of Object.keys(tabs)) {
    if (assigned.has(tabId)) continue
    adopter.tabOrder.push(tabId)
    delete adopter.openedEmpty
    if (adopter.activeTabId === null) touch(adopter, tabId)
  }

  // A group keeps one preview tab, the first in its strip; the others are pinned (T3).
  for (const g of Object.values(layout.groups)) {
    let seen = false
    for (const tabId of g.tabOrder) {
      const tab = layout.tabs[tabId]!
      if (!tab.preview) continue
      if (seen) delete tab.preview
      seen = true
    }
  }

  // An empty group that is not alone and was not opened empty goes away.
  for (const id of leaves(layout.root)) {
    const g = layout.groups[id]!
    if (g.tabOrder.length === 0 && !g.openedEmpty) dropIfEmpty(layout, id)
  }
  return layout
}

/* ---- Import of the old side panes ----------------------------------------------------------------- */

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' && v.length <= MAX_TARGET_CHARS ? v : undefined

/** One persisted helper pane (`helpers.json`, `HelperPane`) as a tab, or `null` for a kind that is not one. */
function tabFromPane(raw: unknown): Tab | null {
  if (!isRecord(raw) || !isId(raw.id)) return null
  const id = raw.id
  const payload = isRecord(raw.payload)
    ? (JSON.parse(JSON.stringify(raw.payload)) as Record<string, unknown>)
    : undefined
  const withTarget = (kind: TabKind, target: string | undefined): Tab | null =>
    target === undefined ? null : { id, kind, target }
  switch (raw.type) {
    case 'shell':
      return { id, kind: 'terminal' }
    case 'claude':
      return withTarget('session', str(raw.sessionId))
    case 'markdown':
      return withTarget('file', str(raw.filePath))
    case 'canvas':
      return withTarget('canvas', str(raw.filePath))
    case 'memory':
      return withTarget('memory', str(raw.folder))
    case 'explorer':
      return withTarget('explorer', str(raw.root))
    case 'walks':
      return { id, kind: 'walks' }
    case 'walk': {
      const tab: Tab = { id, kind: 'walk' }
      const walkId = str(payload?.walkId)
      if (walkId !== undefined) tab.target = walkId
      if (payload) tab.payload = payload
      return tab
    }
    case 'browser': {
      const tab: Tab = { id, kind: 'browser' }
      if (payload) tab.payload = payload
      if (payload?.openedBy === 'agent' || payload?.openedBy === 'operator') {
        tab.openedBy = payload.openedBy
      }
      return tab
    }
    default:
      // `claude-fork-pending`, `review-companion` and retired kinds were never restored as panes.
      return null
  }
}

/**
 * The side panes of a folder, as `helpers.json` holds them (`WorktreeHelperState`), become the tabs of a new group on
 * the right of the whole layout, once (spec "Saved layout"). Pane ids are kept (they are the PTY and browser ids), the
 * stack's `splitRatio` (0.4..0.8) becomes the left share, and the first pane is the tab the group shows. A target that
 * already has a tab is not added again. The active group does not change. The result is marked `importedHelpers`, and
 * a layout already marked comes back as it is, so a pane closed after the import never returns.
 */
export function importHelperPanes(layout: TabLayout, helperState: unknown): TabLayout {
  if (layout.importedHelpers) return layout
  const l = clone(layout)
  l.importedHelpers = true
  const state = isRecord(helperState) ? helperState : {}
  const imported: Tab[] = []
  const taken = (x: string): boolean => x in l.tabs || imported.some((t) => t.id === x)
  const keys = new Set(
    Object.values(l.tabs)
      .map(targetKey)
      .filter((k): k is string => k !== null)
  )
  for (const raw of Array.isArray(state.panes) ? state.panes : []) {
    const tab = tabFromPane(raw)
    if (!tab) continue
    const key = targetKey(tab)
    if (key !== null) {
      if (keys.has(key)) continue
      keys.add(key)
    }
    if (taken(tab.id)) tab.id = mint('t', taken)
    imported.push(tab)
  }
  if (imported.length === 0) return l

  // An empty group that was already there and not opened empty by a split goes away, as it does on a load.
  for (const id of leaves(l.root)) {
    const g = l.groups[id]!
    if (g.tabOrder.length === 0 && !g.openedEmpty) dropIfEmpty(l, id)
  }

  for (const tab of imported) l.tabs[tab.id] = tab
  const groupId = mint('g', (x) => x in l.groups)
  const group: TabGroup = {
    id: groupId,
    tabOrder: imported.map((t) => t.id),
    activeTabId: null,
    recentTabIds: []
  }
  touch(group, imported[0]!.id)
  l.groups[groupId] = group
  // A main area with nothing open keeps its one empty group: the import's own split opens the old panes beside it, so
  // it is the group that split leaves empty, and the next session opens there.
  if (l.root.type === 'group' && l.groups[l.root.groupId]!.tabOrder.length === 0) {
    l.groups[l.root.groupId]!.openedEmpty = true
  }
  const ratio = state.splitRatio
  const takenSplits = new Set(splitIds(l.root))
  l.root = {
    type: 'split',
    id: mint('s', (x) => takenSplits.has(x)),
    direction: 'row',
    ratio:
      typeof ratio === 'number' && Number.isFinite(ratio) && ratio >= 0.4 && ratio <= 0.8
        ? ratio
        : DEFAULT_RATIO,
    first: l.root,
    second: { type: 'group', groupId }
  }
  return l
}
