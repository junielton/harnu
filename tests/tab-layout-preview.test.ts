/**
 * T3 — preview tabs (spec `docs/specs/2026-12-04-preview-tabs/spec.md`, design.md §6 "Preview tabs"): the pure layout
 * operations. A group holds at most one preview tab; opening another file in preview replaces it in place; a pin, a
 * move to another group and the repair of a saved layout keep that rule.
 */
import { describe, expect, it } from 'vitest'
import {
  checkLayout,
  createLayout,
  moveTab,
  moveTabToEdge,
  openPreviewTab,
  openTab,
  pinTab,
  previewTabOf,
  repairLayout,
  splitGroup,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'

const file = (target: string) => ({ kind: 'file' as const, target })
const active = (l: TabLayout): string => l.groups[l.activeGroupId]!.activeTabId!

describe('openPreviewTab', () => {
  it('opens a file as the preview tab of the active group, focused', () => {
    const base = openTab(createLayout(), file('/r/a.md'))
    const l = openPreviewTab(base, file('/r/b.md'))
    const id = active(l)
    expect(l.tabs[id]).toMatchObject({ target: '/r/b.md', preview: true })
    expect(previewTabOf(l, 'g-1')).toBe(id)
    expect(checkLayout(l)).toEqual([])
  })

  it('replaces the preview tab in its place and drops the file it showed', () => {
    let l = openTab(createLayout(), file('/r/a.md'))
    l = openPreviewTab(l, file('/r/b.md'))
    l = openTab(l, file('/r/c.md'))
    const old = previewTabOf(l, 'g-1')!
    const at = l.groups['g-1']!.tabOrder.indexOf(old)
    l = openPreviewTab(l, file('/r/d.md'))
    const id = active(l)
    // Ids are minted deterministically, so the new tab may take the freed id: check by target.
    expect(Object.values(l.tabs).some((t) => t.target === '/r/b.md')).toBe(false)
    expect(l.groups['g-1']!.tabOrder.indexOf(id)).toBe(at)
    expect(l.groups['g-1']!.tabOrder).toHaveLength(3)
    expect(l.tabs[id]).toMatchObject({ target: '/r/d.md', preview: true })
    expect(l.groups['g-1']!.recentTabIds.filter((x) => x === id)).toHaveLength(1)
    expect(checkLayout(l)).toEqual([])
  })

  it('only focuses a file that already has a tab, keeping it pinned', () => {
    let l = openTab(createLayout(), file('/r/a.md'))
    const pinned = active(l)
    l = openPreviewTab(l, file('/r/b.md'))
    l = openPreviewTab(l, file('/r/a.md'))
    expect(active(l)).toBe(pinned)
    expect(l.tabs[pinned]!.preview).toBeUndefined()
    expect(Object.keys(l.tabs)).toHaveLength(2)
  })

  it('keeps one preview per group: each group has its own', () => {
    let l = openTab(createLayout(), file('/r/a.md'))
    l = openTab(l, file('/r/b.md'))
    l = splitGroup(l, 'g-1', 'row')
    l = openPreviewTab(l, file('/r/c.md'), { groupId: 'g-1' })
    l = openPreviewTab(l, file('/r/d.md'), { groupId: 'g-2' })
    expect(l.tabs[previewTabOf(l, 'g-1')!]!.target).toBe('/r/c.md')
    expect(l.tabs[previewTabOf(l, 'g-2')!]!.target).toBe('/r/d.md')
    expect(checkLayout(l)).toEqual([])
  })

  it('opens a kind that cannot be a preview as a normal tab', () => {
    const l = openPreviewTab(createLayout(), { kind: 'memory', target: '/r' })
    expect(l.tabs[active(l)]!.preview).toBeUndefined()
  })
})

describe('pinning', () => {
  it('pinTab makes a preview tab a normal one; the next preview opens beside it', () => {
    let l = openPreviewTab(createLayout(), file('/r/a.md'))
    const a = active(l)
    l = pinTab(l, a)
    expect(l.tabs[a]!.preview).toBeUndefined()
    l = openPreviewTab(l, file('/r/b.md'))
    expect(l.tabs[a]).toBeDefined()
    expect(l.groups['g-1']!.tabOrder).toHaveLength(2)
  })

  it('pinTab on a normal tab changes nothing', () => {
    const l = openTab(createLayout(), file('/r/a.md'))
    expect(pinTab(l, active(l))).toBe(l)
  })

  it('a preview tab moved to another group is pinned, so no group holds two', () => {
    let l = openTab(createLayout(), file('/r/a.md'))
    l = openTab(l, file('/r/b.md'))
    l = splitGroup(l, 'g-1', 'row')
    l = openPreviewTab(l, file('/r/c.md'), { groupId: 'g-1' })
    l = openPreviewTab(l, file('/r/d.md'), { groupId: 'g-2' })
    const c = previewTabOf(l, 'g-1')!
    l = moveTab(l, c, 'g-2')
    expect(l.tabs[c]!.preview).toBeUndefined()
    expect(checkLayout(l)).toEqual([])
  })

  it('a preview tab dropped on an edge, or split off, is pinned', () => {
    let l = openTab(createLayout(), file('/r/a.md'))
    l = openPreviewTab(l, file('/r/b.md'))
    const b = active(l)
    expect(moveTabToEdge(l, b, 'g-1', 'right').tabs[b]!.preview).toBeUndefined()
    expect(splitGroup(l, 'g-1', 'row', { tabId: b }).tabs[b]!.preview).toBeUndefined()
  })
})

describe('a saved layout', () => {
  it('keeps the preview mark through the repair', () => {
    const l = openPreviewTab(openTab(createLayout(), file('/r/a.md')), file('/r/b.md'))
    const back = repairLayout(JSON.parse(JSON.stringify(l)))
    expect(back.tabs[active(l)]!.preview).toBe(true)
  })

  it('keeps one preview per group and none on a kind that cannot be one', () => {
    const raw = {
      version: 1,
      root: { type: 'group', groupId: 'g-1' },
      groups: {
        'g-1': { id: 'g-1', tabOrder: ['t-1', 't-2', 't-3'], activeTabId: 't-1', recentTabIds: [] }
      },
      tabs: {
        't-1': { id: 't-1', kind: 'file', target: '/r/a.md', preview: true },
        't-2': { id: 't-2', kind: 'file', target: '/r/b.md', preview: true },
        't-3': { id: 't-3', kind: 'memory', target: '/r', preview: true }
      },
      activeGroupId: 'g-1'
    }
    const l = repairLayout(raw)
    expect(l.tabs['t-1']!.preview).toBe(true)
    expect(l.tabs['t-2']!.preview).toBeUndefined()
    expect(l.tabs['t-3']!.preview).toBeUndefined()
    expect(checkLayout(l)).toEqual([])
  })
})
