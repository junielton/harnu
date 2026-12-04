import { describe, it, expect } from 'vitest'
import {
  dropTransientTabs,
  openBeside,
  paneOfTab,
  retargetSessionTab,
  tabKindOfPane,
  tabOfPane
} from '../src/renderer/src/lib/pane-tabs'
import {
  checkLayout,
  createLayout,
  groupsInOrder,
  openTab
} from '../src/renderer/src/lib/tab-layout'
import type { AnyHelperPane } from '../src/renderer/src/stores/helpers'

/** Tabs shell S-6: a side pane and its tab map to each other, and back after a restart. */

const F = '/work/acme'

describe('a pane as a tab', () => {
  it('each pane type has its tab kind; Claude panes are sessions', () => {
    expect(tabKindOfPane('shell')).toBe('terminal')
    expect(tabKindOfPane('markdown')).toBe('file')
    expect(tabKindOfPane('canvas')).toBe('canvas')
    expect(tabKindOfPane('browser')).toBe('browser')
    expect(tabKindOfPane('review-companion')).toBe('review-companion')
    expect(tabKindOfPane('claude')).toBe('session')
    expect(tabKindOfPane('mission')).toBeNull()
  })

  it('a pane round-trips through its tab with its id, target and saved state', () => {
    const panes = [
      { id: 'h-1', type: 'shell', cwd: `${F}/sub`, ratio: 0, payload: { cmd: 'vim', args: ['.'] } },
      { id: 'h-2', type: 'markdown', cwd: F, ratio: 0, filePath: `${F}/a.md` },
      { id: 'h-3', type: 'canvas', cwd: F, ratio: 0, filePath: `${F}/b.harnucanvas.json` },
      { id: 'h-4', type: 'memory', cwd: F, ratio: 0, folder: F },
      { id: 'h-5', type: 'explorer', cwd: F, ratio: 0, root: F },
      { id: 'h-6', type: 'walk', cwd: F, ratio: 0, payload: { walkId: 'w-1', runId: 'r-1' } },
      { id: 'h-7', type: 'walks', cwd: F, ratio: 0 },
      {
        id: 'b-1',
        type: 'browser',
        cwd: F,
        ratio: 0,
        payload: { url: 'http://localhost:5173/x', openedBy: 'operator' }
      }
    ] as AnyHelperPane[]
    for (const pane of panes) {
      const input = tabOfPane(pane)!
      const back = paneOfTab({ ...input, id: input.id! }, F)
      expect(back, pane.type).toEqual(pane)
    }
  })

  it('a browser address loses its query and fragment; an agent terminal is marked', () => {
    const browser = tabOfPane({
      id: 'b-2',
      type: 'browser',
      cwd: F,
      ratio: 0,
      payload: { url: 'http://localhost:5173/p?token=abc#x', openedBy: 'agent' }
    } as AnyHelperPane)!
    expect(browser.payload!.url).toBe('http://localhost:5173/p')
    expect(browser.openedBy).toBe('agent')
    const agent = tabOfPane({
      id: 't-1',
      type: 'shell',
      cwd: F,
      ratio: 0,
      origin: 'agent',
      terminalId: 't-1',
      ptyId: 'p',
      ownerSessionId: null,
      spawnedAt: 0
    } as AnyHelperPane)!
    expect(agent.openedBy).toBe('agent')
  })
})

describe('layout changes for pane tabs', () => {
  it('what never came back after a restart is dropped', () => {
    let l = createLayout()
    l = openTab(l, { id: 'c', kind: 'review-companion' })
    l = openTab(l, { id: 's', kind: 'session', target: 'synthetic-1' })
    l = openTab(l, { id: 'a', kind: 'terminal', openedBy: 'agent' })
    l = openTab(l, { id: 'o', kind: 'terminal' })
    l = openTab(l, { id: 'b', kind: 'browser', openedBy: 'agent' })
    const kept = dropTransientTabs(l)
    expect(Object.keys(kept.tabs).sort()).toEqual(['b', 'o'])
    expect(checkLayout(kept)).toEqual([])
  })

  it('a session tab follows its synthetic id to the real one', () => {
    const l = openTab(createLayout(), { id: 's', kind: 'session', target: 'synthetic-1' })
    expect(retargetSessionTab(l, 'synthetic-1', 'real-1').tabs.s!.target).toBe('real-1')
    const both = openTab(l, { id: 'r', kind: 'session', target: 'real-1' })
    const merged = retargetSessionTab(both, 'synthetic-1', 'real-1')
    expect(Object.keys(merged.tabs)).toEqual(['r'])
  })

  it('opened beside goes to the group on the right, made when there is none', () => {
    let l = openTab(createLayout(), { id: 'one', kind: 'session', target: 's1' })
    l = openBeside(l, { id: 'two', kind: 'session', target: 's2' })
    const [left, right] = groupsInOrder(l)
    expect(left!.tabOrder).toEqual(['one'])
    expect(right!.tabOrder).toEqual(['two'])
    expect(l.activeGroupId).toBe(right!.id)
    // A second one from the left group joins the group already on its right.
    l = openBeside(l, { id: 'three', kind: 'terminal' }, left!.id)
    expect(groupsInOrder(l)).toHaveLength(2)
    expect(groupsInOrder(l)[1]!.tabOrder).toEqual(['two', 'three'])
    // In an empty layout it simply opens.
    const empty = openBeside(createLayout(), { id: 'x', kind: 'terminal' })
    expect(groupsInOrder(empty)).toHaveLength(1)
  })
})
