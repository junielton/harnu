// @vitest-environment jsdom
/**
 * Tabs shell S-5, spec "Maximize": a maximized group fills the main area and the others stay under it, covered. When
 * another group becomes the active one (a session picked in the sidebar or the palette whose tab lives there, a tab
 * focused), the others come back: the keyboard never goes to a group nobody can see.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import {
  createLayout,
  focusGroup,
  focusTab,
  openTab,
  splitGroup
} from '../src/renderer/src/lib/tab-layout'

const A = '/work/acme'

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = {
    tabLayoutsGet: vi.fn(async () => {
      let l = openTab(createLayout(), { kind: 'session', target: 's1' })
      l = openTab(l, { kind: 'session', target: 's2' })
      return splitGroup(l, 'g-1', 'row') // s2 moves to g-2, which is active
    }),
    tabLayoutsSet: vi.fn()
  }
})

describe('maximize follows the active group', () => {
  it('a maximized group stays maximized while it is the active one', async () => {
    const tabs = useTabsStore()
    await tabs.load(A)
    tabs.toggleMaximize(A, 'g-2')
    expect(tabs.maximizedGroupOf(A)).toBe('g-2')
    const s2 = Object.values(tabs.layoutOf(A).tabs).find((t) => t.target === 's2')!
    tabs.update(A, (l) => focusTab(l, s2.id))
    expect(tabs.maximizedGroupOf(A)).toBe('g-2')
  })

  it('another group becoming active brings every group back', async () => {
    const tabs = useTabsStore()
    await tabs.load(A)
    tabs.toggleMaximize(A, 'g-2')
    // The session of g-1 is picked in the sidebar: its tab is focused, g-1 becomes the active group.
    const s1 = Object.values(tabs.layoutOf(A).tabs).find((t) => t.target === 's1')!
    tabs.update(A, (l) => focusTab(l, s1.id))
    expect(tabs.layoutOf(A).activeGroupId).toBe('g-1')
    expect(tabs.maximizedGroupOf(A)).toBeNull()
    // And it stays cleared: going back to g-2 does not maximize it again.
    tabs.update(A, (l) => focusGroup(l, 'g-2'))
    expect(tabs.maximizedGroupOf(A)).toBeNull()
  })
})
