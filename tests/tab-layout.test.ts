/**
 * Tabs shell S-1 — the tab layout of a folder as pure functions (spec `docs/specs/2026-12-02-tabs-shell/spec.md`,
 * ADR 0027). AC-1: splitting, moving, closing and resizing always leave a valid tree: every tab in one group, no empty
 * group except the last one, and a closed tab followed by the one used before.
 */
import { describe, expect, it } from 'vitest'
import {
  MIN_GROUP_HEIGHT,
  MIN_GROUP_WIDTH,
  canSplit,
  checkLayout,
  closeTab,
  createLayout,
  focusTab,
  groupsInOrder,
  moveTab,
  openTab,
  resetSplit,
  resizeSplit,
  splitGroup,
  type LayoutNode,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'

/** Open a tab and return the layout plus the id it got. */
function open(
  l: TabLayout,
  kind: Parameters<typeof openTab>[1]['kind'],
  target?: string,
  groupId?: string
): { l: TabLayout; id: string } {
  const next = openTab(l, { kind, ...(target ? { target } : {}) }, groupId ? { groupId } : {})
  // The tab that was opened, or focused when its target already had one, is the active tab of the active group.
  return { l: next, id: next.groups[next.activeGroupId]!.activeTabId! }
}

const activeOf = (l: TabLayout, groupId = l.activeGroupId): string | null =>
  l.groups[groupId]!.activeTabId

const allTabIds = (l: TabLayout): string[] =>
  groupsInOrder(l)
    .flatMap((g) => g.tabOrder)
    .sort()

function splits(node: LayoutNode): Array<Extract<LayoutNode, { type: 'split' }>> {
  return node.type === 'group' ? [] : [node, ...splits(node.first), ...splits(node.second)]
}

/** A small seeded generator (mulberry32), so a failing walk can be replayed. */
function rng(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('every operation leaves a valid tree', () => {
  it('a new layout is one empty group, and it is valid', () => {
    const l = createLayout()
    expect(checkLayout(l)).toEqual([])
    expect(groupsInOrder(l)).toHaveLength(1)
    expect(activeOf(l)).toBeNull()
  })

  it('a new tab goes right of the active tab and takes the focus', () => {
    const first = open(createLayout(), 'terminal')
    const a = first.id
    let l = first.l
    const b = open(l, 'terminal')
    l = b.l
    l = focusTab(l, a)
    const c = open(l, 'terminal')
    l = c.l
    expect(l.groups[l.activeGroupId]!.tabOrder).toEqual([a, c.id, b.id])
    expect(activeOf(l)).toBe(c.id)
    expect(checkLayout(l)).toEqual([])
  })

  it('one tab per target: opening a session or a file again focuses its tab; terminals and browsers open anew', () => {
    let l = createLayout()
    const s = open(l, 'session', 'sess-1')
    l = open(s.l, 'file', '/work/acme/README.md').l
    const again = open(l, 'session', 'sess-1')
    expect(again.id).toBe(s.id)
    expect(allTabIds(again.l)).toHaveLength(2)
    const t1 = open(again.l, 'terminal')
    const t2 = open(t1.l, 'terminal')
    const b1 = open(t2.l, 'browser')
    const b2 = open(b1.l, 'browser')
    expect(new Set([t1.id, t2.id, b1.id, b2.id]).size).toBe(4)
    expect(allTabIds(b2.l)).toHaveLength(6)
    // The same target in another group is still the same tab: it is focused where it is.
    const split = splitGroup(b2.l, b2.l.activeGroupId, 'row')
    const third = open(split, 'session', 'sess-1')
    expect(third.id).toBe(s.id)
    expect(checkLayout(third.l)).toEqual([])
  })

  it('closing the active tab shows the tab used before it, not its neighbour', () => {
    let l = createLayout()
    const a = open(l, 'terminal')
    const b = open(a.l, 'terminal')
    const c = open(b.l, 'terminal')
    l = focusTab(c.l, a.id) // used: a (now), c, b
    l = closeTab(l, a.id)
    expect(activeOf(l)).toBe(c.id)
    l = closeTab(l, c.id)
    expect(activeOf(l)).toBe(b.id)
    expect(checkLayout(l)).toEqual([])
  })

  it('closing a tab that is not active keeps the active one', () => {
    const a = open(createLayout(), 'terminal')
    const b = open(a.l, 'terminal')
    const l = closeTab(b.l, a.id)
    expect(activeOf(l)).toBe(b.id)
  })

  it('a group without tabs goes away and its neighbour takes the space; the last group stays, empty', () => {
    const a = open(createLayout(), 'terminal')
    const b = open(a.l, 'terminal')
    let l = splitGroup(b.l, b.l.activeGroupId, 'row') // b moves right
    expect(groupsInOrder(l)).toHaveLength(2)
    const right = l.activeGroupId
    expect(l.groups[right]!.tabOrder).toEqual([b.id])
    l = closeTab(l, b.id)
    expect(groupsInOrder(l)).toHaveLength(1)
    expect(l.root.type).toBe('group')
    expect(l.groups[right]).toBeUndefined()
    expect(activeOf(l)).toBe(a.id)
    l = closeTab(l, a.id)
    expect(groupsInOrder(l)).toHaveLength(1)
    expect(activeOf(l)).toBeNull()
    expect(checkLayout(l)).toEqual([])
  })

  it('split right and split down move the active tab into a new active group', () => {
    const a = open(createLayout(), 'terminal')
    const b = open(a.l, 'terminal')
    const left = b.l.activeGroupId
    let l = splitGroup(b.l, left, 'row')
    expect(l.root).toMatchObject({ type: 'split', direction: 'row', ratio: 0.5 })
    expect(l.groups[left]!.tabOrder).toEqual([a.id])
    expect(activeOf(l, left)).toBe(a.id)
    expect(l.groups[l.activeGroupId]!.tabOrder).toEqual([b.id])
    const c = open(l, 'terminal')
    l = splitGroup(c.l, c.l.activeGroupId, 'column')
    const bottom = l.activeGroupId
    expect(l.groups[bottom]!.tabOrder).toEqual([c.id])
    const order = groupsInOrder(l).map((g) => g.id)
    expect(order.indexOf(bottom)).toBe(2)
    expect(checkLayout(l)).toEqual([])
  })

  it('a group with one tab splits into a new empty group, which is allowed and goes when left empty after use', () => {
    const a = open(createLayout(), 'terminal')
    let l = splitGroup(a.l, a.l.activeGroupId, 'row')
    expect(groupsInOrder(l)).toHaveLength(2)
    const fresh = l.activeGroupId
    expect(l.groups[fresh]!.tabOrder).toEqual([])
    expect(checkLayout(l)).toEqual([])
    const t = open(l, 'terminal')
    l = closeTab(t.l, t.id)
    expect(l.groups[fresh]).toBeUndefined()
    expect(groupsInOrder(l)).toHaveLength(1)
    expect(checkLayout(l)).toEqual([])
  })

  it('splitting before puts the new group first', () => {
    const a = open(createLayout(), 'terminal')
    const b = open(a.l, 'terminal')
    const l = splitGroup(b.l, b.l.activeGroupId, 'row', { before: true })
    expect(groupsInOrder(l)[0]!.tabOrder).toEqual([b.id])
    expect(checkLayout(l)).toEqual([])
  })

  it('moving a tab reorders it in its group, or moves it to another group and drops the emptied one', () => {
    const a = open(createLayout(), 'terminal')
    const b = open(a.l, 'terminal')
    const c = open(b.l, 'terminal')
    const left = c.l.activeGroupId
    let l = moveTab(c.l, c.id, left, 0)
    expect(l.groups[left]!.tabOrder).toEqual([c.id, a.id, b.id])
    l = splitGroup(l, left, 'row', { tabId: b.id })
    const right = l.activeGroupId
    l = moveTab(l, a.id, right)
    expect(l.groups[right]!.tabOrder).toEqual([b.id, a.id])
    expect(activeOf(l, right)).toBe(a.id)
    expect(activeOf(l, left)).toBe(c.id)
    l = moveTab(l, c.id, right, 0)
    expect(groupsInOrder(l).map((g) => g.id)).toEqual([right])
    expect(l.activeGroupId).toBe(right)
    expect(checkLayout(l)).toEqual([])
  })

  it('resizing clamps the ratio, and a double click resets it', () => {
    const a = open(createLayout(), 'terminal')
    const b = open(a.l, 'terminal')
    let l = splitGroup(b.l, b.l.activeGroupId, 'row')
    const id = splits(l.root)[0]!.id
    l = resizeSplit(l, id, 0.7)
    expect(splits(l.root)[0]!.ratio).toBe(0.7)
    l = resizeSplit(l, id, 2)
    expect(splits(l.root)[0]!.ratio).toBe(0.95)
    l = resizeSplit(l, id, Number.NaN)
    expect(splits(l.root)[0]!.ratio).toBe(0.95)
    l = resetSplit(l, id)
    expect(splits(l.root)[0]!.ratio).toBe(0.5)
    expect(checkLayout(l)).toEqual([])
  })

  it('no group gets smaller than 280px by 160px: a split that would break that is refused', () => {
    expect(MIN_GROUP_WIDTH).toBe(280)
    expect(MIN_GROUP_HEIGHT).toBe(160)
    expect(canSplit({ width: 560, height: 100 }, 'row')).toBe(true)
    expect(canSplit({ width: 559, height: 900 }, 'row')).toBe(false)
    expect(canSplit({ width: 100, height: 320 }, 'column')).toBe(true)
    expect(canSplit({ width: 900, height: 319 }, 'column')).toBe(false)
  })

  it('operations never change the layout they are given', () => {
    const a = open(createLayout(), 'terminal')
    const b = open(a.l, 'terminal')
    const before = JSON.stringify(b.l)
    splitGroup(b.l, b.l.activeGroupId, 'row')
    closeTab(b.l, a.id)
    moveTab(b.l, a.id, b.l.activeGroupId, 1)
    focusTab(b.l, a.id)
    expect(JSON.stringify(b.l)).toBe(before)
  })

  it('a long random walk of every operation stays valid and loses no tab', () => {
    for (const seed of [1, 7, 42, 1234]) {
      const rand = rng(seed)
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!
      let l = createLayout()
      const open_ = new Set<string>()
      for (let step = 0; step < 300; step++) {
        const groups = groupsInOrder(l)
        const tabs = groups.flatMap((g) => g.tabOrder)
        const op = rand()
        if (op < 0.3 || tabs.length === 0) {
          const kind = pick(['terminal', 'browser', 'session', 'file'] as const)
          const target =
            kind === 'session' || kind === 'file' ? `${kind}-${Math.floor(rand() * 6)}` : undefined
          const r = open(l, kind, target, pick(groups).id)
          l = r.l
          open_.add(r.id)
        } else if (op < 0.45) {
          const id = pick(tabs)
          l = closeTab(l, id)
          open_.delete(id)
        } else if (op < 0.6) {
          l = focusTab(l, pick(tabs))
        } else if (op < 0.75) {
          const to = pick(groups)
          l = moveTab(l, pick(tabs), to.id, Math.floor(rand() * (to.tabOrder.length + 1)))
        } else if (op < 0.88) {
          if (groups.length < 8) {
            l = splitGroup(l, pick(groups).id, rand() < 0.5 ? 'row' : 'column', {
              before: rand() < 0.3
            })
          }
        } else {
          const all = splits(l.root)
          if (all.length > 0) l = resizeSplit(l, pick(all).id, rand())
        }
        expect(checkLayout(l), `seed ${seed} step ${step}`).toEqual([])
        expect(allTabIds(l)).toEqual([...open_].sort())
      }
    }
  })
})

describe('repairs a damaged layout without losing a tab', () => {
  // Imported lazily so the AC-1 suite above stays independent of the repair code.
  const load = async () => (await import('../src/renderer/src/lib/tab-layout')).repairLayout

  const tab = (id: string, kind = 'terminal', target?: string) => ({
    id,
    kind,
    ...(target ? { target } : {})
  })
  const group = (
    id: string,
    tabOrder: string[],
    activeTabId: string | null = tabOrder[0] ?? null
  ) => ({
    id,
    tabOrder,
    activeTabId,
    recentTabIds: activeTabId ? [activeTabId] : []
  })
  const leaf = (groupId: string) => ({ type: 'group', groupId })
  const split = (
    id: string,
    first: unknown,
    second: unknown,
    extra: Record<string, unknown> = {}
  ) => ({
    type: 'split',
    id,
    direction: 'row',
    ratio: 0.5,
    first,
    second,
    ...extra
  })
  const tabIdsOf = (l: TabLayout): string[] =>
    groupsInOrder(l)
      .flatMap((g) => g.tabOrder)
      .sort()

  it('junk becomes one fresh, valid, empty group', async () => {
    const repairLayout = await load()
    for (const junk of [null, undefined, 42, 'x', [], {}, { root: 'nope' }]) {
      const l = repairLayout(junk)
      expect(checkLayout(l)).toEqual([])
      expect(groupsInOrder(l)).toHaveLength(1)
      expect(Object.keys(l.tabs)).toEqual([])
    }
  })

  it('a valid layout comes back unchanged', async () => {
    const repairLayout = await load()
    const a = open(createLayout(), 'terminal')
    const b = open(a.l, 'session', 'sess-1')
    let l = splitGroup(b.l, b.l.activeGroupId, 'column')
    l = resizeSplit(l, splits(l.root)[0]!.id, 0.3)
    expect(repairLayout(JSON.parse(JSON.stringify(l)))).toEqual(l)
  })

  it('drops a leaf naming an unknown group and a repeated leaf, and keeps every tab', async () => {
    const repairLayout = await load()
    const l = repairLayout({
      version: 1,
      root: split(
        's-1',
        leaf('g-1'),
        split('s-2', leaf('g-ghost'), split('s-3', leaf('g-2'), leaf('g-1')))
      ),
      groups: { 'g-1': group('g-1', ['t-1']), 'g-2': group('g-2', ['t-2']) },
      tabs: { 't-1': tab('t-1'), 't-2': tab('t-2') },
      activeGroupId: 'g-2'
    })
    expect(checkLayout(l)).toEqual([])
    expect(groupsInOrder(l).map((g) => g.id)).toEqual(['g-1', 'g-2'])
    expect(tabIdsOf(l)).toEqual(['t-1', 't-2'])
    expect(l.activeGroupId).toBe('g-2')
  })

  it('adopts tabs outside the tree: in no group, or in a group the tree does not reach', async () => {
    const repairLayout = await load()
    const l = repairLayout({
      version: 1,
      root: leaf('g-1'),
      groups: { 'g-1': group('g-1', ['t-1']), 'g-lost': group('g-lost', ['t-2']) },
      tabs: { 't-1': tab('t-1'), 't-2': tab('t-2'), 't-3': tab('t-3', 'file', '/work/acme/a.md') },
      activeGroupId: 'g-1'
    })
    expect(checkLayout(l)).toEqual([])
    expect(l.groups['g-1']!.tabOrder).toEqual(['t-1', 't-2', 't-3'])
    expect(l.groups['g-1']!.activeTabId).toBe('t-1')
    expect(l.groups['g-lost']).toBeUndefined()
  })

  it('keeps a tab listed twice once, and fixes the active tab, the recent list, ratios and directions', async () => {
    const repairLayout = await load()
    const l = repairLayout({
      version: 1,
      root: split('s-1', leaf('g-1'), leaf('g-2'), { ratio: 'wide', direction: 'diagonal' }),
      groups: {
        'g-1': {
          id: 'g-1',
          tabOrder: ['t-1', 't-2', 't-1'],
          activeTabId: 't-9',
          recentTabIds: ['t-9', 't-2']
        },
        'g-2': { id: 'g-2', tabOrder: ['t-2', 't-3'], activeTabId: 't-3', recentTabIds: 'nope' }
      },
      tabs: { 't-1': tab('t-1'), 't-2': tab('t-2'), 't-3': tab('t-3') },
      activeGroupId: 'g-404'
    })
    expect(checkLayout(l)).toEqual([])
    expect(l.groups['g-1']!.tabOrder).toEqual(['t-1', 't-2'])
    expect(l.groups['g-1']!.activeTabId).toBe('t-2')
    expect(l.groups['g-2']!.tabOrder).toEqual(['t-3'])
    expect(l.root).toMatchObject({ ratio: 0.5, direction: 'row' })
    expect(l.activeGroupId).toBe('g-1')
    expect(tabIdsOf(l)).toEqual(['t-1', 't-2', 't-3'])
  })

  it('drops what is not a tab, and merges a second tab for the same target into the first', async () => {
    const repairLayout = await load()
    const l = repairLayout({
      version: 1,
      root: leaf('g-1'),
      groups: { 'g-1': group('g-1', ['t-1', 't-2', 't-3', 't-4', 'nothing']) },
      tabs: {
        't-1': tab('t-1', 'session', 'sess-1'),
        't-2': tab('t-2', 'session', 'sess-1'),
        't-3': { id: 't-3', kind: 'spaceship' },
        't-4': { kind: 'terminal' },
        't-5': 'junk'
      },
      activeGroupId: 'g-1'
    })
    expect(checkLayout(l)).toEqual([])
    expect(Object.keys(l.tabs)).toEqual(['t-1'])
  })

  it('a group emptied by the damage goes away; the last group stays, empty', async () => {
    const repairLayout = await load()
    const l = repairLayout({
      version: 1,
      root: split('s-1', leaf('g-1'), leaf('g-2')),
      groups: { 'g-1': group('g-1', []), 'g-2': group('g-2', ['t-1']) },
      tabs: { 't-1': tab('t-1') },
      activeGroupId: 'g-1'
    })
    expect(checkLayout(l)).toEqual([])
    expect(groupsInOrder(l).map((g) => g.id)).toEqual(['g-2'])
    expect(l.activeGroupId).toBe('g-2')
    const empty = repairLayout({
      version: 1,
      root: leaf('g-1'),
      groups: { 'g-1': group('g-1', ['t-gone']) },
      tabs: {},
      activeGroupId: 'g-1'
    })
    expect(checkLayout(empty)).toEqual([])
    expect(groupsInOrder(empty)).toHaveLength(1)
  })

  it('keeps the payload, the opener and the import mark of what it keeps', async () => {
    const repairLayout = await load()
    const l = repairLayout({
      version: 1,
      root: leaf('g-1'),
      groups: { 'g-1': group('g-1', ['h-browser']) },
      tabs: {
        'h-browser': {
          id: 'h-browser',
          kind: 'browser',
          openedBy: 'agent',
          payload: { url: 'http://localhost:5173' }
        }
      },
      activeGroupId: 'g-1',
      importedHelpers: true
    })
    expect(l.tabs['h-browser']).toEqual({
      id: 'h-browser',
      kind: 'browser',
      openedBy: 'agent',
      payload: { url: 'http://localhost:5173' }
    })
    expect(l.importedHelpers).toBe(true)
  })

  it('random damage to random layouts always repairs to a valid tree holding every valid tab', async () => {
    const repairLayout = await load()
    for (const seed of [3, 11, 99]) {
      const rand = rng(seed)
      for (let round = 0; round < 40; round++) {
        let l = createLayout()
        for (let i = 0; i < 12; i++) {
          const groups = groupsInOrder(l)
          if (rand() < 0.25 && groups.length < 6) {
            l = splitGroup(
              l,
              groups[Math.floor(rand() * groups.length)]!.id,
              rand() < 0.5 ? 'row' : 'column'
            )
          } else {
            l = open(l, 'terminal', undefined, groups[Math.floor(rand() * groups.length)]!.id).l
          }
        }
        const valid = Object.keys(l.tabs).sort()
        const raw = JSON.parse(JSON.stringify(l)) as {
          root: unknown
          groups: Record<string, { tabOrder: string[] }>
        }
        const groupIds = Object.keys(raw.groups)
        // Damage: drop a group from the map, empty a tab order, or point the root at a ghost.
        const victim = groupIds[Math.floor(rand() * groupIds.length)]!
        const kind = Math.floor(rand() * 3)
        if (kind === 0) delete raw.groups[victim]
        if (kind === 1) raw.groups[victim]!.tabOrder = []
        if (kind === 2) raw.root = split('s-x', raw.root, leaf('g-ghost'))
        const fixed = repairLayout(raw)
        expect(checkLayout(fixed), `seed ${seed} round ${round}`).toEqual([])
        expect(tabIdsOf(fixed)).toEqual(valid)
      }
    }
  })
})
