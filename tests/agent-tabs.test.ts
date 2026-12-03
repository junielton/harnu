import { describe, it, expect } from 'vitest'
import { agentGroupOf, placeAgentTab } from '../src/renderer/src/lib/agent-tabs'
import {
  checkLayout,
  createLayout,
  focusGroup,
  openTab,
  openTabInNewGroup,
  splitGroup,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'

/** Tabs shell S-7: the pure placement of a tab an agent opens (spec "Opened by an agent", D-2). */

const file = (n: string): { kind: 'file'; target: string; openedBy: 'agent' } => ({
  kind: 'file',
  target: `/repo/${n}.md`,
  openedBy: 'agent'
})

/** Two groups: g-1 shows t-1, g-2 shows t-2; g-1 is active. */
function twoGroups(): TabLayout {
  let l = openTab(createLayout(), { kind: 'terminal' })
  l = openTab(l, { kind: 'terminal' })
  l = splitGroup(l, 'g-1', 'row')
  return focusGroup(l, 'g-1')
}

describe('openTabInNewGroup', () => {
  it('opens a group right of the one named, shown there, the active group unchanged', () => {
    const one = openTab(createLayout(), { kind: 'terminal' })
    const l = openTabInNewGroup(one, file('a'), 'g-1')
    expect(checkLayout(l)).toEqual([])
    expect(l.root).toMatchObject({
      type: 'split',
      direction: 'row',
      first: { groupId: 'g-1' },
      second: { groupId: 'g-2' }
    })
    expect(l.groups['g-2']!.activeTabId).toBe('t-2')
    expect(l.activeGroupId).toBe('g-1')
    expect(l.groups['g-1']!.activeTabId).toBe('t-1')
    expect(openTabInNewGroup(one, file('a'), 'g-1', { focus: true }).activeGroupId).toBe('g-2')
  })

  it('changes nothing for a target that has a tab or a group that does not exist', () => {
    const l = openTab(createLayout(), file('a'))
    expect(openTabInNewGroup(l, file('a'), 'g-1')).toBe(l)
    expect(openTabInNewGroup(l, file('b'), 'g-9')).toBe(l)
  })
})

describe('agentGroupOf', () => {
  it('is the group used last that is not the active one', () => {
    let l = twoGroups()
    l = splitGroup(openTab(l, { kind: 'terminal' }, { groupId: 'g-2' }), 'g-2', 'row')
    l = focusGroup(l, 'g-1')
    expect(agentGroupOf(l, ['g-1', 'g-3', 'g-2'])).toBe('g-3')
    expect(agentGroupOf(l, ['g-1', 'g-2', 'g-3'])).toBe('g-2')
  })

  it('falls back to the next group in tree order, then the one before; none with one group', () => {
    const l = twoGroups()
    expect(agentGroupOf(l, [])).toBe('g-2')
    expect(agentGroupOf(focusGroup(l, 'g-2'), ['g-9'])).toBe('g-1')
    expect(agentGroupOf(createLayout(), ['g-1'])).toBeNull()
  })
})

describe('placeAgentTab', () => {
  it('never changes the active group or what a group shows', () => {
    const l = twoGroups()
    const next = placeAgentTab(l, file('a'), ['g-1', 'g-2'])
    expect(checkLayout(next)).toEqual([])
    expect(next.activeGroupId).toBe('g-1')
    expect(next.groups['g-1']!.activeTabId).toBe(l.groups['g-1']!.activeTabId)
    expect(next.groups['g-2']!.activeTabId).toBe(l.groups['g-2']!.activeTabId)
    expect(next.groups['g-2']!.tabOrder).toHaveLength(2)
  })

  it('with a single group that shows something, opens a second one on the right and shows it there (D-2)', () => {
    const one = openTab(createLayout(), { kind: 'terminal' })
    const next = placeAgentTab(one, file('a'), ['g-1'])
    expect(checkLayout(next)).toEqual([])
    expect(next.activeGroupId).toBe('g-1')
    expect(next.groups['g-2']!.activeTabId).toBe('t-2')
  })

  it('a single group that shows nothing takes the tab; a target with a tab changes nothing', () => {
    const empty = placeAgentTab(createLayout(), file('a'), [])
    expect(Object.keys(empty.groups)).toEqual(['g-1'])
    expect(empty.groups['g-1']!.activeTabId).toBe('t-1')
    expect(placeAgentTab(empty, file('a'), [])).toBe(empty)
  })
})
