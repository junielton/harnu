// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { createLayout, openTab, openTabInNewGroup } from '../src/renderer/src/lib/tab-layout'

/**
 * Tabs shell S-11, note 1 item 2: putting a saved layout back after a restart drops the tabs that do not come back (a
 * synthetic session, an agent's terminal, a review companion). That is not a close: `loadPanes` passes
 * `{ restore: true }`, so the one close rule (`tabs.onTabsGone`) hears nothing, the focused session stays, and Reopen
 * closed tab has nothing to bring back. Without the flag this test is red.
 */
const FOLDER = '/w/org-a/example-web'

function saved(): unknown {
  let l = openTab(createLayout(), { kind: 'session', target: 'real-1', openedBy: 'operator' })
  l = openTab(l, { kind: 'terminal', openedBy: 'agent' })
  l = openTabInNewGroup(
    l,
    { kind: 'session', target: 'synthetic-0000', openedBy: 'operator' },
    'g-1',
    { focus: true }
  )
  return JSON.parse(JSON.stringify(l))
}

describe('a saved layout put back', () => {
  it('is not a close: no tabs-gone listener runs and nothing waits to be reopened', async () => {
    setActivePinia(createPinia())
    const api: Record<string, unknown> = {
      tabLayoutsGet: vi.fn(async () => saved()),
      helpersGet: vi.fn(async () => null)
    }
    ;(window as unknown as { api: unknown }).api = new Proxy(api, {
      get: (t, k: string) =>
        k in t ? t[k] : k.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    })
    const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
    const { ensurePanes } = await import('../src/renderer/src/lib/pane-tab-sync')
    const reopen = await import('../src/renderer/src/lib/tab-reopen')
    reopen.forgetClosedTabs()
    reopen.watchClosedTabs()
    const heard = vi.fn()
    useTabsStore().onTabsGone(heard)
    expect(await ensurePanes(FOLDER)).toBe(true)
    const layout = useTabsStore().layoutOf(FOLDER)
    // The tabs that do not come back are gone...
    expect(Object.values(layout.tabs).map((t) => t.target ?? t.kind)).toEqual(['real-1'])
    // ...and nobody heard of it as a close.
    expect(heard).not.toHaveBeenCalled()
    expect(reopen.closedTabsOf(FOLDER)).toEqual([])
  })
})
