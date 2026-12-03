/**
 * Tabs shell S-1 (spec amendment to AC-1) — only a group that a split opened empty carries `openedEmpty`: the import
 * of the old side panes marks no empty group that was there before it, and a load keeps the mark only on a group that
 * is really empty.
 */
import { describe, expect, it } from 'vitest'
import {
  checkLayout,
  importHelperPanes,
  repairLayout,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'

const helpers = {
  splitVisible: true,
  splitRatio: 0.6,
  panes: [{ id: 'h-shell', type: 'shell', cwd: '/work/acme', ratio: 1 }]
}

/** Two groups side by side: `g-1` shows a terminal, `g-2` is empty and was not opened empty by a split. */
function withStrayEmptyGroup(): TabLayout {
  return {
    version: 1,
    root: {
      type: 'split',
      id: 's-1',
      direction: 'row',
      ratio: 0.5,
      first: { type: 'group', groupId: 'g-1' },
      second: { type: 'group', groupId: 'g-2' }
    },
    groups: {
      'g-1': { id: 'g-1', tabOrder: ['t-1'], activeTabId: 't-1', recentTabIds: ['t-1'] },
      'g-2': { id: 'g-2', tabOrder: [], activeTabId: null, recentTabIds: [] }
    },
    tabs: { 't-1': { id: 't-1', kind: 'terminal', target: null } },
    activeGroupId: 'g-1'
  } as TabLayout
}

describe('only a group a split opened empty is marked', () => {
  it('the import marks no empty group that was there before it', () => {
    const l = importHelperPanes(withStrayEmptyGroup(), helpers)
    expect(Object.values(l.groups).filter((g) => g.openedEmpty)).toEqual([])
    expect(checkLayout(l)).toEqual([])
  })

  it('a load keeps the mark only on a group that is really empty', () => {
    const raw = {
      ...withStrayEmptyGroup(),
      groups: {
        'g-1': {
          id: 'g-1',
          tabOrder: ['t-1'],
          activeTabId: 't-1',
          recentTabIds: ['t-1'],
          openedEmpty: true
        },
        'g-2': {
          id: 'g-2',
          tabOrder: ['t-gone'],
          activeTabId: null,
          recentTabIds: [],
          openedEmpty: true
        }
      }
    }
    const l = repairLayout(raw)
    expect(l.groups['g-1']!.openedEmpty).toBeUndefined()
    expect(l.groups['g-2']!.openedEmpty).toBe(true)
    expect(checkLayout(l)).toEqual([])
  })
})
